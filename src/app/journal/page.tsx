// Journal index — a reverse-chronological list of published posts.
//
// Server component: `getAllPosts()` reads Studio, and the answer is kept for an
// hour or until a publish. No client-side state is needed. With no post that's
// out (or no Studio set up) it's a line of words, nothing links here, and search
// engines are asked to skip it. A read that fails is never taken for that: it
// throws, and the page stays as it was.
//
// A shared link shows the latest post's cover, once there is one.

import Link from "next/link";
import { formatHumanDate as formatDate, STUDIO_TIME_ZONE } from "@/lib/field-format";
import type { Metadata } from "next";
import ClosingBlock from "@/components/marketing/ClosingBlock";
import Badge from "@/components/ui/Badge";
import Label from "@/components/ui/Label";
import PageHeader from "@/components/ui/PageHeader";
import SafeImage from "@/components/ui/SafeImage";
import { pageBox, sectionGap } from "@/components/ui/page-spacing";
import { photoGrow } from "@/components/ui/photo-look";
import { GENERAL_PLACES } from "@/lib/closing-places";
import { getSiteSettings, toSiteImage } from "@/lib/content";
import { pageMetadata } from "@/lib/page-metadata";
import { getAllPosts } from "@/sanity/queries";
import { urlFor } from "@/sanity/image";

export async function generateMetadata(): Promise<Metadata> {
  const [latest] = await getAllPosts();
  return pageMetadata({
    path: "/journal",
    title: "Journal",
    description:
      "Notes and stories from weddings, portraits, and sessions across the DMV.",
    image: toSiteImage(latest?.coverImage, latest?.title),
    // Only when it's skipped: any other value here, undefined too, would take
    // the place of the layout's own.
    ...(latest ? {} : { robots: { index: false, follow: true } }),
  });
}

async function JournalShell({
  heading,
  line,
  children,
}: {
  heading: string;
  line: string;
  children?: React.ReactNode;
}) {
  const settings = await getSiteSettings();
  return (
    <section className={pageBox}>
      <PageHeader title={heading} line={line} />
      {children}
      <div className={sectionGap}>
        <ClosingBlock call={settings.calls.discoveryCall.url} places={GENERAL_PLACES} />
      </div>
    </section>
  );
}

export default async function JournalIndex() {
  const posts = await getAllPosts();
  if (posts.length === 0) {
    return (
      <JournalShell
        heading="First story is in the works"
        line="Check back soon for notes from weddings and portrait sessions across the DMV."
      />
    );
  }

  return (
    <JournalShell
      heading="Stories from behind the lens"
      line="Essays, client features, and notes from weddings, portraits, and events across Northern Virginia, DC, and Maryland."
    >
      <div className="mt-16 grid gap-8 sm:grid-cols-2 lg:grid-cols-3">
        {posts.map((post) => {
          const cover = post.coverImage;
          const dims = cover.asset?.metadata?.dimensions;
          const lqip = cover.asset?.metadata?.lqip;
          return (
            <Link
              key={post._id}
              href={`/journal/${post.slug}`}
              className="group block"
            >
              <div className="aspect-[4/5] overflow-hidden rounded-lg border border-border group-hover:border-foreground transition bg-border/40">
                {cover.asset?.url && (
                  <SafeImage
                    src={urlFor(cover).width(900).height(1125).fit("crop").auto("format").url()}
                    alt={cover.alt ?? post.title}
                    width={dims?.width ?? 900}
                    height={dims?.height ?? 1125}
                    sizes="(min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw"
                    placeholder={lqip ? "blur" : "empty"}
                    blurDataURL={lqip}
                    className={`w-full h-full object-cover ${photoGrow}`}
                  />
                )}
              </div>
              <div className="mt-4">
                <Label tone="gold">
                  {formatDate(post.publishedAt, { timeZone: STUDIO_TIME_ZONE })}
                </Label>
                <h2 className="mt-2 font-serif text-2xl leading-tight group-hover:text-accent transition">
                  {post.title}
                </h2>
                <p className="mt-2 text-sm text-muted line-clamp-3">
                  {post.excerpt}
                </p>
                {post.tags && post.tags.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {post.tags.slice(0, 3).map((tag) => (
                      <Badge key={tag} tone="muted">
                        {tag}
                      </Badge>
                    ))}
                  </div>
                )}
              </div>
            </Link>
          );
        })}
      </div>
    </JournalShell>
  );
}
