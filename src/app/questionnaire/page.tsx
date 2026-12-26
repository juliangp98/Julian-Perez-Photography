import type { Metadata } from "next";
import Link from "next/link";
import { listQuestionnaires } from "@/lib/questionnaires";
import { getUmbrellas, getVisibleServices } from "@/lib/content";
import { pageMetadata } from "@/lib/page-metadata";
import SessionCards from "@/components/marketing/SessionCards";
import SubNav, { FUNNEL_TABS } from "@/components/ui/SubNav";
import CalloutCard from "@/components/ui/CalloutCard";
import GroupDivider from "@/components/ui/GroupDivider";
import PageHeader from "@/components/ui/PageHeader";
import { firstGroupGap, groupGap, pageBox } from "@/components/ui/page-spacing";

export function generateMetadata(): Promise<Metadata> {
  return pageMetadata({
    path: "/questionnaire",
    title: "Planning questionnaires",
    description:
      "Built-in planning questionnaires for booked clients (and serious prospects). Pick your service and tell me about your day so I can show up prepared.",
  });
}

export default async function QuestionnaireIndexPage() {
  const all = listQuestionnaires();
  // Pull umbrellas + services in parallel (both React-cached).
  // Looking up each questionnaire's service via a shared Map avoids
  // one async hop per row inside the `.map()` render loop below.
  const [umbrellas, services] = await Promise.all([
    getUmbrellas(),
    getVisibleServices(),
  ]);
  const serviceBySlug = new Map(services.map((s) => [s.slug, s]));

  // Group by umbrella for cleaner scan. A questionnaire whose service is hidden
  // isn't listed.
  const grouped = umbrellas
    .map((u) => ({
      ...u,
      items: all.flatMap((q) => {
        const svc = serviceBySlug.get(q.slug);
        return svc?.umbrella === u.id ? [{ q, svc }] : [];
      }),
    }))
    .filter((u) => u.items.length > 0);

  return (
    <section className={pageBox}>
      <SubNav items={FUNNEL_TABS} />
      <PageHeader
        title="Planning questionnaires"
        line={
          <>
            These are for prospective and booked clients who already know which
            service they&rsquo;re interested in. Pick yours below and I&rsquo;ll
            get every detail I need to show up prepared. Just have questions
            instead?{" "}
            <Link
              href="/inquire"
              className="underline underline-offset-4 hover:text-foreground"
            >
              Start with a general inquiry
            </Link>
            .
          </>
        }
      >
        <p className="mt-3 text-muted max-w-2xl text-sm">
          Your answers autosave in your browser, so you can step away and come
          back without losing anything.
        </p>
      </PageHeader>

      {grouped.map((u, i) => (
        <div key={u.id} className={i === 0 ? firstGroupGap : groupGap}>
          <GroupDivider
            label={u.title}
            title={u.tagline}
            note={`${u.items.length} questionnaire${u.items.length === 1 ? "" : "s"}`}
          />
          {/* A list of forms, so no photo, even for a service that has one. */}
          <SessionCards
            shape="banner"
            cards={u.items.map(({ q, svc }) => ({
              href: `/questionnaire/${q.slug}`,
              title: svc.title,
              line: svc.tagline,
              go: "Get started",
              note: `~${q.estimatedMinutes} min · ${q.sections.length} sections`,
            }))}
          />
        </div>
      ))}

      <div className={`${groupGap} max-w-3xl`}>
        <CalloutCard
          eyebrow="Need something custom?"
          title="Don't see your service?"
          description="Some services don't need a long-form questionnaire. For those, the inquiry form already covers what I need to know."
          actions={[
            { label: "Send an inquiry", href: "/inquire" },
            { label: "Browse services", href: "/services", variant: "second" },
          ]}
        />
      </div>
    </section>
  );
}
