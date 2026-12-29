import type { ReactNode } from "react";
import Breadcrumb, { type Crumb } from "./Breadcrumb";

// A public page's title and the line under it, with anything else that belongs
// to them as `children` (a second line). `line` is words and links only, since
// it's drawn as one paragraph. `crumbs` is the way to the page, over the title,
// and `aside` a link that stands across from them, or under them where there's
// no room. Server-safe.

// The title's look alone, for a page that lays its top out another way (a
// journal post). 56px, and 42 on a phone. A screen under 375px
// wide gets a little less, so "questionnaires" fits on one, and so does a phone
// with larger text, which it grows with only as far as that word allows.
export const pageTitle =
  "font-serif text-[clamp(36px,11.2vw,2.625rem)] leading-[1.1] text-balance wrap-break-word sm:title-56";

export default function PageHeader({
  title,
  line,
  crumbs,
  aside,
  children,
}: {
  title: ReactNode;
  line?: ReactNode;
  crumbs?: Crumb[];
  aside?: ReactNode;
  children?: ReactNode;
}) {
  return (
    // The space above is for the tabs over it. With none, the page's own does.
    <header className="not-first:mt-8">
      {crumbs && <Breadcrumb crumbs={crumbs} />}
      <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-3">
        <div className="min-w-0">
          <h1 className={pageTitle}>{title}</h1>
          {line && <p className="mt-3 max-w-[36em] text-lg text-foreground/80 sm:mt-4">{line}</p>}
          {children}
        </div>
        {aside}
      </div>
    </header>
  );
}
