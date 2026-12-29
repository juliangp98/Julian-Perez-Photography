// The suite's own client store: a database made for the run, on this computer,
// with supabase/schema.sql on it, and thrown away after. No run reaches
// Supabase, the live store or anyone's allowance there.
//
// It is what a Supabase project is to the site: Postgres, and PostgREST in
// front of it, which answers the web requests supabase-js makes. Supabase
// serves PostgREST under /rest/v1 behind its key, so this does too. The
// versions are the ones the live project runs, or for PostgREST the nearest
// public release (Supabase runs builds of its own).
//
// playwright.config.ts starts this before the app and stops it at the end. It
// answers /__health only once the tables are there. The programs come from
// STORE_BIN, a list of folders holding them, or from Docker when that's blank
// (support/own-store.ts looks for both). A spec can have it note what's asked of
// it, and refuse one ask as a store in trouble would (support/asked.ts).

import { spawn, spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

const POSTGRES_IMAGE = "postgres:17.12";
const POSTGREST_IMAGE = "postgrest/postgrest:v16.8";

const { STORE_PORT, STORE_KEY, STORE_SECRET, STORE_BIN } = process.env;
if (!STORE_PORT || !STORE_KEY || !STORE_SECRET) throw new Error("STORE_PORT, STORE_KEY and STORE_SECRET are needed.");
const PORT = Number(STORE_PORT);
// On this computer only, beside the address the site is given.
const DATABASE_PORT = PORT + 1;
const API_PORT = PORT + 2;
const HOST = "127.0.0.1";
const DOCKER = !STORE_BIN;
const CONTAINERS = { database: "e2e-store-database", api: "e2e-store-api" };
const schema = fileURLToPath(new URL("../../../supabase/schema.sql", import.meta.url));

// The roles a Supabase project starts with and what they may do, which the
// schema's grants and row-level security are written against. A request signs
// in as authenticator and becomes the role its key names.
const ROLES = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create role authenticator login noinherit;
alter role authenticator set statement_timeout = '8s';
alter role authenticator set lock_timeout = '8s';
grant anon, authenticated, service_role to authenticator;
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
`;

// Nothing here outlives the run, so nothing waits for the disk. Dates come
// back in UTC, as the live store's do, whatever this computer's clock says.
const DATABASE_SETTINGS = ["fsync=off", "synchronous_commit=off", "full_page_writes=off", "timezone=UTC", "max_connections=60"];
const INITDB = ["--encoding=UTF8", "--locale=en_US.UTF-8", "--locale-provider=icu", "--icu-locale=en-US"];

const apiSettings = (databasePort, serverPort) => ({
  PGRST_DB_URI: `postgres://authenticator@${HOST}:${databasePort}/postgres`,
  PGRST_DB_SCHEMAS: "public",
  PGRST_DB_ANON_ROLE: "anon",
  PGRST_JWT_SECRET: STORE_SECRET,
  // A container's port is opened on this computer alone where it starts.
  PGRST_SERVER_HOST: DOCKER ? "*4" : HOST,
  PGRST_SERVER_PORT: String(serverPort),
  // Supabase's own limit on one answer, which the site's long lists page past.
  PGRST_DB_MAX_ROWS: "1000",
});

const folder = mkdtempSync(join(tmpdir(), "e2e-store-"));
const logPath = join(folder, "store.log");
const log = openSync(logPath, "a");
const programs = { ...process.env, PATH: [STORE_BIN, process.env.PATH].filter(Boolean).join(delimiter), LC_ALL: "en_US.UTF-8" };
const children = [];
let stopping = false;

function stop(code) {
  if (stopping) return;
  stopping = true;
  if (code) process.stderr.write(`The test store stopped.\n${readFileSync(logPath, "utf8").slice(-4000)}\n`);
  // SIGINT has Postgres close its connections and leave at once.
  for (const child of children) child.kill("SIGINT");
  if (DOCKER) spawnSync("docker", ["rm", "--force", ...Object.values(CONTAINERS)], { stdio: "ignore" });
  const left = children.filter((child) => child.exitCode === null && child.signalCode === null);
  const leave = () => {
    closeSync(log);
    rmSync(folder, { recursive: true, force: true });
    process.exit(code);
  };
  Promise.race([
    Promise.all(left.map((child) => new Promise((done) => child.once("exit", done)))),
    new Promise((done) => setTimeout(done, 4_000)),
  ]).then(leave);
}
process.on("SIGTERM", () => stop(0));
process.on("SIGINT", () => stop(0));

function start(command, args, env = {}) {
  const child = spawn(command, args, { env: { ...programs, ...env }, stdio: ["ignore", log, log] });
  child.once("error", (err) => {
    process.stderr.write(`${command} didn't start: ${err.message}\n`);
    stop(1);
  });
  child.once("exit", () => stop(1));
  children.push(child);
}

function run(command, args, input) {
  const { status, stderr, error } = spawnSync(command, args, { env: programs, input, encoding: "utf8" });
  return { ok: status === 0, words: error?.message ?? stderr.trim() };
}

async function until(what, ready, seconds) {
  const end = Date.now() + seconds * 1000;
  while (!stopping) {
    if (await ready()) return;
    if (Date.now() > end) throw new Error(`${what} wasn't ready after ${seconds} seconds.`);
    await new Promise((done) => setTimeout(done, 150));
  }
}

