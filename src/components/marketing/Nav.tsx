"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useRef, useState } from "react";
import { areaOf } from "@/components/area/area-of";
import { CHAT_ON_PAGE, chatPlace } from "@/components/marketing/chat-place";
import { chat } from "@/components/marketing/concierge-store";
import { focusBack } from "@/components/marketing/nav/focus-back";
import { DESKTOP_MENU, whereIn } from "@/components/marketing/nav/menu-data";
import MenuButton from "@/components/marketing/nav/MenuButton";
import { MegaMenu, MenuList, MenuWord, type ListEvent, type OpenBy } from "@/components/marketing/nav/menus";
import PhoneMenu from "@/components/marketing/nav/PhoneMenu";
import Button from "@/components/ui/Button";
import { siteNameLook } from "@/components/ui/tab-look";
import type { MenuGroup } from "@/lib/types";

// Sticky site header: words with two lists on a computer, a menu that fills the
// screen on a phone. Nav owns the open state and leaves the portal and the hub to
// their own header (AreaMenu), so it runs in the browser, which can't read Studio:
// the layout hands it the site's name and the two lists (`getMenu` in
// src/lib/content.ts). The other links are in `nav/menu-data.ts`.
//
// The bar is as tall as `--menu` says on every page, its line included, and
// taller only when much enlarged text gives the site's name a second line. Over
// Home's photo it's glass until a menu opens: globals.css draws that, from
// `data-menu`, `data-open` and the four layers. With a list open it stands over
// the chat's panel too, which would cover half of it.

type List = "portfolio" | "services";
type Open = "phone" | { list: List; by: OpenBy } | null;

const byOf = (open: Open, list: List) => (open && open !== "phone" && open.list === list ? open.by : null);

// What's open after something happened to a list. One kept open by a press stays
// while the mouse crosses the other's word, and each shuts itself alone, since
// the focus leaving one can be a press in the other.
function after(open: Open, list: List, what: ListEvent): Open {
  const by = byOf(open, list);
  if (what === "over") return by || (open && open !== "phone" && open.by === "press") ? open : { list, by: "hover" };
  if (what === "off") return by === "hover" ? null : open;
  // A mouse resting on it had opened it, so its first press keeps it open.
  if (what === "press") return by === "press" ? null : { list, by: "press" };
  return by ? null : open;
}

export default function Nav({
  siteName,
  services,
  portfolios,
  assistant,
}: {
  siteName: string;
  services: MenuGroup[];
  portfolios: MenuGroup[];
  // Whether there's an assistant to ask, which only the server knows.
  assistant: boolean;
}) {
  const path = usePathname();
  const [open, setOpen] = useState<Open>(null);
  const name = useRef<HTMLAnchorElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  // The phone's menu is shutting for the chat.
  const asking = useRef(false);

  // Any other page shuts what's open, one reached by Back included.
  const [shownOn, setShownOn] = useState(path);
  if (shownOn !== path) {
    setShownOn(path);
    setOpen(null);
  }

  const shut = useCallback(() => setOpen(null), []);
  const tell = useCallback((list: List, what: ListEvent) => setOpen((now) => after(now, list, what)), []);

  // Studio fills the window with a screen of its own, and takes the keyboard.
  // After the hooks, which run in the same order on every page.
  if (areaOf(path) !== "site") return null;

  const { portfolio, services: servicesPage, about, clients } = DESKTOP_MENU;
  const chatIs = chatPlace(path, assistant);

  return (
    <>
      <header
        data-menu
        data-open={open !== null || undefined}
        className="sticky top-0 z-40 data-open:z-55 bg-background/85 backdrop-blur-md border-b border-border"
      >
        <div aria-hidden className="menu-glass" />
        <div aria-hidden className="menu-glass" />
        <div aria-hidden className="menu-glass" />
        <div aria-hidden className="menu-glass" />
        <div className="relative max-w-7xl mx-auto px-6 enlarged:px-3 lg:px-10 min-h-[calc(var(--menu)-1px)] flex items-center justify-between gap-1 lg:gap-8">
          {/* From 20rem, where the glass begins (globals.css), it keeps to one line
              and a long one is cut short: a second would lie too low to read. The
              small gap leaves today's name room there where letters run wider. */}
          <Link ref={name} href="/" className={siteNameLook}>
            {siteName}
          </Link>

          <nav aria-label="Main" className="hidden shrink-0 lg:flex items-center gap-8">
            <MenuList
              place={portfolio}
              here={whereIn(portfolio, path)}
              listName="Every gallery"
              list="portfolio"
              open={byOf(open, "portfolio")}
              tell={tell}
            >
              <MegaMenu groups={portfolios} hrefBase={portfolio.href} allWords="View all portfolios →" />
            </MenuList>
            <MenuList
              place={servicesPage}
              here={whereIn(servicesPage, path)}
              listName="Every type of session"
              list="services"
              open={byOf(open, "services")}
              tell={tell}
            >
              <MegaMenu groups={services} hrefBase={servicesPage.href} allWords="View all services & pricing →" />
            </MenuList>
            <MenuWord place={about} here={whereIn(about, path)} />
            <MenuWord place={clients} here={whereIn(clients, path)} />

            {/* The menu's one button. */}
            <Button href="/inquire" variant="main" size="sm" ground="half">
              Inquire
            </Button>
          </nav>

          <MenuButton ref={menuButton} open={open === "phone"} onOpen={() => setOpen("phone")} className="lg:hidden" />
        </div>
      </header>

      {open === "phone" && (
        <PhoneMenu
          siteName={siteName}
          path={path}
          onLeave={shut}
          onAsk={
            chatIs
              ? () => {
                  asking.current = true;
                }
              : undefined
          }
          onClose={() => {
            shut();
            if (asking.current) {
              asking.current = false;
              if (chatIs === "corner") return chat.open();
              const onPage = document.getElementById(CHAT_ON_PAGE);
              onPage?.scrollIntoView();
              return onPage?.focus({ preventScroll: true });
            }
            focusBack(menuButton, name);
          }}
        />
      )}
    </>
  );
}
