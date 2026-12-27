import Image from "next/image";
import SubNav, { type SubNavItem } from "@/components/ui/SubNav";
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
import PackageCard, { PackageGrid } from "@/components/marketing/PackageCard";
import FeaturedReel from "@/components/marketing/FeaturedReel";
import { featuredFilm } from "@/lib/film-view";
import { renderInline } from "@/lib/inline";
import { pageMetadata } from "@/lib/page-metadata";
import { getQuestionnaire } from "@/lib/questionnaires";
import { pricesWords, searchedName } from "@/lib/services-data";
import { SITE_URL } from "@/lib/site-settings-data";

import Button from "@/components/ui/Button";
import GroupDivider, { groupTitle } from "@/components/ui/GroupDivider";
import Label from "@/components/ui/Label";
import PageHeader from "@/components/ui/PageHeader";
import { groupGap, pageBox } from "@/components/ui/page-spacing";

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

// The one amount a price names ("Starting at $2,500"), as search engines take
// it. A price that names none ("Custom quote") or a range has no single one.
function soleAmount(price: string): string | undefined {
  const amounts = price.match(/\d[\d,]*(?:\.\d+)?/g) ?? [];
  return amounts.length === 1 ? amounts[0].replace(/,/g, "") : undefined;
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
  const questionnaire = getQuestionnaire(s.slug);
  const [portfolio, settings, { offered }] = await Promise.all([
    getPortfolio(s.slug),
    getSiteSettings(),
    getBundles(),
  ]);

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
        price: soleAmount(p.price),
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

  // Slug-scoped facet tabs: this category's pricing + (when a portfolio exists)
  // its gallery, with a way back up to the full index. Replaces the former
  // top-right portfolio cross-link.
  const facetTabs: SubNavItem[] = [];
  if (portfolio) {
    facetTabs.push({
      label: `${s.title} portfolio`,
      href: `/portfolio/${s.slug}`,
    });
  }
  facetTabs.push({ label: `${s.title} pricing`, href: `/services/${s.slug}` });

  return (
    <section className={pageBox}>
      <JsonLd data={serviceJsonLd} />
      {faqJsonLd && <JsonLd data={faqJsonLd} />}
      <SubNav
        items={facetTabs}
        back={{ label: "All services", href: "/services" }}
      />
      {/* The description is a paragraph of its own: a tagline typed without a
          full stop would run into it. */}
      <PageHeader title={s.title} line={s.tagline}>
        <p className="mt-2 max-w-[36em] text-lg text-muted">{s.description}</p>
      </PageHeader>

      {s.heroPhoto && (
        <div className="relative mt-8 aspect-[21/9] overflow-hidden rounded-lg border border-border">
          <Image
            src={s.heroPhoto.src}
            alt={s.heroPhoto.alt}
            fill
            priority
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
        // Layout rules:
        //   - Reel + intro present  → two-column grid on md+ (intro 3/5,
        //     reel 2/5). Stacked on mobile with the intro first so the
        //     copy reads before the player.
        //   - Intro only            → single column at the existing
        //     prose width.
        //   - Reel only             → reel renders alone at full
        //     content width (rare; only if a service has zero intro
        //     paragraphs).
        const featured = featuredFilm(portfolio?.videos);
        const hasIntro = s.intro && s.intro.length > 0;
        if (!featured && !hasIntro) return null;

        const introBlock = hasIntro ? (
          <div className="space-y-5 text-lg leading-relaxed text-foreground/90">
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
              <div className="md:col-span-3 max-w-3xl">{introBlock}</div>
              <div className="md:col-span-2">{reelBlock}</div>
            </div>
          );
        }
        if (introBlock) {
          return <div className="mt-12 max-w-3xl">{introBlock}</div>;
        }
        return <div className="mt-12">{reelBlock}</div>;
      })()}

      {s.comboNote && (
        <div className="mt-10 max-w-3xl p-5 border-l-2 border-accent bg-white rounded-r text-foreground/90 italic">
          {renderInline(s.comboNote)}
        </div>
      )}

      {groups.map((name, i) => (
        <div
          key={name}
          // Where an open film's prices link (FeaturedReel) leads, clear of the menu.
          {...(i === 0 && { id: "packages", tabIndex: -1 })}
          className={`${groupGap} scroll-mt-24 outline-none`}
        >
          <GroupDivider label={s.title} title={name} />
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

      {s.addOns && s.addOns.length > 0 && (
        <div className={`${groupGap} max-w-3xl`}>
          <h2 className={groupTitle}>Add-ons</h2>
          <ul className="mt-6 border-t border-border">
            {s.addOns.map((a) => (
              <li
                key={a.name}
                className="flex justify-between items-baseline py-4 border-b border-border gap-6"
              >
                <div className="min-w-0 wrap-break-word">
                  <div className="font-medium">{a.name}</div>
                  {a.description && (
                    <div className="text-sm text-muted mt-1">
                      {a.description}
                    </div>
                  )}
                </div>
                <div className="max-w-[55%] shrink-0 text-right font-serif text-xl">
                  {a.price}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {s.pricingNote && (
        <p className="mt-10 text-sm text-muted italic max-w-2xl">
          {renderInline(s.pricingNote)}
        </p>
      )}

      {/* Visible FAQ block. The same FAQ array also feeds the FAQPage
          JSON-LD above for Google rich results — Google's guidelines
          require the structured-data content to be visible to users on
          the page, so this section is the visible counterpart. Native
          <details>/<summary> for keyboard + screen-reader accessibility
          without a JS dependency. */}
      {s.faqs && s.faqs.length > 0 && (
        <div className={`${groupGap} max-w-3xl`}>
          <h2 className={groupTitle}>Frequently asked</h2>
          <div className="mt-6 border-y border-border divide-y divide-border">
            {s.faqs.map((faq) => (
              <details key={faq.question} className="group py-5">
                <summary className="flex justify-between items-baseline gap-6 cursor-pointer list-none font-medium text-base md:text-lg [&::-webkit-details-marker]:hidden">
                  <span>{faq.question}</span>
                  <span
                    aria-hidden
                    className="text-accent text-2xl leading-none transition-transform duration-200 group-open:rotate-45 shrink-0"
                  >
                    +
                  </span>
                </summary>
                <div className="mt-3 text-muted leading-relaxed whitespace-pre-line">
                  {faq.answer}
                </div>
              </details>
            ))}
          </div>
        </div>
      )}

      <div className={`${groupGap} max-w-3xl p-8 border border-accent rounded-lg bg-white`}>
        {questionnaire ? (
          <>
            <Label tone="gold">Booked or seriously considering?</Label>
            <h2 className="mt-2 font-serif text-2xl">{questionnaire.title}</h2>
            <p className="mt-2 text-sm text-muted">
              ~{questionnaire.estimatedMinutes} min · autosaves in your browser
            </p>
            <Button href={`/questionnaire/${s.slug}`} variant="second" className="mt-2">
              Start the questionnaire →
            </Button>
            <div className="mt-8 pt-8 border-t border-border">
              <Label>Or explore another way</Label>
            </div>
          </>
        ) : (
          <Label>Next steps</Label>
        )}
        <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2">
          <Button href={`/inquire?service=${s.slug}`} variant="main">
            Inquire
          </Button>
          {portfolio && (
            <Button href={`/portfolio/${s.slug}`} variant="second">
              View portfolio
            </Button>
          )}
          <Button href={settings.calls.discoveryCall.url} external variant="second">
            Schedule a discovery call
          </Button>
        </div>
      </div>
    </section>
  );
}
