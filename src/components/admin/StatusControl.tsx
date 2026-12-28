"use client";

// The project's status, set by hand: the one manual control over where a
// project stands, since emails and links move it on by themselves. A new pick
// waits for Save (so moving through the list by keyboard changes nothing),
// and the select follows a status that moved elsewhere (a link added, an email
// sent). Closing a project asks first, since it clears the follow-up and the
// date hold; so does moving a closed one to another closed status, when it
// has either to clear. A pick that couldn't be saved stays picked, and one that
// isn't saved yet is there on the page's other tabs (standing-draft.ts).

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Select from "@/components/ui/fields/Select";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import Label from "@/components/ui/Label";
import { CLIENT_STATUS_OPTIONS, CLIENT_STATUS_TERMINAL, type ClientStatus } from "@/lib/client-status";
import { postJson } from "@/lib/post-json";
import { standingDraft } from "@/lib/standing-draft";

export default function StatusControl({
  projectId,
  status,
  clears = false,
}: {
  projectId: string;
  status?: string;
  // Whether the project has a follow-up or a date hold that closing clears.
  clears?: boolean;
}) {
  const router = useRouter();
  const recorded = status ?? "new-inquiry";
  const [value, setValue] = useState(() => {
    const kept = standingDraft.get(projectId).status;
    return kept?.over === recorded ? kept.picked : recorded;
  });
  const [seen, setSeen] = useState(recorded);
  const [state, setState] = useState<"idle" | "saving" | "ok" | "error">("idle");
  const [error, setError] = useState("");
  // What this control saved last, so a status moved elsewhere since (a link
  // added, an email sent) clears its line.
  const [savedAs, setSavedAs] = useState<string | null>(null);
  if (recorded !== seen) {
    setSeen(recorded);
    setValue(recorded);
    if (state === "error" || (state === "ok" && recorded !== savedAs)) setState("idle");
  }
  const changed = value !== recorded;
  useEffect(() => {
    standingDraft.keep(projectId, { status: changed ? { picked: value, over: recorded } : undefined });
  }, [projectId, changed, value, recorded]);

  async function save() {
    if (!changed) return;
    // The server clears the follow-up and hold on any move to a closed
    // status, so the question follows the same rule.
    const wasClosed = CLIENT_STATUS_TERMINAL.includes(recorded as ClientStatus);
    const toClosed = CLIENT_STATUS_TERMINAL.includes(value as ClientStatus);
    const ask = toClosed && (!wasClosed || clears);
    const question = wasClosed
      ? "Its follow-up and date hold are cleared. Save the new status?"
      : "Close this project? Its follow-up and date hold are cleared.";
    if (ask && !window.confirm(question)) return;
    setState("saving");
    const sent = await postJson(
      "/api/admin/update",
      { id: projectId, fields: { status: value } },
      { fallback: "Couldn't save. Try again.", typed: false },
    );
    if (!sent.ok) {
      setError(sent.error);
      setState("error");
      return;
    }
    setSavedAs(value);
    setState("ok");
    router.refresh();
  }

  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
      <Label as="label" htmlFor="project-status">
        Status
      </Label>
      <Select
        id="project-status"
        density="compact"
        value={value}
        disabled={state === "saving"}
        onChange={(e) => {
          setValue(e.target.value);
          setState("idle");
        }}
      >
        {CLIENT_STATUS_OPTIONS.map((o) => (
          <option key={o.value} value={o.value}>
            {o.title}
          </option>
        ))}
      </Select>
      {changed && (
        <>
          <Button variant="main" size="sm" loading={state === "saving"} loadingLabel="Saving…" onClick={save}>
            Save status
          </Button>
          <Button
            variant="text"
            disabled={state === "saving"}
            onClick={() => {
              setValue(recorded);
              setState("idle");
            }}
          >
            Cancel
          </Button>
        </>
      )}
      <FormStatus
        state={state === "ok" ? "ok" : state === "error" ? "error" : "idle"}
        error={error}
      />
    </div>
  );
}
