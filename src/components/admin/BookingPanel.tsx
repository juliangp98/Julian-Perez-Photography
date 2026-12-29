"use client";

// The booking panel on a project's Details tab, on every project: with a booking,
// across the page under the form and the cards beside it, and on a one-off a
// narrower card among them. Each action posts to /api/admin/booking, says how it
// went in the line after it (the route's own words when it refuses), then
// refreshes the page.
//
// On a one-off: "Not part of a booking." (or, for a project older code
// grouped with others that have a different client or partner, which group
// it's in and why that isn't a booking), then "Turn into a booking", "Start
// a bundle" (StartBundleForm, where a bundle includes its service and it isn't
// past Booked) and "Add a session", which makes the booking first.
//
// On a session of a booking: its name (the client sees it) and the owner's
// notes on it (only he sees them) side by side. Under them, at the left, its
// sessions in order, each with its
// date, status and package, and "Take out", whose confirm says first when
// that ends the booking and deletes its notes, what the booking keeps (and,
// for a bundle, what's then the owner's to change), and
// when its contract leaves with the session (the last session of a booking
// that holds a contract, payments or terms stays, with a line naming them);
// who's on it; "Add a session"; "Add projects", the client's other projects
// outside it (those it can't take, shown and disabled with why); and "Join
// another booking" of the same client and partner, which moves its sessions,
// contract and payments here and ends it. At the right, "Contract and payments"
// (BookingMoney), which comes right after the sessions in the page's own order,
// and so on a phone.
//
// The lines after the name and the sessions belong to the panel, so a
// booking made or ended here still says so once the refreshed page draws
// the panel the other way; "Add a session" is kept the same way, by staying
// under the same keys. The panel stands somewhere else on the page then, so that
// line is brought into view.

