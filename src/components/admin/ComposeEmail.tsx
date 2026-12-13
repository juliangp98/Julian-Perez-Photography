"use client";

// Compose a pipeline email on a project: pick a template, it prefills from the
// project's info (with `[brackets]` for the bits to complete), edit freely, then
// Send (branded, via /api/admin/send-email) or Copy (paste into your own mail).
// With AI, "Draft with AI" writes the template, or with none a reply to the
// client's newest message, from the whole project (/api/admin/draft-email);
// a send says when the text began as an AI draft, so it never becomes a
// sample of Julian's own writing.
// The panel says up front what sending the template does to the project (its
// status, follow-up, date hold) and confirms what moved once it has gone.
// One conversation per project: once the thread has a subject, the email goes
// as "Re: <thread subject>" (shown read-only) unless the New subject switch is
// on, when it goes under the template's or a typed subject and starts a new
// conversation. When the conversation's subject moved after the page was
// drawn, the send goes under the newer one and the panel says so.
//
// It goes To the client and the partner (named read-only above the Cc), and
// Cc the project's saved list, which can be changed for this send. An
// address added here can be kept on the project (its own checkbox, confirmed
// before the send, saved after it, and the client emailed about it); one
// that isn't kept has its replies held. A second photographer can be copied
// once, never kept. With anyone in Cc the questionnaire link goes without
// the project's key, so the panel fills templates from the unkeyed token set
// and the body follows the chips: adding the first one swaps the keyed
// questionnaire text still in it for the unkeyed, and taking the last one off
// swaps it back, leaving what Julian wrote himself alone.

import { useEffect, useState } from "react";
import Select from "@/components/ui/fields/Select";
import { useRouter } from "next/navigation";
import {
  EMAIL_TEMPLATES,
  GROUPED_TEMPLATES,
  STEER_MAX,
  fillTemplate,
  unfilledParts,
  type EmailTemplate,
} from "@/lib/email/email-pipeline";
import { statusTitle } from "@/lib/labels";
import { formatHumanDate } from "@/lib/field-format";
import { listOf, notMovedLine, planEffectsLine, type SendEffectsPlan } from "@/lib/email/send-effects";
import { inputClass } from "@/components/ui/fields/Field";
import EmailListField from "@/components/ui/fields/EmailListField";
import { composeDraft } from "@/components/admin/compose-draft";
import { COMPOSE_BODY_ID } from "@/components/admin/ComposeBar";
import { normalizeEmail } from "@/lib/field-format";
import { CC_FULL, CC_MAX } from "@/lib/people-limits";
import Button from "@/components/ui/Button";
import CopyButton from "@/components/ui/CopyButton";
import FormStatus from "@/components/ui/FormStatus";

type Status = "idle" | "drafting" | "drafted" | "sending" | "sent" | "error";

// Why a reply with no template wasn't drafted, by the route's reason.
const NOTHING_TO_ANSWER: Record<string, string> = {
  "nothing-to-answer": "There's no message from the client to answer yet. Pick a template, or add a steer.",
  answered: "You've answered their last message. Pick a template, or add a steer.",
  inquiry: "Their inquiry is answered with the Inquiry reply template, which also moves the project on. Pick it, or add a steer.",
};

// Why a reply wasn't drafted while the client's newest email is held.
const heldLine = (first: string) =>
  `${first}'s newest reply is held. Check it on the thread and confirm it, or add a steer.`;

const input = `${inputClass} text-sm`;

// A subject as two are compared: its runs of spaces as one.
const oneLine = (subject: string) => subject.replace(/\s+/g, " ").trim();


type Moved = {
  status?: string;
  followUpAt?: string;
  followUpNote?: string;
  holdUntil?: string;
  followUpCleared?: boolean;
};

// What became of an address kept on the project, as the route answers it.
type KeptAnswer = { email: string; saved: boolean; notice: "sent" | "failed" | "none"; reason?: string };

// A reason as the end of a sentence.
const ending = (reason: string) => (/[.!?]$/.test(reason) ? reason : `${reason}.`);

// `from` replaced with `to` wherever it stands whole: never where it runs on
// into a longer link (the bare questionnaire link is the start of the keyed
// one).
function swap(text: string, from?: string, to?: string): string {
  if (!from || !to || from === to) return text;
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`${escaped}(?![\\w&=%-])`, "g"), () => to);
}

