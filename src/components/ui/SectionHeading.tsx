import type { ReactNode } from "react";

// The title of one part of a page ("Recent work"). `aside` is what stands
// across from it, or under it where there's no room: a `goldLink` on to the
// rest, or a short line. A part that's one of several groups has a GroupDivider
// instead. Server-safe.

// The title's look alone, for a part that lays its top out another way
// (ClosingBlock). 42px, and 32 on a phone.
export const sectionTitle = "font-serif text-[32px] leading-[1.18] text-balance wrap-break-word sm:text-[42px]";

export default function SectionHeading({ title, aside }: { title: string; aside?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 sm:mb-9">
      <h2 className={`min-w-0 ${sectionTitle}`}>{title}</h2>
      {aside}
    </div>
  );
}
