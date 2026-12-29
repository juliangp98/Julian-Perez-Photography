"use client";

// "What drafts learn from", on the Content page's Emails tab: the emails the
// drafter can take Julian's voice from, by kind and as it sees them, each with
// Remove, how much of his latest drafts he kept, a form to add an email he
// sent somewhere else, and the switch that turns learning off
// (/api/admin/voice).

import { useState } from "react";
import { useRouter } from "next/navigation";
import { partTitle } from "@/components/area/AreaPage";
import Button from "@/components/ui/Button";
import Fold, { Folds } from "@/components/ui/Fold";
import FormStatus from "@/components/ui/FormStatus";
import Panel from "@/components/ui/Panel";
import SelectField from "@/components/ui/fields/SelectField";
import { inputClass, labelClass } from "@/components/ui/fields/Field";
import { VOICE_KINDS } from "@/lib/ai/voice-kinds";
import { PASTED_MAX } from "@/lib/ai/voice-samples";
import { postJson } from "@/lib/post-json";

export type VoiceExample = { id: string; source: "sent" | "added"; text: string; from: string };
export type VoiceGroup = { key: string; label: string; kept?: string; examples: VoiceExample[] };

type Report = { state: "ok" | "error"; text: string };
const FAILED = "Couldn't save. Try again.";
const TOP = "top";

async function post(
  body: Record<string, unknown>,
  typed = true,
): Promise<{ json: Record<string, unknown> } | Report> {
  const sent = await postJson("/api/admin/voice", body, { fallback: FAILED, typed });
  return sent.ok ? { json: sent.json } : { state: "error", text: sent.error };
}

export default function VoiceExamples({ learning, groups }: { learning: boolean; groups: VoiceGroup[] }) {
  const router = useRouter();
  const [on, setOn] = useState(learning);
  const [busy, setBusy] = useState("");
  // What the last action came to, and where it shows: under the switch, in a
  // kind's list, or beside the email whose Remove failed.
  const [report, setReport] = useState<(Report & { at: string }) | null>(null);
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());

  async function toggle() {
    setBusy("learning");
    const answer = await post({ action: "learning", on: !on }, false);
    setBusy("");
    if ("state" in answer) return setReport({ ...answer, at: TOP });
    setOn(!on);
    setReport({
      state: "ok",
      text: on ? "New drafts won't use your emails." : "New drafts learn from your emails again.",
      at: TOP,
    });
    router.refresh();
  }

  async function remove({ id, source }: VoiceExample, group: VoiceGroup) {
    const question =
      source === "added"
        ? "Remove this email? It's deleted from the list."
        : "Stop learning from this email? It stays in the client's messages.";
    if (!window.confirm(question)) return;
    setBusy(id);
    const answer = await post({ action: "remove", source, id }, false);
    setBusy("");
    if ("state" in answer) return setReport({ ...answer, at: id });
    // The button goes with its email, so the focus moves to the kind it was
    // in, or to the heading when that was the kind's last one.
    const stays = group.kept || group.examples.length > 1;
    document.getElementById(stays ? `voice-${group.key}` : "voice-heading")?.focus();
    setGone(new Set([...gone, id]));
    setReport({ state: "ok", text: "Removed.", at: stays ? group.key : TOP });
    router.refresh();
  }

  const status = (at: string, className?: string) =>
    report?.at === at && <FormStatus state={report.state} ok={report.text} error={report.text} className={className} />;

  const shown = groups.map((g) => ({ ...g, examples: g.examples.filter((e) => !gone.has(e.id)) }));
  return (
    <section aria-labelledby="voice-heading">
      <h2 id="voice-heading" tabIndex={-1} className={partTitle}>
        What drafts learn from
      </h2>
      <p className="mt-1 text-[0.9375rem] text-muted">
        {on
          ? "Each draft reads up to three of your emails, closest in kind first, to sound like you. It sees them as they are here, with the names, dates and prices taken out."
          : "Drafts aren't using your emails. Turn this on and each one reads up to three of them, as they are here, to sound like you."}
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button variant="choice" size="sm" pressed={on} onClick={toggle} loading={busy === "learning"} loadingLabel="Saving…">
          Learn from my emails
        </Button>
        {status(TOP)}
      </div>
      {shown.every((g) => !g.examples.length) && (
        <p className="mt-4 text-muted">Nothing yet. Emails you write to clients show up here once they&rsquo;re sent.</p>
      )}
      <div className="mt-4">
        <Folds>
          {shown
            .filter((g) => g.examples.length || g.kept)
            .map((g) => (
              <Fold
                key={g.key}
                id={`voice-${g.key}`}
                title={g.label}
                note={g.examples.length === 1 ? "1 email" : `${g.examples.length} emails`}
                under={g.kept}
              >
                {status(g.key, "mb-3 block")}
                <ul className="space-y-4">
                  {g.examples.map((e) => (
                    <li key={e.id} className="border-t border-border pt-4 first:border-t-0 first:pt-0">
                      <p className="max-w-[44em] whitespace-pre-line wrap-anywhere">{e.text}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-x-5 text-sm text-muted">
                        {e.from}
                        <Button
                          variant="text"
                          onClick={() => remove(e, g)}
                          loading={busy === e.id}
                          loadingLabel="Removing…"
                          aria-label={`Remove: ${e.from}, ${e.text.slice(0, 60)}`}
                        >
                          Remove
                        </Button>
                        {status(e.id)}
                      </div>
                    </li>
                  ))}
                </ul>
              </Fold>
            ))}
          <AddEmail onAdded={() => router.refresh()} />
        </Folds>
      </div>
    </section>
  );
}

