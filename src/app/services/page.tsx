import type { Metadata } from "next";
import { getServicesByUmbrella } from "@/lib/content";
import { pageMetadata } from "@/lib/page-metadata";
import { startingPrice } from "@/lib/session-cards";
import SessionCards from "@/components/marketing/SessionCards";
import SubNav, { MAIN_TABS } from "@/components/ui/SubNav";
import CalloutCard from "@/components/ui/CalloutCard";
import GroupDivider from "@/components/ui/GroupDivider";
import PageHeader from "@/components/ui/PageHeader";
import { firstGroupGap, groupGap, pageBox } from "@/components/ui/page-spacing";

export function generateMetadata(): Promise<Metadata> {
  return pageMetadata({
    path: "/services",
    title: "Services & Pricing",
    description:
      "Wedding, engagement, family, portrait, brand, and event photography packages across the DMV.",
  });
}

export default async function ServicesIndex() {
  const groups = (await getServicesByUmbrella()).filter(
    (g) => g.items.length > 0,
  );
  return (
    <section className={pageBox}>
      <SubNav items={MAIN_TABS} />
      <PageHeader
        title="What I offer"
        line={
          <>
            Every session starts with a conversation. Pick the service that fits
            and I&rsquo;ll walk you through the details on a quick call or email.
          </>
        }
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

      <div className={`${groupGap} max-w-3xl`}>
        <CalloutCard
          eyebrow="Need something custom?"
          title="Don't see your service?"
          description="Some sessions need more of a custom fit. For those, send an inquiry and tell me what you have in mind."
          actions={[
            { label: "Send an inquiry", href: "/inquire" },
            { label: "Browse portfolio", href: "/portfolio", variant: "second" },
          ]}
        />
      </div>

    </section>
  );
}
