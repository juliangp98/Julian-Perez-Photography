"use client";

// "Add a session" on the booking panel: a new project in the booking,
// copied from this one (its people, the client's name, the phone, the
// partner's name and how they pay), posted to /api/admin/booking. The owner
// picks the service, its package (none yet, one of the service's own, or
// "Included in <package>" of another session of the booking), the date
// (left empty until it's set) and where it starts: any status in the flow
// but New inquiry, so an added session never reads as an inquiry. While the
// booking covers it (`covered`), it starts at Contract signed unless the
// owner picks otherwise; otherwise nothing is picked for them. On a one-off
// (`bookingName`), the booking is made first, under the name given, with
// this project as its first session. The line after says what was added,
// with a link to it, or why it wasn't, with everything picked still there.
// With no answer, a second press could add another, so the line says to look
// first (`once`).

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import { textLink } from "@/components/ui/tab-look";
import DateField, { halfTyped } from "@/components/ui/fields/DateField";
import SelectField from "@/components/ui/fields/SelectField";
import TextField from "@/components/ui/fields/TextField";
import { BOOKING_LABEL_MAX } from "@/lib/booking-fields";
import { BOOKING_REFUSAL } from "@/lib/bookings";
import { CLIENT_STATUS_FLOW, CLIENT_STATUS_OPTIONS } from "@/lib/client-status";
import { errorMessage, postJson } from "@/lib/post-json";

// A service as the form offers it: its slug, its title and its packages'
// names.
export type AddService = { slug: string; title: string; packages: string[] };

const FAILED = "Couldn't add the session. Try again.";
const ONCE = { once: "hub" } as const;
const START = "contract-signed";

// Where an added session may start, with the owner's titles.
const STARTS = CLIENT_STATUS_OPTIONS.filter(
  (o) => o.value !== "new-inquiry" && CLIENT_STATUS_FLOW.includes(o.value),
).map((o) => ({ value: o.value, label: o.title }));

// The Package list's values: none yet, a package of the service's own, or
// another session's package that includes this one.
const NONE = "none";
const OWN = "own:";
const INCLUDED = "included:";

function pkgOf(value: string): { kind: "none" } | { kind: "own" | "included"; name: string } {
  if (value.startsWith(OWN)) return { kind: "own", name: value.slice(OWN.length) };
  if (value.startsWith(INCLUDED)) return { kind: "included", name: value.slice(INCLUDED.length) };
  return { kind: "none" };
}

