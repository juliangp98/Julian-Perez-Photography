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
import { bookingSessionForm, keyFor, keyedToBooking, knownDetails } from "@/lib/form-key";
import { SITE_URL } from "@/lib/site-settings-data";
import SubNav, { FUNNEL_TABS } from "@/components/ui/SubNav";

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
  const url = `${SITE_URL}/questionnaire/${service}`;
  return {
    title: q.title,
    description: q.intro,
    alternates: { canonical: url },
    openGraph: {
      title: q.title,
      description: q.intro,
      url,
      type: "website",
    },
    robots: { index: false, follow: true },
  };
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
  const [svc, sp, settings] = await Promise.all([
    getService(service),
    searchParams,
    getSiteSettings(),
  ]);

  // A project's link (?project=&key=) opens with what the project knows about
  // the client, read here (src/lib/form-key.ts), and the form posts its key,
  // so the answers are trusted on that project. A booking's session's keyed
  // link opens the booking's form (bookingSessionForm: no package or
  // "Related sessions"), which says so when it posts. Query params prefill
  // too, so an older link and a bundle's cross-prefill still work; arrays
  // (repeated keys) carry multi-select answers. On a keyed link (a trusted
  // submit's sibling among them) what the project knows wins over the query.
  // The package and the date are never taken from the query, older links'
  // included: each names another session's. A file field is never
  // prefilled: its answer lists this form's own uploads, made on the page.
  const projectId = typeof sp.project === "string" ? sp.project : undefined;
  const key = typeof sp.key === "string" ? sp.key : undefined;
  const keyed = !!keyFor(projectId, key);
  const [{ details: known, createdAt }, booking] = await Promise.all([
    knownDetails(projectId, key, "questionnaire"),
    keyedToBooking(projectId, key, "questionnaire"),
  ]);
  // A project's form names the prices the project began under, whether or not
  // its link has the key, and a form with no project the ones for today.
  const form = formAtPrices(booking ? bookingSessionForm(q) : q, createdAt ?? new Date().toISOString());
  // The booking form never shows the package, but the session's stored one
  // still decides which sections it shows, as the submit checks them.
  const prefill: Record<string, string | string[]> = { ...known, ...(booking?.package ? { package: booking.package } : {}) };
  const fileFields = new Set(q.sections.flatMap((s) => s.fields.filter((f) => f.type === "file").map((f) => f.id)));
  for (const [k, v] of Object.entries(sp)) {
    if (k === "project" || k === "key") continue; // threaded separately
    if (k === "package" || k === "eventDate") continue;
    if (fileFields.has(k)) continue;
    if (keyed && Object.hasOwn(known, k)) continue;
    if (typeof v === "string") prefill[k] = v;
    else if (Array.isArray(v)) prefill[k] = v;
  }

  return (
    <section className="max-w-7xl mx-auto px-6 lg:px-10 py-20">
      <SubNav items={FUNNEL_TABS} />

      <div className="mx-auto max-w-3xl">
        <div className="mt-6 mb-12">
          {svc && (
            <div className="text-xs uppercase tracking-[0.2em] text-accent">
              {svc.title}
            </div>
          )}
          <h1 className="mt-3 font-serif text-4xl">{q.title}</h1>
          <p className="mt-5 text-muted">{q.intro}</p>
        </div>

        <QuestionnaireForm
          questionnaire={form}
          prefill={prefill}
          calls={{
            planningCall: settings.calls.planningCall,
            weddingTimelineCall: settings.calls.weddingTimelineCall,
            venueWalkthrough: settings.calls.venueWalkthrough,
          }}
          projectId={projectId}
          formKey={key}
          bookingForm={!!booking}
          aiEnabled={aiEnabled()}
        />
      </div>
    </section>
  );
}
