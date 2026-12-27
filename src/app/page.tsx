import Link from "next/link";
import type { Metadata } from "next";
import { GENERAL_PLACES } from "@/lib/closing-places";
import { getFeaturedPost, getServicesByUmbrella, getSiteSettings, getVisiblePortfolios } from "@/lib/content";
import { pageMetadata } from "@/lib/page-metadata";
import { workPhoto } from "@/lib/session-cards";
import ClosingBlock from "@/components/marketing/ClosingBlock";
import FeaturedJournalPost from "@/components/marketing/FeaturedJournalPost";
import GoogleReviews from "@/components/marketing/GoogleReviews";
import HomePhoto from "@/components/marketing/HomePhoto";
import PressStrip from "@/components/marketing/PressStrip";
import SessionCards from "@/components/marketing/SessionCards";
import SessionNames from "@/components/marketing/SessionNames";
import Button from "@/components/ui/Button";
import FadeUp from "@/components/ui/FadeUp";
import SectionHeading from "@/components/ui/SectionHeading";
import { groupGap, pageBox, sectionGap } from "@/components/ui/page-spacing";
import { goldLink } from "@/components/ui/tab-look";

// No photo named here: a photo chosen as the Share photo in Studio is for this
// page first, and without one the picture is Home's own photo anyway.
export async function generateMetadata(): Promise<Metadata> {
  const settings = await getSiteSettings();
  return pageMetadata({
    path: "/",
    title: `${settings.siteName} · DMV Wedding, Portrait & Event Photographer`,
    description:
      "DMV-based photographer covering weddings, engagements, graduations, portraits, family events, maternity, headshots, and corporate events across Northern Virginia, Washington DC, and Maryland.",
  });
}

export default async function HomePage() {
  // Each is read once however many ask: the layout and the footer need some of
  // the same.
  const [settings, umbrellas, portfolios, featuredPost] = await Promise.all([
    getSiteSettings(),
    getServicesByUmbrella(),
    getVisiblePortfolios(),
    getFeaturedPost(),
  ]);
  // From Studio. With none the page opens with its words alone.
  const homePhoto = settings.heroImage;
  // Only the galleries with something to show. With none, the part is left out.
  const recentWork = portfolios
    .flatMap((p) => {
      const photo = workPhoto(p);
      return photo ? [{ href: `/portfolio/${p.slug}`, title: p.title, line: p.description, photo }] : [];
    })
    .slice(0, 6);
  return (
    <>
      {homePhoto && <HomePhoto photo={homePhoto} />}

      {/* It starts inside the photo's foot, so `relative`: the photo's box has a
          position, and words without one would be painted under it. */}
      <FadeUp className={`${pageBox} relative not-print:peer-data-home-photo:pt-0`}>
        <section className="flex flex-wrap items-end gap-x-20 gap-y-4 sm:gap-y-8">
          <h1 className="flex-[1_1_35rem] font-serif text-[38px] leading-[1.12] text-balance wrap-break-word sm:text-[64px] sm:leading-[1.08]">
            {settings.tagline}
          </h1>
          <div className="max-w-[30rem] flex-[1_1_23.75rem]">
            <p className="text-[17px] text-foreground/80 sm:text-lg">
              Wedding, engagement, graduation, portrait, and event photography
              across the DMV. I build each shoot around who you are, not a shot list.
            </p>
            <div className="mt-5.5 flex flex-wrap gap-x-6 gap-y-2 sm:mt-6">
              <Button href="/inquire" variant="main">
                Inquire
              </Button>
              <Button href="/portfolio" variant="second">
                See the portfolio
              </Button>
            </div>
          </div>
        </section>

        {recentWork.length > 0 && (
          <section className={sectionGap}>
            <SectionHeading
              title="Recent work"
              aside={
                <Link href="/portfolio" className={goldLink}>
                  All galleries <span aria-hidden>→</span>
                </Link>
              }
            />
            {/* With no photo over them, these are in view as the page opens. */}
            <SessionCards shape="tall" opens={!homePhoto} cards={recentWork} />
          </section>
        )}

        <section className={sectionGap}>
          <SectionHeading
            title="What I photograph"
            aside={
              <Link href="/services" className={goldLink}>
                Services and pricing <span aria-hidden>→</span>
              </Link>
            }
          />
          <SessionNames groups={umbrellas.filter((group) => group.items.length > 0)} />
        </section>

        {featuredPost && <FeaturedJournalPost post={featuredPost} className={sectionGap} />}

        <GoogleReviews className={sectionGap} />

        <PressStrip className={groupGap} />

        <section className={sectionGap}>
          <ClosingBlock call={settings.calls.discoveryCall.url} places={GENERAL_PLACES} />
        </section>
      </FadeUp>
    </>
  );
}
