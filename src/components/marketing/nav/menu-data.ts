// The site's own pages as the menu and the footer name them. The services and
// the galleries in the desktop's lists are Studio's, and come from the layout.

export type MenuPlace = { href: string; label: string; note?: string };

// The width the computer's menu begins at, and the phone's ends (Tailwind's
// `lg`).
export const COMPUTER = "(min-width: 64rem)";

const ABOUT: MenuPlace = { href: "/about", label: "About" };
const PORTFOLIO: MenuPlace = { href: "/portfolio", label: "Portfolio" };
const SERVICES: MenuPlace = { href: "/services", label: "Services" };
const QUESTIONS: MenuPlace = { href: "/faq", label: "Common questions" };
const JOURNAL: MenuPlace = { href: "/journal", label: "Journal" };
// Both the galleries and the project portal, which that page leads to.
const CLIENTS: MenuPlace = { href: "/client", label: "Client portal" };

export const DESKTOP_MENU = { portfolio: PORTFOLIO, services: SERVICES, about: ABOUT, clients: CLIENTS };

export const PHONE_MENU: MenuPlace[] = [
  PORTFOLIO,
  { ...SERVICES, label: "Services and pricing" },
  ABOUT,
  QUESTIONS,
  { ...CLIENTS, note: "For booked clients" },
];

// The journal is linked only while it has a post that's out.
export const footerLists = (journal: boolean): { title: string; places: MenuPlace[] }[] => [
  { title: "Explore", places: [PORTFOLIO, SERVICES, ABOUT, QUESTIONS, ...(journal ? [JOURNAL] : [])] },
  {
    title: "Clients",
    places: [CLIENTS, { href: "/questionnaire", label: "Plan your session" }, { href: "/book", label: "Book a call" }],
  },
];

// Where the visitor is, for a menu's link: on its page, or on one under it,
// where "Client portal" has the portal's own beside it.
export function whereIn(href: string, path: string | null): "page" | true | undefined {
  if (path === href) return "page";
  const under = (parent: string) => path === parent || !!path?.startsWith(`${parent}/`);
  return under(href) || (href === CLIENTS.href && under("/portal")) || undefined;
}
