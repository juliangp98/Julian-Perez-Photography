// Journal post detail.
//
// Server component with `generateStaticParams` so published posts prerender
// at build time. `dynamicParams: true` lets new posts render on demand
// between deploys, and one dated ahead once its time comes (getPostBySlug).
//
// JSON-LD `BlogPosting` is emitted inline so search engines can index the
// article metadata (author, published date, cover image). This complements
// the LocalBusiness JSON-LD in the root layout — the two don't conflict.
//
// A shared link shows the post's cover, cut to size by `toSiteImage`.

import Link from "next/link";
import { formatHumanDate as formatDate, STUDIO_TIME_ZONE } from "@/lib/field-format";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import JsonLd from "@/components/JsonLd";
import ClosingBlock from "@/components/marketing/ClosingBlock";
import { PortableText } from "@/components/marketing/PortableText";
import Badge from "@/components/ui/Badge";
import Breadcrumb from "@/components/ui/Breadcrumb";
import Label from "@/components/ui/Label";
import { pageTitle } from "@/components/ui/PageHeader";
import SafeImage from "@/components/ui/SafeImage";
import { isSanityConfigured } from "@/sanity/client";
import { urlFor } from "@/sanity/image";
import {
  getPostBySlug,
  getPostSlugs,
  getRelatedPosts,
} from "@/sanity/queries";
import { pageBox, sectionGap } from "@/components/ui/page-spacing";
import { photoGrow } from "@/components/ui/photo-look";
import { quietLink } from "@/components/ui/tab-look";
import { POST_PLACES } from "@/lib/closing-places";
import { getSiteSettings, toSiteImage } from "@/lib/content";
import { getSharePicture, pageMetadata } from "@/lib/page-metadata";
import { SITE_URL } from "@/lib/site-settings-data";

type Params = { slug: string };

export async function generateStaticParams(): Promise<Params[]> {
  try {
    const posts = await getPostSlugs();
    return posts.map(({ slug }) => ({ slug }));
  } catch {
    // A failed read gives no list here, and each post's page is made when it's
    // first opened. With Studio still down, the build stops at the journal
    // index (src/lib/studio-read.ts).
    return [];
  }
}

// Let Next render un-prerendered slugs on-demand, matching how the CMS
// works (Julian publishes a new post → it appears without a redeploy).
export const dynamicParams = true;

export async function generateMetadata({
  params,
}: {
  params: Promise<Params>;
}): Promise<Metadata> {
  const { slug } = await params;
  if (!isSanityConfigured()) return { title: "Journal" };
  const post = await getPostBySlug(slug);
  if (!post) return { title: "Journal" };
  return pageMetadata({
    path: `/journal/${post.slug}`,
    title: post.title,
    description: post.excerpt,
    image: toSiteImage(post.coverImage, post.title),
    article: { publishedTime: post.publishedAt },
  });
}

