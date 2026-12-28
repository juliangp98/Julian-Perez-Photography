import { isUnder } from "@/lib/path-under";

// The site's own pages as the menu and the footer name them. The services and
// the galleries in the desktop's lists are Studio's, and come from the layout.

export type MenuPlace = {
  href: string;
  label: string;
  note?: string;
  // Other pages that belong to it, for one whose own address isn't above them.
  also?: string[];
  // On another site, in a tab of its own.
  external?: boolean;
};

// The width the computer's menu begins at, and the phone's ends (Tailwind's
// `lg`).
export const COMPUTER = "(min-width: 64rem)";

const ABOUT: MenuPlace = { href: "/about", label: "About" };
const PORTFOLIO: MenuPlace = { href: "/portfolio", label: "Portfolio" };
const SERVICES: MenuPlace = { href: "/services", label: "Services" };
const QUESTIONS: MenuPlace = { href: "/faq", label: "Common questions" };
const JOURNAL: MenuPlace = { href: "/journal", label: "Journal" };
// The page with both doors, to the galleries and to the project portal.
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

// Where the visitor is, for a menu's link: on its page, or on one that belongs to
// it.
export function whereIn({ href, also = [] }: MenuPlace, path: string | null): "page" | true | undefined {
  if (path === href) return "page";
  return [href, ...also].some((parent) => isUnder(path, parent)) || undefined;
}