// The questionnaire templates' lead with the link after it, as they write
// them, when the set has both.
function leadWithLink(set: Record<string, string | undefined>): string | undefined {
  return set.questionnaireLead && set.questionnaireUrl
    ? `${set.questionnaireLead} ${set.questionnaireUrl}`
    : undefined;
}

// The body as the chips have it: with anyone in Cc, the keyed set's
// questionnaire text still in it becomes the unkeyed set's; with nobody, the
// reverse. Swapped in order: the nudge (which holds the link), the lead with
// its link, then the link standing alone. The unkeyed lead ("Here it is:") is
// everyday wording a sentence of Julian's or a draft's may hold, so it only
// goes with its link. With a Cc, the keyed lead goes wherever it stands, so
// no copy promises a form that's already filled in. Text that was changed by
// hand isn't touched.
function following(
  text: string,
  copied: boolean,
  keyed: Record<string, string | undefined>,
  unkeyed: Record<string, string | undefined>,
): string {
  const [from, to] = copied ? [keyed, unkeyed] : [unkeyed, keyed];
  const pairs: [string | undefined, string | undefined][] = [
    [from.questionnaireNudge, to.questionnaireNudge],
    [leadWithLink(from), leadWithLink(to)],
    ...(copied ? [[keyed.questionnaireLead, unkeyed.questionnaireLead] as [string | undefined, string | undefined]] : []),
    [from.questionnaireUrl, to.questionnaireUrl],
  ];
  return pairs.reduce((t, [a, b]) => swap(t, a, b), text);
}

// What the send changed, in a line after "Sent to the client."
function movedLine(moved?: Moved): string {
  if (!moved) return "";
  const parts: string[] = [];
  if (moved.status) parts.push(`Now ${statusTitle(moved.status)}.`);
  if (moved.holdUntil) parts.push(`Date held until ${formatHumanDate(moved.holdUntil)}.`);
  if (moved.followUpAt) {
    parts.push(`Follow-up on ${formatHumanDate(moved.followUpAt)}: ${moved.followUpNote}.`);
  }
  if (moved.followUpCleared) parts.push("Follow-up cleared.");
  return parts.join(" ");
}

