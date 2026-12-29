"use client";

// "Sharing online" in the project form's private part: whether the project's
// people are OK with a journal post about it, whose first name may be used,
// the kids, and a note (src/lib/sharing.ts). What they wrote about it on a form
// shows beside his answer, in their words, with any no or limit on another
// session of the booking or another project of theirs that day. While one is
// unchecked his yes waits, and only the tick under their words settles it.
//
// A no, his or one of theirs he hasn't checked, one in answers waiting for
// review among them, lists the journal posts drafted from the project, to take
// down if one is up.
//
// The form saves it with everything else (useSharing's `post`). When the page
// is read again with an answer saved elsewhere, his in another tab say, the two
// are joined: whatever the other save changed shows here, so an old yes never
// goes over a newer no, and the rest of what's picked here stays. Newer words
// of theirs clear the tick, which was about the ones before.

import { useState } from "react";
import Panel from "@/components/ui/Panel";
import Field, { inputClass, labelClass } from "@/components/ui/fields/Field";
import SelectField from "@/components/ui/fields/SelectField";
import {
  SHARING_ANSWERS,
  SHARING_KEYS,
  SHARING_KIDS,
  SHARING_NOTE_MAX,
  joinSharing,
  type SharingAnswer,
  type SharingFields,
  type SharingKids,
  type SharingLine,
  type SharingView,
} from "@/lib/sharing";
import { TAKE_DOWN, draftLine } from "@/lib/journal-words";

export function useSharing(view: SharingView) {
  // `base` is the saved answer the picks are compared with and `at` when it
  // was saved: the page's, or the one just saved here while the page is still
  // refreshing. `page` is what the page last gave.
  const page = JSON.stringify([view.at, view.saved]);
  const [state, setState] = useState({
    fields: view.saved,
    base: view.saved,
    at: view.at,
    page,
    seen: view.seen,
    checked: false,
    // Something picked or ticked here met a change, and may not be as it was.
    met: false,
  });

  if (state.page !== page || state.seen !== view.seen) {
    const newer = state.page !== page;
    const elsewhere = newer && view.at !== state.at;
    // A tick holds through his own save, until the page shows it was used.
    const ticks = state.checked && view.check === "waiting";
    const checked = ticks && state.seen === view.seen && !elsewhere;
    const edited = SHARING_KEYS.some((k) => state.fields[k] !== state.base[k] && state.fields[k] !== view.saved[k]);
    setState({
      ...state,
      ...(newer
        ? { fields: joinSharing(state.fields, state.base, view.saved), base: view.saved, at: view.at }
        : {}),
      page,
      seen: view.seen,
      checked,
      met: state.met || (elsewhere && edited) || (ticks && !checked),
    });
  }

  const { fields, base, checked, met } = state;
  // The tick counts only while it's on the page.
  const asks = view.check === "waiting" && (fields.answer === "yes" || fields.answer === "limits");
  const post = { ...fields, note: fields.note.trim(), checked: asks && checked, at: state.at, seen: view.seen };
  return {
    fields,
    checked,
    asks,
    met,
    changed: SHARING_KEYS.some((k) => fields[k] !== base[k]) || post.checked,
    post,
    set: (values: Partial<SharingFields>) => setState((s) => ({ ...s, fields: { ...s.fields, ...values } })),
    setChecked: (on: boolean) => setState((s) => ({ ...s, checked: on })),
    // After a save: the answer as it went, saved at `at`. A field edited again
    // meanwhile keeps the edit. When the page was read again before the reply
    // came, it has this answer or a newer one already.
    settle: (posted: SharingFields & { at: string }, at: string) =>
      setState((s) => {
        if (s.at !== posted.at) return s;
        const { answer, client, partner, kids, note } = posted;
        const saved = { answer, client, partner, kids, note };
        const tidied = s.fields.note.trim() === note ? { ...s.fields, note } : s.fields;
        return { ...s, fields: tidied, base: saved, at, met: false };
      }),
    // After a save with nothing here to send: he has looked it over.
    looked: () => setState((s) => ({ ...s, met: false })),
  };
}

