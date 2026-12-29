import { redirect } from "next/navigation";
import Link from "next/link";
import type { Metadata } from "next";
import * as Sentry from "@sentry/nextjs";
import { getAdminSession } from "@/lib/auth-cookies";
import AreaPage, { areaTitle, partTitle } from "@/components/area/AreaPage";
import AreaPart from "@/components/area/AreaPart";
import SubNav from "@/components/ui/SubNav";
import { CONTENT_TABS } from "@/lib/admin-tabs";
import Panel from "@/components/ui/Panel";
import Badge from "@/components/ui/Badge";
import { Fact, Facts } from "@/components/ui/Facts";
import Fold, { Folds } from "@/components/ui/Fold";
import { textLink } from "@/components/ui/tab-look";
import GuidePicker from "@/components/admin/GuidePicker";
import GuideView from "@/components/admin/GuideView";
import ServiceCollections from "@/components/admin/ServiceCollections";
import CopyDrafter, { type CopySubject } from "@/components/admin/ai/CopyDrafter";
import AltDrafter, { type AltGallery } from "@/components/admin/ai/AltDrafter";
import PagesWithoutPhotos from "@/components/admin/PagesWithoutPhotos";
import VoiceExamples, { type VoiceGroup } from "@/components/admin/VoiceExamples";
import { bundleHubLine, bundlesToCheck } from "@/lib/bundles";
import { listPostProjects, readPostOffer } from "@/lib/journal-read";
import { POST_LINES, type PostProjectChoice, type PostStart } from "@/lib/journal-words";
import { getBundles } from "@/lib/bundle-catalog";
import { getPagesWithoutPhotos, getServices, getVisibleServices, getVisiblePortfolios } from "@/lib/content";
import { getPortfolioAltOverrides } from "@/lib/portfolio-alt";
import { aiEnabled } from "@/lib/ai/ai";
import { VOICE_KINDS, voiceKindOf } from "@/lib/ai/voice-kinds";
import { exampleOf, shortened } from "@/lib/ai/voice-samples";
import { keptByKind, listVoiceRows, voiceLearning, type Kept } from "@/lib/ai/voice-store";
import { formatHumanDate, studioDayOf } from "@/lib/field-format";
import { discoveryGuide, guideFamilies, guideFamily, knownService } from "@/lib/discovery-guides";
import { GROUPED_TEMPLATES } from "@/lib/email/email-pipeline";
import { templateEffectsLine } from "@/lib/email/send-effects";
import { statusTitle } from "@/lib/labels";
import { plainError } from "@/lib/plain-error";
import { guidesToCheck } from "@/lib/service-guides";
import { serviceTitle } from "@/lib/services-data";
import type { ServiceCategory } from "@/lib/types";

// What Julian says to clients, to read in one place: the discovery-call guide
// for each kind of shoot, every email template by stage with what sending it
// does, and each service's collections. The website copy tools come last, under
// the pages that have no photos yet. The guides and templates live in code, so
// these are read-only.
export const metadata: Metadata = {
  title: "Content · Admin",
  robots: { index: false, follow: false },
};

const PAGE = "/admin/content";

type TabKey = (typeof CONTENT_TABS)[number]["key"];

// One value from the address, ignoring a repeated key.
const one = (v?: string | string[]) => (typeof v === "string" ? v : undefined);

