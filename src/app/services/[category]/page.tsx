import Image from "next/image";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getBundles } from "@/lib/bundle-catalog";
import {
  getPortfolio,
  getService,
  getSiteSettings,
  getVisibleServices,
} from "@/lib/content";
import {
  BUNDLE_RETAINER_LINE,
  bundleCard,
  bundleInquiryHref,
  bundlePriceLine,
  bundlesBeside,
  isOwnPackage,
  type Bundle,
} from "@/lib/bundles";
import type { Package } from "@/lib/types";
import JsonLd from "@/components/JsonLd";
import ClosingBlock from "@/components/marketing/ClosingBlock";
import FeaturedReel from "@/components/marketing/FeaturedReel";
import PackageCard, { PackageGrid } from "@/components/marketing/PackageCard";
import PlanningMore from "@/components/marketing/PlanningMore";
import { servicePlaces } from "@/lib/closing-places";
import { featuredFilm } from "@/lib/film-view";
import { renderInline } from "@/lib/inline";
import { pageMetadata } from "@/lib/page-metadata";
import { guideRows, olderNote, packageId } from "@/lib/service-guides";
import { galleryWords, pricesWords, searchedName, showsWork } from "@/lib/services-data";
import { plainPrice } from "@/lib/session-cards";
import { SITE_URL } from "@/lib/site-settings-data";

import Button from "@/components/ui/Button";
import GroupDivider, { groupTitle } from "@/components/ui/GroupDivider";
import PageHeader from "@/components/ui/PageHeader";
import { firstGroupGap, groupGap, pageBox, sectionGap } from "@/components/ui/page-spacing";

