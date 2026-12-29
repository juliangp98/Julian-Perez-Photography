import Link from "next/link";
import JsonLd from "@/components/JsonLd";
import { breadcrumbList } from "@/lib/structured-data";
import { quietLink } from "./tab-look";

// A page on the way to this one, or this one itself, which comes last and has
// no address.
export type Crumb = { label: string; href?: string };

// The way to a page ("Portfolio / Weddings"), over its title. PageHeader draws
// it, and so does a journal post. Search engines are told the same way from the
// same list. It stands closer to the menu than a title does, so it takes back
// some of the space above a page's first line (pageEnds in page-spacing.ts).
// Server-safe.
export default function Breadcrumb({ crumbs }: { crumbs: Crumb[] }) {
  return (
    <nav aria-label="Breadcrumb" className="-mt-5 mb-1 sm:-mt-7 sm:mb-3">
      <ol className="flex flex-wrap items-baseline gap-x-2.5 text-[0.9375rem] text-muted">
        {crumbs.map(({ label, href }, i) => (
          <li key={i} className="flex min-w-0 items-baseline gap-x-2.5">
            {i > 0 && <span aria-hidden>/</span>}
            {href ? (
              <Link href={href} className={quietLink}>
                {label}
              </Link>
            ) : (
              <span aria-current="page">{label}</span>
            )}
          </li>
        ))}
      </ol>
      <JsonLd data={breadcrumbList(crumbs)} />
    </nav>
  );
}
