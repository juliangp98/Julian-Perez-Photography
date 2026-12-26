"use client";

// Multi-turn concierge chat against /api/concierge, shown in the ConciergeWidget
// popover ("panel") or docked on /faq ("docked"). Both show the one
// conversation in concierge-store.ts, which also asks the questions; the
// greeting is presentational.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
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

export type ConciergeChatProps = {
  inquireHref?: string;
  faqHref?: string;
  variant?: "panel" | "docked";
};

export default function ConciergeChat({
  inquireHref = "/inquire",
  faqHref,
  variant = "panel",
}: ConciergeChatProps) {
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
  useEffect(() => chat.onAnswer((words) => setSaid(words.replace(/\*\*|`/g, ""))), []);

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

  const rootHeight = variant === "docked" ? "h-[28rem]" : "h-full";

  return (
    <div className={`flex flex-col ${rootHeight} min-h-0`}>
      {/* Conversation */}
      <div
        ref={logRef}
        role="log"
        aria-live="off"
        aria-label="Conversation with the booking assistant"
        tabIndex={0}
        className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-3 -outline-offset-2"
      >
        <Bubble role="assistant">{GREETING}</Bubble>

        {turns.length === 0 && (
          <div className="pt-1">
            <p className="text-sm text-muted mb-2">Try asking:</p>
            <div className="flex flex-wrap gap-2">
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
        className="border-t border-border p-3"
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
        <div className="flex items-end gap-2">
          <label htmlFor={`cc-input-${variant}`} className="sr-only">
            Ask a question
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
            placeholder="Ask about services, pricing, or booking…"
            className="flex-1 resize-none rounded-lg border border-border bg-white px-3 py-2 text-base sm:pointer-fine:text-sm focus:outline-none focus:border-foreground transition"
          />
          <Button
            type="submit"
            variant="send"
            size="sm"
            disabled={!draft.trim() || sending}
          >
            Send
          </Button>
        </div>
        {/* One run of words, Start over included: beside the note it would take a
            fifth of the row, and on a small phone the lines that adds come out
            of the conversation. */}
        <p className="mt-2 text-sm leading-snug text-muted">
          AI assistant. Answers may be wrong, so confirm details by{" "}
          <Link href={inquireHref} className="underline underline-offset-2">
            sending an inquiry
          </Link>
          {faqHref ? (
            <>
              {" "}
              or browsing the{" "}
              <Link href={faqHref} className="underline underline-offset-2">
                FAQ
              </Link>
            </>
          ) : null}
          .
          {turns.length > 0 && (
            <>
              {" "}
              <Button
                variant="text"
                size="inline"
                onClick={() => {
                  chat.startOver();
                  setSaid("");
                  toLog();
                }}
              >
                Start over
              </Button>
            </>
          )}
        </p>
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
  const base = isUser
    ? "max-w-[85%] rounded-2xl rounded-br-sm bg-foreground text-background px-3.5 py-2 text-sm"
    : "max-w-[85%] rounded-2xl rounded-bl-sm border border-border bg-background px-3.5 py-2 text-sm";
  return (
    <div className={isUser ? "flex justify-end" : "flex justify-start"}>
      <div className={plain ? `${base} whitespace-pre-line` : base}>
        {children}
      </div>
    </div>
  );
}

// --- Lightweight reply formatter -------------------------------------------
// The concierge model emits light Markdown — **bold**, dash lists, and bare
// site paths like /inquire. Render a safe subset so it reads cleanly and links
// work, instead of showing literal asterisks and dead text. Tables/headings are
// discouraged in the prompt; if one slips through it degrades to plain text.

// Known internal routes that get auto-linked when written as a bare path. The
// allow-list avoids false positives (dates like 6/12/2027 never match).
const ROUTE = "inquire|services|portfolio|faq|book|client|journal|about|questionnaire";
const INLINE_RE = new RegExp(
  // [label](href)                     bare url                internal path
  `\\[([^\\]]+)\\]\\((\\/[^\\s)]+|https?:\\/\\/[^\\s)]+)\\)|(https?:\\/\\/[^\\s)]+)|(\\/(?:${ROUTE})(?:\\/[\\w-]+)*)`,
  "g",
);

function InlineLink({ href, children }: { href: string; children: React.ReactNode }) {
  const cls = "underline underline-offset-2 hover:opacity-80";
  return href.startsWith("/") ? (
    <Link href={href} className={cls}>
      {children}
    </Link>
  ) : (
    // break-all so a long bare URL wraps inside the bubble instead of
    // overflowing its width.
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={`${cls} break-all`}
    >
      {children}
    </a>
  );
}

// Split plain text on `**bold**`, returning text + <strong> nodes.
function renderBold(text: string, keyBase: string): React.ReactNode[] {
  return text
    .split(/\*\*([^*]+)\*\*/g)
    .map((part, i) =>
      i % 2 === 1 ? <strong key={`${keyBase}-b${i}`}>{part}</strong> : part,
    );
}

// Parse one line: link markdown links, bare URLs, and internal paths; bold the
// rest.
function renderInline(input: string, keyBase: string): React.ReactNode[] {
  // Unwrap inline-code backticks (models sometimes wrap paths like `/inquire`).
  const text = input.replace(/`([^`]+)`/g, "$1");
  const re = new RegExp(INLINE_RE.source, "g");
  const out: React.ReactNode[] = [];
  let last = 0;
  let i = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last)
      out.push(...renderBold(text.slice(last, m.index), `${keyBase}-t${i}`));
    if (m[1] && m[2]) {
      out.push(
        <InlineLink key={`${keyBase}-l${i}`} href={m[2]}>
          {m[1]}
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
  if (last < text.length)
    out.push(...renderBold(text.slice(last), `${keyBase}-tE`));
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
