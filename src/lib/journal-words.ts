// A journal post started from a project: what the Content page is given to show
// of it, what it sends back, and every line it may read. What each thing is and
// where it comes from is src/lib/journal-offer.ts, on the server. Nothing is
// imported here, so the browser's drafter, Studio's schema and the route share
// it.

// What Studio takes (sanity/schemas/journalPost.ts).
export const TITLE_MAX = 120;
export const EXCERPT_MAX = 280;

// The kinds of post the drafter offers.
export const POST_TYPES = [
  "Recap / behind-the-scenes",
  "Educational / tips",
  "Personal essay",
  "Seasonal / announcement",
] as const;

// What the page sends for a thing he ticked: which one, and a fingerprint of
// the words he saw. The server reads the words themselves again.
export type Tick = { key: string; print: string };

// One of the facts a post can mention, ticked at first or not.
export type PostFact = Tick & { label: string; value: string; on: boolean };

// One private thing he may include, in its exact words: never ticked for him.
// `says` is true for one that tells how the day went (his notes, their answers,
// what they wrote), which can stand in for his own few lines. `ask` is a line to
// read first. `sent` is the day a message of theirs came: the rest were written
// before the session, and tell what was hoped for.
export type PostWords = Tick & { label: string; text: string; says: boolean; ask?: string; sent?: string };
export type PostGroup = { title: string; items: PostWords[] };

export type LimitLine = { label: string; text: string };

// Why no draft can be made, and where that's put right.
export type PostStop = { line: string; fix?: { href: string; label: string } };

// One session as the page shows it, with what a post can take from it.
export type PostSession = {
  id: string;
  name: string;
  href: string;
  facts: PostFact[];
  // Said where the place's name would be, when it has none to offer.
  placeNote?: string;
  more: PostGroup[];
};

// What the page shows of the project a post starts from. `ready` when a draft
// can be made; else `stops` says why not, by the session's name when there are
// several, and none of any session's facts or words come with it, but for theirs
// about sharing while he has them to check. `booking` is how many sessions its
// booking has, and whether the post is about them all.
export type PostStart = {
  id: string;
  name: string;
  href: string;
  ready: boolean;
  stops: (PostStop & { session?: string })[];
  limits: LimitLine[];
  sessions: PostSession[];
  booking?: { count: number; all: boolean };
};

// A finished project, as the list to start from names it.
export type PostProjectChoice = { id: string; name: string };

export const TOWN_MAX = 80;
export const LINES_MAX = 2000;
// How much one draft can read of what he ticks, each thing with its question and
// its heading, and of his own lines. The smaller of the two models takes no more
// beside what it's told to do and the room its answer asks for (REQUEST_MAX).
export const MORE_MAX = 10_200;
export const REQUEST_MAX = 15_400;

export const POST_LINES = {
  gone: "That project isn't here anymore.",
  unread: "Couldn't read that project.",
  never: "Only a session you've shot can start a post.",
  no: "They asked to keep this one private.",
  notAsked: "You haven't noted whether they're OK with sharing. Add it on the project first.",
  theirNo: "On the questionnaire they asked to keep their photos private.",
  moved: "A name on this project changed since you noted this, so ask them again.",
  check: "There's a no or a limit on sharing to check with them. Tick it on the project once you have.",
  ahead: "This one hasn't happened yet.",
  aheadProposal: "The proposal hasn't happened yet.",
  shot: "Move this one to Shot first.",
  shotProposal: "Move the proposal to Shot first.",
  noDay: "Add the day it happened first.",
  noDayProposal: "Add the day the proposal happened first.",
  kids: "Say whether there are kids in the photos first. It's under Sharing online on the project.",
  kidsOut: "They asked to keep the kids out, and this session is about them.",
  waiting: (name: string) => `Read the answers waiting on ${name || "this project"} first.`,
  nameThePlace: "Name the place on the project to use it.",
  promised: "Your form told them nothing here gets shared. Check with them first.",
  how: "A few lines in your own words. The light, a moment you loved, how they were together. Leave out the kids' names and ages.",
  howEach:
    "A few lines in your own words. The light, a moment you loved, how they were together. Say which session each was at. Leave out the kids' names and ages.",
} as const;

export const POST_REFUSAL = {
  changed: "Something here changed since you opened it. Look it over, then draft again.",
  needsLines: "Write a few lines about how it went, or tick something from your notes or their words.",
  tooMuch: "That's more than one draft can read. Untick a few.",
  unread: "Couldn't read that project. Try again.",
  notNoted: "This draft couldn't be noted on the project, so add a note there yourself.",
} as const;

// Why there's no draft, naming the session when a post is about several.
export const stopLine = ({ session, line }: { session?: string; line: string }) => (session ? `${session}: ${line}` : line);

// What the check after a draft points out (src/lib/post-check.ts), and the words
// it found.
export type PostFlag = { says: string; found: string[] };
export const flagLine = (flag: Pick<PostFlag, "says">) => `Check this before you post: ${flag.says}.`;

// The drafts made from a project, for a no that comes later.
export const TAKE_DOWN = "If one of these is posted, take it down in Studio within 14 days.";
export type DraftMade = { title: string; day: string; from?: string };
export const draftLine = ({ title, day, from }: DraftMade) =>
  [`"${title}"`, day && `drafted ${day}`, from && `from ${from}`].filter(Boolean).join(", ");

// How many characters of the ticked words and his lines a draft would read.
const HEADING = 90;
const SESSION = 160;
export const readsOf = (words: readonly { label: string; text: string }[], lines: string, sessions = 1) =>
  words.reduce((sum, w) => sum + w.label.length + w.text.length + HEADING, lines.trim().length + SESSION * sessions);
