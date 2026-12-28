"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { isUnder } from "@/lib/path-under";
import { tabLook } from "./tab-look";

export type SubNavItem = { label: string; href: string };

// A row of tabs over a page or a part of one: the planning questionnaires, a
// project's tabs in the hub and its Content page's. The active tab (matched by
// pathname) stands dark over a gold line; the rest are muted (tab-look.ts). A
// bottom rule ties the row to the page, and tabs that don't fit wrap to another
// line, or with `oneRow` stay on theirs, which scrolls by itself.
//
// - Peer pages (the booking funnel) pass only `items`.
// - Tabs within one page (a ?tab= address) pass `activeHref`, the tab that's
//   showing, since they share a pathname.
export default function SubNav({
  items,
  activeHref,
  label = "Section",
  oneRow = false,
}: {
  items: SubNavItem[];
  activeHref?: string;
  label?: string;
  oneRow?: boolean;
}) {
  const pathname = usePathname();
  return (
    <nav
      aria-label={label}
      className={`flex gap-x-5 border-b border-border sm:gap-x-6 area-print:hidden ${
        oneRow ? "overflow-x-auto whitespace-nowrap sm:gap-x-8" : "flex-wrap"
      }`}
    >
      {items.map((it) => {
        const active = activeHref ? it.href === activeHref : isUnder(pathname, it.href);
        return (
          <Link key={it.href} href={it.href} aria-current={active ? "page" : undefined} className={tabLook(active)}>
            {it.label}
          </Link>
        );
      })}
    </nav>
  );
}

// The booking funnel: a prospect moves left to right — ask a question, plan the
// shoot, then book. "Plan your session" (the questionnaire) is the middle step.
export const FUNNEL_TABS: SubNavItem[] = [
  { label: "Inquire", href: "/inquire" },
  { label: "Plan your session", href: "/questionnaire" },
  { label: "Book", href: "/book" },
  { label: "FAQ", href: "/faq" },
];
