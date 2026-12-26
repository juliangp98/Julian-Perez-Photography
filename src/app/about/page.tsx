import type { Metadata } from "next";
import { getAboutPage, getSiteSettings } from "@/lib/content";
import Image from "next/image";
import SubNav, { ABOUT_TABS } from "@/components/ui/SubNav";
import CalloutCard from "@/components/ui/CalloutCard";
import PageHeader from "@/components/ui/PageHeader";
import { pageBox } from "@/components/ui/page-spacing";
import { pageMetadata } from "@/lib/page-metadata";
import { pressItems } from "@/lib/press-data";

export async function generateMetadata(): Promise<Metadata> {
  const [about, settings] = await Promise.all([
    getAboutPage(),
    getSiteSettings(),
  ]);
  return pageMetadata({
    path: "/about",
    title: "About",
    description: `About ${settings.siteName}: Northeastern-trained engineer turned DMV wedding, portrait, and event photographer.`,
    image: about.headshotPhoto ?? about.photos?.[0],
  });
}

export default async function AboutPage() {
  // Both getters are React-`cache`d; Promise.all shares the round-trip
  // with siteSettings (coverage area + booking status block below) so the
  // page waits on the slower of the two, not the sum.
  const [about, settings] = await Promise.all([
    getAboutPage(),
    getSiteSettings(),
  ]);
  // Resolved sidebar photos + headshot (Studio uploads → manifest → none).
  const photos = about.photos ?? [];
  const headshot = about.headshotPhoto;
  const hasAside = photos.length > 0 || !!headshot;
  return (
    <section className={pageBox}>
      <SubNav items={ABOUT_TABS} />
      <PageHeader title={about.heading} />

      <div className="mt-8 lg:grid lg:grid-cols-3 lg:gap-12 lg:items-start">
        <div
          className={`space-y-5 text-lg leading-relaxed text-foreground/90 ${
            hasAside ? "lg:col-span-2" : "max-w-3xl"
          }`}
        >
          {about.bio.map((paragraph, i) => (
            <p key={i}>{paragraph}</p>
          ))}
          {pressItems.length > 0 && (
            <div className="pt-2 text-sm text-muted">
              As featured in{" "}
              {pressItems.map((p, i) => (
                <span key={p.url}>
                  {i > 0 && ", "}
                  <a
                    href={p.url}
                    target="_blank"
                    rel="noreferrer"
                    className="underline underline-offset-4 hover:text-accent"
                  >
                    {p.name}: {p.title} →
                  </a>
                </span>
              ))}
            </div>
          )}
        </div>
        {hasAside && (
          <aside className="mt-10 lg:mt-0 lg:sticky lg:top-24 space-y-5">
            {headshot && (
              <div className="relative aspect-square overflow-hidden rounded-lg border border-border">
                <Image
                  src={headshot.src}
                  alt={headshot.alt}
                  fill
                  sizes="(max-width: 1024px) 100vw, 33vw"
                  placeholder={headshot.blurDataURL ? "blur" : "empty"}
                  blurDataURL={headshot.blurDataURL || undefined}
                  className="object-cover"
                  style={{ objectPosition: headshot.focus }}
                />
              </div>
            )}
            {photos.slice(0, 3).map((img) => (
              <div
                key={img.src}
                className="relative aspect-[4/5] overflow-hidden rounded-lg border border-border"
              >
                <Image
                  src={img.src}
                  alt={img.alt}
                  fill
                  sizes="(max-width: 1024px) 100vw, 33vw"
                  placeholder={img.blurDataURL ? "blur" : "empty"}
                  blurDataURL={img.blurDataURL || undefined}
                  className="object-cover"
                  style={{ objectPosition: img.focus }}
                />
              </div>
            ))}
          </aside>
        )}
      </div>

      <div className="mt-12 max-w-3xl border-t border-border pt-8 text-sm text-muted space-y-2">
        <div>{settings.coverageArea}</div>
        <div>{settings.bookingStatus}</div>
        <div>
          <a
            href={`mailto:${settings.contactEmail}`}
            className="underline underline-offset-4"
          >
            {settings.contactEmail}
          </a>
        </div>
      </div>

      <div className="mt-12 max-w-3xl">
        <CalloutCard
          eyebrow="Let's work together"
          title="Ready when you are"
          description="Tell me about your shoot and I'll be in touch. Or browse recent work first to get a feel for my style."
          actions={[
            { label: "Start an inquiry", href: "/inquire" },
            { label: "See recent work", href: "/portfolio", variant: "second" },
          ]}
        />
      </div>
    </section>
  );
}
