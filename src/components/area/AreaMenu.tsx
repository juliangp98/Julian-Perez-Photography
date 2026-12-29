"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useRef, useState } from "react";
import { focusBack } from "@/components/marketing/nav/focus-back";
import FullMenu from "@/components/marketing/nav/FullMenu";
import MenuButton from "@/components/marketing/nav/MenuButton";
import { whereIn } from "@/components/marketing/nav/menu-data";
import { MenuWord } from "@/components/marketing/nav/menus";
import { buttonClass } from "@/components/ui/Button";
import { quietLink, siteNameLook } from "@/components/ui/tab-look";
import { AREA_WIDE, areaMenus, type AreaMenuData } from "./area-menus";
import { areaOf } from "./area-of";

// The header of the client portal and of the hub, in place of the site's menu:
// the name, the area's few pages and Sign out. The root layout draws it beside
// that menu, over the page and not in it, and each shows itself by the address.
// It reads no sign-in, which a page kept open past its own would show wrong: a
// sign-in page is told by its address, and has the name alone.
//
// Its height is `--menu`, a little less than the site's (globals.css).

type Props = { siteName: string; galleries: string };

export default function AreaMenu({ siteName, galleries }: Props) {
  const path = usePathname();
  const area = areaOf(path);
  if (area !== "portal" && area !== "hub") return null;
  return <Bar siteName={siteName} path={path} menu={areaMenus(galleries)[area]} />;
}

function Bar({ siteName, path, menu }: { siteName: string; path: string; menu: AreaMenuData }) {
  const [open, setOpen] = useState(false);
  const name = useRef<HTMLAnchorElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const shut = useCallback(() => setOpen(false), []);
  const signingIn = path === menu.signIn;
  // The hub's own name would lead back to the sign-in page it's on.
  const home = signingIn ? "/" : menu.home;

  // Any other page shuts it, one reached by Back included.
  const [shownOn, setShownOn] = useState(path);
  if (shownOn !== path) {
    setShownOn(path);
    setOpen(false);
  }

  return (
    <>
      <SkipToPage />
      <header data-area-menu className="sticky top-0 z-40 border-b border-border bg-background print:hidden">
        <div className="mx-auto flex min-h-[calc(var(--menu)-1px)] max-w-7xl items-center justify-between gap-1 px-6 enlarged:px-3 md:gap-11 lg:px-10">
          <Link ref={name} href={home} className={siteNameLook}>
            {siteName}
          </Link>
          {!signingIn && (
            <>
              <nav aria-label="Main" className="hidden shrink-0 items-center gap-7 md:flex">
                {menu.places.map((place) => (
                  <MenuWord key={place.href} place={place} here={whereIn(place, path)} />
                ))}
              </nav>
              <div className="hidden shrink-0 items-center gap-7 md:ml-auto md:flex">
                {menu.viewSite && (
                  <Link href="/" className={quietLink}>
                    View the site
                  </Link>
                )}
                <SignOut to={menu.signOut} className={quietLink} />
              </div>
              <MenuButton ref={menuButton} open={open} onOpen={() => setOpen(true)} className="md:hidden" />
            </>
          )}
        </div>
      </header>

      {open && (
        <FullMenu
          siteName={siteName}
          home={home}
          path={path}
          places={menu.places}
          until={AREA_WIDE}
          onLeave={shut}
          onClose={() => {
            shut();
            focusBack(menuButton, name);
          }}
          foot={({ follow }) => (
            <div className="mx-auto w-full max-w-7xl px-6 enlarged:px-3 pb-7 text-[1.0625rem]">
              {menu.viewSite && (
                <Link href="/" onClick={follow} className="flex min-h-13 items-center">
                  View the site
                </Link>
              )}
              <SignOut to={menu.signOut} className="flex min-h-13 w-full items-center" />
            </div>
          )}
        />
      )}
    </>
  );
}

// A form that's sent, never a link: a browser may open a link ahead of time, and
// this one would sign them out.
function SignOut({ to, className }: { to: string; className: string }) {
  return (
    <form action={to} method="post">
      <button type="submit" className={`cursor-pointer ${className}`}>
        Sign out
      </button>
    </form>
  );
}

// The first thing a keyboard reaches, seen only then: past the header, to the
// page. The page takes the focus for this alone. Holding it always, it would take
// it from whatever has it at every press beside something.
function SkipToPage() {
  return (
    <a
      href="#page"
      onClick={(e) => {
        const page = document.getElementById("page");
        if (!page) return;
        e.preventDefault();
        page.tabIndex = -1;
        page.addEventListener("blur", () => page.removeAttribute("tabindex"), { once: true });
        page.focus({ preventScroll: true });
        page.scrollIntoView();
      }}
      className={`${buttonClass("send", "sm")} not-focus:sr-only fixed top-2 left-4 z-60 print:hidden`}
    >
      Skip to the page
    </a>
  );
}
