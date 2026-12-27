"use client";

// Floating "Ask" launcher and the non-modal popover hosting ConciergeChat,
// which it opens and minimizes. Hidden on /faq (where the chat is docked) and
// in the Studio, admin and portal chrome. Whether it's open belongs to the
// conversation (concierge-store.ts), so a page change or a reload leaves it as
// it was. It takes the focus only when the visitor opens it here, and Escape
// inside it minimizes it.

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import Button from "@/components/ui/Button";
import ConciergeChat from "./ConciergeChat";
import { chat, useChat } from "./concierge-store";

const HIDDEN_PREFIXES = ["/faq", "/studio", "/admin", "/portal"];

export type ConciergeWidgetProps = {
  inquireHref?: string;
  faqHref?: string;
};

export default function ConciergeWidget({
  inquireHref = "/inquire",
  faqHref = "/faq",
}: ConciergeWidgetProps) {
  const pathname = usePathname();
  const { open, unread, sending, turns } = useChat();
  // A question whose wait ended with no reply, which only the open panel says
  // in words.
  const unanswered = !open && !sending && turns.at(-1)?.role === "user";
  const toggleRef = useRef<HTMLButtonElement>(null);
  const minimizeRef = useRef<HTMLButtonElement>(null);
  // Set by the press that opens the panel, never by a page that loads or
  // changes with it open.
  const opening = useRef(false);

  useEffect(() => {
    if (open && opening.current) minimizeRef.current?.focus();
    opening.current = false;
  }, [open]);

  const hidden = HIDDEN_PREFIXES.some(
    (p) => pathname === p || pathname?.startsWith(`${p}/`),
  );
  if (hidden) return null;

  function minimize() {
    chat.minimize();
    toggleRef.current?.focus();
  }

  return (
    <>
      {/* On a phone the panel is a little over half the screen, so the page
          above it can still be read and scrolled. Its height is in globals.css,
          which keeps a field scrolled to clear of it. On a wider screen it
          stops 1rem short of the menu. */}
      {open && (
        <div
          role="dialog"
          aria-label="Booking assistant"
          data-chat-panel=""
          onKeyDown={(e) => {
            if (e.key === "Escape") minimize();
          }}
          className="fade-in fixed z-50 bottom-[5.5rem] right-4 sm:right-6 flex flex-col w-[min(24rem,calc(100vw-2rem))] h-(--chat-panel) sm:h-[32rem] sm:max-h-[calc(100dvh-var(--menu)-6.5rem)] rounded-2xl border border-border bg-background shadow-2xl overflow-hidden"
        >
          <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-2">
            <div>
              <div className="font-medium text-sm">Ask the studio</div>
              <div className="text-sm text-muted">
                Services · pricing · booking
              </div>
            </div>
            <Button
              ref={minimizeRef}
              variant="choice"
              size="icon"
              onClick={minimize}
              aria-label="Minimize chat"
            >
              <span aria-hidden>−</span>
            </Button>
          </div>
          <div className="flex-1 min-h-0">
            <ConciergeChat
              inquireHref={inquireHref}
              faqHref={faqHref}
              variant="panel"
            />
          </div>
        </div>
      )}

      <Button
        ref={toggleRef}
        variant="choice"
        size="sm"
        ground
        onClick={() => {
          if (open) return minimize();
          opening.current = true;
          chat.open();
        }}
        aria-expanded={open}
        aria-label={unread ? "Open chat, new reply" : unanswered ? "Open chat, no answer yet" : "Open chat"}
        className="fixed z-50 bottom-5 right-4 sm:right-6 shadow-md"
      >
        <svg
          aria-hidden
          viewBox="0 0 24 24"
          className="h-5 w-5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M21 11.5a8.38 8.38 0 0 1-8.5 8.5 8.5 8.5 0 0 1-3.8-.9L3 21l1.9-5.7a8.5 8.5 0 0 1-.9-3.8A8.38 8.38 0 0 1 12.5 3 8.5 8.5 0 0 1 21 11.5z" />
        </svg>
        Ask
        {(unread || unanswered) && (
          <span
            aria-hidden
            className="absolute -right-0.5 -top-0.5 h-3.5 w-3.5 rounded-full border-2 border-background bg-accent"
          />
        )}
      </Button>
    </>
  );
}
