import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "@playwright/test";
import { STORE_KEYS, storeKeys, storeKeysRefusal } from "./support/store-keys";

// Whether a run may start without the test store's keys
// (support/store-keys.ts), and that playwright.config.ts and CI ask it. Run
// without a browser, a server or the store.

const [URL_KEY, SERVICE_KEY] = STORE_KEYS;
const BOTH = { [URL_KEY]: "https://store.example.test", [SERVICE_KEY]: "held-value" };
const read = (path: string) => readFileSync(join(__dirname, "..", "..", path), "utf8");

test("the keys are ready together, partial with one, and none when both are unset or blank", () => {
  expect(storeKeys(BOTH)).toBe("ready");
  expect(storeKeys({})).toBe("none");
  // GitHub gives an empty string for a secret it can't share.
  expect(storeKeys({ [URL_KEY]: "", [SERVICE_KEY]: " " })).toBe("none");
  for (const name of STORE_KEYS) {
    expect(storeKeys({ ...BOTH, [name]: undefined }), `without ${name}`).toBe("partial");
    expect(storeKeys({ ...BOTH, [name]: "" }), `with a blank ${name}`).toBe("partial");
  }
});

test("CI doesn't start without the keys, and says which settings to add", () => {
  const words = storeKeysRefusal({ CI: "true", [URL_KEY]: "", [SERVICE_KEY]: "" });
  for (const name of [...STORE_KEYS, "E2E_WITHOUT_STORE=1"]) expect(words).toContain(name);
  // The switch counts only as "1": ci.yml gives an empty string elsewhere.
  for (const off of ["", "0", "false"]) expect(storeKeysRefusal({ CI: "1", E2E_WITHOUT_STORE: off }), off).toBe(words);
  expect(storeKeysRefusal({ CI: "1", E2E_WITHOUT_STORE: "1" })).toBeNull();
  expect(storeKeysRefusal({ CI: "1", ...BOTH })).toBeNull();
  // On a computer the specs that need the store skip, as they always have.
  expect(storeKeysRefusal({})).toBeNull();
  expect(storeKeysRefusal(BOTH)).toBeNull();
});

test("one key without the other stops every run, and no refusal holds a key's value", () => {
  for (const name of STORE_KEYS) {
    for (const env of [{}, { CI: "1" }, { CI: "1", E2E_WITHOUT_STORE: "1" }]) {
      const words = storeKeysRefusal({ ...env, ...BOTH, [name]: "" });
      expect(words, `${name} ${JSON.stringify(env)}`).toContain(`${name} is not`);
      for (const value of Object.values(BOTH)) expect(words).not.toContain(value);
    }
  }
});

test("the suite's setup asks before anything starts, and a test.only can't pass in CI", () => {
  const config = read("playwright.config.ts");
  expect(config).toMatch(/const refusal = storeKeysRefusal\(process\.env\);\nif \(refusal\) throw new Error\(refusal\);/);
  // After .env.test is read, or a computer's own keys would count as missing.
  expect(config.indexOf("storeKeysRefusal(process.env)")).toBeGreaterThan(config.indexOf("process.loadEnvFile"));
  expect(config).toMatch(/\bforbidOnly: CI,/);
  expect(read("tests/e2e/support/fixtures.ts")).toMatch(/hasTestStore = storeKeys\(process\.env\) === "ready"/);
});

test("CI hands the job both secrets by the names read here, and only a fork or Dependabot goes without, whoever updates its branch", () => {
  const ci = read(".github/workflows/ci.yml");
  // The keys go blank under the very condition that sets the switch.
  const without =
    "github.event.pull_request.head.repo.fork || github.event.pull_request.user.login == 'dependabot[bot]' || github.actor == 'dependabot[bot]'";
  const linesFor = (name: string) => ci.match(new RegExp(`^\\s*${name}:.*$`, "gm"))?.map((line) => line.trim());
  for (const name of STORE_KEYS) {
    expect(linesFor(name)).toEqual([`${name}: \${{ !(${without}) && secrets.${name} || '' }}`]);
    expect(ci.split(`secrets.${name}`), `${name} is handed out once`).toHaveLength(2);
  }
  expect(linesFor("E2E_WITHOUT_STORE")).toEqual([`E2E_WITHOUT_STORE: \${{ (${without}) && '1' || '' }}`]);

  // Read as GitHub does, where a missing value is null rather than an error.
  const goesWithout = new Function("github", `return !!(${without.replaceAll(".", "?.")});`) as (github: object) => boolean;
  const pull = (author: string, actor: string, fork = false) => ({
    actor,
    event: { pull_request: { user: { login: author }, head: { repo: { fork } } } },
  });
  const BOT = "dependabot[bot]";
  expect(goesWithout(pull("someone", "someone", true)), "a fork's").toBe(true);
  expect(goesWithout(pull(BOT, BOT)), "Dependabot's").toBe(true);
  expect(goesWithout(pull(BOT, "owner")), "Dependabot's, updated by the owner").toBe(true);
  expect(goesWithout(pull("owner", "owner")), "an ordinary one").toBe(false);
  expect(goesWithout({ actor: "owner", event: {} }), "a push to main").toBe(false);

  // It would run a fork's code with the repository's own secrets.
  expect(ci).not.toContain("pull_request_target");
  expect(ci).toContain("::warning title=");
});
