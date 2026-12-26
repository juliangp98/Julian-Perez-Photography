"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import EmailField from "@/components/ui/fields/EmailField";
import EmailListField from "@/components/ui/fields/EmailListField";
import { labelClass } from "@/components/ui/fields/Field";
import {
  CC_FULL,
  CC_MAX,
  PARTNER_LEFT_OUT,
  SURPRISE_OVER,
  SURPRISE_REFUSAL,
  SURPRISE_SEEN,
} from "@/lib/people-limits";
import { postJson } from "@/lib/post-json";

// Who gets a project's emails beside the client, on the Details tab: the
// partner (who gets them with the client, writes on the thread and signs in
// to the portal), with a one-click sign-in link to send them, and the Cc list
// (copied on the site's emails, no portal access). Every change is confirmed
// first and posted to /api/admin/people with its own key; saving a partner or
// a Cc address emails the client a note naming it, and the line after the
// action says whether that note went. A refusal shows under the field it is
// about, and any other failure beside the partner's buttons or under the Cc
// list, whichever it was. The invite keeps one key for the partner on the card,
// so a retry after a failure goes once, and a new partner gets a new key. On a
// session of a booking (`booking`) the partner is every session's, which the
// partner's confirms say; the Cc list stays this session's own. While the
// project is a surprise (`partnerLeftOut`), a partner on it shows with a line
// saying they're left out, in place of the one on what a partner gets, and the
// route refuses a new one and the invite. On a booking that shows them the
// surprise all the same (`surpriseSeen`), a red line on every session says so
// instead. What to change when it's no longer one (SURPRISE_OVER) shows under
// that line, or under the field when a new partner was refused for it.

// `typed` is false for a button that sends nothing anyone typed.
const postPeople = (body: Record<string, unknown>, { fallback = "Couldn't save. Try again.", typed = true } = {}) =>
  postJson("/api/admin/people", body, { fallback, typed });

