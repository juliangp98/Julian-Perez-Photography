import { eventMonthYear, formatEventDate, studioToday } from "@/lib/field-format";
import { firstName, projectDisplayName, serviceNoun } from "@/lib/project-name";
import { planningCallFor, projectLinks } from "@/lib/project-links";
import { formKey } from "@/lib/form-key";
import { emailPlaceName } from "@/lib/place-name";
import { surpriseOn } from "@/lib/bookings-store";
import { hadPartner } from "@/lib/project-people";
import { paymentMethodLabel, type PaymentMethod } from "@/lib/labels";
import { getBundles } from "@/lib/bundle-catalog";
import { getPrices, getVisiblePortfolios } from "@/lib/content";
import { BUNDLE_RETAINER_PERCENT, bundleNamed, realPackage } from "@/lib/bundles";
import { questionnaireOutstanding } from "@/lib/next-step";
import { sampleGalleryFor, serviceUrl } from "@/lib/services-data";
import { emailMoney, moneyTokens } from "@/lib/email/money-tokens";
import { deliveryAsksReview, deliveryTokens, type Sent } from "@/lib/email/delivery-tokens";
import { pricesFor } from "@/lib/price-history";
import { dateLine, holdLine } from "@/lib/email/date-lines";
import { heldUntil } from "@/lib/email/send-effects";
import type { DateCheck } from "@/lib/date-check";
import type { ClientRecordFull } from "@/lib/clients";
import { QUESTIONNAIRE_LEAD, QUESTIONNAIRE_NUDGE, type EmailToken } from "@/lib/email/email-pipeline";
import { LINK_TOKENS } from "@/lib/email/link-markers";
import { outfitLine } from "@/lib/what-to-wear";
import { bookedOn, type BookingView } from "@/lib/bookings";
import { heldBefore } from "@/lib/project-state";

// The questionnaire's link marker, as a line that asks for it holds it.
const QUESTIONNAIRE_MARKER = `[[${LINK_TOKENS.questionnaireUrl}]]`;

