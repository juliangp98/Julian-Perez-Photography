// Where a run's own client store is, the key it answers to, and whether this
// computer can run one (support/store-server.mjs starts it). The store is a
// database made for the run and thrown away after, so a run needs no account
// and no secret: the values here open nothing else.

import { createHmac } from "node:crypto";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

export const STORE_PORT = 54321;
export const STORE_URL = `http://127.0.0.1:${STORE_PORT}`;
// What the store signs and checks its keys with.
export const STORE_SECRET = "e2e-store-secret-not-for-production-0123456789abcdef";

// The full-access key, made as Supabase makes a project's: a token naming the
// service role.
const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const claims = `${part({ alg: "HS256", typ: "JWT" })}.${part({ role: "service_role" })}`;
export const STORE_KEY = `${claims}.${createHmac("sha256", STORE_SECRET).update(claims).digest("base64url")}`;

// The four programs it takes without Docker, and where Homebrew keeps them.
// It leaves Postgres 17 off the PATH.
const PROGRAMS = ["initdb", "postgres", "psql", "postgrest"];
const HOMEBREW = ["/opt/homebrew/opt/postgresql@17/bin", "/opt/homebrew/bin"];

type Env = Record<string, string | undefined>;
type Has = (path: string) => boolean;

// How this computer can run the store: "" for Docker, the folders holding the
// programs (as a PATH is written) when all four are here, or null for neither.
export function storeBin(env: Env, has: Has = existsSync): string | null {
  const path = (env.PATH ?? "").split(delimiter).filter(Boolean);
  const folders = PROGRAMS.map((program) => [...HOMEBREW, ...path].find((folder) => has(join(folder, program))));
  if (folders.every((folder) => folder !== undefined)) return [...new Set(folders)].join(delimiter);
  return path.some((folder) => has(join(folder, "docker"))) ? "" : null;
}

// Why a run may not start, or null when it may. Without the store about half
// the suite skips and the rest passes, which is fine on a computer that can't
// run one and would hide every fault in CI. The public pages' run wants none,
// and says so (public/support/env.ts).
export function storeRefusal(env: Env, bin: string | null): string | null {
  if (bin !== null || !env.CI || env.E2E_WITHOUT_STORE === "1") return null;
  return (
    "This computer can't run the suite's own store, so about half the suite would skip. " +
    "Install Docker, or Postgres 17 and PostgREST (brew install postgresql@17 postgrest)."
  );
}
