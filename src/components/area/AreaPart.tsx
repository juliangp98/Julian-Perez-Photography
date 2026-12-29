import type { ReactNode } from "react";
import { partTitle } from "@/components/area/AreaPage";

// One part of a page in the hub: its title, with an action or a way on across
// from it (`aside`), a quiet line under it (`note`), and what's in it, which is
// usually a Panel or a list between thin lines. `id` is the title's, for a part
// that's a region of its own, named by it. A part of a portal page has a
// PartHeading. Server and client safe.
export default function AreaPart({
  title,
  id,
  note,
  aside,
  children,
}: {
  title: ReactNode;
  id?: string;
  note?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id}>
      <div className={`flex flex-wrap items-center justify-between gap-x-6 ${note ? "mb-1" : "mb-2"}`}>
        <h2 id={id} className={`min-w-0 ${partTitle}`}>
          {title}
        </h2>
        {aside}
      </div>
      {note && <p className="mb-3.5 text-[0.9375rem] text-muted">{note}</p>}
      {children}
    </section>
  );
}
