// What the public site keeps in the browser: a small safe way to read and write
// a store that can be blocked, full or holding something else, for the two
// forms and the chat (concierge-store.ts), and the id each form's send goes out
// under.

const STORES = {
  // The questionnaires' drafts: there until they're sent.
  local: () => window.localStorage,
  // The inquiry and the chat: gone with the tab, since the browser may be
  // shared.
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
    // Blocked or full: the page still works, and forgets when it's closed.
  }
}

export function dropKept(where: Where, ...keys: string[]): void {
  try {
    for (const key of keys) STORES[where]().removeItem(key);
  } catch {
    // Blocked: nothing was kept.
  }
}

// A short fingerprint of some text: enough to tell whether it's the same
// later, without keeping it.
export function fingerprint(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

// One send of a form: its id, the answers it was for (as text, or their
// fingerprint), and, on a questionnaire that opened with a project's details,
// the questions it said were changed.
export type KeptSend = { id: string; of: string; changed?: string[] };

// The id to send these answers under: the last send's while they're the same
// answers, so sending again after no answer is the same send to the route
// (sendId), and a new one once any answer changed. Kept before the post goes
// out, it holds through a reload. `changed` stays with the send it was made
// for, since a form opened again after the answers arrived would find none;
// one it didn't have makes another send. `hidden` keeps the answers'
// fingerprint in place of their text.
export function sendFor(
  last: KeptSend | null | undefined,
  answers: unknown,
  { changed, hidden = false }: { changed?: string[]; hidden?: boolean } = {},
): KeptSend {
  const text = JSON.stringify(answers);
  const of = hidden ? fingerprint(text) : text;
  const said = last?.changed;
  if (last?.id && last.of === of && (!said || !changed || changed.every((id) => said.includes(id)))) return last;
  return { id: newId(), of, ...(changed ? { changed } : {}) };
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
