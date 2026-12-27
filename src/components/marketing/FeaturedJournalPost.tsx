// The journal post marked as featured in Studio, on Home: its cover beside its
// words, all of it one link. The page leaves it out when none is marked.

import Link from "next/link";
import { formatHumanDate as formatDate, STUDIO_TIME_ZONE } from "@/lib/field-format";
import Badge from "@/components/ui/Badge";
import Label from "@/components/ui/Label";
import SafeImage from "@/components/ui/SafeImage";
import SectionHeading from "@/components/ui/SectionHeading";
import { photoGrow } from "@/components/ui/photo-look";
import { goldLink } from "@/components/ui/tab-look";
import { urlFor } from "@/sanity/image";
import type { JournalPostCard } from "@/sanity/types";

export default function FeaturedJournalPost({
  post,
  className,
}: {
  post: JournalPostCard;
  className?: string;
}) {
  const cover = post.coverImage;
  const dims = cover.asset?.metadata?.dimensions;
  const lqip = cover.asset?.metadata?.lqip;
  // 4:5 portrait crop to match the /journal index cards — visually ties
  // this section to the full journal page so clicking through feels
  // continuous, not like landing on a different-feeling site.
  const coverUrl = cover.asset?.url
    ? urlFor(cover).width(1200).height(1500).fit("crop").auto("format").url()
    : undefined;
  return (
    <section className={className}>
      <SectionHeading
        title="Latest story"
        aside={
          <Link href="/journal" className={goldLink}>
            Read more stories <span aria-hidden>→</span>
          </Link>
        }
      />

      <Link
        href={`/journal/${post.slug}`}
        className="group grid gap-8 lg:grid-cols-2 lg:gap-12 items-center"
      >
        <div className="aspect-[4/5] overflow-hidden rounded-lg border border-border group-hover:border-foreground transition bg-border/40">
          {coverUrl && (
            <SafeImage
              src={coverUrl}
              alt={cover.alt ?? post.title}
              width={dims?.width ?? 1200}
              height={dims?.height ?? 1500}
              // Home page lays this out at ~50vw on desktop, full-width
              // on mobile. Matching the actual layout lets Next serve
              // the right srcset variant.
              sizes="(min-width: 1024px) 50vw, 100vw"
              placeholder={lqip ? "blur" : "empty"}
              blurDataURL={lqip}
              className={`w-full h-full object-cover ${photoGrow}`}
              // Far down the page, so it waits until it's near.
              loading="lazy"
            />
          )}
        </div>
        <div>
          <Label tone="gold">
            {formatDate(post.publishedAt, { timeZone: STUDIO_TIME_ZONE })}
          </Label>
          <h3 className="mt-3 font-serif text-3xl lg:text-4xl leading-tight group-hover:text-accent transition">
            {post.title}
          </h3>
          <p className="mt-4 text-muted text-lg leading-relaxed line-clamp-4">
            {post.excerpt}
          </p>
          {post.tags && post.tags.length > 0 && (
            <div className="mt-5 flex flex-wrap gap-2">
              {post.tags.slice(0, 3).map((tag) => (
                <Badge key={tag} tone="muted">
                  {tag}
                </Badge>
              ))}
            </div>
          )}
          <div className="mt-8 text-sm text-accent-text group-hover:text-foreground">
            Read the story &rarr;
          </div>
        </div>
      </Link>
    </section>
  );
}
