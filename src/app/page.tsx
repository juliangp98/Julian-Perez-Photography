import Link from "next/link";
import Image from "next/image";
import type { Metadata } from "next";
import {
  getFeaturedPost,
  getSiteSettings,
  getVisiblePortfolios,
  getVisibleServices,
} from "@/lib/content";
import GoogleReviews from "@/components/marketing/GoogleReviews";
import FeaturedJournalPost from "@/components/marketing/FeaturedJournalPost";
import PressStrip from "@/components/marketing/PressStrip";
import SessionCards from "@/components/marketing/SessionCards";
import ImageScrim, { overlayTextClass } from "@/components/ui/ImageScrim";

import Button from "@/components/ui/Button";
import Label from "@/components/ui/Label";
import { pageMetadata } from "@/lib/page-metadata";
import { workPhoto } from "@/lib/session-cards";

// No photo named here: a photo chosen as the Share photo in Studio is for this
// page first, and without one the picture is the hero below anyway.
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
  // Settings + services + portfolios + featured post fetched in parallel
  // — all four are React-cached so the layout / Footer / GoogleReviews
  // components re-use the same resolved promises without re-hitting
  // Sanity. Featured post can be null (no post flagged), and the section is
  // then left out.
  const [settings, services, portfolios, featuredPost] = await Promise.all([
    getSiteSettings(),
    getVisibleServices(),
    getVisiblePortfolios(),
    getFeaturedPost(),
  ]);
  // Optional full-bleed hero photo (uploaded in Studio). When absent the hero
  // stays the text-only treatment; when present the copy sits over the photo on
  // a dark gradient, so the text and the second button turn white and Inquire
  // stands on the page's own ground.
  const hero = settings.heroImage;
  // Only the galleries with something to show. With none, the section is left
  // out.
  const recentWork = portfolios
    .flatMap((p) => {
      const photo = workPhoto(p);
      return photo ? [{ href: `/portfolio/${p.slug}`, title: p.title, line: p.description, photo }] : [];
    })
    .slice(0, 6);
  return (
    <>
      {/* Hero */}
      <section
        className={`relative overflow-hidden border-b border-border ${hero ? "text-white" : ""}`}
      >
        {hero && (
          <>
            <Image
              src={hero.src}
              alt={hero.alt}
              fill
              priority
              sizes="100vw"
              placeholder={hero.blurDataURL ? "blur" : "empty"}
              blurDataURL={hero.blurDataURL || undefined}
              className="object-cover"
              style={{ objectPosition: hero.focus }}
            />
            <ImageScrim edge="hero" />
          </>
        )}
        <div className="relative max-w-7xl mx-auto px-6 lg:px-10 py-24 lg:py-32">
          <div className={`max-w-3xl ${hero ? overlayTextClass : ""}`}>
            <div
              className={`text-sm ${hero ? "text-white/80" : "text-muted"}`}
            >
              {settings.coverageArea} · <span className="whitespace-nowrap">{settings.bookingStatus}</span>
            </div>
            <h1 className="mt-6 font-serif text-5xl lg:text-7xl leading-[1.05]">
              {settings.tagline}
            </h1>
            <p
              className={`mt-6 text-lg max-w-xl ${hero ? "text-white/85" : "text-muted"}`}
            >
              Wedding, engagement, graduation, portrait, and event photography
              across the DMV. I build each shoot around who you are, not a shot list.
            </p>
            <div className="mt-10 flex flex-wrap gap-x-6 gap-y-2">
              <Button href="/portfolio" variant={hero ? "photo" : "second"}>
                View portfolio
              </Button>
              <Button href="/inquire" variant="main" ground={!!hero}>
                Inquire
              </Button>
            </div>
          </div>
        </div>
      </section>

      {/* Services teaser */}
      <section className="max-w-7xl mx-auto px-6 lg:px-10 py-20">
        <div className="flex items-end justify-between mb-10 gap-6 flex-wrap">
          <div>
            <Label>Services</Label>
            <h2 className="mt-2 font-serif text-4xl">What I photograph</h2>
          </div>
          <Link
            href="/services"
            className="text-sm underline underline-offset-4"
          >
            See all services &amp; pricing →
          </Link>
        </div>
        <SessionCards
          shape="banner"
          cards={services.slice(0, 6).map((s) => ({
            href: `/services/${s.slug}`,
            title: s.title,
            line: s.tagline,
            photo: s.heroPhoto,
            go: "Explore",
          }))}
        />
      </section>

      {/* Portfolio teaser */}
      {recentWork.length > 0 && (
        <section className="max-w-7xl mx-auto px-6 lg:px-10 py-20 border-t border-border">
          <div className="flex items-end justify-between mb-10 gap-6 flex-wrap">
            <div>
              <Label>Portfolio</Label>
              <h2 className="mt-2 font-serif text-4xl">Recent work</h2>
            </div>
            <Link
              href="/portfolio"
              className="text-sm underline underline-offset-4"
            >
              View all portfolios →
            </Link>
          </div>
          <SessionCards shape="tall" cards={recentWork} />
        </section>
      )}

      {/* Featured journal post — null → section hidden, no empty shell */}
      {featuredPost && <FeaturedJournalPost post={featuredPost} />}

      {/* Google Reviews */}
      <section className="border-t border-border">
        <div className="max-w-7xl mx-auto px-6 lg:px-10 py-20">
          <GoogleReviews heading="What clients say" limit={3} />
        </div>
      </section>

      {/* Press features — empty list → strip hidden */}
      <PressStrip />

      {/* CTA */}
      <section className="border-t border-border">
        <div className="max-w-7xl mx-auto px-6 lg:px-10 py-20 text-center">
          <h2 className="font-serif text-4xl max-w-2xl mx-auto">
            Let&rsquo;s make something you&rsquo;ll actually want to hang on the
            wall.
          </h2>
          <p className="mt-4 text-muted max-w-xl mx-auto">
            Have questions? Start with an inquiry. Already know which service
            you want? Jump straight into the planning questionnaire.
          </p>
          <div className="mt-8 flex flex-wrap justify-center gap-x-6 gap-y-2">
            <Button href="/inquire" variant="main">
              Start an inquiry
            </Button>
            <Button href="/questionnaire" variant="second">
              Plan your session
            </Button>
            <Button href="/book" variant="second">
              Book a call
            </Button>
          </div>
        </div>
      </section>
    </>
  );
}
