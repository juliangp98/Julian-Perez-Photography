// The places a page offers next, beside its closing block
// (components/marketing/ClosingBlock.tsx). Each is worded once here, and a page
// takes the list that fits it. Read on the server only, since it brings every
// questionnaire with it. Pure, and it imports by relative path only, so a spec
// reads it without the site.

import type { ClosingPlace } from "../components/marketing/ClosingBlock";
import { getQuestionnaire } from "./questionnaires";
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

// For a page about every kind of session.
export const GENERAL_PLACES: ClosingPlace[] = [
  { title: "Services and pricing", line: "Packages and prices for every kind of session", href: "/services" },
  { title: "Plan your session", line: "Booked or seriously considering? Fill in your questionnaire", href: "/questionnaire" },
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
  const questionnaire = service && getQuestionnaire(service.slug);
  places.push(
    questionnaire
      ? {
          title: questionnaire.title,
          line: `Booked or seriously considering? About ${questionnaire.estimatedMinutes} minutes, saves as you go`,
          href: `/questionnaire/${questionnaire.slug}`,
        }
      : COMMON_QUESTIONS,
    next ? { title: `Next gallery: ${next.title}`, line: next.description, href: `/portfolio/${next.slug}` } : PORTFOLIO,
  );
  return places;
}
