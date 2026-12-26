import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
  QUESTIONNAIRES,
  formAtPrices,
  getQuestionnaire,
} from "@/lib/questionnaires";
import { getService, getSiteSettings } from "@/lib/content";
import { aiEnabled } from "@/lib/ai/ai";
import QuestionnaireForm from "@/components/forms/QuestionnaireForm";
import { getSession } from "@/lib/auth-cookies";
import { bookingSessionForm, openForm } from "@/lib/form-key";
import { bundleSiblings, siblingForm } from "@/lib/questionnaire-bundles";
import type { Answers } from "@/lib/questionnaire-merge";
import { pageMetadata } from "@/lib/page-metadata";
import Label from "@/components/ui/Label";
import SubNav, { FUNNEL_TABS } from "@/components/ui/SubNav";
import { pageBox } from "@/components/ui/page-spacing";

export function generateStaticParams() {
  return Object.keys(QUESTIONNAIRES).map((service) => ({ service }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ service: string }>;
}): Promise<Metadata> {
  const { service } = await params;
  const q = getQuestionnaire(service);
  if (!q) return {};
  return pageMetadata({
    path: `/questionnaire/${service}`,
    title: q.title,
    description: q.intro,
    image: (await getService(service))?.heroPhoto,
    robots: { index: false, follow: true },
  });
}

export default async function QuestionnairePage({
  params,
  searchParams,
}: {
  params: Promise<{ service: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { service } = await params;
  const q = getQuestionnaire(service);
  if (!q) notFound();
  const [svc, sp, settings, session] = await Promise.all([
    getService(service),
    searchParams,
    getSiteSettings(),
    getSession(),
  ]);

  // What the project lets this visitor see is read here (openForm in
  // src/lib/form-key.ts). A link with the project's key opens with what it
  // knows about the client, and its client or partner, signed in to the
  // portal, with the answers they sent before too; the form posts the key, so
  // the answers are trusted on that project. The emailed link never carries
  // an earlier answer into the page, only which questions have one that must
  // be answered, and a surprise's whose partner may hold it carries only who
  // the couple are. A booking's session's form leaves out the package and
  // "Related sessions" (bookingSessionForm) and says so when it posts.
  const projectId = typeof sp.project === "string" ? sp.project : undefined;
  const { details, createdAt, booking, key, earlier, answered } = await openForm({
    questionnaire: q,
    projectId,
    key: typeof sp.key === "string" ? sp.key : undefined,
    sessionEmail: session?.email,
  });
  // A project's form names the prices the project began under, whether or not
  // its link has the key, and a form with no project the ones for today.
  const form = formAtPrices(booking ? bookingSessionForm(q) : q, createdAt ?? new Date().toISOString());
  // The booking form never shows the package, but the session's real one
  // still decides which sections it shows, as the submit checks them.
  const prefill: Answers = {
    ...(earlier?.by === "signed-in" ? earlier.answers : details),
    ...(booking?.package ? { package: booking.package } : {}),
  };
  // Query params prefill too, so an older link and a bundle's cross-prefill
  // still work; arrays (repeated keys) carry multi-select answers. They fill
  // only what the project has no word on: neither one of its details nor an
  // answer it was sent. The package and the date are never taken from the
  // query, older links' included: each names another session's. A file field
  // is never prefilled: its answer lists this form's own uploads, made on the
  // page.
  const fileFields = q.sections.flatMap((s) => s.fields.filter((f) => f.type === "file").map((f) => f.id));
  const skipped = new Set(["project", "key", "package", "eventDate", ...fileFields, ...Object.keys(details), ...answered]);
  // The detail beside how they found Julian goes with that answer.
  if (skipped.has("referral")) skipped.add("referralOther");
  for (const [k, v] of Object.entries(sp)) {
    if (v !== undefined && !skipped.has(k)) prefill[k] = v;
  }

  return (
    <section className={pageBox}>
      <SubNav items={FUNNEL_TABS} />

      <div className="mx-auto max-w-3xl">
        <div className="mt-6 mb-12">
          {svc && (
            <Label tone="gold">{svc.title}</Label>
          )}
          <h1 className="mt-3 font-serif text-4xl">{q.title}</h1>
          <p className="mt-5 text-muted">{q.intro}</p>
        </div>

        <QuestionnaireForm
          questionnaire={form}
          prefill={prefill}
          details={details}
          earlier={earlier}
          calls={{
            planningCall: settings.calls.planningCall,
            weddingTimelineCall: settings.calls.weddingTimelineCall,
            venueWalkthrough: settings.calls.venueWalkthrough,
          }}
          siblings={bundleSiblings(service).map((slug) => ({ slug, ...siblingForm(service, slug) }))}
          projectId={projectId}
          formKey={key}
          bookingForm={!!booking}
          aiEnabled={aiEnabled()}
        />
      </div>
    </section>
  );
}