export default async function JournalPostPage({
  params,
}: {
  params: Promise<Params>;
}) {
  const { slug } = await params;
  // With no Studio set up there are no posts, so this is a missing page.
  if (!isSanityConfigured()) notFound();

  const post = await getPostBySlug(slug);
  if (!post) notFound();

  const cover = post.coverImage;
  const coverDims = cover.asset?.metadata?.dimensions;
  const coverLqip = cover.asset?.metadata?.lqip;
  const url = `${SITE_URL}/journal/${post.slug}`;
  const [related, logo, settings] = await Promise.all([
    getRelatedPosts(post.slug),
    getSharePicture(),
    getSiteSettings(),
  ]);

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: post.title,
    description: post.excerpt,
    datePublished: post.publishedAt,
    dateModified: post.publishedAt,
    author: { "@type": "Person", name: "Julian Perez" },
    publisher: {
      "@type": "Organization",
      name: "Julian Perez Photography",
      logo: logo && { "@type": "ImageObject", url: logo.url },
    },
    image: cover.asset?.url
      ? [urlFor(cover).width(1600).fit("max").url()]
      : undefined,
    url,
    mainEntityOfPage: { "@type": "WebPage", "@id": url },
    keywords: post.tags?.join(", "),
  };

  return (
    <div className={pageBox}>
      <article className="max-w-3xl mx-auto lg:px-10">
        <JsonLd data={jsonLd} />

        <header>
          <Breadcrumb crumbs={[{ label: "Journal", href: "/journal" }, { label: post.title }]} />
          <Label tone="gold">
            {formatDate(post.publishedAt, { timeZone: STUDIO_TIME_ZONE })}
          </Label>
          <h1 className={`mt-3 ${pageTitle}`}>{post.title}</h1>
          <p className="mt-4 text-lg text-muted leading-relaxed">
            {post.excerpt}
          </p>
        </header>

        {cover.asset?.url && (
          <figure className="mt-10 -mx-6 lg:mx-0">
            <SafeImage
              src={urlFor(cover).width(1600).fit("max").auto("format").url()}
              alt={cover.alt ?? post.title}
              width={coverDims?.width ?? 1600}
              height={coverDims?.height ?? 1000}
              sizes="(min-width: 1024px) 768px, 100vw"
              priority
              placeholder={coverLqip ? "blur" : "empty"}
              blurDataURL={coverLqip}
              className="w-full h-auto lg:rounded-lg"
            />
            {cover.alt && (
              <figcaption className="mt-3 text-sm text-muted text-center px-6">
                {cover.alt}
              </figcaption>
            )}
          </figure>
        )}

        <div className="mt-10 prose-journal">
          <PortableText value={post.body} />
        </div>

        {post.tags && post.tags.length > 0 && (
          <div className="mt-12 pt-6 border-t border-border">
            <Label className="mb-3">Tagged</Label>
            <div className="flex flex-wrap gap-2">
              {post.tags.map((tag) => (
                <Badge key={tag} tone="muted">
                  {tag}
                </Badge>
              ))}
            </div>
          </div>
        )}

        {related.length > 0 && (
          <section className="mt-16 pt-10 border-t border-border">
            <div className="flex items-baseline justify-between gap-x-4 flex-wrap mb-4">
              <h2 className="font-serif text-2xl">More stories</h2>
              <Link href="/journal" className={quietLink}>
                All posts →
              </Link>
            </div>
            <div className="grid gap-6 sm:grid-cols-3">
              {related.map((r) => {
                const rCover = r.coverImage;
                const rLqip = rCover.asset?.metadata?.lqip;
                const rDims = rCover.asset?.metadata?.dimensions;
                return (
                  <Link
                    key={r._id}
                    href={`/journal/${r.slug}`}
                    className="group block"
                  >
                    <div className="aspect-[4/5] overflow-hidden rounded-lg border border-border group-hover:border-foreground transition bg-border/40">
                      {rCover.asset?.url && (
                        <SafeImage
                          src={urlFor(rCover)
                            .width(600)
                            .height(750)
                            .fit("crop")
                            .auto("format")
                            .url()}
                          alt={rCover.alt ?? r.title}
                          width={rDims?.width ?? 600}
                          height={rDims?.height ?? 750}
                          sizes="(min-width: 640px) 33vw, 100vw"
                          placeholder={rLqip ? "blur" : "empty"}
                          blurDataURL={rLqip}
                          className={`w-full h-full object-cover ${photoGrow}`}
                        />
                      )}
                    </div>
                    <Label tone="gold" className="mt-3">
                      {formatDate(r.publishedAt, { timeZone: STUDIO_TIME_ZONE })}
                    </Label>
                    <h3 className="mt-1 font-serif text-lg leading-tight group-hover:text-accent transition">
                      {r.title}
                    </h3>
                  </Link>
                );
              })}
            </div>
          </section>
        )}
      </article>

      <div className={sectionGap}>
        <ClosingBlock call={settings.calls.discoveryCall.url} places={POST_PLACES} />
      </div>
    </div>
  );
}
