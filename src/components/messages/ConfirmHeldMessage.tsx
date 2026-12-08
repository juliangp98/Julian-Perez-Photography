"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";

// Confirms a held message is really from who it names ("It's from Avery",
// "It's from Sam", "It's from planner@x.com"; /api/admin/messages, action
// "confirm") and says so on the spot. The couple's message then joins the
// conversation and their portal; a Cc person's shows in the portal when the
// couple was on it; a second photographer's stays the owner's. Nothing goes to
// the client. Files the message carried follow to the owner in one email, and
// the line names any that couldn't. The button shows only while `active`
// (canConfirm), and the route checks again; it stays mounted on its row, so
// that line outlasts the refresh.
export default function ConfirmHeldMessage({
  projectId,
  messageId,
  who,
  active,
}: {
  projectId: string;
  messageId: string;
  // Who the message names: the client's or the partner's first name, a
  // second photographer's name or address, or a Cc person's address.
  who: string;
  active: boolean;
}) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "sending" | "ok" | "error">("idle");
  const [error, setError] = useState("");
  const [notSent, setNotSent] = useState<string[]>([]);

  async function confirm() {
    setState("sending");
    const res = await fetch("/api/admin/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "confirm", projectId, messageId }),
    }).catch(() => null);
    const json = await res?.json().catch(() => null);
    if (res?.ok) {
      setNotSent(Array.isArray(json?.notSent) ? json.notSent : []);
      setState("ok");
      router.refresh();
      return;
    }
    setError(json?.error ?? "Couldn't confirm it. Try again.");
    setState("error");
  }

  if (state === "ok") {
    return (
      <FormStatus
        state="ok"
        ok={
          notSent.length
            ? `Confirmed. These files couldn't be sent to you: ${notSent.join(", ")}.`
            : "Confirmed."
        }
        className="mt-3 block"
      />
    );
  }
  if (!active && state === "idle") return null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <Button size="sm" variant="secondary" onClick={confirm} loading={state === "sending"} loadingLabel="Confirming…">
        {`It's from ${who}`}
      </Button>
      <FormStatus state={state} error={error} className="text-xs" />
    </div>
  );
}
