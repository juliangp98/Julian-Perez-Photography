import type { Metadata } from "next";
import JsonLd from "@/components/JsonLd";
import { FAQ_PLACES } from "@/lib/closing-places";
import { getSiteSettings, getUmbrellas } from "@/lib/content";
import { getAllFaqs } from "@/lib/faq";
import { aiEnabled } from "@/lib/ai/ai";
import { pageMetadata } from "@/lib/page-metadata";
import ClosingBlock from "@/components/marketing/ClosingBlock";
import FaqBrowser from "@/components/marketing/FaqBrowser";
import ConciergeChat from "@/components/marketing/ConciergeChat";
import { CHAT_ON_PAGE } from "@/components/marketing/chat-place";
import PageHeader from "@/components/ui/PageHeader";
import { pageBox, sectionGap, showGap } from "@/components/ui/page-spacing";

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
  const [items, settings, groups] = await Promise.all([getAllFaqs(), getSiteSettings(), getUmbrellas()]);
  // Studio's names, in its order, for the groups with a question to show.
  const umbrellas = groups.filter(({ id }) => items.some((item) => item.umbrella === id)).map(({ id, title }) => ({ id, title }));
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
      <PageHeader
        title="Common questions"
        line="Services, pricing, booking, travel and delivery."
      />
      <JsonLd data={faqJsonLd} />

      <div
        className={`${showGap} ${ai ? "grid gap-12 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)] lg:items-start lg:gap-18 xl:grid-cols-[minmax(0,1fr)_23.125rem]" : "max-w-3xl"}`}
      >
        <div className="min-w-0">
          <FaqBrowser items={items} umbrellas={umbrellas} />
        </div>

        {ai && (
          <aside className="min-w-0 overflow-hidden rounded-[14px] border border-border bg-white print:hidden lg:sticky lg:top-[calc(var(--menu)+1.5rem)]">
            {/* The phone's menu leads here, so it takes the focus. */}
            <h2 id={CHAT_ON_PAGE} tabIndex={-1} className="lands px-5 pt-5 font-serif text-[1.625rem] leading-tight -outline-offset-2">
              Still wondering?
            </h2>
            <ConciergeChat variant="docked" />
          </aside>
        )}
      </div>

      <div className={sectionGap}>
        <ClosingBlock call={settings.calls.discoveryCall.url} places={FAQ_PLACES} />
      </div>
    </section>
  );
}
