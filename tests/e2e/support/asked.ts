import { STORE_KEY, STORE_URL } from "./own-store";

// What a page asks of the store, and a page whose store answers one ask with an
// error (store-server.mjs keeps the notes and does the refusing). What's counted
// is what reached the store: Next answers a read asked twice in one drawing of a
// page, word for word, from the first.

async function steer<T>(path: string): Promise<T> {
  const res = await fetch(`${STORE_URL}/__${path}`, { headers: { apikey: STORE_KEY } });
  if (!res.ok) throw new Error(`The test store answered ${res.status} to ${path}.`);
  return (await res.json()) as T;
}

// Everything asked while `visit` runs, each as "GET bookings?select=id", a write
// by its own method. Only `visit` may be talking to the store meanwhile.
export async function askedBy(visit: () => Promise<unknown>): Promise<string[]> {
  await steer("mark");
  await visit();
  return (await steer<string[]>("asked")).map((ask) => decodeURIComponent(ask.replace(/\+/g, " ")));
}

// The table or function an ask names, with its method when it's no read.
const nameOf = (ask: string) => {
  const [method, rest] = [ask.slice(0, ask.indexOf(" ")), ask.slice(ask.indexOf(" ") + 1)];
  const name = rest.split("?")[0];
  return method === "GET" || method === "HEAD" ? name : `${method} ${name}`;
};

// How many times each table was read, and each write and function called.
export function tally(asks: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const ask of asks) counts[nameOf(ask)] = (counts[nameOf(ask)] ?? 0) + 1;
  return counts;
}

// Runs `visit` with the `nth` ask of a table (or "rpc/<function>") from now
// answered with an error, and says whether there was one to refuse.
export async function refusing(name: string, nth: number, visit: () => Promise<unknown>): Promise<boolean> {
  await steer(`refuse?${new URLSearchParams({ name, nth: String(nth) })}`);
  let happened = false;
  try {
    await visit();
  } finally {
    // Cleared whatever happened, so no later ask is refused.
    happened = await steer<boolean>("refused");
  }
  return happened;
}
