import type { Metadata } from "next";
import { SERVICES_PLACES } from "@/lib/closing-places";
import { getServicesByUmbrella, getSiteSettings } from "@/lib/content";
import { pageMetadata } from "@/lib/page-metadata";
import { startingPrice } from "@/lib/session-cards";
import { REPLY_WITHIN } from "@/lib/site-settings-data";
import SessionCards from "@/components/marketing/SessionCards";
import ClosingBlock from "@/components/marketing/ClosingBlock";
import GroupDivider from "@/components/ui/GroupDivider";
import PageHeader from "@/components/ui/PageHeader";
import { firstGroupGap, groupGap, pageBox, sectionGap } from "@/components/ui/page-spacing";

export function generateMetadata(): Promise<Metadata> {
  return pageMetadata({
    path: "/services",
    title: "Services & Pricing",
    description:
      "Wedding, engagement, family, portrait, brand, and event photography packages across the DMV.",
  });
}

export default async function ServicesIndex() {
  const [umbrellas, settings] = await Promise.all([getServicesByUmbrella(), getSiteSettings()]);
  const groups = umbrellas.filter((g) => g.items.length > 0);
  return (
    <section className={pageBox}>
      <PageHeader
        title="Services and pricing"
        line="Every session starts with a conversation. Pick what fits, and I’ll walk you through the details on a quick call or by email."
      />

      {groups.map((group, i) => (
        <div key={group.id} className={i === 0 ? firstGroupGap : groupGap}>
          <GroupDivider
            label={group.title}
            title={group.tagline}
            note={`${group.items.length} service${group.items.length === 1 ? "" : "s"}`}
          />
          <SessionCards
            shape="banner"
            cards={group.items.map((s) => ({
              href: `/services/${s.slug}`,
              title: s.title,
              line: s.tagline,
              photo: s.heroPhoto,
              go: "View pricing",
              from: startingPrice(s),
            }))}
          />
        </div>
      ))}

      <div className={sectionGap}>
        <ClosingBlock
          call={settings.calls.discoveryCall.url}
          places={SERVICES_PLACES}
          line={`Don’t see your service? Tell me what you have in mind. I reply ${REPLY_WITHIN}.`}
        />
      </div>
    </section>
  );
}
