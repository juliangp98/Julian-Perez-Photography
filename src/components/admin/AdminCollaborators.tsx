"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import EmailField from "@/components/ui/fields/EmailField";
import TextField from "@/components/ui/fields/TextField";
import Button from "@/components/ui/Button";
import FormStatus, { lineCleared } from "@/components/ui/FormStatus";
import { isValidEmail } from "@/lib/field-format";
import { formatHumanDate, STUDIO_TIME_ZONE } from "@/lib/field-format";
import { postJson } from "@/lib/post-json";

export type Collaborator = { email: string; name?: string; addedAt?: string };

// Second-photographer access for one project: lists collaborators (read-only
// portal access), adds one by email with an optional name and invite, and
// removes one. Posts to /api/admin/collaborators and refreshes the page. Why a
// change didn't work shows under the button pressed: for an address the route
// refuses (already the client's, the partner's or on the Cc list), its reason.
// With no answer the invite may have gone, and a second press emails another,
// so the line says to look first (`once`).
export default function AdminCollaborators({
  projectId,
  collaborators,
}: {
  projectId: string;
  collaborators: Collaborator[];
}) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [sendInvite, setSendInvite] = useState(true);
  const [busy, setBusy] = useState<string | null>(null); // "add" | the email being removed
  // Why the last change didn't work, and what it was: "add", or the email
  // being removed.
  const [error, setError] = useState<{ at: string; text: string } | null>(null);
  const [done, setDone] = useState("");

  async function post(body: Record<string, unknown>, busyKey: string, doneText: string) {
    setBusy(busyKey);
    setError(null);
    setDone("");
    const sent = await postJson("/api/admin/collaborators", body, {
      fallback: "Couldn't update. Try again.",
      typed: busyKey === "add",
      ...(body.sendInvite ? { once: "hub" as const } : {}),
    });
    setBusy(null);
    if (!sent.ok) {
      setError({ at: busyKey, text: sent.error });
      return false;
    }
    setDone(doneText);
    router.refresh();
    return true;
  }

  async function add() {
    if (!isValidEmail(email)) {
      setDone("");
      setError(null);
      await lineCleared();
      setError({ at: "add", text: "Enter a valid email address." });
      return;
    }
    const ok = await post(
      {
        action: "add",
        projectId,
        email: email.trim(),
        name: name.trim() || undefined,
        sendInvite,
      },
      "add",
      "Added.",
    );
    if (ok) {
      setEmail("");
      setName("");
    }
  }

  return (
    <div>
      {collaborators.length === 0 ? (
        <p className="text-sm text-muted">
          No one else has access yet. Add a second photographer below to give
          them read-only access to this project&rsquo;s details and documents.
        </p>
      ) : (
        <ul className="space-y-2">
          {collaborators.map((c) => (
            <li key={c.email} className="rounded-lg border border-border p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="truncate text-sm">{c.name || c.email}</div>
                  {c.name && (
                    <div className="truncate text-xs text-muted">
                      {c.email}
                    </div>
                  )}
                  {c.addedAt && (
                    <div className="text-xs text-muted">
                      Added{" "}
                      {formatHumanDate(c.addedAt, { timeZone: STUDIO_TIME_ZONE })}
                    </div>
                  )}
                </div>
                <Button
                  variant="text"
                  className="whitespace-nowrap"
                  loading={busy === c.email}
                  loadingLabel="Removing…"
                  onClick={() =>
                    post(
                      { action: "remove", projectId, email: c.email },
                      c.email,
                      "Removed.",
                    )
                  }
                >
                  Remove
                </Button>
              </div>
              {error?.at === c.email && <FormStatus state="error" error={error.text} className="mt-2 block" />}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-4 space-y-3 border-t border-border pt-4">
        <EmailField
          id="collab-email"
          label="Add a second photographer"
          value={email}
          onChange={setEmail}
          placeholder="them@example.com"
        />
        <TextField
          id="collab-name"
          label="Name (optional)"
          value={name}
          onChange={setName}
        />
        <label className="flex items-center gap-2 text-sm text-muted">
          <input
            type="checkbox"
            checked={sendInvite}
            onChange={(e) => setSendInvite(e.target.checked)}
          />
          Email them a one-click sign-in link
        </label>
        <Button
          variant="secondary"
          size="sm"
          onClick={add}
          disabled={!email.trim()}
          loading={busy === "add"}
          loadingLabel="Granting…"
        >
          Grant access
        </Button>
        <FormStatus
          state={error?.at === "add" ? "error" : done ? "ok" : "idle"}
          ok={done}
          error={error?.text}
          className="block"
        />
      </div>
    </div>
  );
}
