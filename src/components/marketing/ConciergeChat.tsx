"use client";

// The conversation with the assistant and the box under it, in the corner's panel
// (ConciergeWidget) or docked on /faq. Both show the one conversation in
// concierge-store.ts, which also asks the questions; the greeting is only
// drawn.

import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import Button from "@/components/ui/Button";
import { chat, QUESTION_MAX, useChat, type Turn } from "./concierge-store";

const STARTERS = [
  "How much is wedding photography?",
  "What's included in a session?",
  "How do I book?",
];

const GREETING =
  "Hi there! I can help with questions about services, pricing, and booking. What are you planning?";

// How much of the docked chat is on screen before a new reply counts as seen.
const SEEN = 0.5;

export default function ConciergeChat({ variant }: { variant: "panel" | "docked" }) {
  const { turns, draft, sending, problem } = useChat();
  const unanswered = !sending && turns.at(-1)?.role === "user";
  const logRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const hpRef = useRef<HTMLInputElement>(null);
  const trap = () => hpRef.current?.value || "";

  // Words typed into the server's empty box before the page's scripts ran are
  // taken before a kept conversation is drawn, which would empty it.
  useLayoutEffect(() => {
    const early = boxRef.current?.value;
    if (early && !chat.snapshot().draft) chat.type(early);
  }, []);

  // What a screen reader is told: each reply once, as it lands, or the line
  // shown in its place. The log itself isn't live, since a kept conversation
  // is put into it whole on a full load.
  const [said, setSaid] = useState("");
  useEffect(() => chat.onAnswer((words) => setSaid(words.replace(/\*\*|`/g, "").replace(MARKDOWN_LINK, "$1"))), []);

  useEffect(() => {
    // Keep the transcript pinned to the latest turn by scrolling the log
    // container itself, never the page. An empty chat stays at its greeting.
    if (turns.length === 0) return;
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns, sending]);

  // On /faq a new reply is seen once the chat is on screen: on a phone it sits
  // below the questions.
  useEffect(() => {
    const log = logRef.current;
    if (variant !== "docked" || !log) return;
    const watch = new IntersectionObserver(
      (entries) => chat.showing((entries.at(-1)?.intersectionRatio ?? 0) >= SEEN),
      { threshold: SEEN },
    );
    watch.observe(log);
    return () => {
      watch.disconnect();
      chat.showing(false);
    };
  }, [variant]);

  // A button that goes away once it's pressed leaves the focus on the
  // conversation rather than nowhere, so Escape and Tab carry on from there.
  function toLog() {
    logRef.current?.focus({ preventScroll: true });
  }

  const docked = variant === "docked";
  const pad = docked ? "px-5" : "px-4 sm:px-5";

  const send = (
    <Button type="submit" variant="send" size="sm" disabled={!draft.trim() || sending}>
      Send
    </Button>
  );
  const note = (
    <p className="text-sm leading-snug text-muted">
      An AI assistant, so it can be wrong.{" "}
      <Link href="/inquire" className="underline underline-offset-2">
        Ask me directly
      </Link>
      {turns.length > 0 && (
        <>
          {" or "}
          <Button
            variant="text"
            size="inline"
            onClick={() => {
              chat.startOver();
              setSaid("");
              toLog();
            }}
          >
            start over
          </Button>
        </>
      )}
    </p>
  );

  return (
    <div className={`flex min-h-0 flex-col ${docked ? "h-130 lg:max-h-[max(20rem,calc(100dvh-10.5rem))]" : "h-full"}`}>
      {/* Conversation */}
      <div
        ref={logRef}
        role="log"
        aria-live="off"
        aria-label="Your conversation"
        tabIndex={0}
        className={`min-h-0 flex-1 space-y-2.5 overflow-y-auto py-4 -outline-offset-2 tight:py-2 cramped:py-0 ${docked ? "" : "overscroll-contain"} ${pad}`}
      >
        <Bubble role="assistant">{GREETING}</Bubble>

        {turns.length === 0 && (
          <div className="flex flex-col items-start gap-2 pt-1">
            {STARTERS.map((s) => (
              <Button
                key={s}
                variant="choice"
                size="sm"
                onClick={() => {
                  chat.ask(s, trap());
                  toLog();
                }}
              >
                {s}
              </Button>
            ))}
          </div>
        )}

        {turns.map((m, i) =>
          m.role === "assistant" ? (
            <Bubble key={i} role="assistant" plain={false}>
              <FormattedMessage content={m.content} />
            </Bubble>
          ) : (
            <Bubble key={i} role="user">
              {m.content}
            </Bubble>
          ),
        )}

        {sending && (
          <Bubble role="assistant">
            <span aria-hidden className="inline-flex gap-1 items-center text-muted">
              <Dot /> <Dot /> <Dot />
            </span>
          </Bubble>
        )}

        {unanswered && (
          <div className="text-sm text-danger flex items-center gap-3">
            {problem}
            <Button
              variant="text"
              onClick={() => {
                chat.retry(trap());
                toLog();
              }}
            >
              Try again
            </Button>
          </div>
        )}
      </div>

      <p role="status" className="sr-only">
        {sending ? "Thinking…" : said}
      </p>

      {/* Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          chat.send(trap());
          // Send is disabled while a question is out, so it can't hold the focus.
          if (document.activeElement !== boxRef.current) toLog();
        }}
        className={`shrink-0 border-t border-border pt-3 pb-3 sm:pb-4 tight:py-2 ${pad}`}
      >
        {/* Honeypot — visually hidden; real visitors never fill it. */}
        <input
          ref={hpRef}
          type="text"
          name="hp_company"
          tabIndex={-1}
          autoComplete="off"
          aria-hidden="true"
          className="absolute -left-[9999px] h-0 w-0 opacity-0"
        />
        <div className="flex items-end gap-2.5">
          <div className="min-w-0 flex-1">
            <label htmlFor={`cc-input-${variant}`} className="mb-1 block text-[0.9375rem] font-medium tight:sr-only">
              Your question
            </label>
            {/* An iPhone zooms the page in on a box whose text is under 16px, so
                the smaller size is only for a wide screen with a mouse. */}
            <textarea
              ref={boxRef}
              id={`cc-input-${variant}`}
              value={draft}
              onChange={(e) => chat.type(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  chat.send(trap());
                }
              }}
              rows={2}
              maxLength={QUESTION_MAX}
              className="block w-full resize-none rounded-md border border-field bg-white px-3 py-2 text-base leading-snug transition focus:border-foreground focus:outline-none sm:pointer-fine:text-[0.9375rem] tight:h-11"
            />
          </div>
          {!docked && send}
        </div>
        {docked ? (
          // Send follows the box for the keyboard too, ahead of the note.
          <div className="mt-3 flex flex-row-reverse items-center justify-between gap-4">
            {send}
            {note}
          </div>
        ) : (
          <div className="mt-2 cramped:hidden">{note}</div>
        )}
      </form>
    </div>
  );
}

function Bubble({
  role,
  plain = true,
  children,
}: {
  role: Turn["role"];
  // Plain bubbles (user turns, the greeting) preserve newlines with
  // `whitespace-pre-line`. Formatted assistant replies render their own block
  // elements via `FormattedMessage`, so they opt out.
  plain?: boolean;
  children: React.ReactNode;
}) {
  const isUser = role === "user";
  const base = `max-w-[88%] rounded-[14px] px-4 py-3 text-base leading-normal wrap-anywhere ${
    isUser ? "bg-send text-background" : "bg-rule/25"
  }`;
  return (
    <div className={isUser ? "flex justify-end" : "flex justify-start"}>
      <div className={plain ? `${base} whitespace-pre-line` : base}>
        {children}
      </div>
    </div>
  );
}

// --- Lightweight reply formatter -------------------------------------------
// The concierge model emits light Markdown (**bold**, dash lists), bare site
// paths like /inquire and email addresses, and the route puts a call's page at
// Square under its name (src/lib/ai/call-links.ts). Render a safe subset so it reads cleanly and links
// work, instead of showing literal asterisks and dead text. Tables/headings are
// discouraged in the prompt; if one slips through it degrades to plain text.

// Known internal routes that get auto-linked when written as a bare path. The
// allow-list avoids false positives (dates like 6/12/2027 never match).
const ROUTE = "inquire|services|portfolio|faq|book|client|journal|about|questionnaire";
const EMAIL = "[\\w.+-]+@[\\w-]+(?:\\.[\\w-]+)+";
const INLINE_RE = new RegExp(
  // [label](href)                     bare url                internal path
  `\\[([^\\]]+)\\]\\((\\/[^\\s)]+|https?:\\/\\/[^\\s)]+|mailto:[^\\s)]+)\\)|(https?:\\/\\/[^\\s)]+)|(\\/(?:${ROUTE})(?:\\/[\\w-]+)*)` +
    // email address
    `|(${EMAIL})`,
  "g",
);
const MARKDOWN_LINK = /\[([^\]]+)\]\([^\s)]+\)/g;

// An email address with the places it may be broken: before its "@" and its
// dots. The bubble's own rule breaks a piece only where it's still too long.
const breakable = (address: string) =>
  address.split(/(?=[@.])/).map((piece, i) => (
    <Fragment key={i}>
      {i > 0 && <wbr />}
      {piece}
    </Fragment>
  ));

function InlineLink({ href, children }: { href: string; children: React.ReactNode }) {
  const cls = "underline underline-offset-2 hover:opacity-80";
  if (href.startsWith("mailto:")) {
    return (
      <a href={href} className={cls}>
        {typeof children === "string" && children.includes("@") ? breakable(children) : children}
      </a>
    );
  }
  return href.startsWith("/") ? (
    <Link href={href} className={cls}>
      {children}
    </Link>
  ) : (
    // A bare address fills its line and breaks wherever that ends. Words, a
    // call's name say, break between them.
    <a href={href} target="_blank" rel="noopener noreferrer" className={children === href ? `${cls} break-all` : cls}>
      {children}
    </a>
  );
}

// Parse one line: bold what's between `**` pairs, links inside it included.
function renderInline(input: string, keyBase: string): React.ReactNode[] {
  const text = input
    // Unwrap inline-code backticks (models sometimes wrap paths like `/inquire`),
    // and a link's own bold words, whose pair would cut the link in two.
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[\*\*([^\]*]+)\*\*\]/g, "[$1]");
  return text.split(/\*\*([^*]+)\*\*/g).map((part, i) => {
    const key = `${keyBase}-${i}`;
    return i % 2 === 1 ? <strong key={key}>{renderLinks(part, key)}</strong> : <Fragment key={key}>{renderLinks(part, key)}</Fragment>;
  });
}

// Link markdown links, bare URLs, internal paths and email addresses.
function renderLinks(text: string, keyBase: string): React.ReactNode[] {
  const re = new RegExp(INLINE_RE.source, "g");
  const out: React.ReactNode[] = [];
  let last = 0;
  let i = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] && m[2]) {
      out.push(
        <InlineLink key={`${keyBase}-l${i}`} href={m[2]}>
          {m[1]}
        </InlineLink>,
      );
    } else if (m[5]) {
      out.push(
        <InlineLink key={`${keyBase}-l${i}`} href={`mailto:${m[5]}`}>
          {m[5]}
        </InlineLink>,
      );
    } else {
      const raw = m[3] ?? m[4] ?? m[0];
      const href = raw.replace(/[.,!?)]+$/, "");
      out.push(
        <InlineLink key={`${keyBase}-l${i}`} href={href}>
          {href}
        </InlineLink>,
      );
      if (href.length < raw.length) out.push(raw.slice(href.length));
    }
    last = re.lastIndex;
    i++;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function FormattedMessage({ content }: { content: string }) {
  const blocks: React.ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let key = 0;

  const flush = () => {
    if (!list) return;
    const { ordered, items } = list;
    const cls = `${ordered ? "list-decimal" : "list-disc"} pl-5 space-y-1`;
    const children = items.map((it, j) => (
      <li key={j}>{renderInline(it, `k${key}-${j}`)}</li>
    ));
    blocks.push(
      ordered ? (
        <ol key={`k${key++}`} className={cls}>
          {children}
        </ol>
      ) : (
        <ul key={`k${key++}`} className={cls}>
          {children}
        </ul>
      ),
    );
    list = null;
  };

  const pushItem = (ordered: boolean, item: string) => {
    if (list && list.ordered !== ordered) flush();
    (list ??= { ordered, items: [] }).items.push(item);
  };

  for (const raw of content.split("\n")) {
    const line = raw.trim();
    if (!line) {
      flush();
      continue;
    }
    // Drop Markdown table separator rows (|---|---|).
    if (/^\|?[\s:|-]+\|[\s:|-]*$/.test(line)) continue;

    const bullet = line.match(/^[-*]\s+(.*)$/);
    if (bullet) {
      pushItem(false, bullet[1]);
      continue;
    }
    const numbered = line.match(/^\d+\.\s+(.*)$/);
    if (numbered) {
      pushItem(true, numbered[1]);
      continue;
    }
    flush();

    // Headings render as an emphasized line; table content rows degrade to a
    // middot-joined line so they stay readable if the model ignores the rule.
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    let text = heading ? heading[1] : line;
    if (!heading && text.includes("|")) {
      text = text
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .replace(/\s*\|\s*/g, " · ")
        .trim();
    }
    blocks.push(
      <p key={`k${key++}`} className={heading ? "font-medium" : undefined}>
        {renderInline(text, `p${key}`)}
      </p>,
    );
  }
  flush();

  return <div className="space-y-2 break-words">{blocks}</div>;
}

function Dot() {
  return (
    <span className="inline-block h-1.5 w-1.5 rounded-full bg-current animate-pulse" />
  );
}
