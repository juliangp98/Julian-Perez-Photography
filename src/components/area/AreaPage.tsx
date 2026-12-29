import type { ReactNode } from "react";
import BackLink from "@/components/ui/BackLink";

// A page of the portal's or the hub's: its column under the area's header
// (AreaMenu), with the way back to the page above, for one that has it. Printed,
// it's the page alone, without the way back.
export default function AreaPage({
  back,
  children,
}: {
  back?: { href: string; label: string };
  children: ReactNode;
}) {
  return (
    <section
      className={`mx-auto w-full max-w-7xl px-6 enlarged:px-3 pb-12 sm:pb-18 lg:px-10 ${back ? "pt-3 sm:pt-5" : "pt-7 sm:pt-12"}`}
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
export const areaTitle = "font-serif title-36 leading-[1.15] text-balance wrap-break-word sm:title-46";

// The title of one part of a page in either area: 25px, and 23 on a phone.
export const partTitle = "font-serif title-23 leading-[1.3] text-balance wrap-break-word sm:title-25";
