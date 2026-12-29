import Link from "next/link";
import { groupTitle } from "@/components/ui/GroupDivider";
import InPageLink from "@/components/ui/InPageLink";
import { goldLink } from "@/components/ui/tab-look";
import { renderInline } from "@/lib/inline";
import type { GuideRow } from "@/lib/service-guides";

// The questions over a service's packages that send a visitor to the right page,
// each with its answer and one link (src/lib/service-guides.ts). A service with
// none yet has its older note here instead. With neither, nothing. Server-safe.
export default function PlanningMore({
  rows,
  note,
  services,
  className,
}: {
  rows: GuideRow[];
  note?: string;
  // Every service on the site, for the links typed into the note.
  services: readonly { slug: string }[];
  className: string;
}) {
  if (rows.length === 0 && !note) return null;
  return (
    <section className={className}>
      <h2 className={groupTitle}>Planning something more?</h2>
      {rows.length > 0 ? (
        // As many beside each other as fit. One alone takes the row.
        <ul
          role="list"
          className="mt-5 grid grid-cols-[repeat(auto-fit,minmax(min(17.5rem,100%),1fr))] gap-x-10 gap-y-6"
        >
          {rows.map(({ question, line, label, href, here }) => (
            <li key={question} className="border-t border-border pt-4 wrap-break-word">
              <h3 className="text-[1.0625rem] font-semibold">{question}</h3>
              <p className="mt-1.5 max-w-[34em] text-foreground/80">{line}</p>
              {here ? (
                <InPageLink href={href as `#${string}`} className={goldLink}>
                  {label} <span aria-hidden>↓</span>
                </InPageLink>
              ) : (
                <Link href={href} className={goldLink}>
                  {label} <span aria-hidden>→</span>
                </Link>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-5 max-w-[44em] border-t border-border pt-4 text-foreground/80">{renderInline(note!, services)}</p>
      )}
    </section>
  );
}
