"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";

// Sends a held reply of the owner's to the people it was held for who are
// still on the project (/api/admin/messages, action "release"), under a
// button naming them ("Release to Avery and Sam"), with a line under it for
// each address it won't reach because it isn't on the project now, and says
// so on the spot; the refreshed thread then marks the held copy as sent after
// review. The button shows only while `active` (canRelease), and the route
// checks again; it stays mounted on its row, so the line saying it went
// outlasts the refresh. Pressed twice, the route answers as sent and sends
// nothing.
export default function ReleaseHeldReply({
  projectId,
  messageId,
  who,
  notTo = [],
  active,
}: {
  projectId: string;
  messageId: string;
  // Who it reaches, named as the alerts name them (peopleNames).
  who: string;
  // Addresses it was held for that aren't on the project now.
  notTo?: string[];
  active: boolean;
}) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "sending" | "ok" | "error">("idle");
  const [error, setError] = useState("");

  async function release() {
    setState("sending");
    const res = await fetch("/api/admin/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "release", projectId, messageId }),
    }).catch(() => null);
    if (res?.ok) {
      setState("ok");
      router.refresh();
      return;
    }
    setError((await res?.json().catch(() => null))?.error ?? "Couldn't send. Try again.");
    setState("error");
  }

  if (state === "ok") {
    return <FormStatus state="ok" ok={`Sent to ${who}.`} className="mt-3 block" />;
  }
  if (!active && state === "idle") return null;
  return (
    <div className="mt-3 space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" onClick={release} loading={state === "sending"} loadingLabel="Sending…">
          Release to {who}
        </Button>
        <FormStatus state={state} error={error} className="text-xs" />
      </div>
      {notTo.map((address) => (
        <p key={address} className="text-xs text-muted">
          Not to {address}: it isn&rsquo;t on the project now. Write to them in Compose.
        </p>
      ))}
    </div>
  );
}
