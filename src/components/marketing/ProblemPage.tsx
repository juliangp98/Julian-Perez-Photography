import type { ReactNode } from "react";
import PlaceRows, { type ClosingPlace } from "@/components/marketing/PlaceRows";
import PageHeader from "@/components/ui/PageHeader";
import { pageBox } from "@/components/ui/page-spacing";

// What stands in for a page that's missing or that broke: what happened, what to
// do about it (`children`, the buttons), and for a missing one where most people
// are headed. No server code, since the page that broke is drawn in the browser.
export default function ProblemPage({
  title,
  line,
  places = [],
  children,
}: {
  title: string;
  line: string;
  places?: ClosingPlace[];
  children: ReactNode;
}) {
  return (
    <section className={pageBox}>
      <div className="mt-4 flex flex-col gap-9 sm:mt-12 lg:flex-row lg:items-center lg:gap-22">
        <div className="min-w-0 flex-[1.2]">
          <PageHeader title={title} line={line}>
            <div className="mt-6.5 flex flex-wrap gap-x-6 gap-y-2">{children}</div>
          </PageHeader>
        </div>
        {places.length > 0 && <PlaceRows places={places} className="" />}
      </div>
    </section>
  );
}
