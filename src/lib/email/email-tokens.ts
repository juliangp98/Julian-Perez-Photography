import { eventMonthYear, formatEventDate, formatHumanDate, studioToday } from "@/lib/field-format";
import { firstName, projectDisplayName, serviceNoun } from "@/lib/project-name";
import { planningCallFor, projectLinks } from "@/lib/project-links";
import { formKey } from "@/lib/form-key";
import { paymentMethodLabel, type PaymentMethod } from "@/lib/labels";
import { getServices, getSiteSettings, getVisiblePortfolios } from "@/lib/content";
import { questionnaireOutstanding } from "@/lib/next-step";
import { sampleGalleryFor, serviceUrl } from "@/lib/services-data";
import { emailMoney, moneyTokens } from "@/lib/email/money-tokens";
import { pricesFor } from "@/lib/price-history";
import { heldUntil } from "@/lib/email/send-effects";
import type { ClientRecordFull } from "@/lib/clients";
import { QUESTIONNAIRE_LEAD, QUESTIONNAIRE_NUDGE, type EmailToken } from "@/lib/email/email-pipeline";
import { LINK_TOKENS } from "@/lib/email/link-markers";
import { outfitLine } from "@/lib/what-to-wear";
import {
  bookingDay,
  reviewSession as reviewSessionOf,
  sameBooking,
  sessionLive,
  type BookingSession,
  type BookingView,
} from "@/lib/bookings";
import { statusRank } from "@/lib/client-status";

// The questionnaire's link marker, as the questionnaire line holds it.
const QUESTIONNAIRE_MARKER = `[[${LINK_TOKENS.questionnaireUrl}]]`;

