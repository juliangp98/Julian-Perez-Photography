// An email's HTML as the words it shows, a line to each of its lines, with
// each link's address after its words, so two versions of an email compare by
// what they say and never by how they look. It imports nothing, since
// scripts/emails.mjs reads it with Node alone.

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " " };
const decoded = (text: string) =>
  text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, code, name) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : code ? String.fromCodePoint(Number(code)) : (ENTITIES[name] ?? all),
  );

// What starts a line of its own; any other tag stands inside one.
const BLOCK = /<\/?(?:p|div|li|ul|ol|table|tbody|tr|td|blockquote|hr|h\d)\b[^>]*>|<br\s*\/?>/gi;
// What pads the line an inbox shows beside the subject.
const PADDING = /[\u00a0\u200b-\u200f\u202f\ufeff]+/g;

// The studio's own address is left out, and a sign-in link's token, which
// changes with the library that writes it.
export const steady = (text: string) =>
  text.replace(/[\w.]+@julianperezphotography\.com/g, "(the studio's email)").replace(/([?&]token=)[^\s&"<>]+/g, "$1…");

export function mailWords(html: string, { addresses = true }: { addresses?: boolean } = {}): string[] {
  const shown = html
    .slice(Math.max(0, html.search(/<body\b/i)))
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<a\b[^>]*?\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, addresses ? "$2 &lt;$1&gt;" : "$2")
    .replace(BLOCK, "\n")
    .replace(/<[^>]*>/g, "");
  return steady(decoded(shown).replace(PADDING, " "))
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

// One email's words, as tests/e2e/support/email-words.json keeps them.
export type KeptWords = { name: string; to: string; subject: string; html: string[] | null; text: string[] };

export const keptWords = (email: { name: string; to: string; subject: string; html: string | null; text: string }): KeptWords => ({
  name: email.name,
  to: email.to,
  subject: email.subject,
  html: email.html === null ? null : mailWords(email.html),
  // Letter for letter.
  text: steady(email.text).split("\n"),
});
