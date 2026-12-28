import { Fragment } from "react";
import type { Metadata } from "next";
import Image from "next/image";
import { getAboutPage, getSiteSettings } from "@/lib/content";
import ClosingBlock from "@/components/marketing/ClosingBlock";
import PageHeader from "@/components/ui/PageHeader";
import { pageBox, sectionGap } from "@/components/ui/page-spacing";
import { ABOUT_PLACES } from "@/lib/closing-places";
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
    image: about.headshotPhoto,
  });
}

export default async function AboutPage() {
  const [about, settings] = await Promise.all([getAboutPage(), getSiteSettings()]);
  const portrait = about.headshotPhoto;
  // One column of a width that reads well, on its own or beside the portrait.
  const words = (
    <div className="max-w-[34em] min-w-0 text-[1.0625rem] sm:text-lg">
      <PageHeader title={about.heading} />
      <div className="mt-5 space-y-5 leading-[1.7] text-foreground/90 sm:mt-6">
        {about.bio.map((paragraph, i) => (
          <p key={i}>{paragraph}</p>
        ))}
      </div>
      {pressItems.length > 0 && (
        <p className="mt-6 text-base text-muted sm:mt-7">
          As featured in{" "}
          {pressItems.map((p, i) => (
            <Fragment key={p.url}>
              {i > 0 && ", "}
              <a
                href={p.url}
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-4 hover:text-accent-text"
              >
                {p.name}
              </a>
            </Fragment>
          ))}
        </p>
      )}
    </div>
  );
  return (
    <section className={pageBox}>
      {portrait ? (
        <div className="grid items-start gap-7 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:gap-22">
          <div className="relative aspect-4/5 overflow-hidden rounded-md bg-border/40 sm:max-lg:max-w-md">
            <Image
              src={portrait.src}
              alt={portrait.alt}
              fill
              sizes="(min-width: 1280px) 530px, (min-width: 1024px) 44vw, (min-width: 640px) 448px, 100vw"
              preload
              placeholder={portrait.blurDataURL ? "blur" : "empty"}
              blurDataURL={portrait.blurDataURL || undefined}
              className="object-cover"
              style={{ objectPosition: portrait.focus }}
            />
          </div>
          {words}
        </div>
      ) : (
        words
      )}

      <div className={sectionGap}>
        <ClosingBlock call={settings.calls.discoveryCall.url} places={ABOUT_PLACES} />
      </div>
    </section>
  );
}