// The {{token}} values a pipeline template fills from a project. The compose
// panel and the AI drafter both use these, so a link in a draft is the same
// real URL the template would have had. Every project link comes from
// projectLinks(), except the contract and the invoice, which a booking may
// hold (moneyTokens in money-tokens.ts); booking terms come from the service
// (Studio) and site settings. Link tokens hold addresses; the fill turns
// each into a named link (src/lib/email/link-markers.ts). The questionnaire
// line holds the questionnaire's marker in place of its address, so it links
// like any token.
//
// Two sets: the keyed one (the default), whose form links carry the
// project's key and open filled in with the client's details, for an email
// to the couple alone; and `keyed: false`, for an email with anyone in Cc,
// whose links carry no key and whose questionnaire lines don't promise a
// filled-in form. The key stays with the couple, since it can't be taken
// back once sent.
//
// `reviewSession` says whether the gallery email on this project asks for a
// review (galleryAsksReview, below): always on a one-off (the default), and
// on a booking only on its review session, since the asks go once per
// booking. Without it the gallery email's review paragraph is left out
// (OPTIONAL_PARAGRAPH_TOKENS in email-pipeline.ts).
//
// `booking` is the booking the project is a session of (bookingOf), whose
// contract, payments and terms the email may name, and `pay` the id of the
// invoice or the booking's payment it was opened for. What each of those
// makes of the contract, the package and the payment is in money-tokens.ts.
export async function emailTokens(
  record: ClientRecordFull,
  origin: string,
  {
    keyed = true,
    reviewSession = true,
    booking,
    pay,
  }: { keyed?: boolean; reviewSession?: boolean; booking?: BookingView | null; pay?: string } = {},
): Promise<Record<EmailToken, string | undefined>> {
  const [settings, catalog, portfolios] = await Promise.all([
    getSiteSettings(),
    getServices(),
    getVisiblePortfolios(),
  ]);
  // At the prices the project began under, so a price change never reaches a
  // client who was already quoted.
  const services = catalog.map((s) => pricesFor(s, record.createdAt));
  const service = services.find((s) => s.slug === record.serviceType);
  const today = studioToday();
  const links = projectLinks(record, origin, keyed ? { formKey: formKey(record.id) } : {});
  const money = emailMoney(record, booking, { pay, today });
  // Only a hold that's running: the one a template would start depends on the
  // template (holdUntilFor in send-effects.ts), so Compose and the drafter add it.
  const hold = heldUntil(record, undefined, today);
  // Whether the service's page shows prices this project doesn't have.
  const repriced = [...(service?.packages ?? []), ...(service?.addOns ?? [])].some((item) => item.priceYear);
  return {
    firstName: firstName(record.clientName),
    clientName: record.clientName,
    projectName: projectDisplayName(record),
    serviceNoun: serviceNoun(record.serviceType)?.toLowerCase(),
    // A day is written out and text naming a year ("Fall 2027") shows as
    // typed; text naming no year ("TBD") leaves the [eventDate] marker to fill.
    eventDate: eventMonthYear(record.eventDate) ? formatEventDate(record.eventDate) : undefined,
    venue: record.locations?.[0]?.label || record.locations?.[0]?.address,
    portalUrl: links.portalUrl,
    questionnaireUrl: links.questionnaireUrl,
    // The plain form, not the project's: a new session starts a new project.
    inquireUrl: `${origin}/inquire`,
    discoveryCallUrl: settings.calls.discoveryCall.url,
    reviewUrl: settings.googleProfileUrl,
    // The review ask in the gallery email: only where the review is asked.
    galleryReviewUrl: reviewSession ? settings.googleProfileUrl : undefined,
    proposalUrl: links.proposalUrl,
    highlightsUrl: links.highlightsUrl,
    galleryUrl: links.galleryUrl,
    timelineUrl: links.timelineUrl,
    // The contract, the payment the email names, the package (the
    // project's own, as its service offers it, or the booking's), the add-ons
    // beside it and what a booking has still to come.
    ...moneyTokens(record, booking, money, { origin, services, retainerPercent: service?.retainerPercent }),
    // Booking terms: a gallery of the work (Studio's sample gallery, else the
    // service's portfolio page), the retainer, and the date hold that's running.
    sampleGalleryUrl: sampleGalleryFor(service, portfolios),
    // The service's own page, where its packages and prices are. Not for a
    // project that keeps earlier ones, which would then be quoted both.
    packagesUrl: service && !service.hidden && !repriced ? serviceUrl(service.slug) : undefined,
    retainerPercent:
      service?.retainerPercent != null ? String(service.retainerPercent) : undefined,
    holdUntil: hold ? formatHumanDate(hold.until) : undefined,
    // How this client is paying, and the how-to-pay line for that method
    // while the email has a payment to name (an optional line otherwise left
    // out).
    paymentMethod: paymentMethodLabel(record.paymentMethod) || undefined,
    paymentInstructions:
      money.payment && record.paymentMethod
        ? settings.paymentInstructions[record.paymentMethod as PaymentMethod]
        : undefined,
    // Every client email before the shoot asks for the questionnaire while it
    // isn't back (an optional line, left out once it is). Its link stands
    // alone after the colon and reads as the questionnaire's words, so the
    // sentence never names it too.
    questionnaireNudge:
      links.questionnaireUrl &&
      questionnaireOutstanding(record, { today, hasQuestionnaire: true })
        ? `${QUESTIONNAIRE_NUDGE[keyed ? "keyed" : "bare"]} ${QUESTIONNAIRE_MARKER}`
        : undefined,
    // What the questionnaire templates say before its link.
    questionnaireLead: QUESTIONNAIRE_LEAD[keyed ? "keyed" : "bare"],
    // The call that plans the shoot: the timeline call for a wedding or its
    // film, the planning call otherwise.
    planningCallUrl: planningCallFor(record.serviceType, settings.calls).url || undefined,
    // The session prep email's whole line, left out for a service with no
    // tips. A surprise proposal's own go only in an email to the client alone,
    // so Compose swaps the line when the Cc changes (swapOutfitTips).
    whatToWear: outfitLine(record.serviceType, {
      packageName: record.package,
      alone: keyed && !record.partnerEmail?.trim(),
    }),
  };
}

// Whether the gallery email on a project asks for a review: always on a
// one-off (no booking), and on a booking's session only when it is the
// review session (reviewSession in src/lib/bookings.ts) as the email leaves
// it, at Delivered: the gallery email goes out from Editing, which would
// otherwise count the session as still below Delivered, so the last
// session's gallery asks and an earlier one's (the engagement's, before the
// wedding) doesn't. Decided within the same booking (sameBooking).
export function galleryAsksReview(record: BookingSession, view: BookingView | null): boolean {
  if (!view) return true;
  const delivered = statusRank("delivered");
  const members = sameBooking(record, view.sessions).map((s) =>
    s.id === record.id && sessionLive(s.status) && statusRank(s.status) < delivered
      ? { ...s, status: "delivered" }
      : s,
  );
  return reviewSessionOf(members, view.sent, bookingDay(view.booking))?.id === record.id;
}
