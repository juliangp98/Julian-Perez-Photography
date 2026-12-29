"use client";

// The part of the drafter that starts a journal post from a project
// (src/lib/journal-offer.ts): which one, that session alone or its whole
// booking, and for each session the facts a post can mention, each with its
// tick, the town, and under "More you can include" his notes, their answers and
// what they wrote, in their exact words with nothing ticked. When no draft can be
// made yet, a line for each thing in the way says why, with a link that opens
// beside the page to where it's put right, and "Check again" reads the project
// afresh with what he typed still there.
//
// A tick is kept by its session, the thing and a fingerprint of the words it was
// made beside, for this page alone. When the page is read again and the words
// have changed, the tick is off and the new ones show.

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import Label from "@/components/ui/Label";
import Panel from "@/components/ui/Panel";
import TextField from "@/components/ui/fields/TextField";
import { textLink } from "@/components/ui/tab-look";
import {
  MORE_MAX,
  POST_REFUSAL,
  TOWN_MAX,
  flagLine,
  readsOf,
  stopLine,
  type LimitLine,
  type PostFact,
  type PostFlag,
  type PostSession,
  type PostStart,
  type PostWords,
  type Tick,
} from "@/lib/journal-words";

const NO_SESSIONS: PostSession[] = [];
const idOf = (session: string, { key, print }: Tick) => `${session} ${key} ${print}`;
const tickOf = ({ key, print }: Tick): Tick => ({ key, print });
const wordsOf = (session: PostSession) => session.more.flatMap((g) => g.items);

// What's ticked and typed for a post from this project, and what a draft of it
// posts. `lines` is what he wrote under "How did it go?".
export function useProjectPost(start: PostStart | undefined, lines: string) {
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const [towns, setTowns] = useState<Record<string, string>>({});
  const sessions = start?.sessions ?? NO_SESSIONS;
  const factOn = (session: PostSession, fact: PostFact) => ticked[idOf(session.id, fact)] ?? fact.on;
  const wordsOn = (session: PostSession, words: PostWords) => ticked[idOf(session.id, words)] ?? false;
  const more = sessions.flatMap((s) => wordsOf(s).filter((w) => wordsOn(s, w)));
  const tooMuch = readsOf(more, lines, Math.max(1, sessions.length)) > MORE_MAX;
  return {
    towns,
    setTown: (session: string, town: string) => setTowns((t) => ({ ...t, [session]: town })),
    factOn,
    wordsOn,
    tooMuch,
    typed: Object.values(towns).some((town) => town.trim()),
    // His own lines, or something that tells how it went.
    ready: !!start?.ready && !tooMuch && (!!lines.trim() || more.some((w) => w.says)),
    tick: (session: PostSession, thing: Tick, on: boolean) => setTicked((t) => ({ ...t, [idOf(session.id, thing)]: on })),
    post: (postType: string) => ({
      kind: "project",
      project: start?.id,
      all: !!start?.booking?.all,
      postType: postType || undefined,
      sessions: sessions.map((s) => ({
        id: s.id,
        facts: s.facts.filter((f) => factOn(s, f)).map(tickOf),
        more: wordsOf(s).filter((w) => wordsOn(s, w)).map(tickOf),
        town: towns[s.id]?.trim() || undefined,
      })),
      lines: lines.trim() || undefined,
    }),
  };
}

export type ProjectPost = ReturnType<typeof useProjectPost>;

