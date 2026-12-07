"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";

// Sends a held reply of the owner's to the client (/api/admin/messages,
// action "release"), under the button the held details and notices name
// ("Release to <first>"), and says so on the spot; the refreshed thread then marks
// the held copy as sent after review. The button shows only while `active`
// (canRelease), and the route checks again; it stays mounted on its row, so
// the line saying it went outlasts the refresh. Pressed twice, the route
// answers as sent and sends nothing.
export default function ReleaseHeldReply({
  projectId,
  messageId,
  who,
  active,
}: {
  projectId: string;
  messageId: string;
  // The client's first name, as the held details give it.
  who: string;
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
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <Button size="sm" onClick={release} loading={state === "sending"} loadingLabel="Sending…">
        Release to {who}
      </Button>
      <FormStatus state={state} error={error} className="text-xs" />
    </div>
  );
}
