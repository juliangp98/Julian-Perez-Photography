"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import WritingAssist, { type AssistContext } from "@/components/forms/WritingAssist";
import RichTextField from "@/components/ui/fields/RichTextField";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import { parseRich, textOf, textToHtml } from "@/lib/rich-text";

// The client's side of the thread: write to Julian from the portal, with the
// same formatting toolbar as Compose. The post is the editor's HTML, which
// the route cleans and derives the text from. It lands on the project's
// thread and in his inbox. On a booking's page the box is the booking's: it
// posts the booking's id beside its current session's (`projectId`), and the
// route files it on the session that's current when it's sent.
export default function PortalMessageBox({
  projectId,
  bookingId,
  aiEnabled,
  service,
  assistContext,
}: {
  projectId: string;
  bookingId?: string;
  aiEnabled: boolean;
  service?: string;
  assistContext: AssistContext;
}) {
  const router = useRouter();
  // The message as HTML.
  const [body, setBody] = useState("");
  // Asks the field to take focus: a count, bumped when a draft goes in.
  const [focusAsk, setFocusAsk] = useState(0);
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [error, setError] = useState("");
  // The message's words, read the way the route reads them, for the empty
  // check and the assist's notes.
  const text = useMemo(() => textOf(parseRich(body)), [body]);

  function edit(html: string) {
    setBody(html);
    if (state !== "sending") setState("idle");
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim() || state === "sending") return;
    setState("sending");
    const res = await fetch("/api/portal/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, ...(bookingId ? { bookingId } : {}), bodyHtml: body }),
    }).catch(() => null);
    if (res?.ok) {
      setBody("");
      setState("sent");
      router.refresh();
      return;
    }
    // The message stays in the box to try again.
    setError((await res?.json().catch(() => null))?.error ?? "Couldn't send. Try again.");
    setState("error");
  }

  return (
    <form onSubmit={send} className="mt-5 space-y-3">
      <div>
        <RichTextField
          id="portal-message"
          ariaLabel="Write to Julian"
          placeholder="Write to Julian…"
          rows={4}
          value={body}
          onChange={edit}
          focusRequest={focusAsk}
        />
        <WritingAssist
          id="portal-message"
          assist={{
            kind: "portal-note",
            question: "A message or question for your photographer",
            service,
            enabled: aiEnabled,
            getContext: () => assistContext,
          }}
          seedText={() => text}
          onUse={(draft) => {
            edit(textToHtml(draft));
            setFocusAsk((n) => n + 1);
          }}
        />
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <Button
          type="submit"
          size="lg"
          disabled={!text.trim()}
          loading={state === "sending"}
          loadingLabel="Sending…"
        >
          Send
        </Button>
        <FormStatus
          state={state === "sent" ? "ok" : state}
          ok="Sent. I'll see it in my email too."
          error={error}
        />
      </div>
    </form>
  );
}
