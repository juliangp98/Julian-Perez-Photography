// The places a page offers next, beside its closing block or on a page that
// isn't there (components/marketing/PlaceRows.tsx). Each is worded once here,
// and a page takes the list that fits it. Read on the server only, since it brings every
// questionnaire with it. Pure, and it imports by relative path only, so a spec
// reads it without the site.

import type { ClosingPlace } from "../components/marketing/PlaceRows";
import { getQuestionnaire } from "./questionnaires";
import { galleryWords } from "./services-data";
import { startingPrice } from "./session-cards";
import type { PortfolioCategory, ServiceCategory } from "./types";

const PORTFOLIO: ClosingPlace = {
  title: "Portfolio",
  line: "Real clients and real sessions",
  href: "/portfolio",
};

const COMMON_QUESTIONS: ClosingPlace = {
  title: "Common questions",
  line: "Booking, delivery, travel and prints",
  href: "/faq",
};

const SERVICES: ClosingPlace = {
  title: "Services and pricing",
  line: "Packages and prices for every kind of session",
  href: "/services",
};

const PLAN: ClosingPlace = {
  title: "Plan your session",
  line: "Booked or seriously considering? Fill in your questionnaire",
  href: "/questionnaire",
};

const JOURNAL: ClosingPlace = {
  title: "All journal posts",
  line: "Notes and stories from recent sessions",
  href: "/journal",
};

// For a page about every kind of session.
export const GENERAL_PLACES: ClosingPlace[] = [SERVICES, PLAN, COMMON_QUESTIONS];

export const ABOUT_PLACES: ClosingPlace[] = [PORTFOLIO, SERVICES, PLAN];

export const FAQ_PLACES: ClosingPlace[] = [SERVICES, PORTFOLIO, PLAN];

// A post says nothing of which kind of session it's about.
export const POST_PLACES: ClosingPlace[] = [PORTFOLIO, SERVICES, JOURNAL];

const LOST: ClosingPlace[] = [
  PORTFOLIO,
  SERVICES,
  COMMON_QUESTIONS,
  // The menu's word for it too.
  { title: "Client portal", line: "Your photos and your project", href: "/client" },
];

// For an address with no page, or a post that isn't there, which has the journal
// first. `journal` is whether it has a post at all.
export const lostPlaces = (journal: boolean, wanted: "page" | "post"): ClosingPlace[] => {
  if (!journal) return LOST;
  return wanted === "post" ? [JOURNAL, ...LOST] : [...LOST, JOURNAL];
};

// A service's own questionnaire, or undefined for a service that has none.
const questionnairePlace = (slug: string): ClosingPlace | undefined => {
  const questionnaire = getQuestionnaire(slug);
  return (
    questionnaire && {
      title: questionnaire.title,
      line: `Booked or seriously considering? About ${questionnaire.estimatedMinutes} minutes, saves as you go`,
      href: `/questionnaire/${questionnaire.slug}`,
    }
  );
};

// For the page that lists the services.
export const SERVICES_PLACES: ClosingPlace[] = [PORTFOLIO, PLAN, COMMON_QUESTIONS];

// For a service: its questionnaire, or every service where it has none, then
// its gallery (one with work to show, or none) and the common questions.
export const servicePlaces = (
  { slug }: Pick<ServiceCategory, "slug">,
  gallery: Pick<PortfolioCategory, "slug" | "description"> | undefined,
): ClosingPlace[] => [
  questionnairePlace(slug) ?? SERVICES,
  gallery
    ? { title: galleryWords(slug), line: gallery.description, href: `/portfolio/${gallery.slug}` }
    : PORTFOLIO,
  COMMON_QUESTIONS,
];

// For a gallery: its prices, its questionnaire, and the next gallery with work
// to show (nextGallery). A kind of session with no questionnaire has the common
// questions there, and with no other gallery to see it's the whole portfolio.
// `service` is the gallery's own, undefined when it's hidden from the site,
// which leaves out its prices and its questionnaire alike.
export function galleryPlaces(
  service: Pick<ServiceCategory, "slug" | "tagline" | "packages"> | undefined,
  next: Pick<PortfolioCategory, "slug" | "title" | "description"> | undefined,
): ClosingPlace[] {
  const places: ClosingPlace[] = [];
  if (service) {
    const from = startingPrice(service);
    places.push({
      title: "Packages and pricing",
      line: from ? `From ${from}` : service.tagline,
      href: `/services/${service.slug}`,
    });
  }
  places.push(
    (service && questionnairePlace(service.slug)) ?? COMMON_QUESTIONS,
    next ? { title: `Next gallery: ${next.title}`, line: next.description, href: `/portfolio/${next.slug}` } : PORTFOLIO,
  );
  return places;
}
