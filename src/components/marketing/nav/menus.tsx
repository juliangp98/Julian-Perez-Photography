"use client";

import Link from "next/link";
import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import Label from "@/components/ui/Label";
import type { MenuGroup } from "@/lib/types";
import { COMPUTER, type MenuPlace } from "./menu-data";

// The computer's menu, a word at a time. Which list is open belongs to Nav.

// A word in the bar, bronze over a fine line for where the visitor is.
const WORD = "inline-flex min-h-11 items-center text-[15px] aria-[current]:text-accent-text";

export type Here = "page" | true | undefined;

export function MenuWord({ place, here }: { place: MenuPlace; here: Here }) {
  return (
    <Link href={place.href} aria-current={here} className={WORD}>
      <span className="nav-link">{place.label}</span>
    </Link>
  );
}

// A press that opens a link beside this page and not in its place, which leaves
// a menu as it is.
export const opensBeside = (e: MouseEvent) => e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;

// How a list came to be open: a mouse resting on it, which shuts it by leaving,
// or a press, which another press, Escape or a press elsewhere shuts.
export type OpenBy = "hover" | "press";

// What happened to a list. Nav answers from how things stand by then: a mouse
// that crosses a word quickly is gone before the list it opened is drawn.
export type ListEvent = "over" | "off" | "press" | "shut";

// A word with a list under it. The word is a link like any other, and the arrow
// beside it opens the list, for a keyboard and for a finger. A mouse opens it by
// resting on either.
export function MenuList<List extends string>({
  place,
  here,
  listName,
  list,
  open,
  tell,
  children,
}: {
  place: MenuPlace;
  here: Here;
  listName: string;
  list: List;
  open: OpenBy | null;
  tell: (list: List, what: ListEvent) => void;
  children: ReactNode;
}) {
  const item = useRef<HTMLDivElement>(null);
  const arrow = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const listening = new AbortController();
    const { signal } = listening;
    const shut = () => tell(list, "shut");
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Escape") return;
        // The focus was on something that's about to go.
        if (item.current?.contains(document.activeElement)) arrow.current?.focus();
        shut();
      },
      { signal },
    );
    document.addEventListener(
      "pointerdown",
      (e) => {
        if (!item.current?.contains(e.target as Node)) shut();
      },
      { signal },
    );
    // A press in a frame (the booking calendar) is the frame's own, and all the
    // page hears is that the focus went there.
    window.addEventListener("blur", () => document.activeElement?.tagName === "IFRAME" && shut(), { signal });
    // As a tablet turned upright hides it.
    window.matchMedia(COMPUTER).addEventListener("change", shut, { signal });
    return () => listening.abort();
  }, [list, open, tell]);

  // A link pressed in it shuts it. One to the page it's on goes nowhere, so the
  // focus has to go back.
  const follow = (e: MouseEvent) => {
    const link = (e.target as Element).closest("a");
    if (!link || opensBeside(e)) return;
    if (link.pathname === window.location.pathname && item.current?.contains(document.activeElement)) arrow.current?.focus();
    tell(list, "shut");
  };

  return (
    <div
      ref={item}
      className="relative flex items-center gap-0.5"
      // A mouse alone: a finger's first touch counts as pointing too, and would
      // open the list on the way to the page.
      onPointerEnter={(e) => e.pointerType === "mouse" && tell(list, "over")}
      onPointerLeave={(e) => e.pointerType === "mouse" && tell(list, "off")}
      // Only when the focus has gone somewhere else on the page. Safari gives a
      // pressed link none, and shutting the list then would lose the press.
      onBlur={(e) => e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && tell(list, "shut")}
      onClick={follow}
    >
      <MenuWord place={place} here={here} />
      <button
        ref={arrow}
        type="button"
        aria-label={listName}
        aria-expanded={open !== null}
        onClick={() => tell(list, "press")}
        className="-mr-1.5 inline-flex h-11 w-6 cursor-pointer items-center justify-center hover:text-accent-text"
      >
        <svg aria-hidden viewBox="0 0 12 12" className="size-3" fill="none" stroke="currentColor" strokeWidth="1.4">
          <path d="M2.5 4.5 6 8l3.5-3.5" />
        </svg>
      </button>
      {open && children}
    </div>
  );
}

// A list of everything of one kind, in Studio's groups, over a link to its page.
export function MegaMenu({
  groups,
  hrefBase,
  allWords,
}: {
  groups: MenuGroup[];
  hrefBase: string;
  allWords: string;
}) {
  return (
    <div className="fade-in absolute left-1/2 -translate-x-1/2 top-full pt-4 w-[760px]">
      {/* In a low window it scrolls by itself: it hangs from the bar, so the page
          never brings its foot up. */}
      <div className="bg-background border border-border shadow-xl rounded-lg p-6 grid grid-cols-2 gap-x-8 gap-y-6 max-h-[calc(100dvh-var(--menu)-1.5rem)] overflow-y-auto overscroll-contain">
        {groups.map((g) => (
          <div key={g.id}>
            <Label tone="gold" className="mb-2">
              {g.title}
            </Label>
            <div className="flex flex-col">
              {g.items.map((item) => (
                <Link
                  key={item.slug}
                  href={`${hrefBase}/${item.slug}`}
                  className="py-1.5 text-sm hover:text-accent transition"
                >
                  {item.title}
                </Link>
              ))}
            </div>
          </div>
        ))}
        <div className="col-span-2 pt-3 border-t border-border text-sm">
          <Link href={hrefBase} className="text-muted hover:text-foreground">
            {allWords}
          </Link>
        </div>
      </div>
    </div>
  );
}
