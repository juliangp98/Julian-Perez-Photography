import { eventMonthYear, formatEventDate, formatHumanDate, studioToday } from "@/lib/field-format";
import { firstName, projectDisplayName, serviceNoun } from "@/lib/project-name";
import { openInvoice, planningCallFor, projectLinks } from "@/lib/project-links";
import { formKey } from "@/lib/form-key";
import { paymentMethodLabel, type PaymentMethod } from "@/lib/labels";
import { getAnyService, getSiteSettings, getVisiblePortfolios } from "@/lib/content";
import { questionnaireOutstanding } from "@/lib/next-step";
import { sampleGalleryFor } from "@/lib/services-data";
import { heldUntil } from "@/lib/email/send-effects";
import type { ClientRecordFull } from "@/lib/clients";
import type { EmailToken } from "@/lib/email/email-pipeline";
import { LINK_TOKENS } from "@/lib/email/link-markers";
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
// projectLinks(); booking terms come from the service (Studio) and site
// settings. Link tokens hold addresses; the fill turns each into a named
// link (src/lib/email/link-markers.ts). The questionnaire line holds the
// questionnaire's marker in place of its address, so it links like any
// token.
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
export async function emailTokens(
  record: ClientRecordFull,
  origin: string,
  { keyed = true, reviewSession = true }: { keyed?: boolean; reviewSession?: boolean } = {},
): Promise<Record<EmailToken, string | undefined>> {
  const [settings, service, portfolios] = await Promise.all([
    getSiteSettings(),
    record.serviceType ? getAnyService(record.serviceType) : undefined,
    getVisiblePortfolios(),
  ]);
  const today = studioToday();
  const links = projectLinks(record, origin, keyed ? { formKey: formKey(record.id) } : {});
  const invoice = openInvoice(record, today);
  const pkg = service?.packages.find((p) => p.name === record.package);
  // Only a hold that's running: the one a template would start depends on the
  // template (holdUntilFor in send-effects.ts), so Compose and the drafter add it.
  const hold = heldUntil(record, undefined, today);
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
    bookingUrl: `${origin}/book`,
    discoveryCallUrl: settings.calls.discoveryCall.url,
    reviewUrl: settings.googleProfileUrl,
    // The review ask in the gallery email: only where the review is asked.
    galleryReviewUrl: reviewSession ? settings.googleProfileUrl : undefined,
    proposalUrl: links.proposalUrl,
    contractUrl: links.contractUrl,
    invoiceUrl: links.invoiceUrl,
    invoiceDueDate: formatHumanDate(invoice?.dueAt) || undefined,
    highlightsUrl: links.highlightsUrl,
    galleryUrl: links.galleryUrl,
    timelineUrl: links.timelineUrl,
    // The collection on the project, as the service offers it.
    packageName: pkg?.name ?? record.package,
    // With its note when it has one ("$125, per person · minimum 5 people"),
    // so a per-person or base price doesn't read as the total.
    packagePrice: pkg
      ? [pkg.price, pkg.priceNote && pkg.priceNote[0].toLowerCase() + pkg.priceNote.slice(1)]
          .filter(Boolean)
          .join(", ")
      : undefined,
    packageInclusions: pkg?.inclusions.map((i) => `- ${i}`).join("\n"),
    // Booking terms: a gallery of the work (Studio's sample gallery, else the
    // service's portfolio page), the retainer, and the date hold that's running.
    sampleGalleryUrl: sampleGalleryFor(service, portfolios),
    retainerPercent:
      service?.retainerPercent != null ? String(service.retainerPercent) : undefined,
    holdUntil: hold ? formatHumanDate(hold.until) : undefined,
    // How this client is paying, and the how-to-pay line for that method
    // while an invoice of Julian's is open (an optional line otherwise left out).
    paymentMethod: paymentMethodLabel(record.paymentMethod) || undefined,
    paymentInstructions:
      invoice && record.paymentMethod
        ? settings.paymentInstructions[record.paymentMethod as PaymentMethod]
        : undefined,
    // Every client email before the shoot asks for the questionnaire while it
    // isn't back (an optional line, left out once it is). Its link stands
    // alone after the colon and reads as the questionnaire's words, so the
    // sentence never names it too.
    questionnaireNudge:
      links.questionnaireUrl &&
      questionnaireOutstanding(record, { today, hasQuestionnaire: true })
        ? keyed
          ? `When you have a few minutes, there's one thing that helps me prepare, and it's already filled in with what I have: ${QUESTIONNAIRE_MARKER}`
          : `When you have a few minutes, there's one thing that helps me prepare: ${QUESTIONNAIRE_MARKER}`
        : undefined,
    // What the questionnaire templates say before its link.
    questionnaireLead: keyed ? "It's already filled in with what I have:" : "Here it is:",
    // The call that plans the shoot: the timeline call for a wedding or its
    // film, the planning call otherwise.
    planningCallUrl: planningCallFor(record.serviceType, settings.calls).url || undefined,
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
