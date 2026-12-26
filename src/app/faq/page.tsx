import type { Metadata } from "next";
import JsonLd from "@/components/JsonLd";
import Button from "@/components/ui/Button";
import { getAllFaqs } from "@/lib/faq";
import { UMBRELLAS } from "@/lib/types";
import { aiEnabled } from "@/lib/ai/ai";
import { pageMetadata } from "@/lib/page-metadata";
import FaqBrowser from "@/components/marketing/FaqBrowser";
import ConciergeChat from "@/components/marketing/ConciergeChat";
import PageHeader from "@/components/ui/PageHeader";
import SubNav, { FUNNEL_TABS } from "@/components/ui/SubNav";
import { pageBox } from "@/components/ui/page-spacing";

export function generateMetadata(): Promise<Metadata> {
  return pageMetadata({
    path: "/faq",
    title: "FAQ",
    description:
      "Answers to common questions about Julian Perez Photography: services, pricing, booking, travel, and photo delivery across the DMV.",
  });
}

// Consolidated, crawlable FAQ directory. The same FAQ set grounds the
// concierge chat, so the page and the assistant always agree.
export default async function FaqPage() {
  const items = await getAllFaqs();
  const ai = aiEnabled();

  // One FAQPage block covering every question on this URL. (Per-service pages
  // emit their own FAQPage for their subset; Google attributes rich results
  // per-page, so the consolidated set here is fine.)
  const faqJsonLd = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: items.map((f) => ({
      "@type": "Question",
      name: f.question,
      acceptedAnswer: { "@type": "Answer", text: f.answer },
    })),
  };

  return (
    <section className={pageBox}>
      <JsonLd data={faqJsonLd} />

      <SubNav items={FUNNEL_TABS} />

      <PageHeader
        title="Frequently asked questions"
        line={
          <>
            Everything about services, pricing, booking, travel, and delivery.
            Search or filter to find your answer. If it&rsquo;s not here, ask
            below or send an inquiry.
          </>
        }
      />

      <div
        className={`mt-10 ${
          ai ? "lg:grid lg:grid-cols-3 lg:gap-12 lg:items-start" : ""
        }`}
      >
        <div className={ai ? "lg:col-span-2" : undefined}>
          <FaqBrowser
            items={items}
            umbrellas={UMBRELLAS.map(({ id, title }) => ({ id, title }))}
          />
        </div>

        {ai && (
          <aside className="mt-12 lg:mt-0 lg:sticky lg:top-24">
            <h2 className="font-serif text-2xl">Still have a question?</h2>
            <p className="mt-1 mb-4 text-sm text-muted">
              Ask the studio assistant. It can help with services, pricing, and
              booking.
            </p>
            <div className="rounded-2xl border border-border bg-background overflow-hidden">
              <ConciergeChat variant="docked" inquireHref="/inquire" />
            </div>
          </aside>
        )}
      </div>

      <div className="mt-12">
        <Button href="/inquire" variant="main">
          Send an inquiry
        </Button>
      </div>
    </section>
  );
}
