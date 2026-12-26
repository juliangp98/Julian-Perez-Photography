import type { Metadata } from "next";
import { getPortfoliosByUmbrella } from "@/lib/content";
import { pageMetadata } from "@/lib/page-metadata";
import { workPhoto } from "@/lib/session-cards";
import { showsWork } from "@/lib/services-data";
import SessionCards from "@/components/marketing/SessionCards";
import GroupDivider from "@/components/ui/GroupDivider";
import PageHeader from "@/components/ui/PageHeader";
import SubNav, { MAIN_TABS } from "@/components/ui/SubNav";
import { firstGroupGap, groupGap, pageBox } from "@/components/ui/page-spacing";

export function generateMetadata(): Promise<Metadata> {
  return pageMetadata({
    path: "/portfolio",
    title: "Portfolio",
    description:
      "Wedding, engagement, family, portrait, brand, and event portfolios from across the DMV.",
  });
}

export default async function PortfolioIndex() {
  const groups = (await getPortfoliosByUmbrella()).filter(
    (g) => g.items.length > 0,
  );
  return (
    <section className={pageBox}>
      <SubNav items={MAIN_TABS} />
      <PageHeader
        title="Collections"
        line="Browse by category. Every gallery represents real clients and real sessions across the DMV."
      />

      {groups.map((group, i) => (
        <div key={group.id} className={i === 0 ? firstGroupGap : groupGap}>
          <GroupDivider
            label={group.title}
            title={group.tagline}
            note={`${group.items.length} collection${group.items.length === 1 ? "" : "s"}`}
          />
          <SessionCards
            shape="tall"
            cards={group.items.map((p) => ({
              href: `/portfolio/${p.slug}`,
              title: p.title,
              line: p.description,
              photo: workPhoto(p),
              // A gallery with nothing on it yet offers one, and its page says
              // how to ask. One whose films play but have no picture is plain
              // too, and has a gallery to see.
              go: workPhoto(p) || showsWork(p) ? undefined : "Ask for a full gallery",
            }))}
          />
        </div>
      ))}
    </section>
  );
}
