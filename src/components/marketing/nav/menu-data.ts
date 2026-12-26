// The menu's links to pages of the site's own, shared by the desktop's dropdowns
// and the phone's drawer so the two never drift. The services and the galleries
// are Studio's, and come from the layout.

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
