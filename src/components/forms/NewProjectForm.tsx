"use client";

// "Create a project" panel. On /admin/projects the owner enters the client's
// contact details; on the portal dashboard the email comes from the session, and
// the button stands across from the page's title (`title`) with the form opening
// under both.
// Warns (but allows) on a duplicate and lands on the new project on success.
// In the portal the duplicate can be one the person is the partner on, and the
// warning then names its client ("…project with Avery."): the routes answer
// findDuplicateProject's shape, where `as` is which of the couple the email
// is on it and `clientFirst` names its client. Why one wasn't made shows beside
// the button pressed, with everything filled in still there. Create project
// pressed again finds the project the first press made; "Create another
// anyway" would make one more, so with no answer its line says to look first
// (`once`).

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import SelectField from "@/components/ui/fields/SelectField";
import TextField from "@/components/ui/fields/TextField";
import EmailField from "@/components/ui/fields/EmailField";
import PhoneField from "@/components/ui/fields/PhoneField";
import DateField, { halfTyped } from "@/components/ui/fields/DateField";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import Panel from "@/components/ui/Panel";
import type { DuplicateProject } from "@/lib/clients";
import { errorMessage, postJson } from "@/lib/post-json";
import type { CatalogName } from "@/lib/types";

type Audience = "admin" | "portal";

const FAILED = "Couldn't create. Try again.";

const CONFIG = {
  admin: {
    endpoint: "/api/admin/create-project",
    projectPath: "/admin/projects",
    idPrefix: "np",
    openLabel: "+ New project",
    // Beside the closed button.
    openHint: "Booked through Square, or over the phone? Add the project here.",
    heading: "New project",
    intro: null,
    serviceLabel: "Service",
    dateLabel: "Event date",
    dupLead: "A",
    dupTail: "project already exists for this email.",
    // The admin's duplicate is always the client's own.
    dupPartnerTail: null,
    forceLabel: "Create another anyway",
  },
  portal: {
    endpoint: "/api/portal/create-project",
    projectPath: "/portal/projects",
    idPrefix: "pnp",
    openLabel: "Start a new project",
    openHint: null,
    heading: "Start a new project",
    intro: (
      <p className="text-sm text-muted">
        Pick what you have in mind and I&rsquo;ll set up a project you can fill
        in. I&rsquo;ll use the email you signed in with.
      </p>
    ),
    serviceLabel: "What are you thinking?",
    dateLabel: "Date (if you have one)",
    dupLead: "You already have a",
    dupTail: "project.",
    // A project the person is the partner on.
    dupPartnerTail: (first: string) => `project with ${first}.`,
    forceLabel: "Start another anyway",
  },
} satisfies Record<Audience, unknown>;

