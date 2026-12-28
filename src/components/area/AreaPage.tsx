import type { ReactNode } from "react";
import BackLink from "@/components/ui/BackLink";

// A page of the portal's or the hub's: its column under the area's header
// (AreaMenu), with the way back to the page above, for one that has it.
// `narrow` is for a page that's read, a column of text. Printed, it's the page
// alone, without the way back.
export default function AreaPage({
  back,
  narrow = false,
  children,
}: {
  back?: { href: string; label: string };
  narrow?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      className={`mx-auto w-full px-6 pb-12 sm:pb-18 lg:px-10 ${narrow ? "max-w-3xl" : "max-w-7xl"} ${back ? "pt-3 sm:pt-5" : "pt-7 sm:pt-12"}`}
    >
      {back && (
        <BackLink href={back.href} className="print:hidden">
          {back.label}
        </BackLink>
      )}
      {children}
    </section>
  );
}

// A page's title in either area: 46px, and 36 on a phone.
export const areaTitle = "font-serif text-4xl leading-[1.15] text-balance wrap-break-word sm:text-[46px]";

// The title of one part of a page in either area: 25px, and 23 on a phone.
export const partTitle = "font-serif text-[23px] leading-[1.3] text-balance wrap-break-word sm:text-[25px]";
