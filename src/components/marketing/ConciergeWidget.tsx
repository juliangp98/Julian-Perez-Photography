"use client";

// The chat in the corner of the page: a button, or the panel it opens, never
// both. The page behind is never dimmed or held, and stays the visitor's to
// scroll, select from and leave. Whether it's open belongs to the conversation
// (concierge-store.ts), so a page change or a reload leaves it as it was, and
// chat-place.ts says which pages have it.
//
// The button is there from the start, a speech bubble and "Ask a question", or
// the one word "Ask" on a phone, and the phone's menu opens the chat too, with
// "Ask a quick question". The focus moves only when the visitor presses one of
// them, Minimize, or Escape inside.

import { usePathname } from "next/navigation";
import { useEffect, useReducer, useRef, useState } from "react";
import Button from "@/components/ui/Button";
import ConciergeChat from "./ConciergeChat";
import { chatPlace } from "./chat-place";
import { chat, useChat } from "./concierge-store";
import { COMPUTER } from "./nav/menu-data";
import { useAboveKeyboard } from "./use-above-keyboard";

export default function ConciergeWidget({ assistant }: { assistant: boolean }) {
  const here = chatPlace(usePathname(), assistant) === "corner";
  const { open, unread, sending, turns } = useChat();
  // A question whose wait ended with no reply, which only the open panel says
  // in words.
  const unanswered = !sending && turns.at(-1)?.role === "user";
  const panel = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const corner = useRef<HTMLButtonElement>(null);

  // Opened by a press, here or in the menu, and never by a page that loads or
  // changes with it open. Without a mouse the focus goes to the heading: in the
  // box it would bring the keyboard up over the page.
  const [opened, press] = useReducer((n: number) => n + 1, 0);
  useEffect(() => chat.onOpen(press), []);
  useEffect(() => {
    if (!opened) return;
    const types = window.matchMedia(`${COMPUTER} and (pointer: fine)`).matches;
    (types ? panel.current?.querySelector("textarea") : title.current)?.focus({ preventScroll: true });
  }, [opened]);

  // The button is drawn again once the panel has gone.
  const minimized = useRef(false);
  useEffect(() => {
    if (!open && minimized.current) corner.current?.focus({ preventScroll: true });
    minimized.current = false;
  }, [open]);
  function minimize() {
    minimized.current = true;
    chat.minimize();
  }

  // What the dot says, to whoever can't see it land: told as it lands, and not
  // again by a page that loads with it.
  const [told, tell] = useState("");
  useEffect(
    () =>
      chat.onAnswer(() => {
        const now = chat.snapshot();
        tell(now.open ? "" : now.unread ? "A reply to your question is in." : "Your question didn't get an answer.");
      }),
    [],
  );

  useAboveKeyboard(panel, here && open);

  if (!here) return null;

  return (
    <div data-chat-corner="" className="print:hidden">
      {open ? (
        // How tall a phone's is, its distance from the edges and the most it may
        // take are in globals.css, which keeps a field scrolled to clear of it.
        // It stands under the menu and what a form's box opens (z-30), and over
        // both only while a keyboard leaves it little room. It can hold the focus
        // so that a press in it, which in Safari leaves a button without any,
        // never takes the focus out of the chat.
        <div
          ref={panel}
          role="dialog"
          tabIndex={-1}
          aria-labelledby="chat-title"
          data-chat-panel=""
          onKeyDown={(e) => {
            if (e.key === "Escape") minimize();
          }}
          className="fade-in fixed z-20 inset-x-(--chat-gap) bottom-(--chat-gap) flex h-(--chat-panel) max-h-(--chat-cap) flex-col overflow-hidden rounded-[14px] border border-rule bg-white shadow-[0_12px_40px] shadow-dark/20 [container-type:size] outline-none sm:left-auto sm:h-140 sm:w-98 data-above:z-50 data-above:top-[calc(var(--seen-end)-var(--chat-gap))] data-above:bottom-auto data-above:max-h-[min(var(--chat-cap),calc(var(--seen-tall)-2*var(--chat-gap)))] data-above:-translate-y-full"
        >
          <div className="flex min-h-13 shrink-0 items-center justify-between gap-4 enlarged:gap-2 border-b border-border px-4 enlarged:px-3 sm:min-h-14.5 sm:px-5 tight:min-h-11 [@container(height<7rem)]:hidden">
            <h2 ref={title} id="chat-title" tabIndex={-1} className="min-w-0 font-serif text-[1.3125rem] leading-tight enlarged:text-base sm:text-[1.375rem]">
              Ask a question
            </h2>
            <button
              type="button"
              onClick={minimize}
              className="inline-flex min-h-11 shrink-0 cursor-pointer items-center text-[0.9375rem] font-medium"
            >
              Minimize
            </button>
          </div>
          <div className="min-h-0 flex-1">
            <ConciergeChat variant="panel" />
          </div>
        </div>
      ) : (
        <>
          <p role="status" className="sr-only">
            {unread || unanswered ? told : ""}
          </p>
          <Button
            ref={corner}
            variant="choice"
            size="sm"
            ground
            onClick={chat.open}
            aria-haspopup="dialog"
            aria-label={unread ? "Ask a question, new reply" : unanswered ? "Ask a question, no answer yet" : undefined}
            className="fixed right-4 bottom-4 z-20 shadow-lg shadow-dark/15 lg:right-8 lg:bottom-8 noscript:hidden"
          >
            <svg
              aria-hidden
              viewBox="0 0 24 24"
              className="size-5 shrink-0"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M21 11.5a8.38 8.38 0 0 1-8.5 8.5 8.5 8.5 0 0 1-3.8-.9L3 21l1.9-5.7a8.5 8.5 0 0 1-.9-3.8A8.38 8.38 0 0 1 12.5 3 8.5 8.5 0 0 1 21 11.5z" />
            </svg>
            <span>
              Ask<span className="max-lg:sr-only"> a question</span>
            </span>
            {(unread || unanswered) && (
              <span
                aria-hidden
                className="absolute -top-0.5 -right-0.5 h-3.5 w-3.5 rounded-full border-2 border-background bg-accent"
              />
            )}
          </Button>
        </>
      )}
    </div>
  );
}