export default async function AdminContentPage({
  searchParams,
}: {
  // ?tab= picks the tab; on the call guides, ?service=<slug> picks the guide,
  // and on the website copy, ?project=<id> starts a journal post from a project,
  // or with ?sessions=all from every session of its booking.
  searchParams: Promise<{ tab?: string | string[]; service?: string | string[]; project?: string | string[]; sessions?: string | string[] }>;
}) {
  if (!(await getAdminSession())) redirect("/admin");
  const sp = await searchParams;
  const tabParam = one(sp.tab);
  const tab: TabKey = CONTENT_TABS.find((t) => t.key && t.key === tabParam)?.key ?? "";

  return (
    <AreaPage>
      <h1 className={areaTitle}>Content</h1>
      <p className="mt-2 max-w-[44em] text-muted">
        What you say to clients: the call guides, the emails and the collections. The guides and templates live in the
        site&rsquo;s code, so they&rsquo;re read-only here.
      </p>

      <div className="mt-6.5 sm:mt-8.5">
        <SubNav
          oneRow
          label="Content"
          items={CONTENT_TABS.map((t) => ({ label: t.label, href: t.key ? `${PAGE}?tab=${t.key}` : PAGE }))}
          activeHref={tab ? `${PAGE}?tab=${tab}` : PAGE}
        />
      </div>

      {/* One column each, narrow enough to read down. */}
      <div className="mt-7 max-w-[54rem]">
        {tab === "" && <CallGuides service={one(sp.service)} />}
        {tab === "emails" && <Emails />}
        {tab === "collections" && <Collections />}
        {tab === "copy" && (
          <div className="space-y-9">
            <MissingPhotos />
            <WebsiteCopy project={one(sp.project)} all={one(sp.sessions) === "all"} />
          </div>
        )}
      </div>
    </AreaPage>
  );
}

// A service's name from the live catalog, else the built-in one.
function titleOf(slug: string, services: ServiceCategory[]) {
  return services.find((s) => s.slug === slug)?.title || serviceTitle(slug) || slug;
}

async function CallGuides({ service }: { service?: string }) {
  const services = await getServices();
  const slug = knownService(service);
  const hidden = new Set(services.filter((s) => s.hidden).map((s) => s.slug));
  const groups = guideFamilies().map(({ family, services: slugs }) => ({
    label: family.label,
    options: slugs.map((s) => ({
      value: s,
      label: hidden.has(s) ? `${titleOf(s, services)} (hidden on the site)` : titleOf(s, services),
    })),
  }));
  return (
    <div className="space-y-5">
      <p className="text-[0.9375rem] text-muted">
        Each guide reads as it does on a project&rsquo;s Call tab, where the date check and the service&rsquo;s
        collections sit above it.
      </p>
      <GuidePicker value={slug ?? ""} groups={groups} />
      <p>
        {slug
          ? `${titleOf(slug, services)} projects use the ${guideFamily(slug).label.toLowerCase()} guide.`
          : "Projects with no service yet use the general guide."}
      </p>
      <GuideView guide={discoveryGuide(slug)} />
    </div>
  );
}

function keptLine(kept: Kept | undefined) {
  if (!kept) return undefined;
  return `You kept about ${kept.percent}% of ${kept.drafts === 1 ? "the last draft" : `the last ${kept.drafts} drafts`}.`;
}

// What the drafter can learn from, by kind, each email as a draft sees it. An
// email from a template the code no longer has is listed under "Other".
async function voiceGroups(): Promise<{ learning: boolean; groups: VoiceGroup[] }> {
  const [learning, rows, kept] = await Promise.all([voiceLearning(), listVoiceRows(), keptByKind()]);
  const examples = rows.flatMap((row) => {
    const example = exampleOf(row);
    if (!example) return [];
    return [
      {
        kind: row.kind ?? voiceKindOf(row.template),
        id: row.id,
        source: row.source,
        text: shortened(example),
        from: `${row.source === "sent" ? "Sent" : "Added"} ${row.at ? formatHumanDate(studioDayOf(row.at)) : ""}`.trim(),
      },
    ];
  });
  const of = (key: string | undefined) =>
    examples.filter((e) => e.kind === key).map(({ id, source, text, from }) => ({ id, source, text, from }));
  return {
    learning,
    groups: [
      ...VOICE_KINDS.map((k) => ({ key: k.key, label: k.label, kept: keptLine(kept[k.key]), examples: of(k.key) })),
      { key: "other", label: "Other", examples: of(undefined) },
    ],
  };
}

async function Voice() {
  const voice = await voiceGroups().catch((err) => {
    Sentry.captureException(err, { tags: { route: "admin/content", stage: "voice" }, level: "warning" });
    return null;
  });
  if (!voice) {
    return <p className="text-muted">Couldn&rsquo;t load what drafts learn from. Refresh to try again.</p>;
  }
  return <VoiceExamples {...voice} />;
}