export default function ComposeEmail({
  projectId,
  context,
  unkeyedContext = context,
  toNames = [],
  savedCc = [],
  photographers = [],
  sendPlans = {},
  hasEmail,
  aiEnabled = false,
  initialTemplateId,
  initialSteer,
  handoff,
  threadSubject,
  clientFirst = "The client",
}: {
  // Opens on this template (and AI steer), as linked from triage or the
  // project's next step.
  initialTemplateId?: string;
  initialSteer?: string;
  // The hand-off this opening of the panel came from (the template and link
  // in the address, NO_HANDOFF for none). What's typed and not sent
  // is kept under it while the page stays loaded (compose-draft.ts).
  handoff: string;
  projectId: string;
  context: Record<string, string | undefined>;
  // The tokens for an email with anyone in Cc: form links without the key
  // (emailTokens with keyed: false).
  unkeyedContext?: Record<string, string | undefined>;
  // Who it goes To, by first name: the client, then the partner.
  toNames?: string[];
  // The project's saved Cc list, which the chips start from.
  savedCc?: string[];
  // The project's second photographers' addresses: one can be copied, but
  // not kept.
  photographers?: string[];
  // What sending each template would do to this project, by template id.
  sendPlans?: Record<string, SendEffectsPlan>;
  hasEmail: boolean;
  // When true, an "Draft with AI" affordance is offered; otherwise the panel is
  // the static template picker. Mirrors the server's AI configuration.
  aiEnabled?: boolean;
  // The conversation's subject, without "Re:", when the thread has one.
  threadSubject?: string;
  // How the panel names the client (their first name, else their address
  // before "@").
  clientFirst?: string;
}) {
  const router = useRouter();
  // The tokens for one template, from the set the chips call for: the
  // project's, plus the hold this template would start when none is running.
  const tokensFor = (t: EmailTemplate, copied: boolean) => {
    const set = copied ? unkeyedContext : context;
    const hold = sendPlans[t.id]?.hold;
    return set.holdUntil || !hold ? set : { ...set, holdUntil: formatHumanDate(hold) };
  };
  const initial = EMAIL_TEMPLATES.find((t) => t.id === initialTemplateId);
  // An email left unsent here earlier comes back as it was.
  const [{ handoff: resumedAs, draft: kept }] = useState(() => composeDraft.resume(projectId, handoff));
  // The hand-off what's typed here is kept under.
  const [keepAs, setKeepAs] = useState(resumedAs);
  // The Cc chips as edited here; null follows the project's saved list.
  const [ccOwn, setCcOwn] = useState<string[] | null>(kept?.cc ?? null);
  const chips = ccOwn ?? savedCc;
  // The chips ticked to keep on the project.
  const [keep, setKeep] = useState<string[]>(kept?.cc ? (kept.keep ?? []) : []);
  const [templateId, setTemplateId] = useState(kept?.templateId ?? initial?.id ?? "");
  const [subject, setSubject] = useState(
    kept?.subject ?? (initial ? fillTemplate(initial.subject, tokensFor(initial, chips.length > 0)) : ""),
  );
  // The body follows the chips from the first draw, a kept email included.
  const [firstBody] = useState(() => {
    const text = kept?.body ?? (initial ? fillTemplate(initial.body, tokensFor(initial, chips.length > 0)) : "");
    return following(text, chips.length > 0, context, unkeyedContext);
  });
  const [body, setBody] = useState(firstBody);
  const [instructions, setInstructions] = useState(
    kept?.instructions ?? (initial ? (initialSteer ?? "") : ""),
  );
  // Whether the owner has changed anything since it opened: only then is
  // there something to keep, and an untouched panel opens afresh from the
  // project as it is next time.
  const [touched, setTouched] = useState(!!kept);
  const [status, setStatus] = useState<Status>("idle");
  const [message, setMessage] = useState("");
  const [sentNote, setSentNote] = useState("");
  const [notMovedNote, setNotMovedNote] = useState("");
  // One key per version of the message: a retry or double click of the same
  // text sends once, and any edit makes it a new message (a kept email whose
  // body moved with the chips included).
  const [sendKey, setSendKey] = useState(() =>
    kept?.sendKey && kept.body === firstBody ? kept.sendKey : crypto.randomUUID(),
  );
  const newVersion = () => setSendKey(crypto.randomUUID());
  // Whether the text began as an AI draft: the send records it, so the
  // drafter never takes it for Julian's own writing.
  const [aiDrafted, setAiDrafted] = useState(kept?.aiDrafted ?? false);
  // The New subject switch, kept with the email.
  const [newSubject, setNewSubject] = useState(kept?.newSubject ?? false);
  // The subject the last send went under, when it wasn't the one shown here
  // (the conversation's moved since the page was drawn).
  const [sentAs, setSentAs] = useState("");
  // Whether the typed subject is the one it goes under: always with no
  // thread subject, else only with the switch on.
  const ownSubject = !threadSubject || newSubject;
  const shownSubject = ownSubject ? subject : `Re: ${threadSubject}`;
  // A hand-off (#compose) can come from another tab of the page, where the
  // panel wasn't on screen to scroll to, so it brings itself into view.
  useEffect(() => {
    if (window.location.hash === "#compose") document.getElementById("compose")?.scrollIntoView();
  }, []);
  // What the route answered about each address kept on the project.
  const [keptAnswers, setKeptAnswers] = useState<KeptAnswer[]>([]);
  // Who the last send went to, after "Sent to the client."
  const [sentTo, setSentTo] = useState("");
  // Keep what's been changed for coming back to; a send clears it.
  useEffect(() => {
    if (touched) {
      composeDraft.set(projectId, keepAs, {
        templateId,
        subject,
        body,
        instructions,
        sendKey,
        aiDrafted,
        newSubject,
        ...(ccOwn ? { cc: ccOwn, keep } : {}),
      });
    }
  }, [touched, projectId, keepAs, templateId, subject, body, instructions, sendKey, aiDrafted, newSubject, ccOwn, keep]);

  const same = (a: string, b: string) => normalizeEmail(a) === normalizeEmail(b);
  const isSaved = (a: string) => savedCc.some((c) => same(c, a));
  const isPhotographer = (a: string) => photographers.some((c) => same(c, a));
  // The chips that can be kept: added here, and not a second photographer.
  const keepable = chips.filter((a) => !isSaved(a) && !isPhotographer(a));
  const keeping = keepable.filter((a) => keep.some((k) => same(k, a)));

  // A change to the chips: a new message, and the body follows them.
  function setChips(next: string[]) {
    setTouched(true);
    setCcOwn(next);
    setKeep((k) => k.filter((a) => next.some((c) => same(c, a))));
    setBody((b) => following(b, next.length > 0, context, unkeyedContext));
    newVersion();
  }

  // Picking a template shows the email left unsent on it, if there is one;
  // otherwise its fresh fill, which is kept only once it's changed, so
  // looking through the templates never replaces the email being written.
  function pick(id: string) {
    setTemplateId(id);
    setStatus("idle");
    const left = composeDraft.peek(projectId);
    if (left && left.draft.templateId === id) {
      const leftChips = left.draft.cc ?? savedCc;
      const leftBody = following(left.draft.body, leftChips.length > 0, context, unkeyedContext);
      setSubject(left.draft.subject);
      setBody(leftBody);
      setInstructions(left.draft.instructions);
      setSendKey(leftBody === left.draft.body ? left.draft.sendKey : crypto.randomUUID());
      setAiDrafted(left.draft.aiDrafted ?? false);
      setNewSubject(left.draft.newSubject ?? false);
      setCcOwn(left.draft.cc ?? null);
      setKeep(left.draft.cc ? (left.draft.keep ?? []) : []);
      setKeepAs(left.handoff);
      setTouched(true);
      return;
    }
    setTouched(false);
    setKeepAs(handoff);
    newVersion();
    setAiDrafted(false);
    setNewSubject(false);
    const t = EMAIL_TEMPLATES.find((x) => x.id === id);
    setSubject(t ? fillTemplate(t.subject, tokensFor(t, chips.length > 0)) : "");
    setBody(t ? fillTemplate(t.body, tokensFor(t, chips.length > 0)) : "");
  }

  async function draft() {
    if (status === "drafting") return;
    setStatus("drafting");
    setMessage("");
    try {
      const res = await fetch("/api/admin/draft-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          templateId: templateId || undefined,
          instructions: instructions.trim() || undefined,
          cc: chips.length > 0 || undefined,
        }),
      });
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (data.drafted) {
        setTouched(true);
        // A template draft's subject is the New subject value; a reply on a
        // thread with a subject goes under it, so the typed one stays.
        if (templateId || !threadSubject) setSubject(data.subject);
        setBody(data.body);
        newVersion();
        setAiDrafted(true);
        setStatus("drafted");
      } else if (data.reason === "held") {
        setMessage(heldLine(typeof data.who === "string" && data.who ? data.who : clientFirst));
        setStatus("error");
      } else if (data.reason && NOTHING_TO_ANSWER[data.reason as string]) {
        setMessage(NOTHING_TO_ANSWER[data.reason as string]);
        setStatus("error");
      } else {
        // AI not configured or no record resolved — keep the static fill.
        setStatus("idle");
      }
    } catch {
      setStatus("error");
    }
  }

  async function send() {
    if ((ownSubject && !subject.trim()) || !body.trim() || status === "sending") return;
    // Anything still in brackets (an unfilled token, a template's prompt, a
    // placeholder the AI left) is filled in before it goes. The thread's own
    // subject went out already, so only a typed one is checked.
    const unfilled = unfilledParts(`${ownSubject ? subject : ""}\n${body}`);
    if (unfilled.length) {
      setMessage(`Fill these in first: ${unfilled.join(", ")}.`);
      setStatus("error");
      return;
    }
    // Keeping an address emails the client about it, so it's asked first.
    // Each kept address gets its own email.
    if (
      keeping.length &&
      !window.confirm(
        `${listOf(keeping)} will be copied on your emails from the site, and ${clientFirst} gets ${keeping.length > 1 ? "a separate email about each of them" : "an email naming them"}.`,
      )
    ) {
      return;
    }
    setStatus("sending");
    setMessage("");
    setSentNote("");
    setNotMovedNote("");
    setSentAs("");
    setSentTo("");
    setKeptAnswers([]);
    try {
      const res = await fetch("/api/admin/send-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          templateId: templateId || undefined,
          ...(ownSubject ? { subject } : {}),
          newSubject: !!threadSubject && newSubject,
          body,
          idempotencyKey: sendKey,
          aiDrafted: aiDrafted || undefined,
          // An unedited list is the project's saved one, read at send time.
          ...(ccOwn ? { cc: ccOwn } : {}),
          ...(keeping.length ? { keep: keeping } : {}),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage(json.error || "Couldn't send. Try again.");
        setStatus("error");
        return;
      }
      if (!json.sent) {
        setMessage(json.note || "Not sent.");
        setStatus("error");
        return;
      }
      setSentNote(movedLine(json.moved));
      setNotMovedNote(notMovedLine("The email went", json.notMoved));
      const ccSent: string[] = Array.isArray(json.cc) ? json.cc : [];
      if (typeof json.names === "string" && json.names) {
        setSentTo(`To ${json.names}${ccSent.length ? `, Cc ${ccSent.join(", ")}` : ""}.`);
      }
      setKeptAnswers(Array.isArray(json.kept) ? json.kept : []);
      if (typeof json.subject === "string" && oneLine(json.subject) !== oneLine(shownSubject)) {
        setSentAs(json.subject);
      }
      // What was sent is gone from the kept email; one kept on another
      // template stays for later.
      if (touched || composeDraft.peek(projectId)?.draft.templateId === templateId) {
        composeDraft.clear(projectId);
      }
      setTouched(false);
      setStatus("sent");
      newVersion();
      setAiDrafted(false);
      // The next email starts from the project's list again, which now holds
      // what was kept.
      setCcOwn(null);
      setKeep([]);
      // A new subject has become the conversation's, so the next email goes
      // on it.
      setNewSubject(false);
      router.refresh();
    } catch {
      setMessage("Couldn't reach the site. Check your connection and try again.");
      setStatus("error");
    }
  }

  const effects = templateId ? planEffectsLine(sendPlans[templateId]) : "";
  // The line after a send: who it went to, what moved, and each address kept.
  const keptOk = keptAnswers
    .filter((k) => k.saved && k.notice !== "failed")
    .map((k) =>
      k.notice === "sent" ? `Kept ${k.email} on the project. ${clientFirst} was emailed about it.` : `Kept ${k.email} on the project.`,
    );
  const keptProblems = keptAnswers.flatMap((k) =>
    !k.saved
      ? [`${k.email} wasn't kept: ${ending(k.reason ?? "Couldn't save it. Add it on the Details tab")}`]
      : k.notice === "failed"
        ? [`Kept ${k.email}. The email to ${clientFirst} didn't go (${k.reason ?? "it wasn't sent"}). Tell them yourself.`]
        : [],
  );
  const sentLine = ["Sent to the client.", sentTo, sentNote, ...keptOk].filter(Boolean).join(" ");

  return (
    <div className="space-y-4">
      <Select
        value={templateId}
        onChange={(e) => pick(e.target.value)}
        aria-label="Email template"
        className="text-sm"
      >
        <option value="">No template: write your own</option>
        {GROUPED_TEMPLATES.map((g) => (
          <optgroup key={g.stage} label={statusTitle(g.stage)}>
            {g.items.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </optgroup>
        ))}
      </Select>

      {/* With no template, a plain email: a reply in the conversation. */}
      <>
        {aiEnabled && (
          <div className="rounded-lg border border-border bg-white p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm font-medium">
                {templateId ? "Personalize this with AI" : "Draft a reply with AI"}
              </p>
              <Button
                variant="secondary"
                size="sm"
                onClick={draft}
                loading={status === "drafting"}
                loadingLabel="Drafting…"
              >
                Draft with AI
              </Button>
            </div>
            <input
              value={instructions}
              onChange={(e) => {
                setTouched(true);
                setInstructions(e.target.value);
              }}
              placeholder="Optional steer, e.g. “mention the rain backup plan”, “warmer tone”"
              aria-label="Extra instructions for the AI draft"
              maxLength={STEER_MAX}
              className={input}
            />
            <p className="text-xs text-muted">
              {templateId
                ? "Rewrites the template from this project’s details in your voice."
                : "Answers the client’s latest message, or writes what your steer asks, from this project’s details, in your voice."}{" "}
              It never sends. You always review and edit first.
            </p>
          </div>
        )}
        {toNames.length > 0 && <p className="text-sm">To: {toNames.join(", ")}</p>}
        <EmailListField
          id="compose-cc"
          label="Cc"
          help="Starts from the project's Cc list. A change here is for this email only, unless you keep the address on the project."
          values={chips}
          onAdd={(address) => {
            setChips([...chips, address]);
            return true;
          }}
          onRemove={(address) => setChips(chips.filter((c) => !same(c, address)))}
          max={CC_MAX}
          fullMessage={CC_FULL}
          chipExtra={(address) =>
            isPhotographer(address) ? (
              <p className="mt-1 text-xs text-muted">
                A second photographer on this project. Their replies come to you only.
              </p>
            ) : isSaved(address) ? null : (
              <label className="mt-2 flex items-center gap-2 text-sm text-muted">
                <input
                  type="checkbox"
                  checked={keep.some((k) => same(k, address))}
                  onChange={(e) => {
                    // Keep changes what's saved after the send, not the
                    // email, so the send key stays: a retry after an answer
                    // that never came back still sends once.
                    setTouched(true);
                    setKeep((k) =>
                      e.target.checked ? [...k.filter((a) => !same(a, address)), address] : k.filter((a) => !same(a, address)),
                    );
                  }}
                  aria-describedby="compose-cc-keep-hint"
                />
                Keep {address} on this project
              </label>
            )
          }
        />
        {keepable.length > 0 && (
          <p id="compose-cc-keep-hint" className="text-xs text-muted">
            If you don&rsquo;t keep it, their replies are held for you to check.
          </p>
        )}
        {chips.length > 0 && (
          <div className="space-y-1 text-xs text-muted">
            <p>Everyone in Cc gets this email and its links.</p>
            <p>
              With a Cc, the questionnaire link opens without {clientFirst}&rsquo;s details. They get the
              filled-in form in their portal.
            </p>
          </div>
        )}
        {ownSubject ? (
          <input
            value={subject}
            onChange={(e) => {
              setTouched(true);
              setSubject(e.target.value);
              newVersion();
            }}
            placeholder={threadSubject ? "New subject" : "Subject"}
            aria-label="Subject"
            className={input}
          />
        ) : (
          <input value={shownSubject} readOnly aria-label="Subject" className={`${input} bg-background text-muted`} />
        )}
        {threadSubject && (
          <label className="flex items-center gap-2 text-sm text-muted">
            <input
              type="checkbox"
              checked={newSubject}
              onChange={(e) => {
                setTouched(true);
                setNewSubject(e.target.checked);
                newVersion();
              }}
            />
            New subject
            <span className="text-xs">(starts a new conversation in their inbox)</span>
          </label>
        )}
        <textarea
          value={body}
          onChange={(e) => {
            setTouched(true);
            setBody(e.target.value);
            newVersion();
          }}
          rows={14}
          id={COMPOSE_BODY_ID}
          aria-label="Email body"
          className={`${input} font-sans leading-relaxed`}
        />
        {status === "drafted" && (
          <p className="text-xs text-accent">
            AI draft. Review and edit before sending.
          </p>
        )}
        <p className="text-xs text-muted">
          Anything in <code>[brackets]</code> has to be filled in before it
          sends. It goes to everyone in To and Cc in your branded layout, you
          get a copy, and it joins the thread.
        </p>
        {effects && <p className="text-xs text-muted">{effects}</p>}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            onClick={send}
            disabled={!hasEmail || (ownSubject && !subject.trim()) || !body.trim()}
            loading={status === "sending"}
            loadingLabel="Sending…"
          >
            Send to client
          </Button>
          <CopyButton text={`Subject: ${shownSubject}\n\n${body}`} />
          {!hasEmail && (
            <span className="text-xs text-muted">
              No email on file for this client.
            </span>
          )}
          <FormStatus
            state={status === "sent" ? "ok" : status}
            ok={sentLine}
            error={message || "Something went wrong. Try again."}
          />
          {status === "sent" &&
            keptProblems.map((line) => <FormStatus key={line} state="error" error={line} className="basis-full" />)}
          {status === "sent" && sentAs && (
            <FormStatus state="ok" ok={`Sent as "${sentAs}", on the conversation.`} className="basis-full" />
          )}
          {status === "sent" && notMovedNote && (
            <FormStatus state="error" error={notMovedNote} className="basis-full" />
          )}
        </div>
      </>
    </div>
  );
}
