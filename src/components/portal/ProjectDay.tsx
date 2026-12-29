// "Your day" on a project's page: the plan, then every fact on the project, and
// the way to change the few that are the couple's to change. The partner reads
// what the client reads, except the client's phone, which their form neither
// shows nor holds. Server-rendered.

import OpensUnder from "@/components/portal/OpensUnder";
import PartHeading, { scoped, type Placement } from "@/components/portal/PartHeading";
import PortalEditForm from "@/components/portal/PortalEditForm";
import { Fact, Facts } from "@/components/ui/Facts";
import Panel from "@/components/ui/Panel";
import RichText from "@/components/ui/RichText";
import { addOnText } from "@/lib/add-ons";
import { clientEditableFor, type ClientRecordSafe, type PortalViewer } from "@/lib/clients";
import { reachedStatus, statusRank, type StageProject } from "@/lib/client-status";
import { formatEventDate, formatHumanDate, formatOtherDates } from "@/lib/field-format";
import { paymentMethodLabel } from "@/lib/labels";
import { autoProjectName } from "@/lib/project-name";
import { parseRich, planHtmlOf, textNodes, type SiteWords } from "@/lib/rich-text";
import { serviceTitle } from "@/lib/services-data";

// A project's places, each with its address and notes: the client's own list
// and a second photographer's call sheet show the same.
export function Places({ places }: { places: NonNullable<ClientRecordSafe["locations"]> }) {
  return (
    <ul className="space-y-2.5">
      {places.map((l, i) => (
        <li key={i}>
          {l.label && <div className="font-medium">{l.label}</div>}
          {l.address && <div className="whitespace-pre-line">{l.address}</div>}
          {l.notes && <div className="text-muted">{l.notes}</div>}
        </li>
      ))}
    </ul>
  );
}

// The package line: the project's own package, else the package of the booking's
// session that includes it.
function packageLine(record: ClientRecordSafe): string | undefined {
  if (record.package?.trim()) return record.package;
  return record.includedIn?.trim() ? `Included in ${record.includedIn.trim()}` : undefined;
}

// Before a quote the plan isn't settled yet, so only the facts show; it goes by
// how far the project has come, as the tracker does (a closed one by the last
// stage it reached). How they'll pay is left out when the top of a booking's
// page says it for every session (`payingAbove`). With nothing known yet, only
// the way to change the details shows.
export default function ProjectDay({
  record,
  as,
  stage,
  words,
  holdUntil,
  payingAbove = false,
  preview,
  scope,
  level,
  name,
}: {
  record: ClientRecordSafe;
  as: PortalViewer["as"];
  stage: StageProject;
  words?: SiteWords;
  holdUntil?: string;
  payingAbove?: boolean;
  preview: boolean;
} & Placement) {
  const asPartner = as === "partner";
  const proposed = statusRank(reachedStatus(stage)) >= statusRank("proposal-sent");
  const plan = proposed ? record.planSummary?.trim() : undefined;
  // The plan as Julian wrote it, while its HTML still matches its text
  // (planHtmlOf), else its text with each address a named link.
  const planHtml = plan ? planHtmlOf(record.planSummaryHtml, record.planSummary) : undefined;
  const planNodes = plan ? (planHtml ? parseRich(planHtml) : textNodes(plan, { words })) : [];
  const addOns = record.addOns ?? [];
  const facts: [label: string, value: string | undefined][] = [
    ["Service", serviceTitle(record.serviceType)],
    ["Package", packageLine(record)],
    ["Event date", formatEventDate(record.eventDate, { weekday: true })],
    ["Guest count", record.guestCount == null ? undefined : String(record.guestCount)],
    // The partner reads the client as their partner, as the note assistant does.
    ["Partner", asPartner ? record.clientName : record.partnerName],
    ["Date held until", formatHumanDate(holdUntil)],
    ["Paying by", payingAbove ? undefined : paymentMethodLabel(record.paymentMethod)],
  ];
  const known =
    facts.some(([, value]) => value) || !!record.secondaryDates?.length || !!record.locations?.length || addOns.length > 0;
  if (!plan && !known && preview) return null;

  const headingId = scoped("day-heading", scope);
  const heading =
    plan || known ? (
      <PartHeading level={level} id={headingId} name={name}>
        Your day
      </PartHeading>
    ) : undefined;
  const title = asPartner ? "Update the project’s details" : "Update your details";
  // The same element with or without a heading: another would close the form on
  // the save that brought the first fact.
  return (
    <section aria-labelledby={heading && headingId}>
      {preview ? (
        heading
      ) : (
        <OpensUnder heading={heading} title={title} name={name} level={level === 3 ? 4 : 3}>
          <p className="mt-1 mb-5 text-[0.9375rem] text-muted">
            {asPartner
              ? "I’ll see any changes you make here."
              : "Keep your contact info current. I’ll see any changes you make here."}
          </p>
          <PortalEditForm
            projectId={record.id}
            namePlaceholder={autoProjectName(record)}
            fields={clientEditableFor(as)}
            as={as}
            scope={scope}
            initial={{
              phone: asPartner ? undefined : record.phone,
              partnerName: record.partnerName,
              guestCount: record.guestCount,
              projectName: record.projectName,
            }}
          />
        </OpensUnder>
      )}
      {heading && (
        <Panel className="mt-3 space-y-5">
          {plan && <RichText nodes={planNodes} words={words} className="leading-relaxed" />}
          {known && (
            <Facts columns>
              {facts.map(([label, value]) => (
                <Fact key={label} label={label}>
                  {value}
                </Fact>
              ))}
              <Fact label="Other dates" lines>
                {formatOtherDates(record.secondaryDates)}
              </Fact>
              {addOns.length > 0 && (
                <Fact label="Add-ons" wide>
                  <ul className="space-y-0.5">
                    {addOns.map((a) => (
                      <li key={a.id}>{addOnText(a)}</li>
                    ))}
                  </ul>
                </Fact>
              )}
              {!!record.locations?.length && (
                <Fact label="Locations" wide>
                  <Places places={record.locations} />
                </Fact>
              )}
            </Facts>
          )}
        </Panel>
      )}
    </section>
  );
}
