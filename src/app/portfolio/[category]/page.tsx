import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { galleryPlaces } from "@/lib/closing-places";
import {
  getPagesWithoutPhotos,
  getPortfolio,
  getPortfoliosByUmbrella,
  getService,
  getSiteSettings,
  getVisiblePortfolios,
} from "@/lib/content";
import { FILM_SERVICE } from "@/lib/deliveries";
import { shownFilms } from "@/lib/film-view";
import { photoLayout } from "@/lib/gallery-photos";
import { pageMetadata } from "@/lib/page-metadata";
import { getPortfolioAltOverrides } from "@/lib/portfolio-alt";
import { nextGallery, pricesWords, searchedName } from "@/lib/services-data";
import { imageGallery } from "@/lib/structured-data";
import JsonLd from "@/components/JsonLd";
import ClosingBlock from "@/components/marketing/ClosingBlock";
import PortfolioGallery from "@/components/marketing/PortfolioGallery";
import VideoGallery from "@/components/marketing/VideoGallery";
import PageHeader from "@/components/ui/PageHeader";
import { firstGroupGap, pageBox, sectionGap, showGap } from "@/components/ui/page-spacing";
import { goldLink } from "@/components/ui/tab-look";

// Slugs come from Studio, or from the code where src/lib/content.ts gives its
// own. A deploy made while Studio can't be read stops at the pages themselves.
export async function generateStaticParams() {
  try {
    const portfolios = await getVisiblePortfolios();
    return portfolios.map((p) => ({ category: p.slug }));
  } catch {
    return [];
  }
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ category: string }>;
}): Promise<Metadata> {
  const { category } = await params;
  const p = await getPortfolio(category);
  if (!p) return {};
  // With nothing on it, the page asks search engines to skip it until it has
  // something, and the sitemap leaves it out by the same list. What the page
  // finds to draw can't say so: the code's own galleries are empty too, and
  // stand in when Studio can't be read.
  const skipped = (await getPagesWithoutPhotos()).some(({ slug }) => slug === p.slug);
  return pageMetadata({
    path: `/portfolio/${p.slug}`,
    title: p.title,
    description: p.description,
    image: p.coverPhoto,
    // Only when it's skipped: any other value here, undefined too, would take
    // the place of the layout's own.
    ...(skipped && { robots: { index: false, follow: true } }),
  });
}

// How many photos keep their blur. It's written into the page twice, so a long
// gallery's would weigh more than all the rest of it, and the photos further
// down stand on a plain ground until they come.
const BLURRED = 6;

export default async function PortfolioCategoryPage({
  params,
}: {
  params: Promise<{ category: string }>;
}) {
  const { category } = await params;
  const p = await getPortfolio(category);
  if (!p) notFound();

  // The kind of session it's a gallery of, which shares its slug unless
  // `serviceSlug` says otherwise. `service` is undefined when that one is hidden
  // from the site, and then nothing here links to it.
  const linkedServiceSlug = p.serviceSlug ?? (p.slug as string);
  const [service, groups, settings] = await Promise.all([
    getService(linkedServiceSlug),
    getPortfoliosByUmbrella(),
    getSiteSettings(),
  ]);
  const next = nextGallery(groups.flatMap((group) => group.items), p.slug);

  // What the page has to show, the photos over the films when it has both. A
  // description approved in the hub wins over the one its photo came with, and
  // they're read only for a page with photos.
  const descriptions: Record<string, string> = p.images.length > 0 ? await getPortfolioAltOverrides() : {};
  const images = p.images.map((img) => ({ ...img, alt: descriptions[img.src] ?? img.alt }));
  const films = shownFilms(p.videos);
  const empty = images.length === 0 && films.length === 0;

  return (
    <section className={pageBox}>
      <PageHeader
        title={p.title}
        line={p.description}
        crumbs={[{ label: "Portfolio", href: "/portfolio" }, { label: p.title }]}
        aside={
          service && (
            <Link href={`/services/${service.slug}`} className={goldLink}>
              Packages and pricing <span aria-hidden>→</span>
            </Link>
          )
        }
      />

      {images.length > 0 && (
        <div className={showGap}>
          <JsonLd data={imageGallery({ ...p, images }, searchedName({ slug: linkedServiceSlug, title: p.title }))} />
          <PortfolioGallery
            // What the browser needs of each, and no more.
            images={images.map(({ src, alt, width, height, blurDataURL }, i) => ({
              src,
              alt,
              width,
              height,
              blurDataURL: i < BLURRED ? blurDataURL : "",
            }))}
            layout={photoLayout(images)}
            title={p.title}
          />
        </div>
      )}

      {/* Where "Skip the photos" (PortfolioGallery) leads, clear of the menu. */}
      <div id="after-photos" tabIndex={-1} className="scroll-mt-24 outline-none">
        {films.length > 0 && (
          <div className={images.length > 0 ? "mt-12" : showGap}>
            <VideoGallery
              films={films}
              opens={images.length === 0}
              title={p.title}
              prices={service && { href: `/services/${service.slug}`, words: pricesWords(service.slug) }}
            />
          </div>
        )}
        {empty && (
          <p className={`${showGap} text-lg`}>
            {linkedServiceSlug === FILM_SERVICE
              ? "Ask and I’ll send you films from a wedding like yours."
              : "Ask and I’ll send you photos from a session like yours."}
          </p>
        )}
        <div className={empty ? firstGroupGap : sectionGap}>
          <ClosingBlock
            call={settings.calls.discoveryCall.url}
            inquireHref={service && `/inquire?service=${service.slug}`}
            places={galleryPlaces(service, next)}
          />
        </div>
      </div>
    </section>
  );
}
