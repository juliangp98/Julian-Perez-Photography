"use client";

// Lets a client or partner group their own projects into a booking on the
// dashboard, while nothing in it is booked yet: the bookings they may still
// change (every session an open lead without Julian's contract or invoice),
// with "Take out" on each session of one that has two or more, then their
// other projects of that kind to tick, either into a new booking with a name
// ("Group them", with two or more to tick) or into one of those bookings
// ("Add to <name>", picked from a list when there are several). Projects that can't be grouped here aren't
// listed. /api/portal/booking checks every rule again and refuses a request
// whole; its reason shows here, a server failure shows the general line, and
// a done line shows only once the route saved it, then the page refreshes.

import { useState } from "react";
import { useRouter } from "next/navigation";
import Panel from "@/components/ui/Panel";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import TextField from "@/components/ui/fields/TextField";
import SelectField from "@/components/ui/fields/SelectField";
import { BOOKING_LABEL_MAX } from "@/lib/booking-fields";

type Booking = { id: string; label: string; sessions: { id: string; name: string }[] };
type Project = { id: string; title: string };

const FAILED = "Couldn’t update. Try again.";

// Names a booking often takes, offered under the name field.
const SUGGESTED = ["Wedding + Engagement", "Maternity + Newborn", "Family + Newborn"];

export default function PortalGrouping({ bookings, projects }: { bookings: Booking[]; projects: Project[] }) {
  const router = useRouter();
  const [selected, setSelected] = useState<string[]>([]);
  const [label, setLabel] = useState("");
  const [into, setInto] = useState(bookings[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const target = bookings.find((b) => b.id === into) ?? bookings[0];

  function toggle(id: string) {
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  }

  async function post(body: unknown, doneText: (answer: { dissolved?: boolean }) => string) {
    setBusy(true);
    setError("");
    setDone("");
    try {
      const res = await fetch("/api/portal/booking", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = res.status < 500 ? await res.json().catch(() => null) : null;
      if (!res.ok) {
        // A refusal's reason; a server failure reads as the general line.
        setError(typeof data?.error === "string" && data.error ? data.error : FAILED);
        return;
      }
      setSelected([]);
      setLabel("");
      setDone(doneText(data ?? {}));
      router.refresh();
    } catch {
      setError(FAILED);
    } finally {
      setBusy(false);
    }
  }

  const name = label.trim();
  return (
    <Panel className="space-y-6">
      <div>
        <h2 className="font-serif text-2xl">Group your projects</h2>
        <p className="mt-2 text-sm text-muted">
          Projects that go together, like a wedding and its engagement session, can share one booking: one page
          for all of them. You can group them here until one is booked. After that, write to me to change a
          booking.
        </p>
      </div>

      {bookings.map((b) => (
        <div key={b.id}>
          <h3 className="text-xs uppercase tracking-[0.18em] text-accent">{b.label}</h3>
          <ul className="mt-2 divide-y divide-border rounded-lg border border-border bg-white">
            {b.sessions.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                <span>{s.name}</span>
                {b.sessions.length >= 2 && (
                  <Button
                    variant="text"
                    disabled={busy}
                    onClick={() =>
                      post({ action: "leave", projectId: s.id }, (a) =>
                        a.dissolved ? `Taken out. ${b.label} ended, since one session was left.` : "Taken out.",
                      )
                    }
                  >
                    Take out<span className="sr-only"> {s.name}</span>
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}

      {projects.length > 0 && (
        <div className="space-y-5">
          <fieldset>
            <legend className="text-xs uppercase tracking-[0.18em] text-muted">
              {bookings.length ? "Your other projects" : "Your projects"}
            </legend>
            <div className="mt-2 space-y-2">
              {projects.map((p) => (
                <label key={p.id} className="flex cursor-pointer items-center gap-3 text-sm">
                  <input type="checkbox" checked={selected.includes(p.id)} onChange={() => toggle(p.id)} />
                  <span>{p.title}</span>
                </label>
              ))}
            </div>
          </fieldset>

          {projects.length >= 2 && (
            <div className="space-y-3">
              <TextField
                id="grouping-name"
                label="Booking name"
                value={label}
                onChange={setLabel}
                maxLength={BOOKING_LABEL_MAX}
              />
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                {SUGGESTED.map((s) => (
                  <Button key={s} variant="text" onClick={() => setLabel(s)}>
                    {s}
                  </Button>
                ))}
              </div>
              <Button
                disabled={selected.length < 2 || !name || busy}
                loading={busy}
                loadingLabel="Saving…"
                onClick={() => post({ action: "join", projectIds: selected, label: name }, () => `Grouped into ${name}.`)}
              >
                Group them
              </Button>
            </div>
          )}

          {target && (
            <div className="space-y-3">
              {bookings.length > 1 && (
                <SelectField
                  id="grouping-into"
                  label="Booking"
                  value={target.id}
                  onChange={setInto}
                  options={bookings.map((b) => ({ value: b.id, label: b.label }))}
                />
              )}
              <Button
                variant="secondary"
                disabled={selected.length < 1 || busy}
                onClick={() =>
                  post(
                    { action: "join", projectIds: [...selected, ...target.sessions.map((s) => s.id)] },
                    () => `Added to ${target.label}.`,
                  )
                }
              >
                Add to {target.label}
              </Button>
            </div>
          )}
        </div>
      )}

      <FormStatus state={error ? "error" : done ? "ok" : "idle"} ok={done} error={error} className="block" />
    </Panel>
  );
}
