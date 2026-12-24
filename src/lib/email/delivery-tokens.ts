// What the emails say about what a project hands over (src/lib/deliveries.ts):
// the film links and the full film still to come, the words that name photos
// or a film, and which delivery email asks for a review. Beside the money's
// tokens (money-tokens.ts), and like them pure, so the specs fill the same
// values the project page and the drafter do. emailTokens (email-tokens.ts)
// adds them to a project's others.

import {
  bookingAsks,
  bookingDay,
  reviewSession,
  sameBooking,
  sessionLive,
  type BookingSession,
  type BookingView,
} from "../bookings";
import { statusRank } from "../client-status";
import {
  deliverablesWord,
  deliveriesOn,
  emailedDeliveries,
  FILM_SERVICE,
  missing,
  owes,
  type DeliveryKind,
} from "../deliveries";
import { documentTypeLabel } from "../labels";
import type { ProjectLinks } from "../project-links";
import { projectDisplayName } from "../project-name";
import { FILM_NEXT, type EmailToken } from "./email-pipeline";
import { typedText } from "./money-tokens";

// The templates sent on a project, each with the day it last went out
// (sentTemplates in src/lib/next-step.ts).
export type Sent = ReadonlyMap<string, string>;

type FilmLinks = Pick<ProjectLinks, "highlightFilmUrl" | "films">;

// A full film by the name Julian gave its link, as an email shows it (its
// square brackets turned round, since any left would hold the send), or
// "Full film" with none.
export const filmName = (film: { label?: string }): string => typedText(film.label ?? "") || documentTypeLabel("film");

// The full films as the email lists them: one is its address, and several are
// "Name: address", a line each.
const filmLines = (films: FilmLinks["films"]): string | undefined =>
  films.length > 1 ? films.map((film) => `${filmName(film)}: ${film.url}`).join("\n") : films[0]?.url;

// The words a template puts before the project's noun ("making your wedding
// film") and before its name: "making" there too while the name says it's a
// film, as the automatic one does, and "filming" for one Julian typed that
// doesn't ("filming Our Wedding Weekend").
function makingWords(record: BookingSession): { making: string; makingProject: string } {
  if (record.serviceType !== FILM_SERVICE) return { making: "photographing", makingProject: "photographing" };
  return { making: "making", makingProject: /\bfilms?\b/i.test(projectDisplayName(record)) ? "making" : "filming" };
}

export function deliveryTokens(record: BookingSession, links: FilmLinks, sent: Sent) {
  return {
    highlightFilmUrl: links.highlightFilmUrl,
    filmUrl: filmLines(links.films),
    // Only while a full film the project owes is still to come.
    filmNext: missing(record, emailedDeliveries(sent)).includes("film") ? FILM_NEXT : undefined,
    deliverables: deliverablesWord(owes(record)),
    ...makingWords(record),
  } satisfies Partial<Record<EmailToken, string | undefined>>;
}

// Whether a delivery's email asks for a review: only when it's the project's
// one delivery (the project owes that kind alone, and the other is neither on
// it nor emailed) and the review request hasn't gone. With two, neither email
// asks and the review request does, after the last. On a booking it must also
// be the review session's (reviewSession in src/lib/bookings.ts) as the email
// leaves it, at Delivered: the email goes out from Editing, which would
// otherwise count the session as still below Delivered, so the last session's
// email asks and an earlier one's (the engagement's, before the wedding)
// doesn't. Decided within the same booking (sameBooking), where the review
// request counts from any of its sessions (bookingAsks). `sent` is what went
// on this project alone.
export function deliveryAsksReview(
  kind: DeliveryKind,
  record: BookingSession,
  sent: Sent,
  view?: BookingView | null,
): boolean {
  if (owes(record).some((owed) => owed !== kind)) return false;
  if ([...deliveriesOn(record), ...emailedDeliveries(sent)].some((out) => out !== kind)) return false;
  if ((view ? bookingAsks(record, view) : sent).has("review-request")) return false;
  if (!view) return true;
  const delivered = statusRank("delivered");
  const members = sameBooking(record, view.sessions).map((s) =>
    s.id === record.id && sessionLive(s.status) && statusRank(s.status) < delivered
      ? { ...s, status: "delivered" }
      : s,
  );
  return reviewSession(members, view.sent, bookingDay(view.booking))?.id === record.id;
}
