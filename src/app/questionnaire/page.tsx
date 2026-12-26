import type { Metadata } from "next";
import Link from "next/link";
import { listQuestionnaires } from "@/lib/questionnaires";
import { getUmbrellas, getVisibleServices } from "@/lib/content";
import { pageMetadata } from "@/lib/page-metadata";
import SubNav, { FUNNEL_TABS } from "@/components/ui/SubNav";
import CalloutCard from "@/components/ui/CalloutCard";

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

  // Group by umbrella for cleaner scan.
  const grouped = umbrellas
    .map((u) => ({
      ...u,
      items: all
        .map((q) => ({ q, svc: serviceBySlug.get(q.slug) }))
        .filter((x) => x.svc?.umbrella === u.id),
    }))
    .filter((u) => u.items.length > 0);

  return (
    <section className="max-w-7xl mx-auto px-6 lg:px-10 py-20">
      <SubNav items={FUNNEL_TABS} />
      <h1 className="mt-8 font-serif text-5xl">Planning questionnaires</h1>
      <p className="mt-4 text-muted max-w-2xl">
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
      </p>
      <p className="mt-3 text-muted max-w-2xl text-sm">
        Your answers autosave in your browser, so you can step away and come
        back without losing anything.
      </p>

      {grouped.map((u) => (
              <div key={u.id} className="mt-16">
                <div className="flex items-end justify-between gap-6 flex-wrap mb-6 pb-4 border-b border-border">
                  <div>
                    <div className="text-sm uppercase tracking-[0.12em] text-accent-text">
                      {u.title}
                    </div>
                    <h2 className="mt-1 font-serif text-3xl">{u.tagline}</h2>
                  </div>
                  <div className="text-sm text-muted">
                    {u.items.length} questionnaire
                    {u.items.length === 1 ? "" : "s"}
                  </div>
                </div>
                <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                  {u.items.map(({ q, svc }) => (
                    <Link
                      key={q.slug}
                      href={`/questionnaire/${q.slug}`}
                      className="group border border-border rounded-lg p-6 bg-white hover:border-foreground transition flex flex-col"
                    >
                      <h3 className="font-serif text-2xl">{svc?.title || q.slug}</h3>
                      <p className="mt-2 text-sm text-muted flex-1">{q.audience}</p>
                      <div className="mt-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                      <div className="text-sm text-accent-text group-hover:text-foreground">
                        Get started →
                      </div>
                      <p className="text-sm text-muted">
                        ~{q.estimatedMinutes} min · {q.sections.length} sections
                      </p>
                    </div>
                    </Link>
                  ))}
                </div>
              </div>
            ))}

      <div className="mt-20 max-w-3xl">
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
