// The booking assistant's conversation: one for the browser tab, shared by the
// corner chat (ConciergeWidget) and the one on /faq. It lives outside both, so
// minimizing or a page change loses nothing, and a reply lands wherever the
// visitor is by then. sessionStorage carries it through a full load
// (SiteAnalytics reloads the page on the way into a private or keyed one) and
// forgets it with the tab. Where that's blocked, it lasts as long as the page.
//
// A question that's out is never kept as such: after a reload it's a last turn
// with no reply under it, which the chat shows with "Try again". Nothing here
// asks twice by itself.

import { useSyncExternalStore } from "react";
import { keep, readKept } from "@/components/forms/kept";
import { postJson } from "@/lib/post-json";

export type Turn = { role: "user" | "assistant"; content: string };

export type Chat = {
  turns: readonly Turn[];
  // Typed and not sent.
  draft: string;
  open: boolean;
  // The visitor has opened it or asked something, so a phone keeps its button.
  used: boolean;
  // A reply landed while the chat was out of sight.
  unread: boolean;
  // A question is out.
  sending: boolean;
  // The line a question without an answer shows.
  problem: string;
};
type Kept = Pick<Chat, "turns" | "draft" | "open" | "used" | "unread">;

// The longest question the route takes.
export const QUESTION_MAX = 800;
// How many turns go with a question: the ones the route reads.
const SENT_TURNS = 8;
// How long a question waits for its answer.
const WAIT_MS = 30_000;
// What a question without an answer says when nothing better is known.
export const NO_REPLY = "Something went wrong.";

const KEY = "concierge-chat";
// Goes up when what's kept changes shape, so an older copy isn't read as this one.
const SHAPE = 2;
// How much of the conversation is kept to read back: the latest turns, up to
// this many and this many characters between them.
export const KEPT_TURNS = 40;
export const KEPT_CHARS = 40_000;

// The chat before anyone uses it, and what the server renders.
export const EMPTY: Chat = {
  turns: [],
  draft: "",
  open: false,
  used: false,
  unread: false,
  sending: false,
  problem: NO_REPLY,
};

function toKeep({ turns, draft, open, used, unread }: Chat): Kept & { shape: number } {
  let room = KEPT_CHARS;
  const latest: Turn[] = [];
  for (const turn of turns.slice(-KEPT_TURNS).reverse()) {
    room -= turn.content.length;
    if (room < 0) break;
    latest.unshift(turn);
  }
  return { shape: SHAPE, turns: latest, draft, open, used, unread };
}

function isTurn(turn: Partial<Turn> | null): turn is Turn {
  if (typeof turn?.content !== "string" || !turn.content) return false;
  return turn.role === "assistant" || (turn.role === "user" && turn.content.length <= QUESTION_MAX);
}

// The chat as it was kept. Anything that isn't one, whole and in this shape,
// is an empty chat.
function fromKept(kept: unknown): Chat {
  const { shape, turns, draft, open, used, unread } = (kept ?? {}) as Partial<ReturnType<typeof toKeep>>;
  const whole =
    shape === SHAPE &&
    Array.isArray(turns) &&
    turns.every(isTurn) &&
    typeof draft === "string" &&
    typeof open === "boolean" &&
    typeof used === "boolean" &&
    typeof unread === "boolean";
  return whole
    ? { ...EMPTY, turns: turns.map(({ role, content }) => ({ role, content })), draft, open, used, unread }
    : EMPTY;
}

export function createChat() {
  // Read from the browser's store the first time it's asked for.
  let now: Chat | null = null;
  // The question that's out. A reply to any other one is dropped.
  let asking: object | null = null;
  // Whether the chat on /faq is on screen.
  let inView = false;
  const listeners = new Set<() => void>();
  const hearers = new Set<(words: string) => void>();
  const watchers = new Set<() => void>();

  const snapshot = (): Chat => (now ??= fromKept(readKept("session", KEY)));

  function set(next: Partial<Chat>) {
    now = { ...snapshot(), ...next };
    keep("session", KEY, toKeep(now));
    for (const listener of listeners) listener();
  }

  // Puts the conversation, which ends on a question, to the assistant. `trap`
  // is the form's hidden field, which only a bot fills in.
  async function request(trap: string) {
    const mine = {};
    asking = mine;
    set({ sending: true });
    const sent = await postJson(
      "/api/concierge",
      { messages: snapshot().turns.slice(-SENT_TURNS), hp_company: trap },
      { fallback: NO_REPLY, timeoutMs: WAIT_MS },
    );
    if (asking !== mine) return;
    asking = null;
    const words = sent.ok ? sent.json.reply : null;
    const reply = typeof words === "string" ? words.trim() : "";
    if (reply) {
      const { turns, open } = snapshot();
      set({ sending: false, turns: [...turns, { role: "assistant", content: reply }], unread: !open && !inView });
    } else {
      // A wait that ran out says nothing about the visitor's connection.
      set({ sending: false, problem: sent.ok || sent.slow ? NO_REPLY : sent.error });
    }
    for (const hear of hearers) hear(reply || snapshot().problem);
  }

  // Asks a question, unless one is out already.
  function ask(question: string, trap = "", draft = snapshot().draft) {
    const content = question.trim();
    if (!content || snapshot().sending) return;
    set({ turns: [...snapshot().turns, { role: "user", content }], draft, used: true });
    void request(trap);
  }

  return {
    snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    // Calls back once with each reply as it lands, or with the line shown when
    // none came. A conversation that was only kept or reopened says nothing.
    onAnswer(hear: (words: string) => void) {
      hearers.add(hear);
      return () => {
        hearers.delete(hear);
      };
    },
    // Calls back each time the visitor opens the corner's chat, or asks for it
    // while it's open, and not for one that a page finds open.
    onOpen(watch: () => void) {
      watchers.add(watch);
      return () => {
        watchers.delete(watch);
      };
    },
    // Asks one of the suggested questions. What's typed stays in the box.
    ask: (question: string, trap?: string) => ask(question, trap),
    // Sends what's typed, and empties the box.
    send: (trap?: string) => ask(snapshot().draft, trap, ""),
    // Asks the last question again, when it has no answer.
    retry(trap = "") {
      if (!snapshot().sending && snapshot().turns.at(-1)?.role === "user") void request(trap);
    },
    type: (draft: string) => set({ draft }),
    open() {
      set({ open: true, used: true, unread: false });
      for (const watch of watchers) watch();
    },
    minimize: () => set({ open: false }),
    // The chat on /faq came on screen or left it.
    showing(visible: boolean) {
      inView = visible;
      if (visible && snapshot().unread) set({ unread: false });
    },
    // Clears the conversation, what's typed and any reply still on its way.
    startOver() {
      asking = null;
      set({ ...EMPTY, open: snapshot().open, used: true });
    },
    // Takes the conversation as the tab last kept it.
    reread() {
      const kept = readKept("session", KEY);
      if (!kept) return;
      asking = null;
      now = fromKept(kept);
      for (const listener of listeners) listener();
    },
  };
}

export const chat = createChat();

// A page the browser set aside comes back with the Back button as it was left,
// while the conversation may have gone on in the pages loaded since.
if (typeof window !== "undefined") {
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) chat.reread();
  });
}

const serverChat = () => EMPTY;

export function useChat(): Chat {
  return useSyncExternalStore(chat.subscribe, chat.snapshot, serverChat);
}
