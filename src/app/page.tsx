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
import ImageScrim, { overlayTextClass } from "@/components/ui/ImageScrim";

import Button from "@/components/ui/Button";
import { pageMetadata } from "@/lib/page-metadata";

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
  // Sanity. Featured post can be null (no post flagged, or Sanity
  // unreachable) — the section is then silently skipped.
  const [settings, services, portfolios, featuredPost] = await Promise.all([
    getSiteSettings(),
    getVisibleServices(),
    getVisiblePortfolios(),
    getFeaturedPost(),
  ]);
  // Optional full-bleed hero photo (uploaded in Studio). When absent the hero
  // stays the text-only treatment; when present the copy sits over the photo on
  // a dark gradient, so the text + buttons flip to light styling.
  const hero = settings.heroImage;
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
              className={`text-xs uppercase tracking-[0.2em] ${hero ? "text-white/80" : "text-muted"}`}
            >
              {settings.coverageArea} · {settings.bookingStatus}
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
            <div className="mt-10 flex flex-wrap gap-4">
              <Button
                href="/portfolio"
                variant="secondary"
                size="lg"
                className={
                  hero
                    ? "border-white text-white hover:bg-white hover:text-foreground"
                    : ""
                }
              >
                View portfolio
              </Button>
              <Button
                href="/inquire"
                size="lg"
                className={hero ? "bg-white text-foreground" : ""}
              >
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
            <div className="text-xs uppercase tracking-[0.2em] text-muted">
              Services
            </div>
            <h2 className="mt-2 font-serif text-4xl">What I photograph</h2>
          </div>
          <Link
            href="/services"
            className="text-sm underline underline-offset-4"
          >
            See all services &amp; pricing →
          </Link>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {services.slice(0, 6).map((s) => (
            <Link
              key={s.slug}
              href={`/services/${s.slug}`}
              className="group border border-border rounded-lg overflow-hidden bg-white hover:border-foreground transition"
            >
              {s.heroPhoto && (
                <div className="relative aspect-[16/10]">
                  <Image
                    src={s.heroPhoto.src}
                    alt=""
                    fill
                    sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
                    placeholder={s.heroPhoto.blurDataURL ? "blur" : "empty"}
                    blurDataURL={s.heroPhoto.blurDataURL || undefined}
                    className="object-cover transition duration-500 group-hover:scale-[1.02]"
                    style={{ objectPosition: s.heroPhoto.focus }}
                  />
                </div>
              )}
              <div className="p-6">
                <h3 className="font-serif text-2xl">{s.title}</h3>
                <p className="mt-2 text-sm text-muted">{s.tagline}</p>
                <div className="mt-6 text-xs uppercase tracking-widest text-accent group-hover:text-foreground">
                  Explore →
                </div>
              </div>
            </Link>
          ))}
        </div>
      </section>

      {/* Portfolio teaser */}
      <section className="max-w-7xl mx-auto px-6 lg:px-10 py-20 border-t border-border">
        <div className="flex items-end justify-between mb-10 gap-6 flex-wrap">
          <div>
            <div className="text-xs uppercase tracking-[0.2em] text-muted">
              Portfolio
            </div>
            <h2 className="mt-2 font-serif text-4xl">Recent work</h2>
          </div>
          <Link
            href="/portfolio"
            className="text-sm underline underline-offset-4"
          >
            View all portfolios →
          </Link>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {portfolios.slice(0, 6).map((p) => {
            const cover = p.coverPhoto ?? p.images[0];
            return (
              <Link
                key={p.slug}
                href={`/portfolio/${p.slug}`}
                className="aspect-[4/5] bg-border/40 rounded-lg flex items-end p-5 relative overflow-hidden group"
              >
                {cover && (
                  <>
                    <Image
                      src={cover.src}
                      alt=""
                      fill
                      sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
                      placeholder={cover.blurDataURL ? "blur" : "empty"}
                      blurDataURL={cover.blurDataURL || undefined}
                      className="object-cover transition duration-500 group-hover:scale-[1.02]"
                      style={{ objectPosition: cover.focus }}
                    />
                    <ImageScrim />
                  </>
                )}
                <span
                  className={`relative font-serif text-xl ${cover ? `text-white ${overlayTextClass}` : "text-foreground"}`}
                >
                  {p.title}
                </span>
              </Link>
            );
          })}
        </div>
      </section>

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
          <div className="mt-8 flex flex-wrap justify-center gap-4">
            <Button href="/inquire" variant="secondary" size="lg">
              Start an inquiry
            </Button>
            <Button href="/questionnaire" size="lg">
              Plan your session
            </Button>
            <Button href="/book" variant="secondary" size="lg">
              Book a call
            </Button>
          </div>
        </div>
      </section>
    </>
  );
}
