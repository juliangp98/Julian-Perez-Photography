"use client";

// Owner edit form for one project's details, in two parts: what the client
// sees in their portal, and what stays private. Posts the fields and locations
// to /api/admin/update (admin-gated). The status is set in the project's
// header, and private notes go in the activity log. The plan summary is rich
// text, starting from the plan the portal draws (`planSummaryHtml`, built by
// the page), and is sent only when it changed, so an older text plan is never
// rewritten by an unrelated save. A save the route refuses (a client email
// that is another person's address on the project or the studio's own, or a
// plan it can't keep) saves nothing. Why a save didn't work shows beside Save
// changes, and why the plan's AI draft didn't come under its button; the form
// keeps what was typed either way. Who else gets the emails is the people
// card's (AdminPeople). Only the fields changed here are sent, and one left as
// it was follows the page (useSavedFields), so a save from an older copy of the
// page never writes back an address changed since, or the package, the date and
// the name that starting a bundle in the booking card wrote.
//
// On a project in no booking, the Package list also offers the bundles that
// include its service (`bundles`), after the service's own packages.
//
// On a session of a booking (`booking`), the Package list also offers
// "Included in <package>" for each package on the booking's other sessions,
// which posts `includedIn` with no package of its own (a package of its own
// posts an empty `includedIn`), and a changed client email, which changes on
// every session, is confirmed first. How they'll pay is set for the whole
// booking on its panel, so it's neither offered nor posted here.
//
// The private part also holds whether they're OK with a journal post
// (SharingOnline), sent only when it changed. When the route refuses it because
// a newer answer or newer words of theirs came in, the page is read again so
// they show.

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { AddService } from "@/components/admin/AddSessionForm";
import { useSavedFields } from "@/components/admin/use-saved-fields";
import { PAYMENT_METHODS } from "@/lib/labels";
// Imported directly (not via @/lib/content) so this client component doesn't
// pull the server-only content layer into the browser bundle.
import TextField from "@/components/ui/fields/TextField";
import EmailField from "@/components/ui/fields/EmailField";
import PhoneField from "@/components/ui/fields/PhoneField";
import NumberField from "@/components/ui/fields/NumberField";
import SelectField from "@/components/ui/fields/SelectField";
import DateField, { halfTyped } from "@/components/ui/fields/DateField";
import BudgetField from "@/components/ui/fields/BudgetField";
import AdminLocationsEditor, {
  type LocationEntry,
} from "@/components/admin/AdminLocationsEditor";
import { partTitle } from "@/components/area/AreaPage";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import Panel from "@/components/ui/Panel";
import RichTextField from "@/components/ui/fields/RichTextField";
import SharingOnline, { useSharing } from "@/components/admin/SharingOnline";
import { eventDay } from "@/lib/field-format";
import { errorMessage, postJson } from "@/lib/post-json";
import { parseRich, sameRich, textOf, textToHtml } from "@/lib/rich-text";
import { inputClass, labelClass } from "@/components/ui/fields/Field";
import type { SharingView } from "@/lib/sharing";

type Initial = {
  projectName?: string;
  clientName?: string;
  email?: string;
  phone?: string;
  partnerName?: string;
  serviceType?: string;
  package?: string;
  includedIn?: string;
  eventDate?: string;
  guestCount?: number;
  budget?: string;
  paymentMethod?: string;
  locations?: LocationEntry[];
};
type Status = "idle" | "saving" | "saved" | "error";

const FAILED = "Couldn't save. Try again.";
const NO_PLAN = "No summary came back. Try again, or write it yourself.";
const PLAN_NOT_USED = "The plan changed while this was drafting, so the draft wasn't used. Draft it again.";

// The Package list's value for an included package, beside the names of the
// service's own packages.
const INCLUDED = "included:";