import { Fragment, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import AddSessionForm, { type AddService } from "@/components/admin/AddSessionForm";
import BookingMoney, { type PanelMoney } from "@/components/admin/BookingMoney";
import StartBundleForm from "@/components/admin/StartBundleForm";
import { post, type Report } from "@/components/admin/booking-post";
import { useSavedFields } from "@/components/admin/use-saved-fields";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import Panel from "@/components/ui/Panel";
import { textLink } from "@/components/ui/tab-look";
import SelectField from "@/components/ui/fields/SelectField";
import TextField from "@/components/ui/fields/TextField";
import { helpId, inputClass, labelClass } from "@/components/ui/fields/Field";
import { endsOneFewer, lastSessionLine, moneyStaysLine } from "@/lib/booking-money";
import { BOOKING_LABEL_MAX } from "@/lib/booking-fields";
import { BOOKING_NOTES_MAX } from "@/lib/bookings";
import type { BundleOffer } from "@/lib/bundle-start";

// A session as the panel lists it, worked out on the page.
export type PanelSession = {
  id: string;
  // Its name in the booking (sessionNames).
  name: string;
  // Its date as the page shows dates, or none.
  date?: string;
  // Its status's title.
  status: string;
  package?: string;
  includedIn?: string;
  // No other session holds the package it's included in now, and that isn't
  // the bundle the booking is for.
  includedGone?: boolean;
  // Its package is the bundle the booking is for.
  holdsBundle?: boolean;
  // Taking it out leaves the booking without a contract (contractLeaves).
  contractLeaves?: boolean;
};

// The booking, read on one of its sessions.
export type PanelBooking = {
  id: string;
  label: string;
  notes: string;
  // Its package is a bundle's.
  bundled?: boolean;
  sessions: PanelSession[];
  // Its contract, payments and terms, and what "Contract and payments"
  // reads of its sessions.
  paperwork: PanelMoney;
  // Who's on it: the client and the partner (as this session reads them),
  // and each session's Cc list, by the session's name.
  people: { client: string; partner?: string; cc: { session: string; addresses: string[] }[] };
  // The client's other projects outside the booking, with why one can't be
  // added when it can't ("In <label>", "Different client or partner").
  candidates: { id: string; name: string; why?: string }[];
  // The client's other bookings with the same client and partner.
  others: { id: string; label: string }[];
};

type Section = "name" | "notes" | "sessions" | "link" | "merge";

// Names in a sentence: "A", "A and B", "A, B and C".
function inWords(parts: React.ReactNode[]): React.ReactNode {
  return parts.map((part, i) => (
    <Fragment key={i}>
      {i > 0 && (i === parts.length - 1 ? " and " : ", ")}
      {part}
    </Fragment>
  ));
}

const heading = "font-serif text-xl leading-snug";

// The owner's notes on the booking. Left alone, they follow the page (two
// bookings joined put their notes together); edited, they keep what's typed.
function NotesForm({
  saved,
  busy,
  line,
  save,
}: {
  saved: string;
  busy: boolean;
  line: React.ReactNode;
  // Posts the notes, and answers whether they were saved.
  save: (notes: string) => Promise<boolean>;
}) {
  const form = useSavedFields({ notes: saved });
  const { notes } = form.fields;
  return (
    <form
      data-prints=""
      onSubmit={async (e) => {
        e.preventDefault();
        if (form.dirty && (await save(notes))) form.settle({ notes });
      }}
      className="space-y-3"
    >
      <div>
        <label htmlFor="booking-notes" className={labelClass}>
          Notes
        </label>
        <textarea
          id="booking-notes"
          rows={4}
          maxLength={BOOKING_NOTES_MAX}
          value={notes}
          readOnly={busy}
          onChange={(e) => form.set({ notes: e.target.value })}
          aria-describedby={helpId("booking-notes")}
          className={inputClass}
        />
        <p id={helpId("booking-notes")} className="mt-1.5 text-sm text-muted">
          Only you see these.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          variant="main"
          size="sm"
          disabled={!form.dirty}
          loading={busy}
          loadingLabel="Saving…"
        >
          Save notes
        </Button>
        {line}
      </div>
    </form>
  );
}

export default function BookingPanel({
  projectId,
  projectName,
  services,
  addCovered,
  included,
  booking,
  grouped,
  bundles,
}: {
  projectId: string;
  // The project's display name, which a new booking's name starts from.
  projectName: string;
  services: AddService[];
  // Whether the booking would cover a session added now.
  addCovered: boolean;
  // The packages a session added now can be included in.
  included: string[];
  // The booking, on one of its sessions; absent on a one-off.
  booking?: PanelBooking;
  // On a one-off older code grouped with other projects that have a
  // different client or partner: those projects.
  grouped?: { id: string; name: string }[];
  // On a one-off a bundle can be started from: "Start a bundle"'s own data.
  bundles?: BundleOffer;
}) {
  const router = useRouter();
  const [reports, setReports] = useState<Partial<Record<Section, Report>>>({});
  const [busy, setBusy] = useState<Section | "create" | null>(null);
  const [newName, setNewName] = useState(projectName);
  const [label, setLabel] = useState(booking?.label ?? "");
  const [picked, setPicked] = useState<string[]>([]);
  const [other, setOther] = useState("");
  // A booking made or ended here (or since) starts its name afresh, and its
  // notes, contract and payments, which are keyed to it.
  const [shown, setShown] = useState(booking?.id);
  if (shown !== booking?.id) {
    setShown(booking?.id);
    setLabel(booking?.label ?? "");
    // Lines about the booking shown before are done with. A new booking keeps
    // the line that made it; a page left without one keeps the line that
    // tells how it ended.
    setReports((all) => (booking ? { name: all.name } : { sessions: all.sessions }));
  }

  const root = useRef<HTMLDivElement>(null);
  const drawnWith = useRef(!!booking);
  useEffect(() => {
    if (drawnWith.current === !!booking) return;
    drawnWith.current = !!booking;
    root.current?.querySelector('[role="status"]')?.scrollIntoView({ block: "center" });
  }, [booking]);

  const report = (section: Section, r: Report | undefined) => setReports((all) => ({ ...all, [section]: r }));
  const line = (section: Section, className = "") => {
    const r = reports[section];
    return r ? <FormStatus state={r.state} ok={r.text} error={r.text} className={className} /> : null;
  };

  // One action: the post, its line, then the page drawn again. `typed` is
  // false for one that sends nothing anyone typed.
  async function act(
    section: Section,
    body: Record<string, unknown>,
    done: (json: Record<string, unknown>) => string,
    typed = true,
  ) {
    setBusy(section);
    report(section, undefined);
    const out = await post(body, typed);
    setBusy(null);
    if (!("ok" in out)) {
      report(section, out);
      return false;
    }
    report(section, { state: "ok", text: done(out.json) });
    router.refresh();
    return true;
  }

  async function create(e: React.FormEvent) {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    setBusy("create");
    report("name", undefined);
    const out = await post({ action: "create", projectId, label: name });
    setBusy(null);
    if (!("ok" in out)) {
      report("name", out);
      return;
    }
    report("name", { state: "ok", text: "Saved." });
    router.refresh();
  }

  async function takeOut(session: PanelSession) {
    if (!booking) return;
    const count = booking.sessions.length;
    const hasNotes = !!booking.notes.trim();
    const { money } = booking.paperwork;
    // The last session of a booking that holds money stays, so there's
    // nothing to ask.
    const holds = count === 1 ? lastSessionLine(money, booking.label) : "";
    if (holds) {
      report("sessions", { state: "error", text: holds });
      return;
    }
    const ends = endsOneFewer(count, { notes: booking.notes, money });
    const question = [
      `Take ${session.name} out of ${booking.label}? Its mail and files stay with it.`,
      ends ? `${booking.label} ends with it.` : moneyStaysLine(money, booking.label),
      booking.bundled ? "Change the total and payments yourself." : "",
      booking.bundled && session.holdsBundle ? "Then change its package in Details." : "",
      ends && hasNotes ? "Its notes are deleted." : "",
      !ends && session.contractLeaves ? `Its contract goes with it, so ${booking.label} will need one.` : "",
    ]
      .filter(Boolean)
      .join(" ");
    if (!window.confirm(question)) return;
    await act("sessions", { action: "unlink", projectId: session.id }, (json) => {
      if (json.dissolved !== true) return "Taken out.";
      if (hasNotes) return `Taken out. ${booking.label} ended, and its notes were deleted.`;
      return count > 1
        ? `Taken out. ${booking.label} ended, since one session was left.`
        : `Taken out. ${booking.label} ended with it.`;
    }, false);
  }

  async function join() {
    if (!booking) return;
    const from = booking.others.find((b) => b.id === other);
    if (!from) return;
    const question = `Join ${from.label} into ${booking.label}? Its sessions, contract and payments move here, its notes are added to these, and ${from.label} ends.`;
    if (!window.confirm(question)) return;
    if (await act("merge", { action: "merge", bookingId: booking.id, fromBookingId: from.id }, () => "Joined.", false)) {
      setOther("");
    }
  }

  const add = (
    <section key="add">
      <AddSessionForm
        projectId={projectId}
        services={services}
        included={included}
        covered={addCovered}
        {...(booking ? {} : { bookingName: projectName })}
      />
    </section>
  );

  if (!booking) {
    return (
      <Panel>
        <div ref={root} className="space-y-7">
          {[
            <div key="intro" className="space-y-3">
              {grouped?.length ? (
                <p>
                  Grouped with{" "}
                  {inWords(
                    grouped.map((g) => (
                      <Link key={g.id} href={`/admin/projects/${g.id}`} className={textLink}>
                        {g.name}
                      </Link>
                    )),
                  )}{" "}
                  before bookings, with a different client or partner, so it isn&rsquo;t a booking. Make them
                  match in Details, then add them to a booking.
                </p>
              ) : (
                <p>Not part of a booking.</p>
              )}
              {line("sessions", "block")}
            </div>,
            <form key="name" onSubmit={create} aria-labelledby="booking-make-heading" className="space-y-4">
              <h3 id="booking-make-heading" className={heading}>
                Turn into a booking
              </h3>
              <TextField
                id="booking-make-name"
                label="Booking name"
                value={newName}
                onChange={setNewName}
                help="The client sees this name in their portal."
                maxLength={BOOKING_LABEL_MAX}
                required
              />
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="submit"
                  variant="main"
                  size="sm"
                  disabled={!newName.trim()}
                  loading={busy === "create"}
                  loadingLabel="Saving…"
                >
                  Turn into a booking
                </Button>
                {line("name")}
              </div>
            </form>,
            // The booking it makes keeps the line the name's part shows.
            bundles && (
              <StartBundleForm
                key="bundle"
                projectId={projectId}
                offer={bundles}
                onStarted={(text) => report("name", { state: "ok", text })}
              />
            ),
            <div key="rest">{[add]}</div>,
          ]}
        </div>
      </Panel>
    );
  }

  const candidates = booking.candidates;
  return (
    <Panel size="roomy">
      <div
        ref={root}
        className="grid items-start gap-x-14 gap-y-8 *:min-w-0 lg:grid-cols-2 lg:grid-rows-[auto_auto_1fr]"
      >
        {[
          <div key="top" className="grid items-start gap-x-14 gap-y-6 border-b border-border pb-7 *:min-w-0 lg:col-span-2 lg:grid-cols-2">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (label.trim()) void act("name", { action: "rename", bookingId: booking.id, label: label.trim() }, () => "Saved.");
              }}
              className="space-y-3"
            >
              <TextField
                id="booking-name"
                label="Booking name"
                value={label}
                onChange={setLabel}
                help="The client sees this name in their portal."
                maxLength={BOOKING_LABEL_MAX}
                required
              />
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="submit"
                  variant="main"
                  size="sm"
                  disabled={!label.trim()}
                  loading={busy === "name"}
                  loadingLabel="Saving…"
                >
                  Save name
                </Button>
                {line("name")}
              </div>
            </form>

            <NotesForm
              key={`notes-${booking.id}`}
              saved={booking.notes}
              busy={busy === "notes"}
              line={line("notes")}
              save={(notes) => act("notes", { action: "notes", bookingId: booking.id, notes }, () => "Saved.")}
            />
          </div>,

          <section key="sessions" aria-labelledby="booking-sessions-heading">
            <h3 id="booking-sessions-heading" className={heading}>
              Sessions
            </h3>
            <ul className="mt-1.5 divide-y divide-border">
              {booking.sessions.map((s) => (
                <li key={s.id} className="py-3">
                  <div className="flex items-center justify-between gap-5">
                    <div className="min-w-0 wrap-anywhere">
                      <Link
                        href={`/admin/projects/${s.id}`}
                        aria-current={s.id === projectId ? "page" : undefined}
                        className={`font-medium ${textLink}`}
                      >
                        {s.name}
                      </Link>
                      <p className="text-sm text-muted">
                        {[s.date || "Date to be set", s.status, s.includedIn ? `Included in ${s.includedIn}` : s.package]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    </div>
                    <Button variant="text" disabled={busy === "sessions"} onClick={() => takeOut(s)}>
                      Take out<span className="sr-only"> {s.name}</span>
                    </Button>
                  </div>
                  {s.includedIn && s.includedGone && (
                    <p className="mt-1 text-[0.9375rem] text-danger">
                      No session in {booking.label} has {s.includedIn} now.
                    </p>
                  )}
                </li>
              ))}
            </ul>
            {line("sessions", "mt-1 block")}
          </section>,

          <div key={`money-${booking.id}`} className="lg:col-start-2 lg:row-span-2 lg:row-start-2">
            <BookingMoney booking={{ id: booking.id, label: booking.label }} {...booking.paperwork} />
          </div>,

          <div key="rest" className="space-y-8 lg:col-start-1 lg:row-start-3">
            {[
              <section key="people" aria-labelledby="booking-people-heading" className="space-y-1 wrap-anywhere">
                <h3 id="booking-people-heading" className={heading}>
                  Who&rsquo;s on it
                </h3>
                <p>Client: {booking.people.client}</p>
                {booking.people.partner && <p>Partner: {booking.people.partner}</p>}
                {booking.people.cc.map((c) => (
                  <p key={c.session}>
                    Cc on {c.session}: {c.addresses.join(", ")}
                  </p>
                ))}
              </section>,

              add,

              ...(candidates.length
                ? [
                  <form
                    key="link"
                    aria-labelledby="booking-link-heading"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (!picked.length) return;
                      const body = { action: "link", bookingId: booking.id, projectIds: picked };
                      if (await act("link", body, () => "Added.", false)) setPicked([]);
                    }}
                    className="space-y-4"
                  >
                    <h3 id="booking-link-heading" className={heading}>
                      Add projects
                    </h3>
                    <ul className="space-y-2">
                      {candidates.map((c) => (
                        <li key={c.id}>
                          <label className={`flex items-baseline gap-3 ${c.why ? "text-muted" : "cursor-pointer"}`}>
                            <input
                              type="checkbox"
                              disabled={!!c.why}
                              checked={picked.includes(c.id)}
                              onChange={() =>
                                setPicked((all) => (all.includes(c.id) ? all.filter((x) => x !== c.id) : [...all, c.id]))
                              }
                            />
                            <span>
                              {c.name}
                              {c.why && <span className="text-sm"> · {c.why}</span>}
                            </span>
                          </label>
                        </li>
                      ))}
                    </ul>
                    <div className="flex flex-wrap items-center gap-3">
                      <Button
                        type="submit"
                        variant="main"
                        size="sm"
                        disabled={!picked.length}
                        loading={busy === "link"}
                        loadingLabel="Adding…"
                      >
                        Add to {booking.label}
                      </Button>
                      {line("link")}
                    </div>
                  </form>,
                ]
                : reports.link
                  ? // The last project went in, so the refreshed page has no form; the line stays.
                  [<div key="link-done">{line("link")}</div>]
                  : []),

              ...(booking.others.length
                ? [
                  <form
                    key="merge"
                    aria-labelledby="booking-merge-heading"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void join();
                    }}
                    className="space-y-4"
                  >
                    <h3 id="booking-merge-heading" className={heading}>
                      Join another booking
                    </h3>
                    <SelectField
                      id="booking-merge"
                      label="Their other booking"
                      value={other}
                      onChange={setOther}
                      placeholder="Select a booking"
                      options={booking.others.map((b) => ({ value: b.id, label: b.label }))}
                    />
                    <div className="flex flex-wrap items-center gap-3">
                      <Button
                        type="submit"
                        variant="main"
                        size="sm"
                        disabled={!other}
                        loading={busy === "merge"}
                        loadingLabel="Joining…"
                      >
                        Join it into {booking.label}
                      </Button>
                      {line("merge")}
                    </div>
                  </form>,
                ]
                : reports.merge
                  ? // The only other booking joined, so the refreshed page has no form; the line stays.
                  [<div key="merge-done">{line("merge")}</div>]
                  : []),
            ]}
          </div>,
        ]}
      </div>
    </Panel>
  );
}
