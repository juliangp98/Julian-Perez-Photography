// A Studio read that failed, as the rest of the site knows it, and the words
// for it. The rule for what happens then is src/lib/studio-read.ts.

// The kinds of document the site reads, as Studio names them.
export type StudioKind =
  | "siteSettings"
  | "aboutPage"
  | "categoryUmbrella"
  | "serviceCategory"
  | "portfolioCategory"
  | "journalPost";

const NAME = "StudioUnread";

// A read that failed. It's been reported already, so onRequestError
// (src/instrumentation.ts) leaves it out: a stored page asks again every few
// seconds, and each try would be another report. The digest is what Next keeps
// of an error it has passed on.
export class StudioUnread extends Error {
  name = NAME;
  digest = NAME;
  constructor(kind: StudioKind, cause?: unknown) {
    super(`Studio's ${kind} couldn't be read`, { cause });
  }
}

export const isStudioUnread = (err: unknown): boolean =>
  (err as { name?: unknown } | null)?.name === NAME || (err as { digest?: unknown } | null)?.digest === NAME;

// What the hub says when it won't copy a stand-in figure into a record or offer
// one to copy, and what Compose says beside one.
export const STUDIO_UNREAD = {
  nothingSaved: "Studio didn't answer, so nothing was saved. Try again in a minute.",
  oldPrices: "Studio didn't answer, so prices here may be out of date.",
  noAddOns: "Studio didn't answer, so its add-ons aren't listed. Type one in, or try again in a minute.",
  noContract: "Studio didn't answer, so there are no contract details to copy. Try again in a minute.",
} as const;
