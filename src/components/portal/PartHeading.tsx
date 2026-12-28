import type { ReactNode } from "react";

// Where a part of a project is drawn (Placement): `scope` ends every id it
// draws, empty on a project's own page and the session's id on a booking's;
// `level` is its heading's, 2 on a project's page and 3 inside a booking's
// session; and `name` is that session's name, which screen readers hear after
// the heading's own words ("Files for Engagement on 5/2/2027"), so no two of a
// page's regions share a name.
export type Placement = { scope?: string; level?: 2 | 3; name?: string };

export const scoped = (id: string, scope?: string) => (scope ? `${id}-${scope}` : id);

// The words only a screen reader hears after a part's own.
export const ofSession = (name?: string) => (name ? ` for ${name}` : "");

// The title of one part of a page of the portal: 25px, and 23 on a phone.
export const partTitle = "font-serif text-[23px] leading-[1.3] text-balance wrap-break-word sm:text-[25px]";

export default function PartHeading({
  level = 2,
  id,
  name,
  children,
}: {
  level?: 2 | 3;
  id: string;
  name?: string;
  children: ReactNode;
}) {
  const Tag = level === 3 ? "h3" : "h2";
  return (
    <Tag id={id} className={`min-w-0 ${partTitle}`}>
      {children}
      {name && <span className="sr-only">{ofSession(name)}</span>}
    </Tag>
  );
}