function Said({ title, lines }: { title: string; lines: SharingLine[] }) {
  return (
    <div>
      <p className="text-sm font-medium">{title}</p>
      <dl className="mt-1 space-y-2 text-sm">
        {lines.map((l) => (
          <div key={l.label}>
            <dt className="text-muted">{l.label}</dt>
            <dd className="whitespace-pre-line wrap-anywhere">{l.text}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export default function SharingOnline({
  view,
  sharing,
  couple,
}: {
  view: SharingView;
  sharing: ReturnType<typeof useSharing>;
  // Whether the project has a partner on it, whose yes is needed too.
  couple: boolean;
}) {
  const { fields, set } = sharing;
  return (
    <fieldset id="sharing-online" className="lands">
      <legend className="font-serif text-lg">Sharing online</legend>
      <p className="mt-1 text-sm text-muted">Ask them before you write a journal post about this one.</p>
      <div className="mt-4 space-y-5">
        <SelectField
          id="a-sharing"
          label="Are they OK with a journal post about this?"
          value={fields.answer}
          onChange={(answer) => set({ answer: answer as SharingAnswer | "" })}
          placeholder="Not asked yet"
          clearable
          help={couple ? "Wait until both of them have said yes." : undefined}
          options={SHARING_ANSWERS}
        />
        {sharing.met && (
          <p role="status" className="text-sm">
            Something here changed since you opened the page. Look it over before you save.
          </p>
        )}
        {view.moved && (
          <p className="text-sm">A name on this project changed since you noted this, so ask them again.</p>
        )}
        {view.held.map((name) => (
          <p key={name} className="text-sm">
            Read the answers waiting on {name || "this project"} first.
          </p>
        ))}
        {(view.said.length > 0 || view.others.length > 0) && (
          <Panel surface="background" className="space-y-4">
            {!fields.answer && view.saidNo && (
              <p className="text-sm">On the questionnaire they asked to keep their photos private.</p>
            )}
            {view.said.length > 0 && <Said title="What they wrote about sharing" lines={view.said} />}
            {view.others.map((o) => (
              <Said key={o.id} title={`From ${o.name}`} lines={o.lines} />
            ))}
            {sharing.asks && (
              <div>
                <label className="flex items-baseline gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={sharing.checked}
                    onChange={(e) => sharing.setChecked(e.target.checked)}
                    aria-describedby="a-sharing-check-help"
                  />
                  They wrote this. I&rsquo;ve checked with them.
                </label>
                <p id="a-sharing-check-help" className="mt-1 text-sm text-muted">
                  Your yes doesn&rsquo;t count until you tick this and save.
                </p>
              </div>
            )}
            {view.check === "checked" && <p className="text-sm text-muted">You&rsquo;ve checked this with them.</p>}
          </Panel>
        )}
        {view.drafts.length > 0 && (fields.answer === "no" || view.check === "waiting" || view.heldNo) && (
          <Panel surface="background">
            <p className="text-sm font-medium">Journal posts drafted from this project</p>
            <ul className="mt-1 space-y-1 text-sm wrap-anywhere">
              {view.drafts.map((draft) => (
                <li key={draftLine(draft)}>{draftLine(draft)}</li>
              ))}
            </ul>
            <p className="mt-2 text-sm">{TAKE_DOWN}</p>
          </Panel>
        )}
        <div className="grid sm:grid-cols-2 gap-5">
          <fieldset>
            <legend className={labelClass}>First names OK?</legend>
            <div className="space-y-2 text-sm">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={fields.client} onChange={(e) => set({ client: e.target.checked })} />
                Client
              </label>
              {(couple || fields.partner) && (
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={fields.partner} onChange={(e) => set({ partner: e.target.checked })} />
                  Partner
                </label>
              )}
            </div>
          </fieldset>
          <SelectField
            id="a-sharing-kids"
            label="Kids in the photos?"
            value={fields.kids}
            onChange={(kids) => set({ kids: kids as SharingKids | "" })}
            placeholder="Not answered yet"
            clearable
            options={SHARING_KIDS}
          />
        </div>
        <Field id="a-sharing-note" label="Anything to keep in mind?">
          <textarea
            id="a-sharing-note"
            rows={2}
            maxLength={SHARING_NOTE_MAX}
            value={fields.note}
            onChange={(e) => set({ note: e.target.value })}
            className={inputClass}
          />
        </Field>
      </div>
    </fieldset>
  );
}
