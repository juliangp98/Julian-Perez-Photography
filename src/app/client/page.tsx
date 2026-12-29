import type { ReactNode } from "react";
import type { Metadata } from "next";
import GoogleReviews from "@/components/marketing/GoogleReviews";
import Button from "@/components/ui/Button";
import { groupTitle } from "@/components/ui/GroupDivider";
import PageHeader from "@/components/ui/PageHeader";
import { pageBox, sectionGap, showGap } from "@/components/ui/page-spacing";
import { getSiteSettings } from "@/lib/content";
import { pageMetadata } from "@/lib/page-metadata";

// Where the menu's "Client portal" leads: a booked client's two doors, their
// gallery on Pic-Time and their project here. The gallery links Julian sends go
// straight to each gallery, never through this page.

export function generateMetadata(): Promise<Metadata> {
  return pageMetadata({
    path: "/client",
    title: "Client Galleries",
    description:
      "Access your Pic-Time client gallery to view, download, and order prints.",
    robots: { index: false, follow: false },
  });
}

function Door({ title, line, children }: { title: string; line: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col items-start rounded-lg border border-border bg-white px-6 enlarged:px-4 py-7 sm:p-11">
      <h2 className={groupTitle}>{title}</h2>
      <p className="mt-3 mb-6 max-w-[27em] text-[1.0625rem] text-foreground/80">{line}</p>
      <div className="mt-auto">{children}</div>
    </section>
  );
}

export default async function ClientPage() {
  const settings = await getSiteSettings();
  return (
    <section className={pageBox}>
      <PageHeader
        title="Your photos and your project"
        line="Two places, one email address. Use the one you gave me."
      />
      <div className={`${showGap} grid gap-4 sm:gap-7 lg:grid-cols-2`}>
        <Door
          title="Your gallery"
          line={
            <>
              View, favorite and download your photos, and order prints. It&rsquo;s on{" "}
              <span className="whitespace-nowrap">Pic-Time</span>, from the link I sent you.
            </>
          }
        >
          <Button href={settings.clientGalleryUrl} external variant="main">
            Open your gallery
          </Button>
        </Door>
        <Door
          title="Your project"
          line="Your dates, documents, payments and messages with me. No password needed."
        >
          <Button href="/portal" variant="main">
            Sign in to your project
          </Button>
        </Door>
      </div>
      <p className="mt-7 text-[1.0625rem] text-foreground/80 sm:mt-9">
        Can&rsquo;t find your gallery link?{" "}
        <a href={`mailto:${settings.contactEmail}`} className="underline underline-offset-4 hover:text-accent-text">
          Email me
        </a>{" "}
        and I&rsquo;ll send it again.
      </p>
      <GoogleReviews className={sectionGap} />
    </section>
  );
}
