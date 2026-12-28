"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { scrollBehavior } from "@/lib/motion";
import { REFERRAL_OPTIONS, referralDetailPrompt } from "@/lib/referral";
import AssistedTextarea, {
  type AssistContext,
} from "@/components/forms/AssistedTextarea";
import SendLines from "@/components/forms/SendLines";
import ThankYouHeading from "@/components/forms/ThankYouHeading";
import { dropKept, keep, readKept, sendFor, type KeptSend } from "@/components/forms/kept";
import { openingAnswers } from "@/components/forms/opening-answers";
import Field, { controlClass, describedBy } from "@/components/ui/fields/Field";
import SelectField from "@/components/ui/fields/SelectField";
import TextField from "@/components/ui/fields/TextField";
import EmailField from "@/components/ui/fields/EmailField";
import PhoneField from "@/components/ui/fields/PhoneField";
import DateField, { halfTyped } from "@/components/ui/fields/DateField";
import BudgetField from "@/components/ui/fields/BudgetField";
import LocationField from "@/components/ui/fields/LocationField";
import { INQUIRY_MESSAGE_LABEL, tooLongMessage } from "@/lib/answer-limit";
import { displayToIso, formatBudget, isValidEmail, tidyPhone } from "@/lib/field-format";
import { postForm } from "@/lib/post-json";
import { isRecordId } from "@/lib/record-id";
import Panel from "@/components/ui/Panel";
import Button from "@/components/ui/Button";
import { REPLY_WITHIN } from "@/lib/site-settings-data";
import type { CatalogName } from "@/lib/types";

type CallLink = { label: string; url: string };

// The bundle a service page's "Ask about this bundle" link names: what's
// posted (its id), what the writing help is told (its name), the line shown,
// and the services it includes.
export type AskedBundle = { id: string; name: string; line: string; services: string[] };

type Status = "idle" | "submitting" | "success" | "error";

// The four fields the server requires (mirrors the zod schema in /api/inquire).
type FieldKey = "name" | "email" | "service" | "message";
type FieldErrors = Partial<Record<FieldKey, string>>;

// Everything the visitor fills in. `bundle` is the id of the bundle asked
// about, or "" once it's removed.
const BLANK = {
  name: "",
  email: "",
  phone: "",
  service: "",
  bundle: "",
  eventDate: "",
  location: "",
  budget: "",
  referral: "",
  referralOther: "",
  message: "",
};
type Answers = typeof BLANK;

// The box each answer is typed or picked in.
const BOX = {
  name: "inq-name",
  email: "inq-email",
  phone: "inq-phone",
  service: "inq-service",
  eventDate: "inq-date",
  location: "inq-location",
  budget: "inq-budget",
  referral: "inq-referral",
  message: "message",
} satisfies Partial<Record<keyof Answers, string>>;

// What the tab keeps until the inquiry is sent: the answers, what the link
// filled in (which tells the visitor's own change from it), the last link
// opened that named a service or a bundle (the two together, as text) and the
// last send. Never the honeypot or the link's key.
type KeptInquiry = {
  answers: Partial<Answers>;
  prefilled: Record<string, string>;
  link: string;
  send: KeptSend | null;
};