export default function AdminPeople({
  projectId,
  clientFirst,
  partnerEmail,
  partnerName,
  ccEmails,
  partnerLeftOut = false,
  surpriseSeen = false,
  booking,
}: {
  projectId: string;
  // How the card names the client (clientFirst in thread-mail.ts).
  clientFirst: string;
  partnerEmail?: string;
  partnerName?: string;
  ccEmails: string[];
  // The partner gets nothing yet: it's a surprise whose day hasn't passed.
  partnerLeftOut?: boolean;
  // They can see it all the same: they're the client on another session of
  // the booking (givesAwaySurprise in src/lib/bundles.ts).
  surpriseSeen?: boolean;
  // The booking this project is a session of, by its name.
  booking?: { label: string };
}) {
  const router = useRouter();
  const first = clientFirst;
  const [editing, setEditing] = useState(false);
  const [partnerText, setPartnerText] = useState("");
  const [partnerError, setPartnerError] = useState<string | undefined>();
  const [ccError, setCcError] = useState<string | undefined>();
  const [busy, setBusy] = useState<"partner" | "remove" | "invite" | "cc" | null>(null);
  const [state, setState] = useState<"idle" | "ok" | "error">("idle");
  const [line, setLine] = useState("");
  // Whether the line is about the partner and didn't work, so it shows there.
  const [atPartner, setAtPartner] = useState(false);
  // The invite's key, for the partner it was made for.
  const invite = useRef<{ for: string; key: string } | null>(null);

  const showPartnerField = !partnerEmail || editing;
  const partnerHelp = partnerLeftOut
    ? undefined
    : `Gets your emails from the site and the answers it relays, with ${first}. Can write on the thread, and signs in to the client portal with this address.`;

  function say(next: "ok" | "error", text: string) {
    setState(next);
    setLine(text);
    setAtPartner(false);
  }
  function partnerFailed(text: string) {
    say("error", text);
    setAtPartner(true);
  }

  // The line after a saved add, by whether the client's note went.
  function addedLine(json: Record<string, unknown>) {
    if (json.notice === "sent") return `Added. ${first} was emailed about it.`;
    if (json.notice === "failed") {
      const why = typeof json.reason === "string" ? json.reason : "it wasn't sent";
      return `Added. The email to ${first} didn't go (${why}). Tell them yourself.`;
    }
    return "Already saved.";
  }

  async function savePartner() {
    const address = partnerText.trim();
    if (!address) return;
    const where = booking ? ` on every session of ${booking.label}` : "";
    const question = `Add ${address} as ${first}'s partner${where}? They get your emails from the site with ${first} and can sign in to the client portal. ${first} gets an email naming them.`;
    if (!window.confirm(question)) return;
    setBusy("partner");
    setPartnerError(undefined);
    setState("idle");
    const answer = await postPeople({ projectId, action: "set-partner", email: address, key: crypto.randomUUID() });
    setBusy(null);
    if (!answer.ok) {
      if (answer.status === 422) setPartnerError(answer.error);
      else partnerFailed(answer.error);
      return;
    }
    say("ok", addedLine(answer.json));
    setPartnerText("");
    setEditing(false);
    router.refresh();
  }

  async function removePartner() {
    if (!partnerEmail) return;
    const question = booking
      ? `Take ${partnerEmail} off as the partner on every session of ${booking.label}? They stop getting your emails and can't open the portal.`
      : `Take ${partnerEmail} off? They stop getting your emails and can't open the portal.`;
    if (!window.confirm(question)) return;
    setBusy("remove");
    setState("idle");
    const answer = await postPeople(
      { projectId, action: "remove-partner", email: partnerEmail, key: crypto.randomUUID() },
      { typed: false },
    );
    setBusy(null);
    if (!answer.ok) {
      partnerFailed(answer.error);
      return;
    }
    say("ok", "Removed.");
    router.refresh();
  }

  async function sendInvite() {
    if (!partnerEmail) return;
    if (!window.confirm(`Email ${partnerEmail} a one-click sign-in link to the client portal?`)) return;
    if (invite.current?.for !== partnerEmail) invite.current = { for: partnerEmail, key: crypto.randomUUID() };
    setBusy("invite");
    setState("idle");
    const answer = await postPeople(
      { projectId, action: "invite-partner", email: partnerEmail, key: invite.current.key },
      { fallback: "Couldn't send. Try again.", typed: false },
    );
    setBusy(null);
    // A retry after a failure or a lost answer reuses the key; once the
    // route has answered for sure, the next invite is a new one.
    if (answer.ok || answer.status === 409) invite.current = null;
    if (answer.ok) say("ok", "Sent. The link works for 20 minutes.");
    else partnerFailed(answer.error);
  }

  async function addCc(address: string): Promise<boolean> {
    if (!window.confirm(`Copy ${address} on your emails from the site? ${first} gets an email naming them.`)) {
      return false;
    }
    setBusy("cc");
    setCcError(undefined);
    setState("idle");
    const answer = await postPeople({ projectId, action: "add-cc", email: address, key: crypto.randomUUID() });
    setBusy(null);
    if (!answer.ok) {
      if (answer.status === 422) setCcError(answer.error);
      else say("error", answer.error);
      return false;
    }
    say("ok", addedLine(answer.json));
    router.refresh();
    return true;
  }

  async function removeCc(address: string): Promise<boolean> {
    if (!window.confirm(`Take ${address} off the Cc list? They stop getting copies.`)) return false;
    setCcError(undefined);
    setState("idle");
    const answer = await postPeople(
      { projectId, action: "remove-cc", email: address, key: crypto.randomUUID() },
      { typed: false },
    );
    if (!answer.ok) {
      say("error", answer.error);
      return false;
    }
    say("ok", "Removed.");
    router.refresh();
    return true;
  }

  const partnerLine = <FormStatus state={atPartner ? state : "idle"} error={line} />;
  const seenLine = surpriseSeen && <p className="text-sm text-danger">{SURPRISE_SEEN}</p>;

  return (
    <div className="space-y-6">
      <div>
        {showPartnerField ? (
          <div className="space-y-3">
            {seenLine}
            <EmailField
              id="people-partner"
              label="Partner"
              value={partnerText}
              onChange={(v) => {
                setPartnerText(v);
                setPartnerError(undefined);
              }}
              help={partnerHelp}
              error={partnerError}
              placeholder="name@example.com"
              autoComplete="off"
            />
            {partnerError === SURPRISE_REFUSAL && <p className="text-xs text-muted">{SURPRISE_OVER}</p>}
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
              <Button
                variant="main"
                size="sm"
                onClick={savePartner}
                disabled={!partnerText.trim()}
                loading={busy === "partner"}
                loadingLabel="Saving…"
              >
                Save partner
              </Button>
              {editing && (
                <Button
                  variant="text"
                  onClick={() => {
                    setEditing(false);
                    setPartnerText("");
                    setPartnerError(undefined);
                    setState("idle");
                  }}
                >
                  Cancel
                </Button>
              )}
              {partnerLine}
            </div>
          </div>
        ) : (
          <div>
            <p className={labelClass}>Partner</p>
            <div className="rounded-lg border border-border p-3">
              {partnerName?.trim() && <div className="truncate text-sm">{partnerName}</div>}
              <div className={`truncate text-sm ${partnerName?.trim() ? "text-muted" : ""}`}>{partnerEmail}</div>
              {(partnerLeftOut || surpriseSeen) && (
                <div className="mt-2 space-y-1 text-xs text-muted">
                  {seenLine || <p>{PARTNER_LEFT_OUT}</p>}
                  <p>{SURPRISE_OVER}</p>
                </div>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1">
                <Button
                  variant="main"
                  size="sm"
                  onClick={sendInvite}
                  loading={busy === "invite"}
                  loadingLabel="Sending…"
                >
                  Send sign-in link
                </Button>
                <Button
                  variant="text"
                  onClick={() => {
                    setEditing(true);
                    setPartnerText("");
                    setState("idle");
                  }}
                >
                  Change
                </Button>
                <Button variant="text" onClick={removePartner} loading={busy === "remove"} loadingLabel="Removing…">
                  Remove
                </Button>
                {partnerLine}
              </div>
            </div>
            {partnerHelp && <p className="mt-1.5 text-sm text-muted">{partnerHelp}</p>}
          </div>
        )}
      </div>

      <EmailListField
        id="people-cc"
        label="Cc list"
        help="Copied on your emails from the site and on the answers it relays. Their replies are filed here. No portal access."
        values={ccEmails}
        onAdd={addCc}
        onRemove={removeCc}
        onEdit={() => setCcError(undefined)}
        max={CC_MAX}
        fullMessage={CC_FULL}
        error={ccError}
        adding={busy === "cc"}
      />

      <FormStatus state={atPartner ? "idle" : state} ok={line} error={line} className="block" />
    </div>
  );
}
