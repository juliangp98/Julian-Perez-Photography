// What one session of each service is called ("Wedding", "Pet Session"), for a
// project's name. In a file of its own, apart from the services themselves
// (services-data.ts), since the hub's pages name sessions in the browser and
// have no use there for every price and page of words. Pure.

import type { ServiceSlug } from "./types";

export const SERVICE_NOUNS: Record<ServiceSlug, string> = {
  weddings: "Wedding",
  "engagements-couples": "Engagement",
  maternity: "Maternity Session",
  newborn: "Newborn Session",
  "family-portraits": "Family Session",
  "family-celebrations": "Family Celebration",
  "cultural-milestones": "Cultural Milestone",
  pet: "Pet Session",
  portraiture: "Portrait Session",
  graduation: "Graduation Session",
  "corporate-headshots": "Headshots",
  "corporate-community-events": "Event",
  "concerts-performances": "Performance",
  "brand-commercial": "Brand Shoot",
  "real-estate": "Real Estate Shoot",
  modeling: "Modeling Session",
  "wedding-films": "Wedding Film",
};