export default function AddSessionForm({
  projectId,
  services,
  included,
  covered,
  bookingName,
}: {
  // The project the session is added from.
  projectId: string;
  services: AddService[];
  // The packages the booking's sessions hold, which the new one can be
  // included in.
  included: string[];
  // Whether the booking covers a session added now (bookingCovered).
  covered: boolean;
  // On a one-off, the name the new booking starts from; absent on a booking.
  bookingName?: string;
}) {
  const router = useRouter();
  const [service, setService] = useState("");
  const [pkg, setPkg] = useState(NONE);
  const [date, setDate] = useState("");
  const [status, setStatus] = useState(covered ? START : "");
  const [name, setName] = useState(bookingName ?? "");
  const [errors, setErrors] = useState<{ service?: string; status?: string; name?: string }>({});
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<"idle" | "ok" | "error">("idle");
  const [line, setLine] = useState("");
  const [added, setAdded] = useState<{ id: string; name: string } | null>(null);
  // A refresh can change whether the booking covers a new session, or turn a
  // one-off into a booking and back: the start and the booking's name follow,
  // unless the owner already picked their own.
  const [drawnFor, setDrawnFor] = useState({ covered, bookingName });
  if (drawnFor.covered !== covered || drawnFor.bookingName !== bookingName) {
    setDrawnFor({ covered, bookingName });
    if (status === (drawnFor.covered ? START : "")) setStatus(covered ? START : "");
    if (name === (drawnFor.bookingName ?? "")) setName(bookingName ?? "");
  }

  const packages = services.find((s) => s.slug === service)?.packages ?? [];

  // A new service keeps an included package, and a package of its own only
  // when the new service has it.
  function pickService(slug: string) {
    setService(slug);
    setErrors((e) => ({ ...e, service: undefined }));
    const picked = pkgOf(pkg);
    if (picked.kind === "own" && !services.find((s) => s.slug === slug)?.packages.includes(picked.name)) setPkg(NONE);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const missing = {
      ...(service ? {} : { service: BOOKING_REFUSAL.pickService }),
      ...(status ? {} : { status: "Pick where it starts." }),
      ...(bookingName !== undefined && !name.trim() ? { name: "Name the booking first." } : {}),
    };
    setErrors(missing);
    if (Object.keys(missing).length) {
      // The first field to fix takes the focus, so its error is read out.
      const first = missing.name ? "add-session-name" : missing.service ? "add-session-service" : "add-session-status";
      requestAnimationFrame(() => document.getElementById(first)?.focus());
      return;
    }
    if (halfTyped(document.getElementById("add-session-date"), date)) return;
    setBusy(true);
    setState("idle");
    setAdded(null);
    const sent = await postJson(
      "/api/admin/booking",
      {
        action: "add-session",
        projectId,
        serviceType: service,
        pkg: pkgOf(pkg),
        ...(date ? { eventDate: date } : {}),
        status,
        ...(bookingName !== undefined ? { label: name.trim() } : {}),
      },
      { fallback: FAILED, ...ONCE },
    );
    const { id, name: called } = sent.json;
    if (!sent.ok || typeof id !== "string" || typeof called !== "string") {
      // A success that names no session leaves it as unsure as no answer.
      setLine(sent.ok ? await errorMessage(null, FAILED, ONCE) : sent.error);
      setState("error");
      setBusy(false);
      return;
    }
    setBusy(false);
    setAdded({ id, name: called });
    setLine(`Added ${called}.`);
    setState("ok");
    setService("");
    setPkg(NONE);
    setDate("");
    setStatus(covered ? START : "");
    router.refresh();
  }

  return (
    <form onSubmit={submit} noValidate aria-labelledby="add-session-heading" className="@container space-y-4">
      <h3 id="add-session-heading" className="font-serif text-xl leading-snug">
        Add a session
      </h3>
      {bookingName !== undefined && (
        <TextField
          id="add-session-name"
          label="Booking name"
          value={name}
          onChange={(v) => {
            setName(v);
            setErrors((e) => ({ ...e, name: undefined }));
          }}
          help="The client sees this name in their portal."
          error={errors.name}
          maxLength={BOOKING_LABEL_MAX}
          required
        />
      )}
      <div className="grid items-start gap-4 @md:grid-cols-2">
        <SelectField
          id="add-session-service"
          label="Service"
          value={service}
          onChange={pickService}
          placeholder="Select a service"
          options={services.map((s) => ({ value: s.slug, label: s.title }))}
          error={errors.service}
          required
        />
        <SelectField
          id="add-session-package"
          label="Package"
          value={pkg}
          onChange={setPkg}
          options={[
            { value: NONE, label: "No package yet" },
            ...packages.map((p) => ({ value: `${OWN}${p}`, label: p })),
            ...included.map((p) => ({ value: `${INCLUDED}${p}`, label: `Included in ${p}` })),
          ]}
        />
        <DateField
          id="add-session-date"
          label="Date"
          value={date}
          onChange={setDate}
          help="Leave it empty until it's set."
        />
        <SelectField
          id="add-session-status"
          label="Starts at"
          value={status}
          onChange={(v) => {
            setStatus(v);
            setErrors((e) => ({ ...e, status: undefined }));
          }}
          placeholder="Select a status"
          options={STARTS}
          help={
            covered
              ? "The booking's contract covers it."
              : "Nothing in this booking is confirmed yet, so pick where it starts."
          }
          error={errors.status}
          required
        />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="main" size="sm" loading={busy} loadingLabel="Adding…">
          Add a session
        </Button>
        <FormStatus state={state} ok={line} error={line} />
        {state === "ok" && added && (
          <Link
            href={`/admin/projects/${added.id}`}
            className={textLink}
          >
            Open it
          </Link>
        )}
      </div>
    </form>
  );
}
