import type { Metadata } from "next";
import { getSiteSettings } from "@/lib/content";
import { pageMetadata } from "@/lib/page-metadata";
import GoogleReviews from "@/components/marketing/GoogleReviews";
import SubNav, { CLIENT_TABS } from "@/components/ui/SubNav";
import CalloutCard from "@/components/ui/CalloutCard";

export function generateMetadata(): Promise<Metadata> {
  return pageMetadata({
    path: "/client",
    title: "Client Galleries",
    description:
      "Access your Pic-Time client gallery to view, download, and order prints.",
    robots: { index: false, follow: false },
  });
}

export default async function ClientGalleriesPage() {
  const settings = await getSiteSettings();
  const url = settings.clientGalleryUrl;
  return (
    <section className="max-w-7xl mx-auto px-6 lg:px-10 py-20">
      <SubNav items={CLIENT_TABS} />
      <h1 className="mt-8 font-serif text-5xl">Your gallery</h1>
      <p className="mt-4 text-muted max-w-2xl">
        I deliver all client galleries through Pic-Time. Sign in with the link
        I sent you to view, favorite, download, and order prints. If you
        can&rsquo;t find your invite,{" "}
        <a
          href={`mailto:${settings.contactEmail}`}
          className="underline underline-offset-4"
        >
          email me
        </a>{" "}
        and I&rsquo;ll resend it.
      </p>

      {/* Embedded Pic-Time portal. Pic-Time sets X-Frame-Options on some
          pages, and some browsers block a frame from another site, so the
          line under it links to the same address in its own tab. */}
      <div className="mt-12 rounded-lg overflow-hidden border border-border bg-white">
        <iframe
          src={url}
          title="Pic-Time client galleries"
          className="w-full h-[80vh] min-h-[800px]"
          loading="lazy"
          referrerPolicy="no-referrer-when-downgrade"
        />
      </div>

      <p className="mt-6 text-xs text-muted">
        Gallery not showing here?{" "}
        <a href={url} target="_blank" rel="noreferrer" className="underline underline-offset-4">
          Open Pic-Time
        </a>{" "}
        in its own tab.
      </p>

      <div className="mt-20 pt-12 border-t border-border">
        <GoogleReviews
          heading="What past clients have said"
          variant="carousel"
        />
      </div>

      <div className="mt-10 max-w-2xl">
        <CalloutCard
          eyebrow="Access your photos"
          title="Galleries & project portal"
          description="Open Pic-Time to view and download your gallery. Or sign in to your project portal to track your booking, review key dates and locations, and find your documents. Use the same email you used with me. No password needed."
          actions={[
            { label: "Open Pic-Time →", href: url, external: true },
            {
              label: "Sign in to your portal →",
              href: "/portal",
              variant: "secondary",
            },
          ]}
        />
      </div>
    </section>
  );
}
