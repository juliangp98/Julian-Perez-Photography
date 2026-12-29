// Journal index: the published posts, the newest one large and the rest as tiles,
// newest first.
//
// Server component: `getAllPosts()` reads Studio, and the answer is kept for an
// hour, until a publish, or until a post dated ahead is out. No client-side state is needed. With no post that's
// out (or no Studio set up) it's a line of words, nothing links here, and search
// engines are asked to skip it. A read that fails is never taken for that: it
// throws, and the page stays as it was.
//
// A shared link shows the latest post's cover, once there is one.

import type { ReactNode } from "react";
import type { Metadata } from "next";
import ClosingBlock from "@/components/marketing/ClosingBlock";
import { LeadPost, PostTile } from "@/components/marketing/PostCards";
import PageHeader from "@/components/ui/PageHeader";
import { pageBox, sectionGap, showGap } from "@/components/ui/page-spacing";
import { GENERAL_PLACES } from "@/lib/closing-places";
import { getSiteSettings, toSiteImage } from "@/lib/content";
import { pageMetadata } from "@/lib/page-metadata";
import { getAllPosts } from "@/sanity/queries";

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

async function JournalShell({ title, line, children }: { title: string; line: string; children?: ReactNode }) {
  const settings = await getSiteSettings();
  return (
    <section className={pageBox}>
      <PageHeader title={title} line={line} />
      {children}
      <div className={sectionGap}>
        <ClosingBlock call={settings.calls.discoveryCall.url} places={GENERAL_PLACES} />
      </div>
    </section>
  );
}

export default async function JournalIndex() {
  const [newest, ...rest] = await getAllPosts();
  if (!newest) {
    return (
      <JournalShell
        title="First story is in the works"
        line="Check back soon for notes from weddings and portrait sessions across the DMV."
      />
    );
  }

  return (
    <JournalShell title="Journal" line="Notes and stories from weddings, portraits and events across the DMV.">
      <div className={showGap}>
        <LeadPost post={newest} preload />
      </div>
      {rest.length > 0 && (
        <div className="mt-12 grid gap-x-7 gap-y-9 sm:mt-20 sm:grid-cols-2 sm:gap-y-12 lg:grid-cols-3">
          {rest.map((post) => (
            <PostTile key={post._id} post={post} />
          ))}
        </div>
      )}
    </JournalShell>
  );
}
