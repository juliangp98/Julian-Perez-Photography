"use client";

// Compose a pipeline email on a project: pick a template, it prefills from the
// project's info (with `[brackets]` for the bits to complete), edit freely, then
// Send (branded, via /api/admin/send-email) or Copy (paste into your own mail).
// The body is written with formatting in the kit's rich text field and held as
// HTML; its text (textOf in src/lib/rich-text.ts) is what the checks read. A
// template's links fill as named links (src/lib/email/link-markers.ts): each
// reads its words from LINK_WORDS and goes to the project's address. Send
// posts the HTML alone, and the server cleans it and derives the text again.
// Copy puts the HTML and the text on the clipboard, each after the subject.
// With AI, "Draft with AI" writes the template, or with none a reply to the
// client's newest message, from the whole project (/api/admin/draft-email);
// a send says when the text began as an AI draft, so it never becomes a
// sample of Julian's own writing.
// The panel says up front what sending the template does to the project (its
// status, follow-up, date hold, and on a booking's session the anniversary
// email it clears on another, the sessions a booking welcome moves with it
// and the leads that stay) and confirms what moved once it has gone. A
// template for a booking's sessions alone is listed only on one.
// From top to bottom it's the template, who it goes to, the copies, the subject,
// the AI's box and the text. What there is to read before it goes stands right
// above Send, where it's read before the press on a phone too: that the text is
// an AI draft, a warning when the email speaks of a date someone else has
// (dateWarning in src/lib/email/date-lines.ts, read against the words in the
// box as they are), with who has it, one when there's no questionnaire to be
// reminded of, the brackets to fill in, no address to send to, and what sending
// will move. The server checks the date again as it sends, and a quote it
// refuses names the projects on the date.
// A draft that didn't come says so in the AI's box, by its button, and a
// send that didn't go says so beside Send: one of the two at a time. A failed
// draft changes nothing on screen, and one that lands on an email changed
// since it was asked for isn't put in.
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
// and the body follows the chips (swapQuestionnaire, on the parsed body):
// adding the first one swaps the keyed questionnaire wording and link still
// in it for the unkeyed, and taking the last one off swaps back what swaps
// whole, leaving what Julian wrote himself alone. A surprise proposal's
// outfit tips follow the chips too (swapOutfitTips).
//
// A Reply on the thread asks for the body through the bar's count
// (useReplyAsk), which the field answers once its editor has mounted.

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { clientAlone } from "@/lib/client-alone";
import {
  EMAIL_TEMPLATES,
  GROUPED_TEMPLATES,
  STEER_MAX,
  fillTemplate,
  type EmailTemplate,
} from "@/lib/email/email-pipeline";
import { statusTitle } from "@/lib/labels";
import { formatHumanDate, listOf } from "@/lib/field-format";
import {
  alsoMovedLine,
  anniversaryClearedLine,
  noHoldLine,
  notMovedLine,
  planEffectsLine,
  type SendEffectsPlan,
} from "@/lib/email/send-effects";
import { dateLine, dateWarning } from "@/lib/email/date-lines";
import { STUDIO_UNREAD } from "@/lib/studio-unread";
import type { DateCheck } from "@/lib/date-check";
import Field, { helpId, inputClass, labelClass, readOnlyInputClass } from "@/components/ui/fields/Field";
import Select from "@/components/ui/fields/Select";
import EmailListField from "@/components/ui/fields/EmailListField";
import RichTextField from "@/components/ui/fields/RichTextField";
import { composeDraft, handoffPay } from "@/components/admin/compose-draft";
import { COMPOSE_BODY_ID, useReplyAsk } from "@/components/admin/ComposeBar";
import { ClashLinks } from "@/components/admin/ThisDate";
import { parseRich, sameRich, serializeRich, textOf, textToHtml, unfilledParts } from "@/lib/rich-text";
import {
  linkRegistry,
  linkTokens,
  richFromText,
  subjectFromText,
  swapOutfitTips,
  swapQuestionnaire,
} from "@/lib/email/link-markers";
import { normalizeEmail } from "@/lib/field-format";
import { CC_FULL, CC_MAX, PARTNER_LEFT_OUT, SURPRISE_SEEN } from "@/lib/people-limits";
import { postJson } from "@/lib/post-json";
import Button from "@/components/ui/Button";
import CopyButton from "@/components/ui/CopyButton";
import FormStatus, { lineCleared } from "@/components/ui/FormStatus";
import { textLink } from "@/components/ui/tab-look";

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