export default function NewProjectForm({
  audience = "admin",
  title,
  services,
}: {
  audience?: Audience;
  title?: ReactNode;
  // The services to pick from: every one in the hub, the ones on the site in
  // the portal.
  services: CatalogName[];
}) {
  const c = CONFIG[audience];
  const withContact = audience === "admin";
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState({
    clientName: "",
    email: "",
    phone: "",
    serviceType: "",
    eventDate: "",
  });
  const [status, setStatus] = useState<"idle" | "saving" | "error">("idle");
  const [error, setError] = useState("");
  // Whether the last press was "Create another anyway".
  const [forced, setForced] = useState(false);
  const [dup, setDup] = useState<DuplicateProject | null>(null);

  const setStr =
    (k: keyof typeof v) =>
    (val: string) =>
      setV((p) => ({ ...p, [k]: val }));

  async function create(force: boolean) {
    if (withContact && !v.email.trim()) return;
    if (halfTyped(document.getElementById(`${c.idPrefix}-date`), v.eventDate)) return;
    setStatus("saving");
    setForced(force);
    // The warning stays up for its own button, whose line shows beside it.
    if (!force) setDup(null);
    const once = force ? { once: withContact ? ("hub" as const) : ("portal" as const) } : {};
    const sent = await postJson(
      c.endpoint,
      {
        ...(withContact
          ? {
              email: v.email.trim(),
              clientName: v.clientName.trim() || undefined,
              phone: v.phone.trim() || undefined,
            }
          : {}),
        serviceType: v.serviceType || undefined,
        eventDate: v.eventDate || undefined,
        force,
      },
      { fallback: FAILED, ...once },
    );
    if (sent.ok && sent.json.duplicate) {
      setDup(sent.json.duplicate as DuplicateProject);
      setStatus("idle");
      return;
    }
    if (sent.ok && sent.json.id) {
      router.push(`${c.projectPath}/${sent.json.id}`);
      return;
    }
    // A success that names no project says no more than no answer does.
    setError(sent.ok ? await errorMessage(null, FAILED, once) : sent.error);
    setStatus("error");
  }

  // A duplicate is of the service that was picked, so its name is in the list.
  const dupTitle = services.find((s) => s.slug === dup?.serviceType)?.title;
  const failure = <FormStatus state={status === "error" ? "error" : "idle"} error={error} />;

  if (!open) {
    return (
      <div className={`flex flex-wrap items-center gap-x-6 gap-y-3 ${title ? "justify-between" : ""}`.trim()}>
        {title}
        <Button variant="main" onClick={() => setOpen(true)}>
          {c.openLabel}
        </Button>
        {c.openHint && <p className="text-sm text-muted">{c.openHint}</p>}
      </div>
    );
  }

  const form = (
    <Panel>
      <div className="flex items-center justify-between gap-4">
        <h2 className="font-serif text-xl">{c.heading}</h2>
        <Button variant="text" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          create(false);
        }}
        className="mt-4 space-y-4"
      >
        {c.intro}
        <div className="grid sm:grid-cols-2 gap-4">
          {withContact && (
            <>
              <TextField
                id="np-name"
                label="Client name"
                value={v.clientName}
                onChange={setStr("clientName")}
                autoComplete="name"
              />
              <EmailField
                id="np-email"
                label="Email"
                required
                value={v.email}
                onChange={setStr("email")}
              />
              <PhoneField id="np-phone" value={v.phone} onChange={setStr("phone")} />
            </>
          )}
          <SelectField
            id={`${c.idPrefix}-service`}
            label={c.serviceLabel}
            value={v.serviceType}
            onChange={setStr("serviceType")}
            placeholder="Not sure yet"
            clearable
            options={services.map((s) => ({ value: s.slug, label: s.title }))}
          />
          <DateField
            id={`${c.idPrefix}-date`}
            label={c.dateLabel}
            value={v.eventDate}
            onChange={setStr("eventDate")}
          />
        </div>

        {dup && (
          <div className="rounded-lg border border-border bg-background px-4 py-3 text-[15px]">
            {c.dupLead}{" "}
            {dupTitle ? `${dupTitle} ` : ""}
            {dup.as === "partner" && c.dupPartnerTail
              ? c.dupPartnerTail(dup.clientFirst)
              : c.dupTail}
            <div className="mt-1 flex flex-wrap items-center gap-x-4">
              <Button variant="text" href={`${c.projectPath}/${dup.id}`}>
                Open it
              </Button>
              <Button variant="text" onClick={() => create(true)} disabled={status === "saving"}>
                {c.forceLabel}
              </Button>
              {forced && failure}
            </div>
          </div>
        )}

        <div className="flex items-center gap-4">
          <Button
            type="submit"
            variant="main"
            disabled={withContact && !v.email.trim()}
            loading={status === "saving"}
            loadingLabel="Creating…"
          >
            Create project
          </Button>
          {!(dup && forced) && failure}
        </div>
      </form>
    </Panel>
  );
  return title ? (
    <>
      {title}
      <div className="mt-6">{form}</div>
    </>
  ) : (
    form
  );
}
