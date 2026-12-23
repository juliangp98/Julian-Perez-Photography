// The project's Call tab (server-rendered): what Julian needs in front of him
// for a discovery call that takes no AI (the facts in one line, how warm the
// lead is, whether the date is free, the service's collections), then the
// guide itself (DiscoveryCall).

import Badge, { type BadgeTone } from "@/components/ui/Badge";
import Panel from "@/components/ui/Panel";
import DiscoveryCall from "@/components/admin/DiscoveryCall";
import ServiceCollections from "@/components/admin/ServiceCollections";
import { listClients, normalizeEmail, type ClientRecordFull } from "@/lib/clients";
import type { ClientMessage } from "@/lib/messages";
import { bundleHubLine } from "@/lib/bundles";
import { getBundles } from "@/lib/bundle-catalog";
import { getAnyService } from "@/lib/content";
import { discoveryGuide } from "@/lib/discovery-guides";
import { placeName } from "@/lib/place-name";
import { pricesFor } from "@/lib/price-history";
import { formatEventDate, formatHumanDate, guestCountLabel, studioToday } from "@/lib/field-format";
import { formatReferral } from "@/lib/referral";
import { projectDisplayName } from "@/lib/project-name";
import { CLIENT_STATUS_TERMINAL, statusRank, type ClientStatus } from "@/lib/client-status";
import { heldUntil } from "@/lib/email/send-effects";
import { triageVerdict, type TriageFit } from "@/lib/triage";
import { aiBasis, callGuideBasisText, isCurrent } from "@/lib/ai/project-context";

const FIT_TONE: Record<TriageFit, BadgeTone> = { good: "good", maybe: "warn", poor: "muted" };

// Who else has this date: projects booked on it, and leads holding it. The
// couple's other projects (the client's or the partner's, a photo and film
// pair, a second inquiry for the same day) aren't a clash, and are named
// apart: one is theirs when its client or partner address is this project's
// client or partner address, or it's in the same bundle. The Cc list never
// counts, since a planner works other couples' days.
async function dateCheck(
  record: ClientRecordFull,
): Promise<{ taken: string[]; theirs: string[] } | null> {
  const day = record.eventDate?.trim();
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const today = studioToday();
  const couple = (p: ClientRecordFull) =>
    [p.email, p.partnerEmail].map((e) => (e ? normalizeEmail(e) : "")).filter(Boolean);
  const mine = couple(record);
  const isTheirs = (p: ClientRecordFull) =>
    couple(p).some((e) => mine.includes(e)) || (!!record.bundleId && p.bundleId === record.bundleId);
  const others = (await listClients()).filter((p) => p.id !== record.id && p.eventDate?.trim() === day);
  const lines: string[] = [];
  const theirs: string[] = [];
  for (const p of others) {
    if (isTheirs(p)) {
      if (!CLIENT_STATUS_TERMINAL.includes(p.status as ClientStatus)) theirs.push(projectDisplayName(p));
      continue;
    }
    if (CLIENT_STATUS_TERMINAL.includes(p.status as ClientStatus)) continue;
    if (statusRank(p.status) >= statusRank("booked")) {
      lines.push(`Booked: ${projectDisplayName(p)}`);
      continue;
    }
    const hold = heldUntil(p, undefined, today);
    if (hold) {
      lines.push(`Held for ${p.clientName?.split(" ")[0] || "another lead"} until ${formatHumanDate(hold.until)}`);
    }
  }
  return { taken: lines, theirs };
}

export default async function CallTab({
  record,
  messages,
  ai,
  pricedFrom,
}: {
  record: ClientRecordFull;
  // The project's thread, for whether the tailoring is out of date.
  messages: ClientMessage[];
  ai: boolean;
  // When the project was made, or its booking's first session, which the
  // bundles' prices alone go by.
  pricedFrom?: string;
}) {
  const [service, dates, bundles] = await Promise.all([
    record.serviceType ? getAnyService(record.serviceType) : undefined,
    dateCheck(record),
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
        {dates && (
          <p className={`text-sm ${dates.taken.length ? "text-danger" : "text-muted"}`}>
            {dates.taken.length
              ? `This date: ${dates.taken.join("; ")}.`
              : "Nothing else is booked or held on this date."}
          </p>
        )}
        {dates && dates.theirs.length > 0 && (
          <p className="text-sm text-muted">Also theirs on this date: {dates.theirs.join("; ")}.</p>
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
