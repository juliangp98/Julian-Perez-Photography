// What a client's project page shows, worked out once for the two places that
// draw it: the portal page, for the client or the partner, and the owner's
// "View as client", which reads as the client. The record is the client-safe
// projection (or a second photographer's narrower one); the stage tracker's
// facts come from listStageFacts, which lets only those facts out of the
// owner-side columns. The couple's thread is read with the project's people
// from the thread's own read of the project (getThreadProject), which holds
// the Cc list the portal's projection never carries; the list is used only to
// choose and label the rows, on the server. Which links in the thread and the
// plan are the site's own (siteLinkWords) is worked out here too, from the
// record, the Studio's links and the request's origin, as the owner's page
// does. Server-only.

import "server-only";
import { headers } from "next/headers";
import { listStageFacts, type ClientRecordSafe, type PortalViewer, type PortalViewerRole } from "@/lib/clients";
import { getThreadProject, listProjectMessages, listSentEmails, type ClientMessage } from "@/lib/messages";
import { projectPeople, type ProjectPeople } from "@/lib/project-people";
import { studioAddresses } from "@/lib/email/email-helpers";
import { shootStage, type StageProject } from "@/lib/client-status";
import { getAnyService, getSiteSettings, getVisiblePortfolios } from "@/lib/content";
import { heldUntil } from "@/lib/email/send-effects";
import { studioToday } from "@/lib/field-format";
import { planningCallFor, projectLinks, siteLinkWords, studioLinks } from "@/lib/project-links";
import { sampleGalleryFor } from "@/lib/services-data";
import { formKey } from "@/lib/form-key";
import { clientNextStep } from "@/lib/next-step";
import { aiEnabled } from "@/lib/ai/ai";
import type { PaymentMethod } from "@/lib/labels";

// The stage facts for the projects a person is shown in the portal, the
// project page's and the dashboard's: a client's read with the emails sent on
// their projects (whether the date is still being reserved), a second
// photographer's narrowed to the shoot (shootStage). Every project gets an
// entry: one the store didn't return reads from its own status, narrowed the
// same way for a second photographer.
export async function portalStageFacts(
  projects: { id: string; viewerRole: PortalViewerRole; status?: string }[],
): Promise<Map<string, StageProject>> {
  const owned = projects.filter((p) => p.viewerRole === "owner").map((p) => p.id);
  const facts = await listStageFacts(
    projects.map((p) => p.id),
    await listSentEmails(owned),
  );
  for (const p of projects) {
    const f = facts.get(p.id) ?? { status: p.status };
    facts.set(p.id, p.viewerRole === "owner" ? f : shootStage(f));
  }
  return facts;
}

// The couple's thread on a project: its people as the thread reads them (the
// client, the partner, the Cc list and the second photographers), or, when
// that read finds no project, the record's own (the client and the partner,
// with no Cc list), and the rows the reader may see. For the partner, the
// client's answers to the people notices stay out (listProjectMessages).
async function coupleThread(
  record: ClientRecordSafe,
  as: PortalViewer["as"],
): Promise<{ people: ProjectPeople; messages: ClientMessage[] }> {
  const people = projectPeople((await getThreadProject(record.id)) ?? record);
  const messages = await listProjectMessages(record.id, { clientView: { people, viewer: as }, html: true });
  return { people, messages };
}

// The address a page was asked for at ("https://host"), for the links it
// writes for outside the app and for the site paths it counts as its own
// beside SITE_URL's (siteLinkWords); undefined with no host.
export async function requestOrigin(): Promise<string | undefined> {
  const h = await headers();
  const host = h.get("host");
  return host ? `${h.get("x-forwarded-proto") ?? "https"}://${host}` : undefined;
}

// `viewer` is who of the couple reads it, as the portal's session found them
// on the project (the owner's View as client passes the client). A second
// photographer has none, and reads no thread. An owner with no viewer given
// reads as the client. The answer carries the viewer, the people and the
// studio's own addresses (studioAddresses) for the thread's sender names and
// its To and Cc lines.
export async function clientViewProps(record: ClientRecordSafe, viewerRole: PortalViewerRole, viewer?: PortalViewer) {
  const today = studioToday();
  const reader: PortalViewer | undefined =
    viewerRole === "owner" ? (viewer ?? { email: record.email ?? "", as: "client" }) : undefined;
  const [settings, thread, facts, origin, service, portfolios] = await Promise.all([
    getSiteSettings(),
    // A second photographer doesn't see the client's thread.
    reader ? coupleThread(record, reader.as) : Promise.resolve(undefined),
    portalStageFacts([{ id: record.id, viewerRole, status: record.status }]),
    requestOrigin(),
    record.serviceType ? getAnyService(record.serviceType) : Promise.resolve(undefined),
    getVisiblePortfolios(),
  ]);
  // In-app links (no origin): the prefilled questionnaire, or the inquiry for
  // a project with no service yet.
  const links = projectLinks(record, "", { formKey: formKey(record.id) });
  const stage = facts.get(record.id) ?? { status: record.status };
  // A hold stops showing once the date is being reserved.
  const hold = stage.reserving ? undefined : heldUntil(record, undefined, today);
  const paymentLine = record.paymentMethod
    ? settings.paymentInstructions[record.paymentMethod as PaymentMethod]
    : undefined;
  const next =
    viewerRole === "owner"
      ? clientNextStep({ ...record, reserving: stage.reserving, proposalSent: stage.proposalSent }, {
          today,
          holdUntil: hold?.until,
          questionnaireUrl: links.questionnaireUrl,
          discoveryCallUrl: settings.calls.discoveryCall.url,
          planningCall: planningCallFor(record.serviceType, settings.calls),
          reviewUrl: settings.googleProfileUrl,
          galleryLoginUrl: settings.clientGalleryUrl,
          paymentLine,
        })
      : undefined;
  return {
    record,
    viewerRole,
    viewer: reader,
    people: thread?.people,
    studio: studioAddresses(settings),
    messages: thread?.messages ?? [],
    // The site's own links, drawn by their words with no host beside them.
    words: siteLinkWords(
      record,
      origin ? [origin] : [],
      studioLinks(settings, record.serviceType, sampleGalleryFor(service, portfolios)),
    ),
    stage,
    next,
    holdUntil: hold?.until,
    paymentLine,
    questionnaireUrl: links.questionnaireUrl,
    inquireUrl: links.inquireUrl,
    dayOfContact: settings.contactEmail,
    aiEnabled: aiEnabled(),
  };
}
