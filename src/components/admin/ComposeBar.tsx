"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Button from "@/components/ui/Button";
import { composeDraft } from "@/components/admin/compose-draft";

// The Messages tab's Compose, first on the tab: a "Write email" bar that opens
// to the panel (the "Compose email" heading, then what the page puts in it).
// It's `#compose`, which every hand-off and "Write email" link points at.
//
// On load it opens when the page came with a hand-off (`initiallyOpen`), when
// the address ends #compose (a link from another tab of the page), or when an
// email is kept for the project (compose-draft.ts), so nothing typed is out of
// sight. On the page a link opens it by an event, not the address: the App
// Router moves with pushState, and a click on the address already showing
// changes nothing, so no hashchange fires. A plain `#compose` anchor still
// opens it through hashchange. The page keys it by the hand-off, as it keys
// the panel, so a new hand-off opens afresh, open.
//
// Closed, the panel stays mounted and hidden, so a hand-off's prefill and a
// send's status line are there again when it reopens.

const OPEN_EVENT = "compose:open";

// The Email body box, which a Reply puts the cursor in.
export const COMPOSE_BODY_ID = "compose-body";

// Opens the bar and brings it into view. ComposeLink calls it on every
// same-page click; the thread's Reply calls it with `reply`, which also puts
// the cursor in the Email body box. Neither changes the panel's template or
// text, so a kept email or a hand-off stays as it is. With no bar on the page
// (another tab is showing), nothing hears it, and the bar opens from the
// address as it mounts.
export function openCompose(opts?: { reply?: boolean }): void {
  window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: { reply: !!opts?.reply } }));
}

export default function ComposeBar({
  projectId,
  initiallyOpen,
  children,
}: {
  projectId: string;
  // The page came with a hand-off (?compose=).
  initiallyOpen: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  // The latest ask to open, counted so a repeat is heard too. Each one brings
  // the bar into view, and a Reply's focuses the Email body box, once the
  // panel shows.
  const [ask, setAsk] = useState({ n: 0, reply: false });
  const rootRef = useRef<HTMLDivElement>(null);

  // What the server can't know: the address's #compose and a kept email.
  useEffect(() => {
    if (window.location.hash === "#compose" || composeDraft.peek(projectId)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setOpen(true);
    }
  }, [projectId]);

  useEffect(() => {
    const show = (reply: boolean) => {
      setOpen(true);
      setAsk((a) => ({ n: a.n + 1, reply }));
    };
    const onOpen = (e: Event) => show(!!(e as CustomEvent<{ reply?: boolean }>).detail?.reply);
    const onHash = () => {
      if (window.location.hash === "#compose") show(false);
    };
    window.addEventListener(OPEN_EVENT, onOpen);
    window.addEventListener("hashchange", onHash);
    return () => {
      window.removeEventListener(OPEN_EVENT, onOpen);
      window.removeEventListener("hashchange", onHash);
    };
  }, []);

  useEffect(() => {
    if (!ask.n) return;
    rootRef.current?.scrollIntoView();
    if (ask.reply) document.getElementById(COMPOSE_BODY_ID)?.focus();
  }, [ask]);

  return (
    <div id="compose" ref={rootRef} className="scroll-mt-24">
      <Button
        variant="secondary"
        size="sm"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls="compose-panel"
      >
        Write email
        <span aria-hidden className="text-base leading-none">
          {open ? "–" : "+"}
        </span>
      </Button>
      <div id="compose-panel" hidden={!open} className="mt-6">
        <h3 className="font-serif text-2xl">Compose email</h3>
        {children}
      </div>
    </div>
  );
}
