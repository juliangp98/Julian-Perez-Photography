// The project's Call tab (server-rendered): what Julian needs in front of him
// for a discovery call that takes no AI (the facts in one line, how warm the
// lead is, that nothing else is on the date, the service's collections), then
// the guide itself (DiscoveryCall). A date someone else has is named in the
// project's header, above every tab (ThisDate).

import Badge, { type BadgeTone } from "@/components/ui/Badge";
import Panel from "@/components/ui/Panel";
import DiscoveryCall from "@/components/admin/DiscoveryCall";
import ServiceCollections from "@/components/admin/ServiceCollections";
import type { ClientRecordFull } from "@/lib/clients";
import type { DateCheck } from "@/lib/date-check";
import type { ClientMessage } from "@/lib/messages";
import { bundleHubLine } from "@/lib/bundles";
import { getBundles } from "@/lib/bundle-catalog";
import { getAnyService } from "@/lib/content";
import { discoveryGuide } from "@/lib/discovery-guides";
import { placeName } from "@/lib/place-name";
import { pricesFor } from "@/lib/price-history";
import { formatEventDate, guestCountLabel } from "@/lib/field-format";
import { formatReferral } from "@/lib/referral";
import { triageVerdict, type TriageFit } from "@/lib/triage";
import { aiBasis, callGuideBasisText, isCurrent } from "@/lib/ai/project-context";

const FIT_TONE: Record<TriageFit, BadgeTone> = { good: "good", maybe: "warn", poor: "muted" };

export default async function CallTab({
  record,
  date,
  messages,
  ai,
  pricedFrom,
}: {
  record: ClientRecordFull;
  // Who else is on the project's date, as the header reads it.
  date: DateCheck;
  // The project's thread, for whether the tailoring is out of date.
  messages: ClientMessage[];
  ai: boolean;
  // When the project was made, or its booking's first session, which the
  // bundles' prices alone go by.
  pricedFrom?: string;
}) {
  const [service, bundles] = await Promise.all([
    record.serviceType ? getAnyService(record.serviceType) : undefined,
    getBundles(pricedFrom),
  ]);
  const guide = discoveryGuide(record.serviceType);
  const venue = placeName(record.locations?.[0]);
  const facts = [
    formatEventDate(record.eventDate) || "No date yet",
    venue,
    guestCountLabel(record.guestCount),
    record.budget ? `Budget ${record.budget}` : undefined,
    record.referral ? `Found you: ${formatReferral(record.referral, undefined)}` : undefined,
  ].filter(Boolean);
  const contact = [record.email, record.phone].filter(Boolean).join(" · ");

  const triage = record.aiResults?.triage;
  const triageCurrent = isCurrent(triage, record.inquiryMessage);
  const tailoring = record.aiResults?.["call-guide"];
  const tailoringCurrent =
    !tailoring || !tailoring.basis || tailoring.basis === aiBasis(callGuideBasisText(record, messages));

  return (
    <div className="mt-8 space-y-8">
      <Panel className="space-y-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="text-xs uppercase tracking-[0.18em] text-muted">
            {guide.family.label} call
          </span>
          {triage && triageCurrent && (
            <Badge tone={FIT_TONE[triage.result.fit]}>{triageVerdict(triage.result)}</Badge>
          )}
        </div>
        <p className="text-sm">{facts.join(" · ")}</p>
        {contact && <p className="text-sm text-muted">{contact}</p>}
        {date.state === "free" && (
          <p className="text-sm text-muted">Nothing else is booked or held on this date.</p>
        )}
        {date.theirs.length > 0 && (
          <p className="text-sm text-muted">Also theirs on this date: {date.theirs.map((p) => p.name).join("; ")}.</p>
        )}
        {service && (
          <details>
            <summary className="cursor-pointer text-sm underline underline-offset-4">
              {service.title} collections
            </summary>
            <div className="mt-3">
              <ServiceCollections
                service={pricesFor(service, record.createdAt)}
                bundles={bundles.offered.filter((b) => b.services.includes(service.slug)).map(bundleHubLine)}
              />
            </div>
          </details>
        )}
      </Panel>

      <DiscoveryCall
        projectId={record.id}
        guide={guide}
        tailoring={tailoring}
        tailoringStale={!tailoringCurrent}
        call={record.calls?.discovery}
        canRun={ai}
        locations={record.locations}
      />
    </div>
  );
}
