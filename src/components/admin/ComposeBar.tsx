"use client";

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import Button from "@/components/ui/Button";
import Panel from "@/components/ui/Panel";
import { composeDraft } from "@/components/admin/compose-draft";

// The Messages tab's Compose, over the thread: a "Write email" bar that opens to
// the panel, one white card (the "Compose email" heading, then what the page
// puts in it).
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
//
// A Reply puts the cursor in the Email body box. The panel is the page's
// children, so the bar can't hand it a prop: it counts Reply's asks in a
// context (useReplyAsk), and Compose passes the count to its body field as a
// focus request, which the field answers once its editor has mounted, however
// long that takes.

const OPEN_EVENT = "compose:open";

// The Email body box, which a Reply puts the cursor in.
export const COMPOSE_BODY_ID = "compose-body";

// How many times Reply has asked for the Email body box, 0 before the first.
const ReplyAsk = createContext(0);

// Reply's asks for the Email body box, counted, for the panel inside the bar.
export function useReplyAsk(): number {
  return useContext(ReplyAsk);
}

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
  // The asks to open, counted so a repeat is heard too: each one brings the
  // bar into view. Reply's asks are counted apart, for the Email body box.
  const [asks, setAsks] = useState(0);
  const [replies, setReplies] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);

  // What the server can't know: the address's #compose and a kept email. The
  // address asks for the bar too, once the panel is open under it: until then the
  // page may be too short for the bar to come up to the header.
  useEffect(() => {
    const asked = window.location.hash === "#compose";
    if (!asked && !composeDraft.peek(projectId)) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOpen(true);
    if (asked) setAsks((n) => n + 1);
  }, [projectId]);

  useEffect(() => {
    const show = (reply: boolean) => {
      setOpen(true);
      setAsks((n) => n + 1);
      if (reply) setReplies((n) => n + 1);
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

  // In a layout effect, so it comes before the body box takes the cursor
  // for a Reply: the box's own scroll is the last, and it stays in view.
  useLayoutEffect(() => {
    if (asks) rootRef.current?.scrollIntoView();
  }, [asks]);

  return (
    <div id="compose" ref={rootRef} className="lands">
      <Button
        variant="main"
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
      <div id="compose-panel" hidden={!open} className="mt-4">
        <Panel size="roomy">
          <h3 className="font-serif text-xl">Compose email</h3>
          <ReplyAsk.Provider value={replies}>{children}</ReplyAsk.Provider>
        </Panel>
      </div>
    </div>
  );
}
