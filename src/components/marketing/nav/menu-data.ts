// The nav's menu contents, shared by the desktop megamenus/dropdowns and the
// mobile drawer so the two presentations can never drift. The grouped catalogs
// are the code's own (src/lib/catalog.ts): the nav runs in the browser and
// can't read Studio, so a change to them there shows at the next deploy.

export { portfolioGroups, serviceGroups } from "@/lib/catalog";

export type NavLink = { href: string; label: string };

// About — the who-is-Julian content (About page + Journal).
export const ABOUT_LINKS: NavLink[] = [
  { href: "/about", label: "About Julian" },
  { href: "/journal", label: "Journal" },
];

// Clients — post-booking tools (portal, galleries, planning questionnaire).
export const CLIENT_LINKS: NavLink[] = [
  { href: "/portal", label: "Client portal" },
  { href: "/client", label: "Client galleries" },
  { href: "/questionnaire", label: "Plan your session" },
];