function Emails() {
  return (
    <div className="space-y-9">
      <Voice />
      <p className="text-[0.9375rem] leading-relaxed text-muted">
        {
          "Every email template, grouped by stage, as Compose starts it. Tokens like {{firstName}} fill in from the project, and the [brackets] are yours to finish before it sends. A line holding only {{questionnaireNudge}}, {{paymentInstructions}}, {{whatToWear}}, {{filmNext}} or {{holdLine}} is left out when there's nothing for it: the questionnaire once it's back, how to pay while no invoice is open, what to wear for a service with no outfit tips, the full film once it's out, the hold when their date was never held or they're booked. A paragraph that ends in {{proposalUrl}}, {{galleryReviewUrl}}, {{filmReviewUrl}} or {{questionnaireAsk}} is left out the same way: with no proposal link on the project, when another delivery is part of the project, before a booking's last one, or with no questionnaire to ask for. {{dateLine}} says whether their date is open, or gives you a [bracket] when it's taken or the site can't tell. To send one, open the project and use Compose on its Messages tab."
        }
      </p>
      {GROUPED_TEMPLATES.map((g, i) => (
        <AreaPart key={`${i}-${g.stage}`} title={statusTitle(g.stage)}>
          <Folds>
            {g.items.map((t) => (
              <Fold key={t.id} title={t.name} under={templateEffectsLine(t)}>
                <Facts>
                  <Fact label="Subject">{t.subject}</Fact>
                  <Fact label="Body" lines>
                    {t.body}
                  </Fact>
                </Facts>
              </Fold>
            ))}
          </Folds>
        </AreaPart>
      ))}
    </div>
  );
}

async function Collections() {
  const [services, bundles] = await Promise.all([getServices(), getBundles()]);
  const ordered = [...services.filter((s) => !s.hidden), ...services.filter((s) => s.hidden)];
  // What the site can't offer, and each text in Studio whose bundle prices
  // aren't the bundle's, which only Julian can put right.
  const wrong = bundlesToCheck(bundles, ordered);
  // Questions on a service's page that lead nowhere now, so it leaves them out.
  const leftOff = guidesToCheck(services);
  return (
    <div className="space-y-6">
      <p className="text-[0.9375rem] text-muted">
        Each service&rsquo;s collections as the site lists them, with the booking terms set in Studio. Hidden
        services come last.
      </p>
      {wrong.length > 0 && (
        <section aria-labelledby="bundles-to-check">
          <Panel tone="danger" className="space-y-1.5">
            <h2 id="bundles-to-check" className={partTitle}>
              Bundles to check
            </h2>
            {wrong.map((line) => (
              <p key={line} className="text-danger">
                {line}
              </p>
            ))}
          </Panel>
        </section>
      )}
      {leftOff.length > 0 && (
        <section aria-labelledby="questions-left-off">
          <Panel tone="danger" className="space-y-1.5">
            <h2 id="questions-left-off" className={partTitle}>
              Questions left off a page
            </h2>
            {leftOff.map((line) => (
              <p key={line} className="text-danger">
                {line}
              </p>
            ))}
            <p className="text-[0.9375rem] text-muted">
              Each is under &ldquo;Planning something more?&rdquo; on that service in Studio. One that leads to a hidden
              service comes back by itself when the service does. Otherwise pick another place for it, or take it out. If
              that leaves the list empty, clear the old guiding note under it too, or its words show again.
            </p>
          </Panel>
        </section>
      )}
      <Folds>
        {ordered.map((s) => {
          const count = s.packages?.length ?? 0;
          return (
            <Fold
              key={s.slug}
              title={s.title}
              note={
                <>
                  {s.hidden && (
                    <Badge tone="muted" className="mr-3">
                      Hidden on the site
                    </Badge>
                  )}
                  {count ? `${count} ${count === 1 ? "collection" : "collections"}` : "No collections yet"}
                </>
              }
            >
              <ServiceCollections
                service={s}
                bundles={bundles.offered.filter((b) => b.services.includes(s.slug)).map(bundleHubLine)}
              />
            </Fold>
          );
        })}
      </Folds>
    </div>
  );
}