export default function InquiryForm({
  services,
  defaultService,
  bundle,
  discoveryCall,
  projectId,
  projectKey,
  defaultName,
  defaultEmail,
  defaultPhone,
  aiEnabled = false,
}: {
  // The services offered. One a link names is among them even when it's hidden.
  services: CatalogName[];
  defaultService?: string;
  // Asked about only while the service chosen is one it includes, and not
  // once it's removed.
  bundle?: AskedBundle;
  discoveryCall: CallLink;
  projectId?: string;
  // The project link's key, posted beside its id, so the inquiry is trusted
  // on that project.
  projectKey?: string;
  defaultName?: string;
  defaultEmail?: string;
  defaultPhone?: string;
  aiEnabled?: boolean;
}) {
  const [status, setStatus] = useState<Status>("idle");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const project = projectId && isRecordId(projectId) ? projectId : undefined;
  const keptKey = project ? `inquiry-draft-${project}` : "inquiry-draft";
  const [initial] = useState<Answers>(() => ({
    ...BLANK,
    name: defaultName ?? "",
    email: defaultEmail ?? "",
    phone: defaultPhone ?? "",
    service: defaultService ?? "",
    bundle: bundle?.id ?? "",
  }));
  const [v, setV] = useState(initial);
  const [hydrated, setHydrated] = useState(false);
  // How many sends have failed (SendLines).
  const [failed, setFailed] = useState(0);
  const prefilled = useRef<KeptInquiry["prefilled"]>({});
  const link = useRef("");
  const send = useRef<KeptSend | null>(null);
  const asked = bundle && v.bundle === bundle.id && bundle.services.includes(v.service) ? bundle : undefined;
  const formRef = useRef<HTMLFormElement>(null);
  const referralDetail = referralDetailPrompt(v.referral);

  const set =
    <K extends keyof typeof v>(k: K) =>
    (val: string) =>
      setV((prev) => ({ ...prev, [k]: val }));

  // Opens with what this tab kept. What the link fills in wins over it: the
  // service and bundle on any link, the name, email and phone on a project's.
  // Coming back to the same link keeps the visitor's own change instead, a
  // removed bundle included (openingAnswers). A link is the same one only when
  // its service and its bundle both are, so another that shares one of them
  // still wins with both. What was typed before the page finished loading wins
  // over all of it.
  useEffect(() => {
    const kept = readKept<KeptInquiry>("session", keptKey);
    send.current = kept?.send ?? null;
    const saved: Record<string, string> = {};
    for (const [key, value] of Object.entries(kept?.answers ?? {})) {
      if (key in BLANK && typeof value === "string") saved[key] = value;
    }
    // A kept service the form no longer offers is dropped. Left in, its box
    // would show the first service in its place. Kept as blank, it would pass
    // for the visitor's own change, and the link that named it couldn't fill it
    // in again.
    const gone = !!saved.service && !services.some((s) => s.slug === saved.service);
    if (gone) delete saved.service;
    const { name, email, phone, service, bundle: named } = initial;
    if (!project) {
      // An older link's own details fill in only what's blank.
      for (const [key, value] of Object.entries({ name, email, phone })) {
        if (!saved[key]?.trim()) saved[key] = value;
      }
    }
    // A link that names neither leaves the last one that did in place.
    link.current = service || named ? JSON.stringify([service, named]) : (kept?.link ?? "");
    const before = { ...kept?.prefilled };
    if (gone) delete before.service;
    if (link.current !== kept?.link) {
      delete before.service;
      delete before.bundle;
    }
    const opened = openingAnswers({
      saved,
      prefilled: before,
      prefill: { service, bundle: named, ...(project ? { name, email, phone } : {}) },
    });
    prefilled.current = opened.prefilled as KeptInquiry["prefilled"];
    const typed: Partial<Answers> = {};
    for (const [key, id] of Object.entries(BOX) as [keyof typeof BOX, string][]) {
      const text = (document.getElementById(id) as HTMLInputElement | null)?.value ?? "";
      const value = key === "eventDate" ? displayToIso(text) : text;
      if (value && value !== initial[key]) typed[key] = value;
    }
    // The browser's store can't be read while the page is drawn on the
    // server, so it's read once, after the form mounts.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setV({ ...initial, ...opened.answers, ...typed });
    setHydrated(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const keepAnswers = () =>
    keep("session", keptKey, {
      answers: v,
      prefilled: prefilled.current,
      link: link.current,
      send: send.current,
    } satisfies KeptInquiry);

  useEffect(() => {
    if (hydrated && status !== "success") keepAnswers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v, hydrated, status]);

  function clearError(field: FieldKey) {
    setErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  }

  // Snapshot the sibling fields so the writing assistant is grounded in what the
  // visitor already filled in.
  function assistContext(): AssistContext {
    const details: { label: string; value: string }[] = [];
    const serviceTitle =
      services.find((s) => s.slug === v.service)?.title || v.service;
    if (serviceTitle) details.push({ label: "Service", value: serviceTitle });
    if (asked) details.push({ label: "Bundle", value: asked.name });
    if (v.eventDate) details.push({ label: "Event date", value: v.eventDate });
    if (v.location)
      details.push({ label: "Location / venue", value: v.location });
    if (v.budget) details.push({ label: "Budget", value: v.budget });
    return { clientName: v.name || undefined, details };
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setErrorMsg(null);
    // A date half typed would go as no date.
    if (halfTyped(document.getElementById(BOX.eventDate), v.eventDate)) return;

    // Client-side validation: catch the required fields before the round-trip so
    // the message points at the field, not the whole form.
    const next: FieldErrors = {};
    if (!v.name.trim()) next.name = "Please enter your name.";
    if (!v.email.trim()) next.email = "Please enter your email address.";
    else if (!isValidEmail(v.email))
      next.email = "Please enter a valid email address.";
    if (!v.service.trim()) next.service = "Please choose a service.";
    if (!v.message.trim())
      next.message = "Please tell me a little about your vision.";
    else next.message = tooLongMessage(v.message) ?? undefined;

    setErrors(next);
    const first = (["name", "email", "service", "message"] as const).find((k) => next[k]);
    if (first) {
      const el = document.getElementById(BOX[first]);
      // The focus would take the page there at once, ahead of the scroll.
      el?.focus({ preventScroll: true });
      el?.scrollIntoView({ block: "center", behavior: scrollBehavior() });
      return;
    }

    setStatus("submitting");

    // Honeypot is read from the DOM (a bot fills the input directly, which never
    // touches React state), not from `v`.
    const hp = formRef.current
      ? String(new FormData(formRef.current).get("hp_company") || "")
      : "";
    // The phone and the budget go as their boxes leave them, so one sent with
    // Enter, before its box is left, is the same answer the next time.
    const answers = {
      name: v.name,
      email: v.email,
      phone: tidyPhone(v.phone),
      service: v.service,
      bundle: asked?.id,
      eventDate: v.eventDate,
      location: v.location,
      budget: formatBudget(v.budget),
      referral: v.referral,
      ...(referralDetail && v.referralOther ? { referralOther: v.referralOther } : {}),
      message: v.message,
    };
    send.current = sendFor(send.current, answers);
    keepAnswers();
    const sent = await postForm("/api/inquire", {
      ...answers,
      hp_company: hp,
      project: projectId,
      key: projectKey,
      sendId: send.current.id,
    });
    if (!sent.ok) {
      setStatus("error");
      setErrorMsg(sent.error);
      setFailed((n) => n + 1);
      return;
    }
    dropKept("session", keptKey);
    setStatus("success");
  }

  if (status === "success") {
    return (
      <div className="rounded-lg border border-accent bg-white p-6 sm:p-10">
        <ThankYouHeading />
        <p className="mt-3 text-muted">
          Your inquiry is in my inbox. I&rsquo;ll reply {REPLY_WITHIN}, often
          sooner.
        </p>
        <p className="mt-5 text-sm text-muted">
          Once we&rsquo;re booked (or if you&rsquo;re seriously considering),
          the next step is a planning questionnaire so I can show up prepared.{" "}
          <Link
            href="/questionnaire"
            className="underline underline-offset-4 hover:text-foreground"
          >
            Browse planning questionnaires →
          </Link>
        </p>
        <Panel className="mt-6">
          <p className="text-sm font-medium">Want to chat first?</p>
          <p className="mt-1 text-sm text-muted">
            A quick discovery call is the easiest way to see if we&rsquo;re a
            good fit. No commitment, no pressure.
          </p>
          <Button href={discoveryCall.url} external variant="main" size="sm" className="mt-3">
            {discoveryCall.label}&nbsp;&rarr;
          </Button>
        </Panel>
        <Panel className="mt-6">
          <p className="text-sm font-medium">Track your project</p>
          <p className="mt-1 text-sm text-muted">
            Sign in to your client portal anytime to check your status, add
            details, and find your documents. Use this same email. No
            password needed.
          </p>
          <Button href="/portal" variant="second" className="mt-1">
            Open your portal &rarr;
          </Button>
        </Panel>
      </div>
    );
  }

  return (
    <form
      ref={formRef}
      onSubmit={onSubmit}
      // A white card where there's room for one. A phone's boxes take the page's
      // whole width instead.
      className="grid gap-5 sm:rounded-lg sm:border sm:border-border sm:bg-white sm:p-8 lg:p-10"
      noValidate
    >
      {/* Honeypot — read from the DOM on submit, never via React state. */}
      <input
        type="text"
        name="hp_company"
        tabIndex={-1}
        autoComplete="off"
        className="hidden"
        aria-hidden="true"
      />

      <p className="text-sm text-muted">
        <span className="text-accent">*</span> Required
      </p>

      <div className="grid sm:grid-cols-2 gap-5">
        <TextField
          id={BOX.name}
          label="Name"
          required
          value={v.name}
          onChange={(val) => {
            set("name")(val);
            clearError("name");
          }}
          error={errors.name}
          autoComplete="name"
        />
        <EmailField
          id={BOX.email}
          label="Email"
          required
          value={v.email}
          onChange={(val) => {
            set("email")(val);
            clearError("email");
          }}
          error={errors.email}
        />
      </div>

      <div className="grid sm:grid-cols-2 gap-5">
        <PhoneField
          id={BOX.phone}
          value={v.phone}
          onChange={set("phone")}
        />
        <SelectField
          id={BOX.service}
          label="Service"
          required
          error={errors.service}
          value={v.service}
          onChange={(val) => {
            set("service")(val);
            clearError("service");
          }}
          placeholder="Select a service…"
          options={services.map((s) => ({ value: s.slug, label: s.title }))}
        >
          {asked && (
            <p className="mt-2 text-sm">
              {asked.line}{" "}
              <Button
                variant="text"
                size="inline"
                aria-label={`Remove ${asked.name}`}
                onClick={() => {
                  set("bundle")("");
                  // The button goes with the line, so the focus moves to the
                  // field it belongs to.
                  document.getElementById(BOX.service)?.focus();
                }}
              >
                Remove
              </Button>
            </p>
          )}
        </SelectField>
      </div>

      <div className="grid sm:grid-cols-2 gap-5">
        <DateField
          id={BOX.eventDate}
          label="Event date (if known)"
          value={v.eventDate}
          onChange={set("eventDate")}
        />
        <LocationField
          id={BOX.location}
          label="Location / venue"
          value={v.location}
          onChange={set("location")}
          valueKind="address"
          placeholder="Search a venue or address…"
        />
      </div>

      <div className="grid sm:grid-cols-2 gap-5">
        <BudgetField id={BOX.budget} value={v.budget} onChange={set("budget")} />
        <SelectField
          id={BOX.referral}
          label="How did you hear about me?"
          value={v.referral}
          // A new choice clears the detail, so a venue name can't ride along
          // under a different channel.
          onChange={(val) => setV((prev) => ({ ...prev, referral: val, referralOther: "" }))}
          options={REFERRAL_OPTIONS}
        >
          {referralDetail && (
            <input
              id="inq-referralOther"
              aria-label={referralDetail}
              value={v.referralOther}
              onChange={(e) => set("referralOther")(e.target.value)}
              placeholder={referralDetail}
              className={`${controlClass(false)} mt-2`}
            />
          )}
        </SelectField>
      </div>

      <Field
        id="message"
        label={INQUIRY_MESSAGE_LABEL}
        required
        error={errors.message}
      >
        <AssistedTextarea
          id="message"
          name="message"
          rows={6}
          value={v.message}
          onChange={(val) => {
            set("message")(val);
            clearError("message");
          }}
          invalid={!!errors.message}
          describedBy={describedBy("message", { error: errors.message })}
          textareaClassName={controlClass(!!errors.message)}
          assist={{
            kind: "inquiry",
            question: INQUIRY_MESSAGE_LABEL,
            enabled: aiEnabled,
            getContext: assistContext,
          }}
        />
      </Field>

      <SendLines error={errorMsg} sending={status === "submitting"} failed={failed} />

      <Button
        type="submit"
        variant="send"
        loading={status === "submitting"}
        loadingLabel="Sending…"
        className="sm:justify-self-start"
      >
        Send to Julian
      </Button>
    </form>
  );
}
