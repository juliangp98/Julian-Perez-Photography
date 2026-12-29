// Which emails of a forward to log+ a project has a row for already, and
// which of Julian's own from Gmail a forward may show to the couple
// (fileFromGmail in src/lib/email/relay.ts). Pure, so the specs share it.

import { addressesIn } from "../message-visibility";
import type { ClientMessage } from "../messages";
import { isCouple } from "../project-people";
import { addressOf, type ForwardedMessage } from "./inbound";
import { SITE_SENDS, type ThreadPeople } from "./thread-mail";

export type ForwardedRow = Pick<ClientMessage, "kind" | "sentAt"> &
  Partial<Pick<ClientMessage, "fromAddr" | "toAddr" | "ccAddr" | "subject" | "bodyText">>;

type Couple = Pick<ThreadPeople, "client" | "partner">;

// A text with its spaces evened out, as two are compared.
const even = (text: string | undefined) => (text ?? "").replace(/\s+/g, " ").trim();

// How much of a text's start tells whether two are the same email.
const START = 200;

// The client's and the partner's addresses a forwarded email's To or Cc names.
const coupleIn = (block: ForwardedMessage, people: Couple) =>
  [...addressesIn(block.to), ...addressesIn(block.cc)].filter((a) => isCouple(a, people));

// Whether everyone of the couple a forwarded email names had this email too. A
// gmail row holds everyone its email reached, so one that never reached them is
// another email, to a planner say, whatever else the two share.
function reachedThem(row: ForwardedRow, block: ForwardedMessage, people: Couple): boolean {
  const reached = [...addressesIn(row.toAddr), ...addressesIn(row.ccAddr)];
  return coupleIn(block, people).every((a) => reached.includes(a));
}

// How sure a row is to be a forwarded email of the same sender, subject and
// minute, the surest first: their words are the same from first to last; they
// start the same, or a site send's start is among the block's words, since its
// email holds the studio's name above them; and nothing says otherwise, one of
// the two having no words, or the row being a site send, whose email may word a
// link or a list another way than its row.
const LIKENESS: ((row: ForwardedRow, block: ForwardedMessage) => boolean)[] = [
  (row, block) => !!even(block.body) && even(row.bodyText) === even(block.body),
  (row, block) => {
    const [kept, said] = [even(row.bodyText).slice(0, START), even(block.body)];
    if (!kept || !said) return false;
    return SITE_SENDS.includes(row.kind) ? said.includes(kept) : said.slice(0, START) === kept;
  },
  (row, block) => SITE_SENDS.includes(row.kind) || !even(row.bodyText) || !even(block.body),
];

// Which forwarded blocks a project has a row for already, each block's place
// with its row's: the same sender, subject and time, and words that are alike
// (LIKENESS). A block's time is a whole minute, the one it was sent in, and a
// row's is when it reached the site, so a row in the next minute counts too,
// after the ones in the same. Each row stands for one block, and the surest
// pairs are made first, so an email with no words never takes the row of
// another whose words are all there. A block with no date is never there.
export function forwardedAlready(
  blocks: readonly ForwardedMessage[],
  rows: readonly ForwardedRow[],
  people: Couple,
): Map<number, number> {
  const minute = (at: string) => Math.floor(Date.parse(at) / 60_000);
  const titled = (subject?: string) => even(subject).slice(0, 300).toLowerCase();
  const there = new Map<number, number>();
  const used = new Set<number>();
  for (const alike of LIKENESS) {
    for (const later of [0, 1]) {
      blocks.forEach((block, i) => {
        if (there.has(i) || !block.date) return;
        const sent = minute(block.date);
        const at = rows.findIndex(
          (row, r) =>
            !used.has(r) &&
            minute(row.sentAt) - sent === later &&
            addressOf(row.fromAddr ?? "") === addressOf(block.from) &&
            titled(row.subject) === titled(block.subject) &&
            (row.kind !== "gmail" || reachedThem(row, block, people)) &&
            alike(row, block),
        );
        if (at < 0) return;
        used.add(at);
        there.set(i, at);
      });
    }
  }
  return there;
}

// Whether a gmail row, which only Julian sees, may become the forwarded email
// the couple sees: the block names one of them, everyone of theirs it names had
// the row's email, and the row's words are the block's from first to last. The
// row then shows them nothing they weren't sent. Anything less sure leaves it
// his alone.
export function forwardShows(row: ForwardedRow, block: ForwardedMessage, people: Couple): boolean {
  return (
    row.kind === "gmail" &&
    coupleIn(block, people).length > 0 &&
    reachedThem(row, block, people) &&
    LIKENESS[0](row, block)
  );
}
