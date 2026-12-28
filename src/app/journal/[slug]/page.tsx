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
// A shared link shows the post's cover, cut to size by `toSiteImage`. A post with
// no cover, and one with no others to show after it, are whole without them.

import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import JsonLd from "@/components/JsonLd";
import ClosingBlock from "@/components/marketing/ClosingBlock";
import { PortableText } from "@/components/marketing/PortableText";
import { PostCover, PostDate, PostTile } from "@/components/marketing/PostCards";
import Breadcrumb from "@/components/ui/Breadcrumb";
import { pageTitle } from "@/components/ui/PageHeader";
import SectionHeading from "@/components/ui/SectionHeading";
import { isSanityConfigured } from "@/sanity/client";
import { urlFor } from "@/sanity/image";
import {
  getPostBySlug,
  getPostSlugs,
  getRelatedPosts,
} from "@/sanity/queries";
import { pageBox, sectionGap, showGap } from "@/components/ui/page-spacing";
import { goldLink } from "@/components/ui/tab-look";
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
  const photo = toSiteImage(cover, post.title);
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
    image: cover?.asset?.url ? [urlFor(cover).width(1600).fit("max").url()] : undefined,
    url,
    mainEntityOfPage: { "@type": "WebPage", "@id": url },
    keywords: post.tags?.join(", "),
  };

  return (
    <div className={pageBox}>
      <article className="wrap-break-word">
        <JsonLd data={jsonLd} />

        <header className="max-w-215">
          <Breadcrumb crumbs={[{ label: "Journal", href: "/journal" }, { label: post.title }]} />
          <PostDate post={post} />
          <h1 className={`mt-2 ${pageTitle}`}>{post.title}</h1>
          <p className="mt-3.5 text-lg text-foreground/80 sm:text-xl">{post.excerpt}</p>
        </header>

        {photo && (
          <div className={showGap}>
            <PostCover
              photo={photo}
              shape="aspect-3/2 sm:aspect-video"
              sizes="(min-width: 1280px) 1200px, 100vw"
              preload
            />
          </div>
        )}

        {/* One column of a width that reads well, in the middle on a wide screen
            and in line with the title on a tablet. */}
        <div className="prose-journal mt-8 max-w-170 text-lg leading-[1.75] sm:mt-14 sm:text-[1.1875rem] lg:mx-auto">
          <PortableText value={post.body} />
        </div>
      </article>

      {related.length > 0 && (
        <section className={sectionGap}>
          <SectionHeading
            title="More stories"
            aside={
              <Link href="/journal" className={goldLink}>
                All posts <span aria-hidden>→</span>
              </Link>
            }
          />
          {/* Two on a tablet, so no third stands alone, and one on a phone. */}
          <div className="grid gap-x-7 gap-y-9 sm:grid-cols-2 lg:grid-cols-3">
            {related.map((other) => (
              <PostTile
                key={other._id}
                post={other}
                level="h3"
                className="max-sm:not-first:hidden max-lg:nth-3:hidden"
              />
            ))}
          </div>
        </section>
      )}

      <div className={sectionGap}>
        <ClosingBlock call={settings.calls.discoveryCall.url} places={POST_PLACES} />
      </div>
    </div>
  );
}
