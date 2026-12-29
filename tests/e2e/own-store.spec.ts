import { spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "@playwright/test";
import { STORE_KEY, STORE_SECRET, STORE_URL, storeBin, storeRefusal } from "./support/own-store";
import { hasTestStore } from "./support/fixtures";
import { freeDay, testStore } from "./support/test-store";
import { shiftDay, studioToday } from "../../src/lib/field-format";

// The suite's own client store (support/own-store.ts and store-server.mjs):
// how a computer runs one, that CI never goes without, that no run is given a
// key to Supabase, and that it behaves as a Supabase project does where the
// site depends on it. Only the last group needs the store.

const ROOT = join(__dirname, "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

test("a day for a test's own project is no other's: each worker counts up through days of its own", () => {
  const taken = Array.from({ length: 50 }, (_, worker) => Array.from({ length: 300 }, () => freeDay(worker))).flat();
  expect(new Set(taken).size).toBe(15_000);
  // Past the days specs name, and a day 20,000 before any of them is past.
  expect(taken.every((day) => day >= shiftDay(studioToday(), { days: 5000 }))).toBe(true);
  expect(taken.every((day) => shiftDay(day, { days: -20_000 }) < studioToday())).toBe(true);
});

test("the programs are used when all four are here, Docker otherwise, and neither is said", () => {
  const having = (...paths: string[]) => (path: string) => paths.includes(path);
  const PATH = "/usr/bin:/opt/tools";
  const four = ["initdb", "postgres", "psql", "postgrest"];
  const inTools = four.map((name) => `/opt/tools/${name}`);
  expect(storeBin({ PATH }, having(...inTools))).toBe("/opt/tools");
  // Homebrew keeps Postgres 17 out of the PATH, and it goes first.
  const homebrew = [...four.slice(0, 3).map((name) => `/opt/homebrew/opt/postgresql@17/bin/${name}`), "/opt/homebrew/bin/postgrest"];
  expect(storeBin({ PATH }, having(...inTools, ...homebrew))).toBe("/opt/homebrew/opt/postgresql@17/bin:/opt/homebrew/bin");

  expect(storeBin({ PATH }, having(...inTools.slice(0, 3), "/usr/bin/docker"))).toBe("");
  expect(storeBin({ PATH }, having(...inTools.slice(0, 3)))).toBeNull();
  expect(storeBin({}, having())).toBeNull();
});

test("CI doesn't start without a store, and says what to install", () => {
  const words = storeRefusal({ CI: "true" }, null);
  for (const what of ["Docker", "postgresql@17", "postgrest"]) expect(words).toContain(what);
  for (const bin of ["", "/opt/tools"]) expect(storeRefusal({ CI: "true" }, bin)).toBeNull();
  // On a computer the specs that need the store skip, and the public pages'
  // run goes without one on purpose.
  expect(storeRefusal({}, null)).toBeNull();
  expect(storeRefusal({ CI: "true", E2E_WITHOUT_STORE: "1" }, null)).toBeNull();
  expect(storeRefusal({ CI: "true", E2E_WITHOUT_STORE: "" }, null)).toBe(words);
});

test("the key names the service role and is signed with the store's own secret", () => {
  const [header, claims, signature] = STORE_KEY.split(".");
  expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({ role: "service_role" });
  expect(signature).toBe(createHmac("sha256", STORE_SECRET).update(`${header}.${claims}`).digest("base64url"));
  expect(new URL(STORE_URL).hostname).toBe("127.0.0.1");
});

test("no run is given a key to Supabase, and every pull request runs the whole suite", () => {
  const ci = read(".github/workflows/ci.yml");
  expect(ci).not.toMatch(/secrets\.|supabase\.co|E2E_WITHOUT_STORE/i);
  // It would run a fork's code with the repository's own rights.
  expect(ci).not.toContain("pull_request_target");
  // The shards have nothing left to wait for each other over.
  expect(ci.match(/^ *concurrency:$/gm)).toHaveLength(1);

  const config = read("playwright.config.ts");
  expect(config).toMatch(/const refusal = storeRefusal\(process\.env, bin\);\nif \(refusal\) throw new Error\(refusal\);/);
  expect(config).not.toContain(".env.test");
  // A test.only can't pass in CI.
  expect(config).toMatch(/\bforbidOnly: CI,/);
  // Only the public pages' run goes without a store on purpose.
  const without = spawnSync("git", ["grep", "-l", "E2E_WITHOUT_STORE = "], { cwd: ROOT, encoding: "utf8" }).stdout.trim();
  expect(without.split("\n").filter((file) => !file.endsWith("own-store.spec.ts"))).toEqual(["tests/e2e/public/support/env.ts"]);
});

test("no statement in the schema changes every row, which Supabase refuses and this store wouldn't", () => {
  // Supabase loads safeupdate for the site's requests: an update or a delete
  // with no "where" fails there, inside a function too.
  const plain = (sql: string) => sql.replace(/--.*$/gm, "").replace(/'(?:[^']|'')*'/g, "''");
  const bare = (sql: string) =>
    [...plain(sql).matchAll(/\b(?:update\s+[\w.]+(?:\s+(?:as\s+)?\w+)?\s+set|delete\s+from)\b[^;]*/gi)]
      .map(([statement]) => statement.replace(/\s+/g, " ").trim())
      .filter((statement) => !/\bwhere\b/i.test(statement));
  expect(bare("update things set a = 1; delete from things where id = ';'; delete from things;")).toEqual([
    "update things set a = 1",
    "delete from things",
  ]);
  expect(bare(read("supabase/schema.sql"))).toEqual([]);
});

test.describe("the store itself", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  const ask = (key: string | null, path = "/rest/v1/client_records?select=id&limit=1") =>
    fetch(`${STORE_URL}${path}`, { headers: key ? { apikey: key, authorization: `Bearer ${key}` } : {} });

  test("it answers its own key alone, and only under Supabase's path", async () => {
    expect((await ask(STORE_KEY)).status).toBe(200);
    for (const key of [null, "another-key"]) expect((await ask(key)).status, String(key)).toBe(401);
    expect((await ask(STORE_KEY, "/client_records?select=id&limit=1")).status).toBe(404);
  });

  test("one answer stops at 1,000 rows and dates come in UTC, as the live store's do", async () => {
    const db = testStore()!;
    const mark = `own-store-${Date.now()}`;
    const rows = Array.from({ length: 1001 }, (_, i) => ({ src: `/${mark}/${i}`, alt: "a row" }));
    expect((await db.from("portfolio_image_alt").insert(rows)).error).toBeNull();
    try {
      const { data, error } = await db.from("portfolio_image_alt").select("src, updated_at").like("src", `/${mark}/%`);
      expect(error).toBeNull();
      expect(data).toHaveLength(1000);
      expect(data![0].updated_at).toMatch(/\+00:00$/);
    } finally {
      await db.from("portfolio_image_alt").delete().like("src", `/${mark}/%`);
    }
  });
});