// On its own, since WebsiteCopy shows nothing but a note while AI is off.
async function MissingPhotos() {
  return <PagesWithoutPhotos pages={await getPagesWithoutPhotos()} />;
}

// The project a journal post starts from, as the drafter shows it, or why it
// can't: gone, or unread, and then the drafter works by topic as ever.
async function postStart(project: string | undefined, all: boolean): Promise<{ start?: PostStart; note?: string }> {
  if (!project) return {};
  try {
    const offer = await readPostOffer(project, "admin/content", { all });
    return offer ? { start: offer.start } : { note: POST_LINES.gone };
  } catch (err) {
    Sentry.captureException(plainError("Reading a project for a journal post failed", err), {
      tags: { route: "admin/content", stage: "project-facts" },
    });
    return { note: POST_LINES.unread };
  }
}

// The finished projects to start one from. Without them the drafter still works,
// by topic and from a project's own link.
async function postProjects(): Promise<PostProjectChoice[]> {
  try {
    return await listPostProjects();
  } catch (err) {
    Sentry.captureException(plainError("Reading the finished projects failed", err), {
      tags: { route: "admin/content", stage: "finished-projects" },
      level: "warning",
    });
    return [];
  }
}

async function WebsiteCopy({ project, all }: { project?: string; all: boolean }) {
  if (!aiEnabled()) {
    return (
      <div className="rounded-lg border border-dashed border-rule p-6 text-muted">
        AI drafting isn&rsquo;t configured. Set <code>GROQ_API_KEY</code> to enable it (see the README). You can always
        edit content directly in{" "}
        <Link href="/studio" className={textLink}>
          Studio
        </Link>
        .
      </div>
    );
  }
  const [services, portfolios, altOverrides, post, projects] = await Promise.all([
    getVisibleServices(),
    getVisiblePortfolios(),
    getPortfolioAltOverrides(),
    postStart(project, all),
    postProjects(),
  ]);
  // The drafter's pages are the ones the site shows.
  const subjects: CopySubject[] = [
    ...services.map((s) => ({ kind: "service" as const, slug: s.slug, title: s.title })),
    ...portfolios.map((p) => ({ kind: "portfolio" as const, slug: p.slug, title: p.title })),
  ];
  // Each gallery's photos as its page shows them, its cover and Lightroom's
  // among them, with their alt as shown: a saved override, else the image's own.
  // A films page is here only when it has photos to describe.
  const galleries: AltGallery[] = portfolios
    .filter((p) => p.images.length > 0 || !Array.isArray(p.videos))
    .map((p) => ({
      slug: p.slug,
      title: p.title,
      images: p.images.map((img) => ({ src: img.src, alt: altOverrides[img.src] ?? img.alt })),
    }));
  return (
    <>
      <div id="journal-post" className="lands">
        <AreaPart
          title="Journal posts and page copy"
          note={
            <>
              Give it a topic for a new journal post, start one from a project you&rsquo;ve finished, or pick a page to
              tighten or rewrite from what&rsquo;s live. Review the draft, then publish it in{" "}
              <Link href="/studio" target="_blank" rel="noreferrer" className={textLink}>
                Studio
              </Link>
              . Nothing goes live until you do it there.
            </>
          }
        >
          <Panel size="roomy">
            {/* Another project starts afresh. */}
            <CopyDrafter key={project ?? ""} subjects={subjects} projects={projects} start={post.start} note={post.note} />
          </Panel>
        </AreaPart>
      </div>
      <AreaPart
        title="Portfolio image alt text"
        note={
          <>
            Describe gallery photos for screen readers and search. It&rsquo;s the quick way to fill in alt text for a
            batch you uploaded in Studio, for Studio and Lightroom galleries alike: generate, edit and save. Saved text
            replaces the photo&rsquo;s own alt on the site and survives re-imports.
          </>
        }
      >
        <Panel size="roomy">
          <AltDrafter galleries={galleries} />
        </Panel>
      </AreaPart>
    </>
  );
}