export default function AdminProjectEditForm({
  id,
  initial,
  planSummaryHtml = "",
  namePlaceholder,
  aiEnabled = false,
  booking,
  services,
  bundles = [],
  sharing: sharingView,
  hasPartner = false,
}: {
  id: string;
  initial: Initial;
  // Whether they're OK with a journal post, with what they wrote about it.
  sharing: SharingView;
  // Whether the project has a partner's address, named or not.
  hasPartner?: boolean;
  // The plan summary as the portal draws it, as HTML: the editor's start.
  planSummaryHtml?: string;
  namePlaceholder?: string;
  // When true, offers a "Draft with AI" button on the client-facing plan summary.
  aiEnabled?: boolean;
  // Every service, with its packages' names. The page hands them over, so the
  // prices and the rest stay on the server.
  services: AddService[];
  // On a session of a booking: its name, and the packages its other
  // sessions hold, which this one can be included in.
  booking?: { label: string; included: string[] };
  // On a project in none: each bundle the site offers, with the services whose
  // list it joins (not one it's a package of already).
  bundles?: { name: string; services: string[] }[];
}) {
  const router = useRouter();
  // A stored date that doesn't fit the native picker (legacy free text) falls
  // back to an editable text field so the value is preserved, not dropped.
  const isoEventDate = eventDay(initial.eventDate);
  const eventDateUnparseable =
    !!(initial.eventDate ?? "").trim() && !isoEventDate;
  const form = useSavedFields({
    projectName: initial.projectName ?? "",
    clientName: initial.clientName ?? "",
    email: initial.email ?? "",
    phone: initial.phone ?? "",
    partnerName: initial.partnerName ?? "",
    serviceType: initial.serviceType ?? "",
    package: initial.package ?? "",
    includedIn: initial.includedIn ?? "",
    eventDate: eventDateUnparseable
      ? (initial.eventDate ?? "").trim()
      : isoEventDate,
    guestCount: initial.guestCount != null ? String(initial.guestCount) : "",
    budget: initial.budget ?? "",
  });
  const v = form.fields;
  // An edit still in words keeps the text box, so it can be seen, when the
  // saved date becomes a day meanwhile.
  const dateInWords = eventDateUnparseable || (!!v.eventDate.trim() && !eventDay(v.eventDate));
  // How they'll pay follows the page and goes only when it's changed here:
  // the booking's panel saves it for every session (BookingMoney), which a
  // form open since before then must not undo.
  const method = useSavedFields({ paymentMethod: initial.paymentMethod ?? "" });
  const sharing = useSharing(sharingView);
  // The plan as HTML, and the plan it is compared with to tell whether it
  // changed: the one the page started from, then the one last saved here.
  const [plan, setPlan] = useState(planSummaryHtml);
  // The plan on screen now, for a draft that comes back after it was typed in.
  const planNow = useRef(planSummaryHtml);
  const editPlan = (html: string) => {
    planNow.current = html;
    setPlan(html);
  };
  // A click on the label focuses the plan's editor, which its `for` can't.
  const [planFocus, setPlanFocus] = useState(0);
  const [planBase, setPlanBase] = useState(planSummaryHtml);
  const [locations, setLocations] = useState<LocationEntry[]>(
    initial.locations ?? [],
  );
  const [status, setStatus] = useState<Status>("idle");
  // Why the save didn't work.
  const [error, setError] = useState("");
  const [planStatus, setPlanStatus] = useState<
    "idle" | "drafting" | "drafted" | "error"
  >("idle");
  // Why the plan's draft didn't come.
  const [planError, setPlanError] = useState("");
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    form.set({ [k]: e.target.value });
  const setStr = (k: keyof typeof v) => (val: string) =>
    form.set({ [k]: val });

  // Draft the client-facing plan summary with AI, into the editable field.
  async function draftPlan() {
    if (
      textOf(parseRich(plan)).trim() &&
      !window.confirm("Replace the current plan summary with an AI draft?")
    ) {
      return;
    }
    setPlanStatus("drafting");
    const answer = await postJson(
      "/api/admin/ai",
      { projectId: id, kind: "plan-summary" },
      { fallback: "Couldn't draft. Try again.", typed: false },
    );
    const summary = answer.json.generated ? answer.json.summary : undefined;
    const came = answer.ok && typeof summary === "string" && !!summary.trim();
    // Words typed since it was asked for stay.
    if (came && sameRich(planNow.current, plan)) {
      editPlan(textToHtml(summary));
      setPlanStatus("drafted");
      return;
    }
    setPlanError(!answer.ok ? answer.error : came ? PLAN_NOT_USED : NO_PLAN);
    setPlanStatus("error");
  }

  // Changing the service clears a package that doesn't belong to the new
  // service, so the package selection can never contradict the service.
  function setService(serviceType: string) {
    const svc = services.find((s) => s.slug === serviceType);
    const keepPackage = !!svc?.packages.includes(v.package);
    form.set({ serviceType, package: keepPackage ? v.package : "" });
  }

  // Packages offered by the currently-selected service drive the package list.
  const currentService = services.find((s) => s.slug === v.serviceType);
  const packageOptions = [
    ...(currentService?.packages ?? []),
    ...(booking ? [] : bundles.filter((b) => b.services.includes(v.serviceType)).map((b) => b.name)),
  ];
  // On a booking, the packages this session can be included in, keeping one
  // it names that no session holds now, so saving it unchanged still works.
  const includedOptions = [
    ...(booking?.included ?? []),
    ...(v.includedIn && !booking?.included.includes(v.includedIn) ? [v.includedIn] : []),
  ];
  // Whether `includedIn` is sent at all: on a booking, or to clear one an
  // older booking left behind.
  const sendsIncluded = !!booking || !!initial.includedIn;

  // One list for both kinds: the service's own packages by name, an included
  // one by INCLUDED and its name.
  function setPackage(value: string) {
    form.set(
      value.startsWith(INCLUDED)
        ? { package: "", includedIn: value.slice(INCLUDED.length) }
        : { package: value, includedIn: "" },
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (halfTyped(document.getElementById("a-date"), v.eventDate)) return;
    const { email, includedIn, guestCount, ...rest } = form.changed;
    const paying = booking ? {} : method.changed;
    // The package and what the session is included in are one choice, so they
    // go together.
    const packageChanged = rest.package !== undefined || includedIn !== undefined;
    // The email goes only when it changed. On a booking it changes on every
    // session, so that's said first.
    const emailChanged =
      email !== undefined && email.trim().toLowerCase() !== (initial.email ?? "").trim().toLowerCase();
    if (
      emailChanged &&
      booking &&
      !window.confirm(`This changes the client's email on every session of ${booking.label}.`)
    ) {
      return;
    }
    setStatus("saving");
    // The plan goes only when it changed; otherwise no plan field is sent.
    const sentPlan = sameRich(plan, planBase) ? undefined : plan;
    const sentSharing = sharing.changed ? sharing.post : undefined;
    const sent = await postJson(
      "/api/admin/update",
      {
        id,
        fields: {
          ...rest,
          ...paying,
          ...(emailChanged ? { email } : {}),
          ...(packageChanged ? { package: v.package } : {}),
          ...(packageChanged && sendsIncluded ? { includedIn: v.includedIn } : {}),
          ...(guestCount ? { guestCount: Number(guestCount) } : {}),
          locations: locations.filter((l) => l.label || l.address || l.notes),
          ...(sentPlan !== undefined ? { planSummaryHtml: sentPlan } : {}),
        },
        ...(sentSharing ? { sharing: sentSharing } : {}),
      },
      { fallback: FAILED },
    );
    const keptAt = (sent.json.sharing as { at?: string } | undefined)?.at;
    if (!sent.ok || (sentSharing && !keptAt)) {
      // The booking's people or the answer about sharing changed since the page
      // loaded (409), or only part of this was saved (503): the page is read
      // again. Not on the host's own 503, which has no words: reading a page
      // that can't be served loads it anew, and what's typed would go.
      if ((sent.status === 409 || sent.status === 503) && sent.json.error) router.refresh();
      // A save whose answer broke off is as good as no answer.
      setError(sent.ok ? await errorMessage(null, FAILED) : sent.error);
      setStatus("error");
      return;
    }
    if (sentSharing && keptAt) sharing.settle(sentSharing, keptAt);
    else sharing.looked();
    if (sentPlan !== undefined) setPlanBase(sentPlan);
    form.settle(v);
    method.settle(paying);
    setStatus("saved");
    router.refresh();
  }

  return (
    <form onSubmit={submit} data-prints="" className="space-y-9">
      <fieldset>
        <legend className={partTitle}>Shared with the client</legend>
        <p className="mt-1 text-[15px] text-muted">The client sees these in their portal.</p>
        <Panel size="roomy" className="mt-3.5 space-y-5">
          <div>
            <label htmlFor="a-project-name" className={labelClass}>
              Project name{" "}
              <span className="text-muted font-normal">
                (leave blank for the auto name)
              </span>
            </label>
            <input
              id="a-project-name"
              value={v.projectName}
              onChange={set("projectName")}
              placeholder={namePlaceholder}
              className={inputClass}
            />
          </div>
          <div className="grid sm:grid-cols-2 gap-5">
            <div>
              <label htmlFor="a-name" className={labelClass}>
                Client name
              </label>
              <input id="a-name" value={v.clientName} onChange={set("clientName")} className={inputClass} />
            </div>
            <div>
              <label htmlFor="a-partner" className={labelClass}>
                Partner name
              </label>
              <input id="a-partner" value={v.partnerName} onChange={set("partnerName")} className={inputClass} />
            </div>
            <EmailField
              id="a-email"
              label="Email"
              value={v.email}
              onChange={setStr("email")}
            />
            <PhoneField id="a-phone" value={v.phone} onChange={setStr("phone")} />
            <SelectField
              id="a-service"
              label="Service"
              value={v.serviceType}
              onChange={setService}
              placeholder="Select a service"
              clearable
              options={[
                ...services.map((s) => ({ value: s.slug, label: s.title })),
                // Preserve an existing slug that isn't in the current catalog.
                ...(v.serviceType && !services.some((s) => s.slug === v.serviceType)
                  ? [{ value: v.serviceType, label: v.serviceType }]
                  : []),
              ]}
            />
            <SelectField
              id="a-package"
              label="Package"
              value={v.includedIn ? `${INCLUDED}${v.includedIn}` : v.package}
              onChange={setPackage}
              disabled={!v.serviceType}
              placeholder={
                v.serviceType ? "Select a package" : "Choose a service first"
              }
              clearable
              options={[
                ...packageOptions,
                // Preserve an existing package that isn't in the list.
                ...(v.package && !packageOptions.includes(v.package) ? [v.package] : []),
                ...includedOptions.map((name) => ({ value: `${INCLUDED}${name}`, label: `Included in ${name}` })),
              ]}
            />
            {dateInWords ? (
              <TextField
                id="a-date"
                label="Event date"
                value={v.eventDate}
                onChange={setStr("eventDate")}
                placeholder="YYYY-MM-DD"
                help="Re-enter as YYYY-MM-DD to use the calendar."
              />
            ) : (
              <DateField
                id="a-date"
                label="Event date"
                value={v.eventDate}
                onChange={setStr("eventDate")}
              />
            )}
            <NumberField
              id="a-guests"
              label="Guest count"
              value={v.guestCount}
              onChange={setStr("guestCount")}
            />
            {booking ? (
              <p className="self-end text-sm text-muted">
                How they&rsquo;ll pay is set for the whole booking, under Contract and payments.
              </p>
            ) : (
              <SelectField
                id="a-payment"
                label="How they'll pay"
                value={method.fields.paymentMethod}
                onChange={(paymentMethod) => method.set({ paymentMethod })}
                placeholder="Not chosen yet"
                clearable
                options={PAYMENT_METHODS.map((m) => ({ value: m.value, label: m.label }))}
              />
            )}
          </div>

          <AdminLocationsEditor locations={locations} onChange={setLocations} />
          {/* Where the Overview's Edit lands: the editor itself comes after the page. */}
          <div id="plan-summary" className="lands">
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <label
                id="a-plan-label"
                htmlFor="a-plan"
                className="text-base font-medium"
                onClick={() => setPlanFocus((n) => n + 1)}
              >
                Plan summary
              </label>
              {aiEnabled && (
                <Button
                  variant="main"
                  size="sm"
                  onClick={draftPlan}
                  loading={planStatus === "drafting"}
                  loadingLabel="Drafting…"
                >
                  Draft with AI
                </Button>
              )}
            </div>
            <FormStatus state={planStatus} error={planError} className="mb-1.5 block" />
            <RichTextField
              id="a-plan"
              labelledBy="a-plan-label"
              rows={4}
              value={plan}
              onChange={editPlan}
              focusRequest={planFocus}
            />
            {planStatus === "drafted" && (
              <p className="mt-1.5 text-[15px] font-medium text-accent-text">
                AI draft. Review and edit before saving.
              </p>
            )}
          </div>
        </Panel>
      </fieldset>

      <fieldset>
        <legend className={partTitle}>Private</legend>
        <p className="mt-1 text-[15px] text-muted">
          Only you see these. Notes go in the activity log.
        </p>
        <Panel size="roomy" className="mt-3.5 space-y-5">
          <div className="grid sm:grid-cols-2 gap-5">
            <BudgetField
              id="a-budget"
              value={v.budget}
              onChange={setStr("budget")}
            />
          </div>
          <SharingOnline
            view={sharingView}
            sharing={sharing}
            couple={hasPartner || !!v.partnerName.trim()}
          />
        </Panel>
      </fieldset>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button type="submit" variant="main" loading={status === "saving"} loadingLabel="Saving…">
          Save changes
        </Button>
        <FormStatus state={status === "saved" ? "ok" : status} error={error} />
      </div>
    </form>
  );
}
