"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { opensBeside } from "@/components/ui/opens-beside";
import { siteNameLook } from "@/components/ui/tab-look";
import { useStepShuts } from "@/components/ui/use-back-shuts";
import { whereIn, type MenuPlace } from "./menu-data";

// A menu that fills a phone's screen: the site's (PhoneMenu), the portal's and
// the hub's (AreaMenu). A dialog of the browser's own, so it stands over
// everything: the header, whose blur would hold it to the bar's height, and the
// chat's button. The browser keeps the focus in it, leaves the page behind out of
// reach, and shuts it on Escape and on Android's Back. Its bar repeats the
// header's, so only the word at the right seems to change.

export type FullMenuPress = {
  // For a link in it.
  follow: (e: MouseEvent<HTMLAnchorElement>) => void;
  shut: () => void;
};

export default function FullMenu({
  siteName,
  home,
  path,
  places,
  until,
  onLeave,
  onClose,
  foot,
}: {
  siteName: string;
  // Where the name leads, as in the header.
  home: string;
  path: string | null;
  places: MenuPlace[];
  // The window's width from which the header shows its words instead, as a media
  // query.
  until: string;
  // The visitor is on the way to another page.
  onLeave: () => void;
  // It shut with the visitor still on this one, and the focus has to go back.
  onClose: () => void;
  // What stands under the places.
  foot: (press: FullMenuPress) => ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const shut = () => dialog.current?.close();

  useLayoutEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
    close.current?.focus({ preventScroll: true });
  }, []);

  // The page behind stays where it was.
  useEffect(() => {
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = before;
    };
  }, []);

  useEffect(() => {
    const wide = window.matchMedia(until);
    const shutWide = () => dialog.current?.close();
    wide.addEventListener("change", shutWide);
    return () => wide.removeEventListener("change", shutWide);
  }, [until]);

  useStepShuts(onLeave);

  // A link to the page it's opened on goes nowhere, so that only shuts it, and so
  // does one that opens in a tab of its own.
  const follow = (e: MouseEvent<HTMLAnchorElement>) => {
    if (opensBeside(e)) return;
    if (e.currentTarget.target === "_blank" || e.currentTarget.pathname === path) shut();
    else onLeave();
  };

  return (
    <dialog
      ref={dialog}
      aria-label="Menu"
      onClose={onClose}
      className="fade-in fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none flex-col overflow-y-auto overscroll-contain scroll-pt-[calc(var(--menu)+0.5rem)] bg-background text-foreground open:flex"
    >
      <div className="sticky top-0 shrink-0 border-b border-border bg-background">
        <div className="mx-auto flex min-h-[calc(var(--menu)-1px)] max-w-7xl items-center justify-between gap-1 px-6 enlarged:px-3">
          <Link href={home} onClick={follow} className={siteNameLook}>
            {siteName}
          </Link>
          <button
            ref={close}
            type="button"
            onClick={shut}
            className="inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-end text-base font-medium"
          >
            Close
          </button>
        </div>
      </div>
      <nav aria-label="Main" className="mx-auto w-full max-w-7xl px-6 enlarged:px-3 pt-4 pb-8">
        {places.map((place) => (
          <Link
            key={place.href}
            href={place.href}
            {...(place.external && { target: "_blank", rel: "noreferrer" })}
            aria-current={whereIn(place, path)}
            onClick={follow}
            className="flex min-h-17 flex-wrap items-center justify-between gap-x-4 border-b border-border py-3 aria-[current]:text-accent-text"
          >
            <span className="nav-link font-serif text-[1.625rem] leading-tight">{place.label}</span>
            {place.note && <span className="text-[0.9375rem] text-muted">{place.note}</span>}
          </Link>
        ))}
      </nav>
      <Foot draw={foot} follow={follow} shut={shut} />
    </dialog>
  );
}

function Foot({ draw, ...press }: FullMenuPress & { draw: (press: FullMenuPress) => ReactNode }) {
  return draw(press);
}