// The {{token}} values a pipeline template fills from a project. The compose
// panel and the AI drafter both use these, so a link in a draft is the same
// real URL the template would have had. Every project link comes from
// projectLinks(), except the contract and the invoice, which a booking may
// hold (moneyTokens in money-tokens.ts); booking terms come from the service
// (Studio) and site settings. Link tokens hold addresses; the fill turns
// each into a named link (src/lib/email/link-markers.ts), but for a film's,
// which the email shows written out (delivery-tokens.ts). The two lines that
// ask for the questionnaire hold its marker in place of its address, so it
// links like any token.
//
// Two sets: the keyed one (the default), whose form links carry the
// project's key and open filled in with the client's details, for an email
// to the couple alone; and `keyed: false`, for an email with anyone in Cc,
// whose links carry no key and whose questionnaire lines don't promise a
// filled-in form. Neither do a surprise's whose partner may hold its link,
// which the key alone opens short (openForm in src/lib/form-key.ts). The key
// stays with the couple, since it can't be taken back once sent.
//
// `sent` is the templates that went out on this project (sentTemplates),
// which say whether its full film is still to come and whether each delivery
// email asks for a review (deliveryAsksReview). Where one doesn't, its review
// paragraph is left out (OPTIONAL_PARAGRAPH_TOKENS in email-pipeline.ts).
//
// `booking` is the booking the project is a session of (bookingOf), whose
// contract, payments and terms the email may name, whose review session the
// asks go by, and `pay` the id of the invoice or the booking's payment it was
// opened for. What each of those makes of the contract, the package and the
// payment is in money-tokens.ts. A package that is a bundle is quoted at the
// bundle's price today, whenever the project began.
//
// `date` is the check on the project's date (readDateCheck), which decides
// what the emails say of it and of its hold (date-lines.ts). `surprise` is
// whether the project is one, from a caller that knows (surpriseFrom); without it
// that's read. `onOldPrices` is called when Studio couldn't be read, so the
// prices are the code's.
export async function emailTokens(
  record: ClientRecordFull,
  origin: string,
  {
    keyed = true,
    sent,
    booking,
    pay,
    date,
    surprise,
    onOldPrices,
  }: {
    keyed?: boolean;
    sent: Sent;
    booking?: BookingView | null;
    pay?: string;
    date: DateCheck;
    surprise?: boolean;
    onOldPrices?: () => void;
  },
): Promise<Record<EmailToken, string | undefined>> {
  const [{ settings, services: catalog, unread }, portfolios, bundles] = await Promise.all([
    getPrices(),
    getVisiblePortfolios(),
    getBundles(),
  ]);
  if (unread) onOldPrices?.();
  // At the prices the project began under, so a price change never reaches a
  // client who was already quoted.
  const services = catalog.map((s) => pricesFor(s, record.createdAt));
  const service = services.find((s) => s.slug === record.serviceType);
  const today = studioToday();
  const links = projectLinks(record, origin, keyed ? { formKey: formKey(record.id) } : {});
  const money = emailMoney(record, booking, { pay, today });
  // A bundle's retainer is its own, whatever the service's is.
  const quotesBundle = !!bundleNamed(money.quotesBooking ? money.money?.packageName : record.package);
  const retainerPercent = quotesBundle ? BUNDLE_RETAINER_PERCENT : service?.retainerPercent;
  // Only a hold that's running: the one a template would start depends on the
  // template (holdUntilFor in send-effects.ts), so Compose and the drafter fill
  // the line again with that one.
  const hold = heldUntil(record, undefined, today);
  // The questionnaire has a link only for a service with a form.
  const asks = questionnaireOutstanding(record, { today, hasQuestionnaire: !!links.questionnaireUrl });
  // Whether the service's page shows prices this project doesn't have.
  const repriced = [...(service?.packages ?? []), ...(service?.addOns ?? [])].some((item) => item.priceYear);
  // Read only where it changes what the email says: whether it's a surprise
  // that has or had a partner.
  const hidden = keyed && hadPartner(record) && (surprise ?? (await surpriseOn(record.id)));
  const wording = keyed && !hidden ? "keyed" : "bare";
  return {
    firstName: firstName(record.clientName),
    clientName: record.clientName,
    projectName: projectDisplayName(record),
    serviceNoun: serviceNoun(record.serviceType)?.toLowerCase(),
    // A day is written out and text naming a year ("Fall 2027") shows as
    // typed; text naming no year ("TBD") leaves the [eventDate] marker to fill.
    eventDate: eventMonthYear(record.eventDate) ? formatEventDate(record.eventDate) : undefined,
    // A place that's only "TBD" or the like leaves the [venue] marker to fill.
    venue: emailPlaceName(record.locations?.[0]),
    portalUrl: links.portalUrl,
    questionnaireUrl: links.questionnaireUrl,
    // The plain form, not the project's: a new session starts a new project.
    inquireUrl: `${origin}/inquire`,
    discoveryCallUrl: settings.calls.discoveryCall.url,
    reviewUrl: settings.googleProfileUrl,
    // The review ask in each delivery's email, where that email asks.
    galleryReviewUrl: deliveryAsksReview("gallery", record, sent, booking) ? settings.googleProfileUrl : undefined,
    filmReviewUrl: deliveryAsksReview("film", record, sent, booking) ? settings.googleProfileUrl : undefined,
    proposalUrl: links.proposalUrl,
    highlightsUrl: links.highlightsUrl,
    galleryUrl: links.galleryUrl,
    timelineUrl: links.timelineUrl,
    // The films, and the words that name what the project hands over.
    ...deliveryTokens(record, links, sent),
    // The contract, the payment the email names, the package (the
    // project's own, as its service offers it, or the booking's), the add-ons
    // beside it and what a booking has still to come.
    ...moneyTokens(record, booking, money, {
      origin,
      services,
      bundles: bundles.offered,
      retainerPercent,
    }),
    // Booking terms: a gallery of the work (Studio's sample gallery, else the
    // service's portfolio page), the retainer, whether the date is open, and
    // what's true of its hold.
    sampleGalleryUrl: sampleGalleryFor(service, portfolios),
    // The service's own page, where its packages and prices are. Not for a
    // project that keeps earlier ones, which would then be quoted both.
    packagesUrl: service && !service.hidden && !repriced ? serviceUrl(service.slug) : undefined,
    retainerPercent: retainerPercent != null ? String(retainerPercent) : undefined,
    dateLine: dateLine({ check: date }, hold?.until),
    holdLine: holdLine({
      check: date,
      holdUntil: record.holdUntil,
      heldBefore: heldBefore(record),
      booked: bookedOn(record, booking, today),
      today,
    }),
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
      asks
        ? `${QUESTIONNAIRE_NUDGE[wording]} ${QUESTIONNAIRE_MARKER}`
        : undefined,
    // What the questionnaire reminder says before its link, and the kickoff's
    // whole line, whose paragraph goes once there's nothing to ask for.
    questionnaireLead: QUESTIONNAIRE_LEAD[wording],
    questionnaireAsk:
      asks
        ? `${QUESTIONNAIRE_LEAD[wording]} ${QUESTIONNAIRE_MARKER}`
        : undefined,
    // The call that plans the shoot: the timeline call for a wedding or its
    // film, the planning call otherwise.
    planningCallUrl: planningCallFor(record.serviceType, settings.calls).url || undefined,
    // The session prep email's whole line, left out for a service with no
    // tips. In a bundle's booking the tips go by what this session really is,
    // since its package names the whole bundle or nothing (realPackage). A
    // surprise proposal's own go only in an email to the client alone (a
    // partner left out until the day has passed isn't sent it), so Compose
    // swaps the line when the Cc changes (swapOutfitTips).
    whatToWear: outfitLine(record.serviceType, {
      packageName: realPackage(
        record,
        booking && { packageName: booking.booking.money?.packageName, sessions: booking.sessions },
      ),
      alone: keyed && (!record.partnerEmail?.trim() || hidden),
    }),
  };
}
