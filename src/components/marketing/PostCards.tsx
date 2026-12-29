// A journal post as one link: large, its cover beside its words, for the newest
// on the journal and the featured one on Home (LeadPost), and as a tile for the
// rest and for a post's "More stories" (PostTile). A post with no cover is its
// words alone. Its tags are for Studio and search engines, and show nowhere.
// `level` keeps the headings in order: h2 under a page's title, h3 under a
// section's.

import Link from "next/link";
import SafeImage from "@/components/ui/SafeImage";
import { photoGrow } from "@/components/ui/photo-look";
import { toSiteImage } from "@/lib/content";
import { formatHumanDate, STUDIO_TIME_ZONE } from "@/lib/field-format";
import type { SiteImage } from "@/lib/types";
import type { JournalPostCard } from "@/sanity/types";

type Card = { post: JournalPostCard; level?: "h2" | "h3" };

const NAME = "font-serif text-balance wrap-break-word transition group-hover:text-accent-text";

export function PostDate({ post }: Pick<Card, "post">) {
  return (
    <time dateTime={post.publishedAt} className="block text-[0.9375rem] text-muted">
      {formatHumanDate(post.publishedAt, { timeZone: STUDIO_TIME_ZONE })}
    </time>
  );
}

// A cover cut to the shape its place gives it, around Studio's focus circle.
export function PostCover({
  photo,
  shape,
  sizes,
  preload,
  grows,
}: {
  photo: SiteImage;
  shape: string;
  sizes: string;
  // For a cover that's on the first screen.
  preload?: boolean;
  // For one that's part of a link.
  grows?: boolean;
}) {
  return (
    <div className={`relative overflow-hidden rounded-md bg-border/40 ${shape}`}>
      <SafeImage
        src={photo.src}
        alt={photo.alt}
        fill
        sizes={sizes}
        preload={preload}
        placeholder={photo.blurDataURL ? "blur" : "empty"}
        blurDataURL={photo.blurDataURL || undefined}
        className={`size-full object-cover ${grows ? photoGrow : ""}`}
        style={{ objectPosition: photo.focus }}
      />
    </div>
  );
}

export function LeadPost({ post, level: Name = "h2", preload }: Card & { preload?: boolean }) {
  const photo = toSiteImage(post.coverImage, post.title);
  return (
    <Link
      href={`/journal/${post.slug}`}
      className={`group grid items-center gap-x-16 gap-y-4.5 ${photo ? "lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]" : ""}`}
    >
      {photo && (
        <PostCover photo={photo} shape="aspect-3/2" sizes="(min-width: 1280px) 700px, (min-width: 1024px) 57vw, 100vw" preload={preload} grows />
      )}
      <div className={photo ? "min-w-0" : "min-w-0 max-w-170"}>
        <PostDate post={post} />
        <Name className={`mt-1.5 title-30 leading-tight sm:title-40 ${NAME}`}>{post.title}</Name>
        <p className="mt-3 line-clamp-4 enlarged:line-clamp-none text-[1.0625rem] text-foreground/80">{post.excerpt}</p>
      </div>
    </Link>
  );
}

export function PostTile({ post, level: Name = "h2", className = "" }: Card & { className?: string }) {
  const photo = toSiteImage(post.coverImage, post.title);
  return (
    <Link href={`/journal/${post.slug}`} className={`group flex min-w-0 flex-col gap-3.5 ${className}`}>
      {photo && (
        <PostCover
          photo={photo}
          shape="aspect-4/3"
          sizes="(min-width: 1280px) 382px, (min-width: 1024px) 31vw, (min-width: 640px) 47vw, 100vw"
          grows
        />
      )}
      {/* With no cover, a line over the words sets it apart from the tiles beside it. */}
      <div className={photo ? "" : "border-t border-border pt-5"}>
        <PostDate post={post} />
        <Name className={`mt-1 title-24 leading-[1.3] ${NAME}`}>{post.title}</Name>
      </div>
    </Link>
  );
}
