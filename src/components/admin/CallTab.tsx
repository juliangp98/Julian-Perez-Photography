// The project's Call tab (server-rendered): what Julian needs in front of him
// for a discovery call that takes no AI (the facts, how warm the lead is, that
// nothing else is on the date, the service's collections), over the guide itself
// (DiscoveryCall), which draws them at the top of its own column. A date someone
// else has is named in the project's header, above every tab (ThisDate).

import Badge, { type BadgeTone } from "@/components/ui/Badge";
import { Fact, Facts } from "@/components/ui/Facts";
import Fold, { Folds } from "@/components/ui/Fold";
import Label from "@/components/ui/Label";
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
import { placeShown } from "@/lib/place-name";
import { pricesFor } from "@/lib/price-history";
import { formatEventDate } from "@/lib/field-format";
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
  const contact = [record.email, record.phone].filter(Boolean).join(" · ");

  const triage = record.aiResults?.triage;
  const triageCurrent = isCurrent(triage, record.inquiryMessage);
  const tailoring = record.aiResults?.["call-guide"];
  const tailoringCurrent =
    !tailoring || !tailoring.basis || tailoring.basis === aiBasis(callGuideBasisText(record, messages));

  return (
    <DiscoveryCall
      projectId={record.id}
      guide={guide}
      tailoring={tailoring}
      tailoringStale={!tailoringCurrent}
      call={record.calls?.discovery}
      canRun={ai}
      locations={record.locations}
    >
      <div className="space-y-4">
        <Panel size="roomy">
          <div className="mb-3.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <Label as="h2">{guide.family.label} call</Label>
            {triage && triageCurrent && (
              <Badge tone={FIT_TONE[triage.result.fit]}>{triageVerdict(triage.result)}</Badge>
            )}
          </div>
          <Facts columns>
            <Fact label="Event date">{formatEventDate(record.eventDate) || "No date yet"}</Fact>
            <Fact label="Venue">{placeShown(record.locations?.[0])}</Fact>
            <Fact label="Guest count">{record.guestCount == null ? undefined : String(record.guestCount)}</Fact>
            <Fact label="Budget">{record.budget}</Fact>
            <Fact label="Found you">{record.referral && formatReferral(record.referral, undefined)}</Fact>
          </Facts>
          {(contact || date.state === "free" || date.theirs.length > 0) && (
            <div className="mt-4.5 space-y-1 border-t border-border pt-4 text-[0.9375rem] text-muted wrap-anywhere">
              {contact && <p>{contact}</p>}
              {date.state === "free" && <p>Nothing else is booked or held on this date.</p>}
              {date.theirs.length > 0 && <p>Also theirs on this date: {date.theirs.map((p) => p.name).join("; ")}.</p>}
            </div>
          )}
        </Panel>
        {service && (
          <Folds>
            <Fold title={`${service.title} collections`}>
              <ServiceCollections
                service={pricesFor(service, record.createdAt)}
                bundles={bundles.offered.filter((b) => b.services.includes(service.slug)).map(bundleHubLine)}
              />
            </Fold>
          </Folds>
        )}
      </div>
    </DiscoveryCall>
  );
}