// An email he sent somewhere else, pasted, checked as the drafter would see
// it, then saved under its kind.
function AddEmail({ onAdded }: { onAdded: () => void }) {
  const [text, setText] = useState("");
  const [kind, setKind] = useState("");
  const [preview, setPreview] = useState("");
  const [busy, setBusy] = useState<"" | "check" | "save">("");
  const [report, setReport] = useState<Report | null>(null);

  async function check(e: React.FormEvent) {
    e.preventDefault();
    setBusy("check");
    setReport(null);
    const answer = await post({ action: "preview", text });
    setBusy("");
    if ("state" in answer) return setReport(answer);
    setPreview(String(answer.json.example ?? ""));
  }

  async function save() {
    setBusy("save");
    const answer = await post({ action: "add", kind, text });
    setBusy("");
    if ("state" in answer) return setReport(answer);
    setText("");
    setPreview("");
    setReport({ state: "ok", text: "Added." });
    onAdded();
  }

  return (
    <Fold title="Add one of your emails">
      <form onSubmit={check} className="space-y-5">
        <div>
          <label htmlFor="voice-text" className={labelClass}>
            An email you sent a client
          </label>
          <textarea
            id="voice-text"
            rows={8}
            required
            maxLength={PASTED_MAX}
            value={text}
            readOnly={!!busy}
            onChange={(e) => {
              setText(e.target.value);
              setPreview("");
            }}
            className={inputClass}
          />
        </div>
        <SelectField
          id="voice-kind"
          label="What kind of email it is"
          value={kind}
          onChange={setKind}
          options={VOICE_KINDS.map((k) => ({ value: k.key, label: k.label }))}
          placeholder="Pick one"
          required
        />
        {preview && (
          <Panel>
            <p className="text-sm text-muted">What a draft will see:</p>
            <p className="mt-1.5 whitespace-pre-line wrap-anywhere">{preview}</p>
          </Panel>
        )}
        <div className="flex flex-wrap items-center gap-3">
          {preview ? (
            <Button variant="main" size="sm" onClick={save} type="button" disabled={!kind} loading={busy === "save"} loadingLabel="Adding…">
              Add it
            </Button>
          ) : (
            <Button variant="main" size="sm" type="submit" disabled={!text.trim()} loading={busy === "check"} loadingLabel="Checking…">
              Check it
            </Button>
          )}
          {report && <FormStatus state={report.state} ok={report.text} error={report.text} />}
        </div>
      </form>
    </Fold>
  );
}
