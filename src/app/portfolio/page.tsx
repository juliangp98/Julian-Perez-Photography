import type { Metadata } from "next";
import { GENERAL_PLACES } from "@/lib/closing-places";
import { getPortfoliosByUmbrella, getSiteSettings } from "@/lib/content";
import { pageMetadata } from "@/lib/page-metadata";
import { workPhoto } from "@/lib/session-cards";
import { showsWork } from "@/lib/services-data";
import ClosingBlock from "@/components/marketing/ClosingBlock";
import SessionCards from "@/components/marketing/SessionCards";
import FadeUp from "@/components/ui/FadeUp";
import GroupDivider from "@/components/ui/GroupDivider";
import PageHeader from "@/components/ui/PageHeader";
import { firstGroupGap, groupGap, pageBox, sectionGap } from "@/components/ui/page-spacing";

export function generateMetadata(): Promise<Metadata> {
  return pageMetadata({
    path: "/portfolio",
    title: "Portfolio",
    description:
      "Wedding, engagement, family, portrait, brand, and event portfolios from across the DMV.",
  });
}

export default async function PortfolioIndex() {
  const [umbrellas, settings] = await Promise.all([getPortfoliosByUmbrella(), getSiteSettings()]);
  const groups = umbrellas.filter((g) => g.items.length > 0);
  return (
    <section className={pageBox}>
      <PageHeader title="Portfolio" line="Real clients and real sessions, all around the DMV." />

      <FadeUp>
        {groups.map((group, i) => (
          <div key={group.id} className={i === 0 ? firstGroupGap : groupGap}>
            <GroupDivider
              label={group.title}
              title={group.tagline}
              note={`${group.items.length} kind${group.items.length === 1 ? "" : "s"} of session`}
            />
            <SessionCards
              shape="tall"
              opens={i === 0}
              cards={group.items.map((p) => ({
                href: `/portfolio/${p.slug}`,
                title: p.title,
                line: p.description,
                photo: workPhoto(p),
                // A gallery with nothing on it yet offers one, and its page says
                // how to ask. One whose films play but have no picture is plain
                // too, and has a gallery to see.
                go: showsWork(p) ? undefined : "Ask for a full gallery",
              }))}
            />
          </div>
        ))}
      </FadeUp>

      <div className={sectionGap}>
        <ClosingBlock call={settings.calls.discoveryCall.url} places={GENERAL_PLACES} />
      </div>
    </section>
  );
}
