"use client";

// Lets a client or partner group their own projects into a booking on the
// dashboard, folded to one line until it's asked for, while nothing in it is booked yet: the bookings they may still
// change (every session an open lead without Julian's contract or invoice),
// with "Take out" on each session of one that has two or more, then their
// other projects of that kind to tick, either into a new booking with a name
// ("Group them", with two or more to tick) or into one of those bookings
// ("Add to <name>", picked from a list when there are several). Projects that
// can't be grouped here aren't listed. /api/portal/booking checks every rule
// again and refuses a request whole. Why it didn't work shows beside the button
// pressed, with what was ticked and typed still there: the route's reason, or
// the general line for a server failure, since the route's own words for one
// are Julian's. A done line shows at the end only once the route saved it, then
// the page refreshes.

import { useState } from "react";
import { useRouter } from "next/navigation";
import OpensUnder from "@/components/portal/OpensUnder";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import Label from "@/components/ui/Label";
import TextField from "@/components/ui/fields/TextField";
import SelectField from "@/components/ui/fields/SelectField";
import { BOOKING_LABEL_MAX } from "@/lib/booking-fields";
import { postJson } from "@/lib/post-json";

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
  // Why the last action didn't work, and the button it was: "new", "into" or
  // the session taken out.
  const [error, setError] = useState<{ at: string; text: string } | null>(null);
  const [done, setDone] = useState("");
  const target = bookings.find((b) => b.id === into) ?? bookings[0];

  function toggle(id: string) {
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  }

  async function post(at: string, body: unknown, doneText: (answer: Record<string, unknown>) => string) {
    setBusy(true);
    setError(null);
    setDone("");
    const sent = await postJson("/api/portal/booking", body, { fallback: FAILED, typed: at === "new" });
    setBusy(false);
    if (!sent.ok) {
      setError({ at, text: sent.status >= 500 ? FAILED : sent.error });
      return;
    }
    setSelected([]);
    setLabel("");
    setDone(doneText(sent.json));
    router.refresh();
  }

  const failure = (at: string, className: string) =>
    error?.at === at ? <FormStatus state="error" error={error.text} className={className} /> : null;

  const name = label.trim();
  return (
    <OpensUnder title="Group your projects">
      <div className="space-y-6">
        <div>
          <p className="mt-1 text-muted">
            Projects that go together, like a wedding and its engagement session, can share one booking: one page for
            all of them. You can group them here until one is booked. After that, write to me to change a booking.
          </p>
        </div>

        {bookings.map((b) => (
          <div key={b.id}>
            <Label as="h3" tone="gold" className="wrap-break-word">
              {b.label}
            </Label>
            <ul className="mt-2 divide-y divide-border rounded-lg border border-border bg-white">
              {b.sessions.map((s) => (
                <li key={s.id} className="px-4 py-1.5">
                  <div className="flex items-center justify-between gap-3">
                    <span>{s.name}</span>
                    {b.sessions.length >= 2 && (
                      <Button
                        variant="text"
                        disabled={busy}
                        onClick={() =>
                          post(s.id, { action: "leave", projectId: s.id }, (a) =>
                            a.dissolved ? `Taken out. ${b.label} ended, since one session was left.` : "Taken out.",
                          )
                        }
                      >
                        Take out<span className="sr-only"> {s.name}</span>
                      </Button>
                    )}
                  </div>
                  {failure(s.id, "mt-1 block")}
                </li>
              ))}
            </ul>
          </div>
        ))}

        {projects.length > 0 && (
          <div className="space-y-5">
            <fieldset>
              <Label as="legend">{bookings.length ? "Your other projects" : "Your projects"}</Label>
              <div className="mt-1">
                {projects.map((p) => (
                  <label key={p.id} className="flex cursor-pointer min-h-11 items-center gap-3">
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
                  variant="main"
                  disabled={selected.length < 2 || !name || busy}
                  loading={busy}
                  loadingLabel="Saving…"
                  onClick={() =>
                    post("new", { action: "join", projectIds: selected, label: name }, () => `Grouped into ${name}.`)
                  }
                >
                  Group them
                </Button>
                {failure("new", "block")}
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
                  variant="main"
                  disabled={selected.length < 1 || busy}
                  onClick={() =>
                    post(
                      "into",
                      { action: "join", projectIds: [...selected, ...target.sessions.map((s) => s.id)] },
                      () => `Added to ${target.label}.`,
                    )
                  }
                >
                  Add to {target.label}
                </Button>
                {failure("into", "block")}
              </div>
            )}
          </div>
        )}

        <FormStatus state={done ? "ok" : "idle"} ok={done} className="block" />
      </div>
    </OpensUnder>
  );
}
