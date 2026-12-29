"use client";

// "Start a bundle" on the booking panel of a project in no booking: the
// project becomes one session of a bundle's booking, made with the bundle's
// other sessions, its total and its payments in one go (`start-bundle` on
// /api/admin/booking). The owner picks the bundle (the one the project's
// package names is picked already), the booking's name and any days he knows;
// everything else is shown, not asked. What each bundle shows comes worked out
// from the page (bundleOffer in src/lib/bundle-start.ts). The total shown is
// posted with it, so a price changed since is refused rather than started.
// Once it's started the page draws the booking, so the line that says so is
// the panel's to keep (`onStarted`).

import { useState } from "react";
import { useRouter } from "next/navigation";
import { post, type Report } from "@/components/admin/booking-post";
import Badge from "@/components/ui/Badge";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import DateField, { halfTyped } from "@/components/ui/fields/DateField";
import SelectField from "@/components/ui/fields/SelectField";
import TextField from "@/components/ui/fields/TextField";
import { BOOKING_LABEL_MAX } from "@/lib/booking-fields";
import type { BundleOffer } from "@/lib/bundle-start";

const dayId = (i: number) => `start-bundle-day-${i + 1}`;

export default function StartBundleForm({
  projectId,
  offer,
  onStarted,
}: {
  projectId: string;
  offer: BundleOffer;
  // Told what was started, just before the page is drawn again.
  onStarted: (line: string) => void;
}) {
  const router = useRouter();
  // The bundle and the name follow the page until the owner changes them.
  const [picked, setPicked] = useState<string | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  // The days picked, by bundle and session, so looking at another bundle and
  // back keeps them.
  const [days, setDays] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<Report | null>(null);
  const choice = offer.choices.find((c) => c.id === (picked ?? offer.named));
  const label = typed ?? choice?.name ?? "";
  const dayOf = (i: number) => (choice && !choice.rows[i].day && days[`${choice.id} ${i}`]) || "";

  async function start(e: React.FormEvent) {
    e.preventDefault();
    if (!choice || !label.trim() || busy) return;
    if (choice.rows.some((row, i) => !row.day && halfTyped(document.getElementById(dayId(i)), dayOf(i)))) return;
    setBusy(true);
    setReport(null);
    const out = await post({
      action: "start-bundle",
      projectId,
      bundle: choice.id,
      label: label.trim(),
      days: choice.rows.map((_, i) => dayOf(i) || null),
      totalCents: choice.totalCents,
    });
    setBusy(false);
    if (!("ok" in out)) {
      setReport(out);
      return;
    }
    onStarted(choice.started);
    router.refresh();
  }

  return (
    <form onSubmit={start} noValidate aria-labelledby="start-bundle-heading" className="space-y-4">
      <h3 id="start-bundle-heading" className="font-serif text-xl leading-snug">
        Start a bundle
      </h3>
      {offer.refusal && <p>{offer.refusal}</p>}
      {offer.missing.map((line) => (
        <p key={line} className="text-[0.9375rem] text-muted">
          {line}
        </p>
      ))}
      {offer.choices.length > 0 && (
        <SelectField
          id="start-bundle"
          label="Bundle"
          value={choice?.id ?? ""}
          onChange={(id) => {
            setPicked(id);
            setReport(null);
          }}
          placeholder="Select a bundle"
          options={offer.choices.map((c) => ({ value: c.id, label: c.name }))}
        />
      )}
      {choice && (
        <>
          <TextField
            id="start-bundle-name"
            label="Booking name"
            value={label}
            onChange={setTyped}
            help="The client sees this name in their portal."
            maxLength={BOOKING_LABEL_MAX}
            required
          />
          <section aria-labelledby="start-bundle-sessions" className="space-y-2">
            <h4 id="start-bundle-sessions" className="text-base font-medium">
              Sessions
            </h4>
            <ul className="divide-y divide-border">
              {choice.rows.map((row, i) => (
                <li key={`${choice.id} ${i}`} className="space-y-2 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{row.name}</span>
                    {row.mine && <Badge tone="muted">This project</Badge>}
                  </div>
                  {row.day ? (
                    <p className="text-[0.9375rem] text-muted">{`${row.day}. To change it, use Event date on this page.`}</p>
                  ) : (
                    <DateField
                      id={dayId(i)}
                      label={
                        <>
                          Date (optional)<span className="sr-only">{` for ${row.name}`}</span>
                        </>
                      }
                      value={dayOf(i)}
                      onChange={(day) => setDays((all) => ({ ...all, [`${choice.id} ${i}`]: day }))}
                      help={row.words}
                    />
                  )}
                </li>
              ))}
            </ul>
          </section>
          <div className="space-y-2">
            <p>{choice.money}</p>
            {choice.notes.map((note) => (
              <p key={note} className="text-[0.9375rem] text-muted">
                {note}
              </p>
            ))}
            <p>{choice.sees}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="main" size="sm" disabled={!label.trim()} loading={busy} loadingLabel="Starting…">
              Start {choice.name}
            </Button>
            {report && <FormStatus state={report.state} ok={report.text} error={report.text} />}
          </div>
        </>
      )}
    </form>
  );
}
