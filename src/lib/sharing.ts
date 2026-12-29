// "Sharing online" on a project's Details: whether its people are OK with a
// journal post about it, as Julian noted it after asking them. His answer, whose
// first name may be used, what he knows about the kids, and a note. A signed
// Model Release isn't this answer, and neither is anything they wrote on a
// form: their words show beside his (src/lib/sharing-words.ts) and never fill
// it in.
//
// Only he sees it. It's read with one project's full read alone
// (detailSelect in src/lib/clients.ts), and never goes to the portal, a second
// photographer or an AI prompt. This file loads nothing but words, so the form
// can use it.

import type { DraftMade } from "./journal-words";

export const SHARING_ANSWERS = [
  { value: "yes", label: "Yes" },
  { value: "limits", label: "Yes with limits" },
  { value: "no", label: "No" },
] as const;
export type SharingAnswer = (typeof SHARING_ANSWERS)[number]["value"];

export const SHARING_KIDS = [
  { value: "none", label: "No kids" },
  { value: "show", label: "Yes, and OK to show" },
  { value: "hide", label: "Yes, but keep them out" },
] as const;
export type SharingKids = (typeof SHARING_KIDS)[number]["value"];

export const SHARING_NOTE_MAX = 2000;

// What the form edits. "" is an answer he hasn't given: not asked yet, or not
// said about the kids. A name is OK only when he ticked it.
export type SharingFields = {
  answer: SharingAnswer | "";
  client: boolean;
  partner: boolean;
  kids: SharingKids | "";
  note: string;
};

export const NOT_ASKED: SharingFields = { answer: "", client: false, partner: false, kids: "", note: "" };

export const SHARING_KEYS = ["answer", "client", "partner", "kids", "note"] as const;

// What's picked here (`mine`, over `base`) joined with what's saved now. A field
// the save left alone keeps the pick; one it changed takes the saved value. A no
// picked here stays whatever was saved, and a note changed in both places keeps
// both.
export function joinSharing(mine: SharingFields, base: SharingFields, saved: SharingFields): SharingFields {
  const kept = SHARING_KEYS.filter((k) => mine[k] !== base[k] && (saved[k] === base[k] || mine[k] === "no"));
  const note =
    mine.note === base.note || saved.note === base.note || saved.note.includes(mine.note.trim())
      ? {}
      : { note: (mine.note.includes(saved.note) ? mine.note : `${saved.note}\n${mine.note}`).slice(0, SHARING_NOTE_MAX) };
  return { ...saved, ...Object.fromEntries(kept.map((k) => [k, mine[k]])), ...note };
}

// As stored on the project (`online_sharing`). `at` is when it was last saved,
// which the next save names. `saw` is a fingerprint of the words he has said he
// checked with them, by the project they came from: his answer counts only while
// each no or limit they've written still reads as it did then. `names` are the
// two first names on the project then: a yes was those people's.
export type OnlineSharing = SharingFields & {
  at: string;
  saw: Record<string, string>;
  names?: { client: string; partner: string };
};

// One of their answers, or his own note on another session, under its question.
export type SharingLine = { label: string; text: string };

// What the form shows of it.
export type SharingView = {
  saved: SharingFields;
  // Someone it was noted for has another name on the project now, or none, so
  // their yes is left out of `saved`.
  moved: boolean;
  // When the answer shown was saved, "" for none, and a fingerprint of
  // everything of theirs shown beside it. A save posts both back, so one typed
  // against an older page is refused.
  at: string;
  seen: string;
  // What they wrote about sharing on this project's form, and whether it was a
  // no.
  said: SharingLine[];
  saidNo: boolean;
  // Another session of the booking, or another project of theirs on the same
  // day, that has a no or a limit.
  others: { id: string; name: string; lines: SharingLine[] }[];
  // Where answers waiting for review say something about sharing: "" for this
  // project, and each of the others by name.
  held: string[];
  // Whether any of those is a no or a limit.
  heldNo: boolean;
  // Whether a no or a limit of theirs is there to check with them, and whether
  // he has.
  check: "none" | "waiting" | "checked";
  // The journal posts drafted from this project, and from the others a no here
  // bears on, for what to take down (TAKE_DOWN in src/lib/journal-words.ts).
  drafts: DraftMade[];
};

export const SHARING_REFUSAL = {
  changed: "The answer about sharing changed since this page loaded. Nothing was saved. Look it over, then save again.",
  late: "The answer about sharing changed while this was saving, so it wasn't saved. Everything else was.",
  failed: "Couldn't save the answer about sharing. Everything else was saved. Try again.",
  sqlMissing: "Run the online sharing SQL first.",
};