// Limits they gave, or he noted, in the words they were given.
export function Limits({ lines, title }: { lines: readonly LimitLine[]; title: string }) {
  if (!lines.length) return null;
  return (
    <Panel surface="background">
      <p className="font-medium">{title}</p>
      <dl className="mt-2 space-y-2">
        {lines.map((line, i) => (
          <div key={i}>
            <dt className="text-[0.9375rem] text-muted">{line.label}</dt>
            <dd className="whitespace-pre-line wrap-anywhere">{line.text}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}

// What the check found in a draft, all of it, to look at before it's posted.
export function Flags({ flags }: { flags: readonly PostFlag[] }) {
  if (!flags.length) return null;
  return (
    <div role="status">
      <ul className="space-y-1.5 border-l-2 border-accent pl-4">
        {flags.map((flag) => (
          <li key={flag.says} className="wrap-anywhere">
            {flagLine(flag)}
            <span className="text-muted">{` Look for: ${flag.found.join("; ")}`}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const box = "mt-0.75 size-4.5 shrink-0 accent-foreground";
const row = "flex min-h-11 cursor-pointer items-start gap-3 py-2.5";

function Words({ id, item, on, onChange }: { id: string; item: PostWords; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <li className="py-1">
      {item.ask && (
        <p id={`${id}-ask`} className="pt-2 font-medium">
          {item.ask}
        </p>
      )}
      <label className={row}>
        <input
          type="checkbox"
          id={id}
          checked={on}
          onChange={(e) => onChange(e.target.checked)}
          aria-labelledby={`${id}-name`}
          aria-describedby={`${item.ask ? `${id}-ask ` : ""}${id}-words`}
          className={box}
        />
        <span className="min-w-0 wrap-anywhere">
          <span id={`${id}-name`} className="block text-[0.9375rem] text-muted">
            {item.label}
          </span>
          <span id={`${id}-words`} className="block whitespace-pre-line">
            {item.text}
          </span>
        </span>
      </label>
    </li>
  );
}

// One session: its facts, its town, and what's private to it. On its own its
// facts stand under the part's title, and one of several under its name.
function Session({ session, post, n, alone }: { session: PostSession; post: ProjectPost; n: number; alone: boolean }) {
  const id = `cd-${n}`;
  const count = wordsOf(session).filter((w) => post.wordsOn(session, w)).length;
  return (
    <fieldset aria-describedby={alone ? "cd-mention-help" : undefined} className={alone ? undefined : "border-t border-border pt-4"}>
      <legend className={alone ? "sr-only" : "float-left mb-1 w-full font-medium wrap-anywhere"}>
        {alone ? "What the post can mention" : session.name}
      </legend>
      <div className="clear-both space-y-5">
        <div>
          <ul>
            {session.facts.map((fact) => (
              <li key={fact.key}>
                <label className={row}>
                  <input
                    type="checkbox"
                    checked={post.factOn(session, fact)}
                    onChange={(e) => post.tick(session, fact, e.target.checked)}
                    className={box}
                  />
                  <span className="min-w-0 wrap-anywhere">
                    <span className="text-muted">{fact.label}:</span> {fact.value}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {session.placeNote && <p className="py-2.5 text-[0.9375rem] text-muted">{session.placeNote}</p>}
        </div>
        <TextField
          id={`${id}-town`}
          label={
            <>
              Town <span className="text-muted font-normal">(optional)</span>
            </>
          }
          value={post.towns[session.id] ?? ""}
          onChange={(town) => post.setTown(session.id, town)}
          maxLength={TOWN_MAX}
          help="At their home? Leave the town out, or name the area, like Northern Virginia."
        />
        {session.more.length > 0 && (
          <details className="border-y border-border">
            <summary className="min-h-11 cursor-pointer py-3 wrap-anywhere">
              <span className="font-medium">More you can include</span>
              <span className="ml-3 text-[0.9375rem] text-muted">{count ? `${count} ticked` : "Nothing ticked"}</span>
            </summary>
            <p className="pb-3 text-[0.9375rem] text-muted">
              Private until you tick it. What you tick goes to the AI, which retells it. Most phone numbers, emails,
              addresses and prices are taken out, so read each one.
            </p>
            {session.more.map((group, g) => (
              <section key={group.title} aria-labelledby={`${id}-group-${g}`} className="pb-4">
                <Label as="h3" id={`${id}-group-${g}`} tone="gold" className="mt-2">
                  {group.title}
                </Label>
                <ul className="divide-y divide-border">
                  {group.items.map((item) => (
                    <Words
                      key={item.key}
                      id={`${id}-more-${item.key}`}
                      item={item}
                      on={post.wordsOn(session, item)}
                      onChange={(on) => post.tick(session, item, on)}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </details>
        )}
      </div>
    </fieldset>
  );
}

// What's in the way of a draft, and reading the project again once it's put
// right in the tab that opened beside this one.
function Stops({ start, onCheck }: { start: PostStart; onCheck: () => void }) {
  const router = useRouter();
  const [checking, startChecking] = useTransition();
  const said = JSON.stringify(start.stops);
  const [checked, setChecked] = useState("");
  return (
    <div className="space-y-3">
      {/* Read out when a check brings another reason. */}
      <div role="status">
        <ul className="space-y-3" role="list">
          {start.stops.map((stop) => (
            <li key={stopLine(stop)}>
              <p>{stopLine(stop)}</p>
              {stop.fix && (
                <Button href={stop.fix.href} external variant="text">
                  {stop.fix.label}
                  <span className="sr-only"> (opens in a new tab)</span>
                </Button>
              )}
            </li>
          ))}
        </ul>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="second"
          loading={checking}
          loadingLabel="Checking…"
          onClick={() => {
            setChecked(said);
            onCheck();
            startChecking(() => router.refresh());
          }}
        >
          Check again
        </Button>
        <FormStatus state={!checking && checked === said ? "ok" : "idle"} ok="Nothing has changed yet." />
      </div>
    </div>
  );
}

export default function ProjectPostFields({
  start,
  post,
  busy,
  otherDraft,
  onScope,
}: {
  start: PostStart;
  post: ProjectPost;
  // Its sessions are being read, or a draft is being written.
  busy: boolean;
  // There's a draft about the other choice, this session or the whole booking.
  otherDraft: boolean;
  // This session alone, or its whole booking.
  onScope: (all: boolean) => void;
}) {
  const alone = start.sessions.length < 2;
  // Once a check finds it ready, the button he pressed is gone, so the focus goes
  // to what took its place.
  const mention = useRef<HTMLHeadingElement>(null);
  const checked = useRef(false);
  useEffect(() => {
    if (!start.ready || !checked.current) return;
    checked.current = false;
    mention.current?.focus();
  }, [start.ready]);
  return (
    <div className="space-y-5">
      <p className="wrap-anywhere">
        From{" "}
        <a href={start.href} target="_blank" rel="noreferrer" className={textLink}>
          {start.name}
        </a>
      </p>
      {start.booking && (
        <div className="space-y-2">
          <div role="group" aria-label="How much of the booking" className="flex flex-wrap gap-3">
            {[false, true].map((all) => (
              <Button
                key={String(all)}
                variant="choice"
                size="sm"
                pressed={start.booking?.all === all}
                disabled={busy}
                onClick={() => {
                  checked.current = false;
                  onScope(all);
                }}
              >
                {all ? `All ${start.booking?.count} sessions` : "This session"}
              </Button>
            ))}
          </div>
          {otherDraft && (
            <p className="text-[0.9375rem] text-muted">
              {`Your draft about ${start.booking.all ? "this session" : `all ${start.booking.count} sessions`} is kept for when you switch back.`}
            </p>
          )}
        </div>
      )}
      {!start.ready && <Stops start={start} onCheck={() => (checked.current = true)} />}
      <Limits lines={start.limits} title={start.ready ? "Limits to keep to" : "What was said about sharing"} />
      {start.ready && (
        <>
          <div>
            <h3 ref={mention} tabIndex={-1} className="font-serif text-xl">
              What the post can mention
            </h3>
            <p id="cd-mention-help" className="mt-1 text-[0.9375rem] text-muted">
              Untick anything you&rsquo;d rather leave out. Nothing else from the project is used unless you tick it
              below.
            </p>
          </div>
          {start.sessions.map((session, i) => (
            <Session key={session.id} session={session} post={post} n={i} alone={alone} />
          ))}
          {post.tooMuch && (
            <p role="status" className="text-danger">
              {POST_REFUSAL.tooMuch}
            </p>
          )}
        </>
      )}
    </div>
  );
}
