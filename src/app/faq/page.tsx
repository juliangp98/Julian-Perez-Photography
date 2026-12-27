import type { Metadata } from "next";
import JsonLd from "@/components/JsonLd";
import { FAQ_PLACES } from "@/lib/closing-places";
import { getSiteSettings } from "@/lib/content";
import { getAllFaqs } from "@/lib/faq";
import { UMBRELLAS } from "@/lib/types";
import { aiEnabled } from "@/lib/ai/ai";
import { pageMetadata } from "@/lib/page-metadata";
import ClosingBlock from "@/components/marketing/ClosingBlock";
import FaqBrowser from "@/components/marketing/FaqBrowser";
import ConciergeChat from "@/components/marketing/ConciergeChat";
import { CHAT_ON_PAGE } from "@/components/marketing/chat-place";
import PageHeader from "@/components/ui/PageHeader";
import { pageBox, sectionGap } from "@/components/ui/page-spacing";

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
  const [items, settings] = await Promise.all([getAllFaqs(), getSiteSettings()]);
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
        line={
          <>
            Everything about services, pricing, booking, travel, and delivery.
            Search or filter to find your answer. If it&rsquo;s not here, ask
            below or send an inquiry.
          </>
        }
      />
      <JsonLd data={faqJsonLd} />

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
          <aside className="mt-12 print:hidden lg:mt-0 lg:sticky lg:top-24">
            <h2
              id={CHAT_ON_PAGE}
              tabIndex={-1}
              className="scroll-mt-24 font-serif text-2xl"
            >
              Still have a question?
            </h2>
            <div className="mt-4 overflow-hidden rounded-[14px] border border-border bg-white">
              <ConciergeChat variant="docked" />
            </div>
          </aside>
        )}
      </div>

      <div className={sectionGap}>
        <ClosingBlock call={settings.calls.discoveryCall.url} places={FAQ_PLACES} />
      </div>
    </section>
  );
}
