"use client";

// What the client's answers say otherwise than the project, a line each, with a
// quiet Dismiss for when the project is the one that's right. A dismissed line is
// marked on the project beside Today's rows (apartKey in
// src/lib/project-state.ts), and shows again once either of the two changes. It's
// drawn with no line too, so what was done stays on screen after the last goes.
// Dismiss goes with its line, so the focus moves to the next one's, or to what
// was done when none is left.

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import { postJson } from "@/lib/post-json";

export type ApartLine = { key: string; text: string };

export default function AnswersApart({ projectId, lines }: { projectId: string; lines: ApartLine[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  // The ones dismissed here, which the page still has until it's drawn again.
  const [gone, setGone] = useState<string[]>([]);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const shown = lines.filter(({ key }) => !gone.includes(key));
  const list = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLDivElement>(null);
  // Where the line being dismissed stands, until it's gone.
  const leaving = useRef<number | null>(null);

  useEffect(() => {
    const at = leaving.current;
    leaving.current = null;
    // Not from anything else that was pressed meanwhile.
    if (at === null || document.activeElement !== document.body) return;
    const left = list.current?.querySelectorAll("button") ?? [];
    (left[at] ?? left[at - 1] ?? status.current)?.focus();
  }, [gone]);

  if (!shown.length && !done) return null;

  async function dismiss(key: string) {
    setBusy(key);
    setDone(false);
    setError("");
    const sent = await postJson(
      "/api/admin/update",
      { id: projectId, dismiss: { key } },
      { fallback: "Couldn't save that. Try again.", typed: false },
    );
    setBusy("");
    if (!sent.ok) return setError(sent.error);
    leaving.current = shown.findIndex((line) => line.key === key);
    setGone((before) => [...before, key]);
    setDone(true);
    router.refresh();
  }

  return (
    <div ref={list} className="space-y-1">
      {shown.map(({ key, text }, i) => (
        <div key={key} className="flex flex-wrap items-center gap-x-5">
          <p id={`apart-${i}`}>{text}</p>
          <Button
            variant="text"
            aria-describedby={`apart-${i}`}
            loading={busy === key}
            loadingLabel="Saving…"
            onClick={() => dismiss(key)}
          >
            Dismiss
          </Button>
        </div>
      ))}
      <div id="apart-status" ref={status} tabIndex={-1} className="empty:hidden focus:outline-none">
        <FormStatus
          state={error ? "error" : done ? "ok" : "idle"}
          ok="Dismissed. It comes back if either one changes."
          error={error}
        />
      </div>
    </div>
  );
}
