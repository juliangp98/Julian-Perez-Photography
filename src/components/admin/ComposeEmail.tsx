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
import { notMovedLine, planEffectsLine, type SendEffectsPlan } from "@/lib/email/send-effects";
import { inputClass } from "@/components/ui/fields/Field";
import { composeDraft } from "@/components/admin/compose-draft";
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
  // The tokens for one template: the project's, plus the hold this template
  // would start when none is running.
  const tokensFor = (t: EmailTemplate) => {
    const hold = sendPlans[t.id]?.hold;
    return context.holdUntil || !hold ? context : { ...context, holdUntil: formatHumanDate(hold) };
  };
  const initial = EMAIL_TEMPLATES.find((t) => t.id === initialTemplateId);
  // An email left unsent here earlier comes back as it was.
  const [{ handoff: resumedAs, draft: kept }] = useState(() => composeDraft.resume(projectId, handoff));
  // The hand-off what's typed here is kept under.
  const [keepAs, setKeepAs] = useState(resumedAs);
  const [templateId, setTemplateId] = useState(kept?.templateId ?? initial?.id ?? "");
  const [subject, setSubject] = useState(
    kept?.subject ?? (initial ? fillTemplate(initial.subject, tokensFor(initial)) : ""),
  );
  const [body, setBody] = useState(
    kept?.body ?? (initial ? fillTemplate(initial.body, tokensFor(initial)) : ""),
  );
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
  // text sends once, and any edit makes it a new message.
  const [sendKey, setSendKey] = useState(() => kept?.sendKey ?? crypto.randomUUID());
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
  // Keep what's been changed for coming back to; a send clears it.
  useEffect(() => {
    if (touched) {
      composeDraft.set(projectId, keepAs, { templateId, subject, body, instructions, sendKey, aiDrafted, newSubject });
    }
  }, [touched, projectId, keepAs, templateId, subject, body, instructions, sendKey, aiDrafted, newSubject]);

  // Picking a template shows the email left unsent on it, if there is one;
  // otherwise its fresh fill, which is kept only once it's changed, so
  // looking through the templates never replaces the email being written.
  function pick(id: string) {
    setTemplateId(id);
    setStatus("idle");
    const left = composeDraft.peek(projectId);
    if (left && left.draft.templateId === id) {
      setSubject(left.draft.subject);
      setBody(left.draft.body);
      setInstructions(left.draft.instructions);
      setSendKey(left.draft.sendKey);
      setAiDrafted(left.draft.aiDrafted ?? false);
      setNewSubject(left.draft.newSubject ?? false);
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
    setSubject(t ? fillTemplate(t.subject, tokensFor(t)) : "");
    setBody(t ? fillTemplate(t.body, tokensFor(t)) : "");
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
        setMessage(heldLine(clientFirst));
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
    setStatus("sending");
    setMessage("");
    setSentNote("");
    setNotMovedNote("");
    setSentAs("");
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
          sends. It goes to the client in your branded layout, you get a copy,
          and it joins the thread above.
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
            ok={sentNote ? `Sent to the client. ${sentNote}` : "Sent to the client."}
            error={message || "Something went wrong. Try again."}
          />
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
