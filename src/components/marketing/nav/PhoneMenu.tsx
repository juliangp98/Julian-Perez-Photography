"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, type MouseEvent } from "react";
import Button from "@/components/ui/Button";
import { opensBeside } from "@/components/ui/opens-beside";
import { useStepShuts } from "@/components/ui/use-back-shuts";
import { COMPUTER, PHONE_MENU, whereIn } from "./menu-data";

// The menu on a phone, which fills the screen. A dialog of the browser's own, so
// it stands over everything: the header, whose blur would hold it to the bar's
// height, and the chat's button. The browser keeps the focus in it, leaves the
// page behind out of reach, and shuts it on Escape and on Android's Back. Its
// bar repeats the header's, so only the word at the right seems to change.

export default function PhoneMenu({
  siteName,
  path,
  onLeave,
  onAsk,
  onClose,
}: {
  siteName: string;
  path: string | null;
  // The visitor is on the way to another page.
  onLeave: () => void;
  // The visitor would rather ask the assistant, which opens once the menu has
  // shut. Not given where there's none to ask.
  onAsk?: () => void;
  // It shut with the visitor still on this one, and the focus has to go back.
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);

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
    const wide = window.matchMedia(COMPUTER);
    const shut = () => dialog.current?.close();
    wide.addEventListener("change", shut);
    return () => wide.removeEventListener("change", shut);
  }, []);

  useStepShuts(onLeave);

  // A link to the page it's opened on goes nowhere, so that only shuts it.
  const follow = (e: MouseEvent<HTMLAnchorElement>) => {
    if (opensBeside(e)) return;
    if (e.currentTarget.pathname === path) dialog.current?.close();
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
        <div className="mx-auto flex min-h-[calc(var(--menu)-1px)] max-w-7xl items-center justify-between gap-1 px-6">
          <Link href="/" onClick={follow} className="font-serif text-xl tracking-tight min-[20rem]:truncate">
            {siteName}
          </Link>
          <button
            ref={close}
            type="button"
            onClick={() => dialog.current?.close()}
            className="inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-end text-base font-medium"
          >
            Close
          </button>
        </div>
      </div>
      <nav aria-label="Main" className="mx-auto w-full max-w-7xl px-6 pt-4 pb-8">
        {PHONE_MENU.map((place) => (
          <Link
            key={place.href}
            href={place.href}
            aria-current={whereIn(place.href, path)}
            onClick={follow}
            className="flex min-h-17 flex-wrap items-center justify-between gap-x-4 border-b border-border py-3 aria-[current]:text-accent-text"
          >
            <span className="nav-link font-serif text-[26px] leading-tight">{place.label}</span>
            {place.note && <span className="text-[15px] text-muted">{place.note}</span>}
          </Link>
        ))}
      </nav>
      <div className="mx-auto mt-auto flex w-full max-w-7xl flex-col gap-3 px-6 pb-7">
        <Button href="/inquire" onClick={follow} variant="main">
          Inquire
        </Button>
        {onAsk && (
          <Button
            variant="second"
            onClick={() => {
              onAsk();
              dialog.current?.close();
            }}
            className="self-center"
          >
            Ask a quick question
          </Button>
        )}
      </div>
    </dialog>
  );
}
