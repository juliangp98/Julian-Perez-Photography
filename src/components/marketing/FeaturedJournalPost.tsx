// The journal post marked as featured in Studio, on Home. The page leaves it
// out when none is marked.

import Link from "next/link";
import { LeadPost } from "@/components/marketing/PostCards";
import SectionHeading from "@/components/ui/SectionHeading";
import { goldLink } from "@/components/ui/tab-look";
import type { JournalPostCard } from "@/sanity/types";

export default function FeaturedJournalPost({
  post,
  className,
}: {
  post: JournalPostCard;
  className?: string;
}) {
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
      <LeadPost post={post} level="h3" />
    </section>
  );
}
