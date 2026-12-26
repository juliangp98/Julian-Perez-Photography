"use client";

// Adds a dated note to the project's activity log (/api/admin/update). A note
// that didn't go stays in the box, and one with no answer, which a second press
// could add twice, says to look for it first (`once`).

import { useState } from "react";
import { useRouter } from "next/navigation";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import { inputClass, labelClass } from "@/components/ui/fields/Field";
import { postJson } from "@/lib/post-json";

export default function AddNote({ projectId }: { projectId: string }) {
  const router = useRouter();
  const [note, setNote] = useState("");
  const [state, setState] = useState<"idle" | "saving" | "ok" | "error">("idle");
  const [error, setError] = useState("");

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!note.trim()) return;
    setState("saving");
    const sent = await postJson(
      "/api/admin/update",
      { id: projectId, note: note.trim() },
      { fallback: "Couldn't add the note. Try again.", once: "hub" },
    );
    if (!sent.ok) {
      setError(sent.error);
      setState("error");
      return;
    }
    setNote("");
    setState("ok");
    router.refresh();
  }

  return (
    <form onSubmit={add} className="space-y-2">
      <label htmlFor="activity-note" className={labelClass}>
        Add a note <span className="font-normal text-muted">(private)</span>
      </label>
      <textarea
        id="activity-note"
        rows={2}
        maxLength={2000}
        readOnly={state === "saving"}
        value={note}
        onChange={(e) => {
          setNote(e.target.value);
          if (state !== "saving") setState("idle");
        }}
        className={inputClass}
      />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button
          type="submit"
          variant="main"
          size="sm"
          disabled={!note.trim()}
          loading={state === "saving"}
          loadingLabel="Adding…"
        >
          Add note
        </Button>
        <FormStatus
          state={state === "ok" ? "ok" : state === "error" ? "error" : "idle"}
          ok="Added."
          error={error}
        />
      </div>
    </form>
  );
}
