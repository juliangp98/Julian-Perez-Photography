// What the two public forms keep in the browser: a small safe way to read and
// write a store that can be blocked, full or holding something else, and the
// id each send goes out under.

const STORES = {
  // The questionnaires' drafts: there until they're sent.
  local: () => window.localStorage,
  // The inquiry: gone with the tab, since the browser may be shared.
  session: () => window.sessionStorage,
};
type Where = keyof typeof STORES;

// What was kept under a key, or null.
export function readKept<T>(where: Where, key: string): T | null {
  try {
    return JSON.parse(STORES[where]().getItem(key) || "null") as T | null;
  } catch {
    return null;
  }
}

export function keep(where: Where, key: string, value: unknown): void {
  try {
    STORES[where]().setItem(key, JSON.stringify(value));
  } catch {
    // Blocked or full: the form still works, and forgets when it's closed.
  }
}

export function dropKept(where: Where, ...keys: string[]): void {
  try {
    for (const key of keys) STORES[where]().removeItem(key);
  } catch {
    // Blocked: nothing was kept.
  }
}

// One send of a form: its id, and the answers it was for, as text.
export type KeptSend = { id: string; of: string };

// The id to send these answers under: the last send's while they're the same
// answers, so sending again after no answer is the same send to the route
// (sendId), and a new one once any answer changed. Kept before the post goes
// out, it holds through a reload.
export function sendFor(last: KeptSend | null | undefined, answers: unknown): KeptSend {
  const of = JSON.stringify(answers);
  return last?.id && last.of === of ? last : { id: newId(), of };
}

// A random UUID, also in a browser without crypto.randomUUID.
function newId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}