// A draft that came back empty, or that the cleaner refused, with a template
// on screen and without.
const NO_DRAFT = {
  template: "No draft came back. Try again, or write it from the template.",
  own: "No draft came back. Try again, or write it yourself.",
};
const DRAFT_NOT_USED = "The email changed while this was drafting, so the draft wasn't used. Draft it again.";

const SEND_FAILED = "Couldn't send. Try again.";
// No answer to a send, or one that doesn't say what happened: it may have
// gone. Its key makes the same email go once however often it's sent, and an
// edit is a new email with a new key.
const MAY_HAVE_GONE = {
  same: "Couldn't tell whether that went through. Send it again as it is: the same email never goes twice. Before changing it, open this page in another tab and check the thread.",
  changed:
    "Couldn't tell whether the last email went through. Open this page in another tab and check the thread before sending this one.",
};

// A subject as two are compared: its runs of spaces as one.
const oneLine = (subject: string) => subject.replace(/\s+/g, " ").trim();


type Moved = {
  status?: string;
  followUpAt?: string;
  followUpNote?: string;
  holdUntil?: string;
  followUpCleared?: boolean;
  anniversaryCleared?: string[];
  alsoMoved?: string[];
};

// What became of an address kept on the project, as the route answers it.
type KeptAnswer = { email: string; saved: boolean; notice: "sent" | "failed" | "none"; reason?: string };

// A reason as the end of a sentence.
const ending = (reason: string) => (/[.!?]$/.test(reason) ? reason : `${reason}.`);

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
  parts.push(anniversaryClearedLine(moved.anniversaryCleared), alsoMovedLine(moved.alsoMoved));
  return parts.filter(Boolean).join(" ");
}