// Slugs come from Studio, or from the code where src/lib/content.ts gives its
// own. A deploy made while Studio can't be read stops at the pages themselves.
export async function generateStaticParams() {
  try {
    const services = await getVisibleServices();
    return services.map((s) => ({ category: s.slug }));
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
  const s = await getService(category);
  if (!s) return {};
  return pageMetadata({
    path: `/services/${s.slug}`,
    title: `${s.title} · Pricing`,
    description: s.description,
    image: s.heroPhoto,
  });
}

// A price as search engines take it: the one amount someone pays for that alone,
// by the same rule as the "from" on a card (plainPrice). A quote has none, nor
// has a price added to another package or one with a minimum order.
function toldPrice(p: Package): string | undefined {
  const cents = plainPrice(p);
  return cents === undefined ? undefined : String(cents / 100);
}

// A bundle's link to the inquiry form. Its name is read out with it, since a
// page can hold several.
function AskAboutBundle({ bundle, service }: { bundle: Bundle; service: string }) {
  return (
    <Button href={bundleInquiryHref(bundle, service)} variant="main">
      <span aria-hidden>Ask about this bundle</span>
      <span className="sr-only">{`Ask about this bundle: ${bundle.name}`}</span>
    </Button>
  );
}

export default async function ServiceCategoryPage({
  params,
}: {
  params: Promise<{ category: string }>;
}) {
  const { category } = await params;
  const s = await getService(category);
  if (!s) notFound();
  // `getPortfolio` is async — portfolios live in Sanity. Parallelized
  // with `getSiteSettings()` so the service detail render doesn't
  // serialize two independent Sanity round-trips.
  const [portfolio, settings, { offered }, services] = await Promise.all([
    getPortfolio(s.slug),
    getSiteSettings(),
    getBundles(),
    getVisibleServices(),
  ]);
  // Its gallery, once there's work in it to see.
  const gallery = portfolio && showsWork(portfolio) ? portfolio : undefined;

  // The bundles under the packages. One that is itself a package here (the
  // First Year Bundle) stays among them, with the bundle's price line and
  // link; with neither when the bundle can't be described.
  const bundles = bundlesBeside(offered, s.slug);
  const bundleCards = bundles.map(bundleCard);
  // The packages under each group's name, in the order the names first appear.
  // With no groups they stand together under "Packages", so the page's title
  // and a card's name have a heading between them. Studio gives null for a
  // service that has none.
  const packages = s.packages ?? [];
  const hasGroups = packages.some((p) => p.group);
  const groupOf = (p: Package) => p.group || (hasGroups ? "Other" : "Packages");
  const groups = [...new Set(packages.map(groupOf))];
  const packageCard = (pkg: Package) => {
    const own = offered.find((b) => b.name === pkg.name.trim() && isOwnPackage(b, s.slug));
    return (
      <PackageCard
        key={pkg.name}
        id={packageId(pkg.name)}
        pkg={own ? { ...pkg, priceNote: bundlePriceLine(own) } : pkg}
        action={own && <AskAboutBundle bundle={own} service={s.slug} />}
      />
    );
  };

  const serviceJsonLd = {
    "@context": "https://schema.org",
    "@type": "Service",
    name: searchedName(s),
    serviceType: searchedName(s),
    description: s.description,
    url: `${SITE_URL}/services/${s.slug}`,
    provider: {
      "@type": "LocalBusiness",
      "@id": `${SITE_URL}#business`,
    },
    areaServed: [
      { "@type": "AdministrativeArea", name: "Northern Virginia" },
      { "@type": "AdministrativeArea", name: "Washington, DC" },
      { "@type": "AdministrativeArea", name: "Maryland" },
    ],
    hasOfferCatalog: {
      "@type": "OfferCatalog",
      name: `${s.title} Packages`,
      itemListElement: [...packages, ...bundleCards].map((p) => ({
        "@type": "Offer",
        name: p.name,
        price: toldPrice(p),
        priceCurrency: "USD",
        description: p.tagline,
      })),
    },
  };

  const faqJsonLd =
    s.faqs && s.faqs.length > 0
      ? {
          "@context": "https://schema.org",
          "@type": "FAQPage",
          mainEntity: s.faqs.map((faq) => ({
            "@type": "Question",
            name: faq.question,
            acceptedAnswer: {
              "@type": "Answer",
              text: faq.answer,
            },
          })),
        }
      : null;

  const addOns = s.addOns ?? [];
  const faqs = s.faqs ?? [];
  // One of the two alone takes the row.
  const beside = addOns.length > 0 && faqs.length > 0;

  return (
    <section className={pageBox}>
      {/* The description is a paragraph of its own: a tagline typed without a
          full stop would run into it. */}
      <PageHeader
        title={s.title}
        line={s.tagline}
        crumbs={[{ label: "Services", href: "/services" }, { label: s.title }]}
        aside={
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            <Button href={`/inquire?service=${s.slug}`} variant="main">
              Inquire
            </Button>
            {gallery && (
              <Button href={`/portfolio/${gallery.slug}`} variant="second">
                {galleryWords(s.slug)}
              </Button>
            )}
          </div>
        }
      >
        <p className="mt-2 max-w-[36em] text-lg text-muted">{s.description}</p>
      </PageHeader>
      {/* After the header, which leaves room over itself for whatever's first. */}
      <JsonLd data={serviceJsonLd} />
      {faqJsonLd && <JsonLd data={faqJsonLd} />}

      {s.heroPhoto && (
        <div className="relative mt-8 aspect-[21/9] overflow-hidden rounded-lg border border-border">
          <Image
            src={s.heroPhoto.src}
            alt={s.heroPhoto.alt}
            fill
            preload
            sizes="(max-width: 1280px) 100vw, 1216px"
            placeholder={s.heroPhoto.blurDataURL ? "blur" : "empty"}
            blurDataURL={s.heroPhoto.blurDataURL || undefined}
            className="object-cover"
            style={{ objectPosition: s.heroPhoto.focus }}
          />
        </div>
      )}

      {(() => {
        // Featured reel + intro composition. Wedding-films populates a
        // `videos` array and one entry may be `featured: true`; photo
        // services have no `videos` so the reel is omitted, as it is when
        // no featured film can play.
        //
        // With both they stand side by side from md (the words 3/5, the film
        // 2/5), the words first on a phone. The words alone take two columns
        // from lg, read down the first and then the second, and a paragraph is
        // never split between them. The space after each is its padding, since
        // Safari carries a margin over to the top of the next column. The film
        // alone takes the page's width.
        const featured = featuredFilm(portfolio?.videos);
        const hasIntro = s.intro && s.intro.length > 0;
        if (!featured && !hasIntro) return null;

        const introBlock = hasIntro ? (
          <div className="*:break-inside-avoid *:pb-5 text-lg leading-relaxed text-foreground/90">
            {s.intro!.map((p, i) => (
              <p key={i}>{renderInline(p)}</p>
            ))}
          </div>
        ) : null;

        const reelBlock = portfolio && featured ? (
          <FeaturedReel
            video={featured}
            portfolioSlug={portfolio.slug}
            portfolioTitle={portfolio.title}
            prices={groups.length > 0 ? { href: "#packages", words: pricesWords(s.slug) } : undefined}
            // Alone it has the page's whole width.
            sizes={introBlock ? undefined : "(min-width: 1280px) 1200px, 100vw"}
          />
        ) : null;

        if (reelBlock && introBlock) {
          return (
            <div className="mt-12 grid gap-8 lg:gap-12 md:grid-cols-5 md:items-start">
              <div className="md:col-span-3 max-w-3xl -mb-5">{introBlock}</div>
              <div className="md:col-span-2">{reelBlock}</div>
            </div>
          );
        }
        if (introBlock) {
          return (
            <div className={`mt-12 -mb-5 max-w-3xl ${s.intro!.length > 1 ? "lg:max-w-none lg:*:columns-2 lg:*:gap-16" : ""}`}>
              {introBlock}
            </div>
          );
        }
        return <div className="mt-12">{reelBlock}</div>;
      })()}

      <PlanningMore rows={guideRows(s, services)} note={olderNote(s)} className={firstGroupGap} />

      {groups.map((name, i) => (
        <div
          key={name}
          // Where an open film's prices link (FeaturedReel) leads, clear of the menu.
          {...(i === 0 && { id: "packages", tabIndex: -1 })}
          className={`${groupGap} scroll-mt-24 outline-none`}
        >
          <GroupDivider label={s.title} title={name} note={i === 0 ? s.packagesNote || undefined : undefined} />
          <PackageGrid>
            {packages.filter((p) => groupOf(p) === name).map(packageCard)}
          </PackageGrid>
        </div>
      ))}

      {bundles.length > 0 && (
        <div className={groupGap}>
          <GroupDivider label={s.title} title="Bundles" note={BUNDLE_RETAINER_LINE} />
          <PackageGrid>
            {bundles.map((bundle, i) => (
              <PackageCard
                key={bundle.id}
                pkg={bundleCards[i]}
                action={<AskAboutBundle bundle={bundle} service={s.slug} />}
              />
            ))}
          </PackageGrid>
        </div>
      )}

      {/* Under the prices it's about. */}
      {s.pricingNote && (
        <p className="mt-6 max-w-[44em] text-[15px] text-muted italic">{renderInline(s.pricingNote)}</p>
      )}

      {(addOns.length > 0 || faqs.length > 0) && (
        <div className={`${groupGap} ${beside ? "grid gap-x-20 gap-y-14 lg:grid-cols-2 lg:items-start" : ""}`}>
          {addOns.length > 0 && (
            <section className="min-w-0">
              <h2 className={groupTitle}>Add-ons</h2>
              <ul role="list" className="mt-5 border-b border-border">
                {addOns.map((a) => (
                  <li key={a.name} className="flex items-baseline justify-between gap-6 border-t border-border py-4">
                    <div className="min-w-0 wrap-break-word">
                      <div className="font-medium">{a.name}</div>
                      {a.description && <div className="mt-1 text-sm text-muted">{a.description}</div>}
                    </div>
                    <div className="max-w-[55%] shrink-0 text-right font-serif text-xl">{a.price}</div>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {/* The same questions feed the FAQPage data above, which Google takes
              only for what the page shows. The browser's own <details> works by
              keyboard and with no script. */}
          {faqs.length > 0 && (
            <section className="min-w-0">
              <h2 className={groupTitle}>Common questions</h2>
              <div className="mt-5 divide-y divide-border border-y border-border">
                {faqs.map((faq) => (
                  <details key={faq.question} className="group">
                    <summary className="flex min-h-15 cursor-pointer list-none items-center justify-between gap-6 py-3 text-[17px] font-medium [&::-webkit-details-marker]:hidden">
                      <span>{faq.question}</span>
                      <span
                        aria-hidden
                        className="shrink-0 text-2xl leading-none text-accent transition-transform duration-200 group-open:rotate-45"
                      >
                        +
                      </span>
                    </summary>
                    <div className="max-w-[44em] pb-5 leading-relaxed whitespace-pre-line text-muted">{faq.answer}</div>
                  </details>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      <div className={sectionGap}>
        <ClosingBlock
          call={settings.calls.discoveryCall.url}
          inquireHref={`/inquire?service=${s.slug}`}
          places={servicePlaces(s, gallery)}
        />
      </div>
    </section>
  );
}
