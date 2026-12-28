"use client";

// Passwordless sign-in: posts an email to `endpoint` (portal by default, admin
// passes its own), which mails a magic link. The reply is the same for a known
// and an unknown address; in dev it carries a `devLink`, shown as a clickable
// link. The form says the link is on its way only once the route has said so;
// anything else shows its line, with the address still in the box.

import { useState } from "react";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import { inputClass, labelClass } from "@/components/ui/fields/Field";
import { postJson } from "@/lib/post-json";

type Status = "idle" | "sending" | "sent" | "error";

const FAILED = "Something went wrong. Try again.";

// What was wrong with the link someone came by, as its address says.
const LINK_ERRORS: Record<string, string> = {
  "invalid-link": "That sign-in link is invalid or has expired. Request a fresh one below.",
  "missing-link": "That link was incomplete. Request a fresh one below.",
};

// The message takes the form's place, and the focus the pressed button had,
// which also reads it out.
const takeFocus = (message: HTMLElement | null) => message?.focus({ preventScroll: true });

export default function PortalLoginForm({
  endpoint = "/api/portal/request-link",
  sentMessage = "Check your email. If that address matches a record, a secure sign-in link is on its way. It expires in 20 minutes.",
  next,
  linkError,
}: {
  endpoint?: string;
  sentMessage?: string;
  // The page to open after signing in (the portal's and the studio's links carry it).
  next?: string;
  // The address's word for what was wrong with the last link.
  linkError?: string;
} = {}) {
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState("");
  const [devLink, setDevLink] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setStatus("sending");
    setDevLink(null);
    const sent = await postJson(
      endpoint,
      { email, hp_company: "", ...(next ? { next } : {}) },
      { fallback: FAILED },
    );
    if (!sent.ok || sent.json.ok !== true) {
      setError(sent.ok ? FAILED : sent.error);
      setStatus("error");
      return;
    }
    if (typeof sent.json.devLink === "string") setDevLink(sent.json.devLink);
    setStatus("sent");
  }

  if (status === "sent") {
    return (
      <div ref={takeFocus} tabIndex={-1} className="rounded-lg border border-border bg-white p-6 outline-none">
        <p>{sentMessage}</p>
        {devLink && (
          <p className="mt-4 text-sm text-muted break-all">
            Dev link:{" "}
            <a className="underline" href={devLink}>
              {devLink}
            </a>
          </p>
        )}
      </div>
    );
  }

  const wrong = linkError && Object.hasOwn(LINK_ERRORS, linkError) && LINK_ERRORS[linkError];
  return (
    <form onSubmit={submit} className="space-y-4">
      {wrong && (
        <p role="alert" className="text-danger">
          {wrong}
        </p>
      )}
      <div>
        <label htmlFor="portal-email" className={labelClass}>
          Email
        </label>
        <input
          id="portal-email"
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
          className={inputClass}
        />
      </div>
      {/* Honeypot — kept empty; bots that fill it are silently ignored. */}
      <input
        type="text"
        name="hp_company"
        tabIndex={-1}
        autoComplete="off"
        aria-hidden="true"
        className="hidden"
        value=""
        onChange={() => {}}
      />
      <Button
        type="submit"
        variant="send"
        loading={status === "sending"}
        loadingLabel="Sending…"
        className="max-sm:w-full"
      >
        Send my sign-in link
      </Button>
      <FormStatus
        state={status}
        error={error}
        className="block"
      />
    </form>
  );
}