export default function ComposeEmail({
  projectId,
  context,
  unkeyedContext = context,
  toNames = [],
  partnerLeftOut = false,
  surpriseSeen = false,
  savedCc = [],
  photographers = [],
  sendPlans = {},
  date,
  reminderNote,
  oldPrices,
  hasEmail,
  aiEnabled = false,
  initialTemplateId,
  initialSteer,
  handoff,
  threadSubject,
  clientFirst = "The client",
  planningCall = "planning",
  booking = false,
}: {
  // Opens on this template (and AI steer), as linked from triage or the
  // project's next step.
  initialTemplateId?: string;
  initialSteer?: string;
  // The hand-off this opening of the panel came from (the template, link and
  // payment in the address, NO_HANDOFF for none). What's typed and not sent
  // is kept under it while the page stays loaded (compose-draft.ts).
  handoff: string;
  projectId: string;
  context: Record<string, string | undefined>;
  // The tokens for an email with anyone in Cc: form links without the key
  // (emailTokens with keyed: false).
  unkeyedContext?: Record<string, string | undefined>;
  // Who it goes To, by first name: the client, then the partner.
  toNames?: string[];
  // The project's partner isn't among them: it's a surprise whose day hasn't
  // passed.
  partnerLeftOut?: boolean;
  // That partner can see the surprise all the same, as the client on another
  // session of the booking (givesAwaySurprise in src/lib/bundles.ts).
  surpriseSeen?: boolean;
  // The project's saved Cc list, which the chips start from.
  savedCc?: string[];
  // The project's second photographers' addresses: one can be copied, but
  // not kept.
  photographers?: string[];
  // What sending each template would do to this project, by template id.
  sendPlans?: Record<string, SendEffectsPlan>;
  // Who else is on the project's date (readDateCheck).
  date: DateCheck;
  // Why there's nothing to remind them of, when the questionnaire is in or
  // the service has none.
  reminderNote?: string;
  // Studio couldn't be read, so the prices the templates fill in are the
  // code's.
  oldPrices?: boolean;
  hasEmail: boolean;
  // When true, an "Draft with AI" affordance is offered; otherwise the panel is
  // the static template picker. Mirrors the server's AI configuration.
  aiEnabled?: boolean;
  // The conversation's subject, without "Re:", when the thread has one.
  threadSubject?: string;
  // How the panel names the client (their first name, else their address
  // before "@").
  clientFirst?: string;
  // Which call plans this project's shoot (planningCallFor's `kind` in
  // src/lib/project-links.ts), so the planning call's link reads its words.
  planningCall?: "timeline" | "planning";
  // The project is a session of a booking: the templates for a booking's
  // sessions alone (bookingOnly) are listed only then.
  booking?: boolean;
}) {
  const router = useRouter();
  // The tokens for one template, from the set the chips call for: the
  // project's, with the hold this template would start in its line about the
  // date when none is running.
  const tokensFor = (t: EmailTemplate, copied: boolean) => {
    const set = copied ? unkeyedContext : context;
    const hold = sendPlans[t.id]?.hold;
    return hold ? { ...set, dateLine: dateLine({ check: date }, hold) } : set;
  };
  // A template as it opens for this project: its subject, and its body as
  // HTML. Each link token fills as a marker that becomes a named link, and
  // every other value is kept from forming one, so a client's name or venue
  // never links. A token with no value shows as "[token]".
  const fillFor = (t: EmailTemplate, copied: boolean) => {
    const tokens = tokensFor(t, copied);
    const markers = linkTokens(tokens);
    const registry = linkRegistry(tokens, { planningCall });
    return {
      subject: subjectFromText(fillTemplate(t.subject, markers), registry),
      body: richFromText(fillTemplate(t.body, markers), registry),
    };
  };
  // The body as the chips have it: the questionnaire's wording and link
  // keyed with nobody in Cc, unkeyed with anyone, and a surprise proposal's
  // outfit tips only with nobody.
  const following = (html: string, copied: boolean) =>
    swapOutfitTips(swapQuestionnaire(html, copied, context, unkeyedContext), copied, context, unkeyedContext);
  // The templates this project can send: a booking's own only on a session
  // of one, and one for the client alone only with no partner to read it.
  const offered = (t: EmailTemplate) => (booking || !t.bookingOnly) && (toNames.length < 2 || !clientAlone(t.id));
  const groups = GROUPED_TEMPLATES.map((g) => ({ ...g, items: g.items.filter(offered) })).filter((g) => g.items.length);
  const initial = EMAIL_TEMPLATES.find((t) => t.id === initialTemplateId && offered(t));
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
  const [opening] = useState(() => (initial && !kept ? fillFor(initial, chips.length > 0) : undefined));
  const [subject, setSubject] = useState(kept?.subject ?? opening?.subject ?? "");
  // The body, as HTML, follows the chips from the first draw, a kept email
  // included.
  const [firstBody] = useState(() => following(kept?.body ?? opening?.body ?? "", chips.length > 0));
  const [body, setBody] = useState(firstBody);
  // The body as parsed, and its text: what the checks read, and what Copy
  // puts beside the HTML.
  const nodes = useMemo(() => parseRich(body), [body]);
  const bodyText = useMemo(() => textOf(nodes), [nodes]);
  // Reply's asks for the body, from the bar.
  const replyAsk = useReplyAsk();
  const [instructions, setInstructions] = useState(
    kept?.instructions ?? (initial ? (initialSteer ?? "") : ""),
  );
  // Whether the owner has changed anything since it opened: only then is
  // there something to keep, and an untouched panel opens afresh from the
  // project as it is next time.
  const [touched, setTouched] = useState(!!kept);
  const [status, setStatus] = useState<Status>("idle");
  // Why the last draft or send didn't work, and which of the two it was:
  // each has its own line, beside its button.
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState<"draft" | "send">("send");
  const fail = (action: "draft" | "send", line: string) => {
    setFailed(action);
    setMessage(line);
    setStatus("error");
  };
  // The projects on the date a refused quote still promised.
  const [taken, setTaken] = useState<{ id: string; name: string }[]>([]);
  const [sentNote, setSentNote] = useState("");
  const [notMovedNote, setNotMovedNote] = useState("");
  // One key per version of the message: a retry or double click of the same
  // text sends once, and any edit makes it a new message (a kept email whose
  // body moved with the chips included). Bodies are compared as writing
  // (sameRich), never as raw HTML.
  const [sendKey, setSendKey] = useState(() =>
    kept?.sendKey && sameRich(kept.body, firstBody) ? kept.sendKey : crypto.randomUUID(),
  );
  // The key and the template on screen now, for an answer that comes back
  // after either has changed.
  const keyNow = useRef(sendKey);
  const templateNow = useRef(templateId);
  // Which draft is awaited: an answer to an earlier one is dropped.
  const draftAsked = useRef(0);
  const setVersion = (key: string) => {
    keyNow.current = key;
    setSendKey(key);
  };
  const newVersion = () => setVersion(crypto.randomUUID());
  // Whether the text began as an AI draft: the send records it, so the
  // drafter never takes it for Julian's own writing.
  const [aiDrafted, setAiDrafted] = useState(kept?.aiDrafted ?? false);
  // Whether the text was filled or drafted from the code's prices. It goes
  // with the text, kept or not, since Studio may answer again before it's sent.
  const [textOldPrices, setTextOldPrices] = useState(kept ? !!kept.oldPrices : !!initial && !!oldPrices);
  // The New subject switch, kept with the email, and on from the start for
  // one that never goes under the thread's subject.
  const [newSubject, setNewSubject] = useState(kept?.newSubject ?? clientAlone(initial?.id));
  // The subject the last send went under, when it wasn't the one shown here
  // (the conversation's moved since the page was drawn).
  const [sentAs, setSentAs] = useState("");
  // Whether the typed subject is the one it goes under: always with no
  // thread subject, else only with the switch on.
  const ownSubject = !threadSubject || newSubject;
  const shownSubject = ownSubject ? subject : `Re: ${threadSubject}`;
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
        oldPrices: textOldPrices,
        newSubject,
        ...(ccOwn ? { cc: ccOwn, keep } : {}),
      });
    }
  }, [touched, projectId, keepAs, templateId, subject, body, instructions, sendKey, aiDrafted, textOldPrices, newSubject, ccOwn, keep]);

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
    setBody((b) => following(b, next.length > 0));
    newVersion();
  }

  // Picking a template shows the email left unsent on it, if there is one;
  // otherwise its fresh fill, which is kept only once it's changed, so
  // looking through the templates never replaces the email being written.
  function pick(id: string) {
    setTemplateId(id);
    templateNow.current = id;
    setStatus("idle");
    const left = composeDraft.peek(projectId);
    if (left && left.draft.templateId === id) {
      const leftChips = left.draft.cc ?? savedCc;
      const leftBody = following(left.draft.body, leftChips.length > 0);
      setSubject(left.draft.subject);
      setBody(leftBody);
      setInstructions(left.draft.instructions);
      setVersion(sameRich(leftBody, left.draft.body) ? left.draft.sendKey : crypto.randomUUID());
      setAiDrafted(left.draft.aiDrafted ?? false);
      setTextOldPrices(!!left.draft.oldPrices);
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
    setNewSubject(clientAlone(id));
    const t = EMAIL_TEMPLATES.find((x) => x.id === id);
    setTextOldPrices(!!t && !!oldPrices);
    const filled = t ? fillFor(t, chips.length > 0) : undefined;
    setSubject(filled?.subject ?? "");
    setBody(filled?.body ?? "");
  }

  async function draft() {
    if (status === "drafting") return;
    const asked = ++draftAsked.current;
    setStatus("drafting");
    setMessage("");
    setTaken([]);
    const answer = await postJson(
      "/api/admin/draft-email",
      {
        projectId,
        templateId: templateId || undefined,
        instructions: instructions.trim() || undefined,
        cc: chips.length > 0 || undefined,
        // The payment the email shown was opened for, which a kept one
        // brings with it (the address may name another, or none).
        pay: handoffPay(keepAs),
      },
      { fallback: "Couldn't draft. Try again.", typed: touched },
    );
    if (asked !== draftAsked.current) return;
    if (!answer.ok) return fail("draft", answer.error);
    const data = answer.json;
    if (!data.drafted) {
      // The other reasons are a plain reply's, so they aren't said once a
      // template is on screen.
      if (templateNow.current) return fail("draft", NO_DRAFT.template);
      const reason = typeof data.reason === "string" ? data.reason : "";
      if (reason === "held") {
        return fail("draft", heldLine(typeof data.who === "string" && data.who ? data.who : clientFirst));
      }
      return fail("draft", NOTHING_TO_ANSWER[reason] ?? NO_DRAFT.own);
    }
    // Another template, or words typed since: they stay.
    if (keyNow.current !== sendKey) return fail("draft", DRAFT_NOT_USED);
    setTouched(true);
    // A template draft's subject is the New subject value; a reply on a
    // thread with a subject goes under it, so the typed one stays.
    if (templateId || !threadSubject) setSubject(typeof data.subject === "string" ? data.subject : "");
    // The draft as HTML, its links named; a text-only answer is drawn as
    // paragraphs with its addresses linked.
    setBody(
      typeof data.bodyHtml === "string" ? data.bodyHtml : textToHtml(typeof data.body === "string" ? data.body : ""),
    );
    newVersion();
    setTextOldPrices(data.oldPrices === true);
    setAiDrafted(true);
    setStatus("drafted");
  }

  async function send() {
    if ((ownSubject && !subject.trim()) || !bodyText.trim() || status === "sending") return;
    setTaken([]);
    // Anything still in brackets (an unfilled token, a template's prompt, a
    // placeholder the AI left, a link that didn't resolve) is filled in
    // before it goes, read from the body's text as the server reads it. The
    // thread's own subject went out already, so only a typed one is checked.
    const unfilled = unfilledParts(`${ownSubject ? subject : ""}\n${bodyText}`);
    if (unfilled.length) {
      setStatus("idle");
      await lineCleared();
      return fail("send", `Fill these in first: ${unfilled.join(", ")}.`);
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
    // What goes is what's on screen: a draft still on its way is dropped.
    draftAsked.current++;
    setStatus("sending");
    setMessage("");
    setSentNote("");
    setNotMovedNote("");
    setSentAs("");
    setSentTo("");
    setKeptAnswers([]);
    const answer = await postJson(
      "/api/admin/send-email",
      {
        projectId,
        templateId: templateId || undefined,
        ...(ownSubject ? { subject } : {}),
        newSubject: !!threadSubject && newSubject,
        // The HTML alone: the server cleans it and derives the text.
        bodyHtml: body,
        idempotencyKey: sendKey,
        aiDrafted: aiDrafted || undefined,
        // An unedited list is the project's saved one, read at send time.
        ...(ccOwn ? { cc: ccOwn } : {}),
        ...(keeping.length ? { keep: keeping } : {}),
      },
      { fallback: SEND_FAILED },
    );
    const { json } = answer;
    const unsaid = answer.ok
      ? typeof json.sent !== "boolean"
      : answer.status === 0 || (answer.status >= 500 && answer.error === SEND_FAILED);
    if (unsaid) {
      const unchanged = keyNow.current === sendKey;
      // Kept with its key, so it still goes once when the panel is left and
      // opened again, unless another email is kept already.
      if (unchanged && !composeDraft.peek(projectId)) setTouched(true);
      return fail("send", unchanged ? MAY_HAVE_GONE.same : MAY_HAVE_GONE.changed);
    }
    if (!answer.ok) {
      fail("send", answer.error);
      // Someone took the date since the page was drawn, or he sent it
      // anyway: the page's own lines about the date catch up.
      if (Array.isArray(json.taken) && json.taken.length) {
        setTaken(json.taken);
        router.refresh();
      }
      return;
    }
    if (!json.sent) return fail("send", typeof json.note === "string" && json.note ? json.note : "Not sent.");
    setSentNote([movedLine(json.moved as Moved | undefined), noHoldLine(json.noHold === true)].filter(Boolean).join(" "));
    setNotMovedNote(notMovedLine("The email went", Array.isArray(json.notMoved) ? json.notMoved : []));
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
    setTextOldPrices(false);
    // The next email starts from the project's list again, which now holds
    // what was kept.
    setCcOwn(null);
    setKeep([]);
    // A new subject has become the conversation's, so the next email goes
    // on it.
    setNewSubject(false);
    router.refresh();
  }

  const effects = templateId ? planEffectsLine(sendPlans[templateId]) : "";
  const dateNote = dateWarning(date, templateId || undefined, bodyText);
  // A kickoff left unsent since before the answers came back still links to the
  // questionnaire, where one filled in now leaves the ask out.
  const stillAsks =
    templateId === "planning-kickoff" &&
    !!reminderNote &&
    [context, unkeyedContext].some((set) => !!set?.questionnaireUrl && bodyText.includes(set.questionnaireUrl));
  const nothingToRemind =
    templateId === "questionnaire-reminder"
      ? reminderNote
      : stillAsks
        ? "Their answers are already in, and this email still asks for them."
        : undefined;
  const pricesOld = oldPrices || textOldPrices;
  // What Copy puts on the clipboard as HTML: the subject as a paragraph, then
  // the body, so a paste into a mail client keeps the named links.
  const copyHtml = serializeRich([{ type: "p", children: [{ type: "text", text: `Subject: ${shownSubject}` }] }, ...nodes]);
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
    <div className="space-y-5">
      <Field id="compose-template" label="Email template">
        <Select id="compose-template" value={templateId} onChange={(e) => pick(e.target.value)}>
          <option value="">No template: write your own</option>
          {groups.map((g) => (
            <optgroup key={g.stage} label={statusTitle(g.stage)}>
              {g.items.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </optgroup>
          ))}
        </Select>
      </Field>

      {(toNames.length > 0 || surpriseSeen || partnerLeftOut) && (
        <div className="space-y-1">
          {toNames.length > 0 && <p>To: {toNames.join(", ")}</p>}
          {surpriseSeen ? (
            <p className="text-[0.9375rem] text-danger">{SURPRISE_SEEN}</p>
          ) : (
            partnerLeftOut && <p className="text-[0.9375rem] text-muted">{PARTNER_LEFT_OUT}</p>
          )}
        </div>
      )}

      <div className="space-y-2">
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
              <p className="mt-1 text-sm text-muted">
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
          <p id="compose-cc-keep-hint" className="text-sm text-muted">
            If you don&rsquo;t keep it, their replies are held for you to check.
          </p>
        )}
        {chips.length > 0 && (
          <div className="space-y-1 text-sm text-muted">
            <p>Everyone in Cc gets this email and its links.</p>
            <p>
              With a Cc, the questionnaire link opens without {clientFirst}&rsquo;s details. They get the
              filled-in form in their portal.
            </p>
          </div>
        )}
      </div>

      <div className="space-y-2">
        <Field id="compose-subject" label="Subject">
          {ownSubject ? (
            <input
              id="compose-subject"
              value={subject}
              onChange={(e) => {
                setTouched(true);
                setSubject(e.target.value);
                newVersion();
              }}
              placeholder="Write a subject"
              className={inputClass}
            />
          ) : (
            <input id="compose-subject" value={shownSubject} readOnly className={readOnlyInputClass} />
          )}
        </Field>
        {threadSubject && (
          <label className="flex flex-wrap items-center gap-x-2 text-[0.9375rem]">
            <input
              type="checkbox"
              checked={newSubject}
              onChange={(e) => {
                setTouched(true);
                setNewSubject(e.target.checked);
                newVersion();
              }}
            />
            New subject <span className="text-sm text-muted">(starts a new conversation in their inbox)</span>
          </label>
        )}
      </div>

      {aiEnabled && (
        <div>
          <p className={labelClass}>{templateId ? "Personalize this with AI" : "Draft a reply with AI"}</p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
            <input
              value={instructions}
              onChange={(e) => {
                setTouched(true);
                setInstructions(e.target.value);
              }}
              placeholder="Optional steer, e.g. “mention the rain backup plan”, “warmer tone”"
              aria-label="Extra instructions for the AI draft"
              aria-describedby={helpId("compose-steer")}
              maxLength={STEER_MAX}
              className={`${inputClass} min-w-0 flex-[1_1_18rem]`}
            />
            <Button
              variant="main"
              size="sm"
              onClick={draft}
              loading={status === "drafting"}
              loadingLabel="Drafting…"
              disabled={status === "sending"}
            >
              Draft with AI
            </Button>
          </div>
          <FormStatus
            state={failed === "draft" && status === "error" ? "error" : "idle"}
            error={message}
            className="mt-1.5 block"
          />
          <p id={helpId("compose-steer")} className="mt-1.5 text-sm text-muted">
            {templateId
              ? "Rewrites the template from this project’s details in your voice."
              : "Answers the client’s latest message, or writes what your steer asks, from this project’s details, in your voice."}{" "}
            It never sends. You always review and edit first.
          </p>
        </div>
      )}

      <RichTextField
        id={COMPOSE_BODY_ID}
        ariaLabel="Email body"
        value={body}
        onChange={(html: string) => {
          setTouched(true);
          setBody(html);
          newVersion();
        }}
        rows={14}
        focusRequest={replyAsk}
      />

      {/* What to read before the press, with nothing between it and Send. */}
      <div className="space-y-2 text-[0.9375rem] text-muted">
        {status === "drafted" && (
          <p role="status" className="font-medium text-accent-text">
            AI draft. Review and edit before sending.
          </p>
        )}
        {(pricesOld || dateNote || nothingToRemind) && (
          <ul
            aria-label="Before you send"
            className="space-y-1 border-l-3 border-danger/60 py-0.5 pl-3.5 text-foreground wrap-anywhere"
          >
            {pricesOld && <li>{STUDIO_UNREAD.oldPrices}</li>}
            {dateNote && (
              <li>
                {dateNote.text}
                {dateNote.list && (
                  <>
                    {" "}
                    <ClashLinks on={date.on} />.
                  </>
                )}
              </li>
            )}
            {nothingToRemind && <li>{nothingToRemind}</li>}
          </ul>
        )}
        <p>
          Anything in <code>[brackets]</code> has to be filled in before it
          sends. It goes to everyone in To and Cc in your branded layout, you
          get a copy, and it joins the thread.
        </p>
        {!hasEmail && <p className="text-foreground">No email on file for this client.</p>}
        {effects && <p>{effects}</p>}
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
        <Button
          variant="send"
          onClick={send}
          disabled={!hasEmail || (ownSubject && !subject.trim()) || !bodyText.trim()}
          loading={status === "sending"}
          loadingLabel="Sending…"
        >
          Send to client
        </Button>
        <CopyButton text={`Subject: ${shownSubject}\n\n${bodyText}`} html={copyHtml} />
        <FormStatus
          state={status === "sent" ? "ok" : failed === "send" ? status : "idle"}
          ok={sentLine}
          error={message}
        />
        {status === "error" && taken.length > 0 && (
          <p className="basis-full text-sm text-muted">
            On this date:{" "}
            {taken.map((p, i) => (
              <Fragment key={p.id}>
                {i > 0 && "; "}
                <Link href={`/admin/projects/${p.id}`} className={textLink}>
                  {p.name}
                </Link>
              </Fragment>
            ))}
            .
          </p>
        )}
        {status === "sent" &&
          keptProblems.map((line) => <FormStatus key={line} state="error" error={line} className="basis-full" />)}
        {status === "sent" && sentAs && (
          <FormStatus state="ok" ok={`Sent as "${sentAs}", on the conversation.`} className="basis-full" />
        )}
        {status === "sent" && notMovedNote && (
          <FormStatus state="error" error={notMovedNote} className="basis-full" />
        )}
      </div>
    </div>
  );
}