// Over the network, never the socket: the Postgres image first runs a server
// on its socket alone to set itself up, then starts again.
function sql(text) {
  const args = ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-h", HOST, "-U", "postgres", "-d", "postgres"];
  return DOCKER
    ? run("docker", ["exec", "-i", CONTAINERS.database, "psql", ...args], text)
    : run("psql", [...args, "-p", String(DATABASE_PORT)], text);
}

function startDatabase() {
  const settings = DATABASE_SETTINGS.flatMap((setting) => ["-c", setting]);
  if (!DOCKER) {
    const data = join(folder, "data");
    const made = run("initdb", ["-D", data, "-U", "postgres", "-A", "trust", ...INITDB]);
    if (!made.ok) throw new Error(`The database wasn't made: ${made.words}`);
    return start("postgres", ["-D", data, "-p", String(DATABASE_PORT), "-h", HOST, "-c", "unix_socket_directories=", ...settings]);
  }
  // Left by a run that was cut off.
  run("docker", ["rm", "--force", ...Object.values(CONTAINERS)]);
  // PostgREST joins this container's network, so its port is opened here.
  start("docker", [
    ...["run", "--rm", "--name", CONTAINERS.database, "-p", `${HOST}:${API_PORT}:3000`],
    ...["-e", "POSTGRES_HOST_AUTH_METHOD=trust", "-e", `POSTGRES_INITDB_ARGS=${INITDB.join(" ")}`],
    ...["--tmpfs", "/var/lib/postgresql/data", POSTGRES_IMAGE, ...settings],
  ]);
}

function startApi() {
  if (!DOCKER) return start("postgrest", [], apiSettings(DATABASE_PORT, API_PORT));
  const settings = apiSettings(5432, 3000);
  start(
    "docker",
    [
      ...["run", "--rm", "--name", CONTAINERS.api, "--network", `container:${CONTAINERS.database}`],
      ...Object.keys(settings).flatMap((name) => ["-e", name]),
      POSTGREST_IMAGE,
    ],
    settings,
  );
}

const agent = new http.Agent({ keepAlive: true });
const PREFIX = "/rest/v1";

function say(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

// What was asked since the mark, as "GET bookings?select=id", in the order it
// came; null while no spec is noting. And the ask to refuse: the `nth` of a table
// or function from when it was set, or none.
let asked = null;
let refusal = null;

// A spec's own requests of this server: /__mark starts the notes afresh,
// /__asked gives them and stops
// (/__sofar gives them and goes on), /__refuse?name=&nth=&has= sets the refusal, and
// /__refused says whether it happened and clears it.
function steer(url, res) {
  if (url.pathname === "/__mark") asked = [];
  else if (url.pathname === "/__sofar") return say(res, 200, asked ?? []);
  else if (url.pathname === "/__refuse") {
    refusal = { name: url.searchParams.get("name"), has: url.searchParams.get("has") ?? "", left: Number(url.searchParams.get("nth")) };
  }
  else if (url.pathname === "/__asked") {
    const notes = asked ?? [];
    asked = null;
    return say(res, 200, notes);
  } else if (url.pathname === "/__refused") {
    const happened = refusal?.left === 0;
    refusal = null;
    return say(res, 200, happened);
  } else return say(res, 404, { message: "Only the store's tables are here." });
  return say(res, 200, true);
}

// Whether the refusal set is of an ask like this one.
function refused(method, ask) {
  const at = ask.split("?")[0];
  if (refusal.name !== at && refusal.name !== `${method} ${at}`) return false;
  return decodeURIComponent(ask.replace(/\+/g, " ")).includes(refusal.has);
}

const server = http.createServer((req, res) => {
  if (req.url === "/__health") return say(res, 200, { ok: true });
  const steers = req.url?.startsWith("/__");
  if (!steers && !req.url?.startsWith(`${PREFIX}/`)) return say(res, 404, { message: "Only the store's tables are here." });
  if (req.headers.apikey !== STORE_KEY) return say(res, 401, { message: "Invalid API key" });
  if (steers) return steer(new URL(req.url, `http://${HOST}`), res);
  const ask = req.url.slice(PREFIX.length + 1);
  asked?.push(`${req.method} ${ask}`);
  // Not a status supabase-js asks again after by itself.
  if (refusal?.left && refused(req.method, ask) && --refusal.left === 0) {
    return say(res, 500, { code: "XX000", message: "Refused by the suite." });
  }
  const onward = http.request(
    { agent, host: HOST, port: API_PORT, method: req.method, path: req.url.slice(PREFIX.length), headers: req.headers },
    (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    },
  );
  onward.on("error", (err) => (res.headersSent ? res.destroy() : say(res, 502, { message: err.message })));
  res.on("close", () => onward.destroy());
  req.pipe(onward);
});

const answers = () =>
  fetch(`http://${HOST}:${API_PORT}/client_records?limit=1`, { headers: { authorization: `Bearer ${STORE_KEY}` } }).then(
    (res) => res.ok,
    () => false,
  );

try {
  startDatabase();
  // Docker may have the two images to fetch first.
  await until("The database", () => sql("select 1").ok, 100);
  for (const text of [ROLES, readFileSync(schema, "utf8")]) {
    const done = sql(text);
    if (!done.ok) throw new Error(`The schema didn't run: ${done.words}`);
  }
  startApi();
  await until("The store's web server", answers, 60);
  if (!stopping) server.listen(PORT, HOST);
  server.on("error", (err) => {
    process.stderr.write(`${err.message}\n`);
    stop(1);
  });
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : err}\n`);
  stop(1);
}
