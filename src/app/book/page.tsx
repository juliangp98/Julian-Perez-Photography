import type { Metadata } from "next";
import Link from "next/link";
import ClosingBlock from "@/components/marketing/ClosingBlock";
import PlaceRows from "@/components/marketing/PlaceRows";
import PageHeader from "@/components/ui/PageHeader";
import { pageBox, sectionGap } from "@/components/ui/page-spacing";
import { callPlaces, GENERAL_PLACES } from "@/lib/closing-places";
import { getSiteSettings } from "@/lib/content";
import { pageMetadata } from "@/lib/page-metadata";

// The calls a visitor or a client can book. A session starts with a date sent
// through /inquire.
//
// Each call opens at Square in a tab of its own, and Square's page is never put
// in a frame here. In a frame it shows its list of calls and no times, and any
// press on it opens a new tab, where the visitor begins again.

export function generateMetadata(): Promise<Metadata> {
  return pageMetadata({
    path: "/book",
    title: "Book a Call",
    description: "Pick a time for a discovery, planning or timeline call with me, or send your date to book a session.",
  });
}

export default async function BookPage() {
  const settings = await getSiteSettings();
  return (
    <section className={pageBox}>
      <div className="grid gap-x-22 gap-y-7 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] lg:items-start">
        <PageHeader
          title="Book a call"
          line={
            <>
              Pick a call and it opens on my Square page in a new tab. Add it there, then choose a time. To book a
              session,{" "}
              <Link href="/inquire" className="underline underline-offset-4 hover:text-accent-text">
                send me your date
              </Link>{" "}
              and I&rsquo;ll take it from there.
            </>
          }
        />
        <PlaceRows
          label="Calls to book"
          places={callPlaces(settings)}
          className="rounded-lg border border-border bg-white px-6 enlarged:px-4 py-2 lg:px-10 lg:py-4"
        />
      </div>

      <div className={sectionGap}>
        <ClosingBlock call={settings.calls.discoveryCall.url} places={GENERAL_PLACES} />
      </div>
    </section>
  );
}
