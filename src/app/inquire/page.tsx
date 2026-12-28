import type { Metadata } from "next";
import InquiryForm, { type AskedBundle } from "@/components/forms/InquiryForm";
import GoogleReviews from "@/components/marketing/GoogleReviews";
import PlaceRows from "@/components/marketing/PlaceRows";
import { askingLine, bundleById, bundleHasService, bundleServices } from "@/lib/bundles";
import { getBundles } from "@/lib/bundle-catalog";
import { otherWaysToStart } from "@/lib/closing-places";
import { getServiceName, getServiceNames, getSiteSettings } from "@/lib/content";
import { aiEnabled } from "@/lib/ai/ai";
import { knownDetails } from "@/lib/form-key";
import PageHeader from "@/components/ui/PageHeader";
import { pageBox, sectionGap } from "@/components/ui/page-spacing";
import { pageMetadata } from "@/lib/page-metadata";
import { REPLY_WITHIN } from "@/lib/site-settings-data";

export function generateMetadata(): Promise<Metadata> {
  return pageMetadata({
    path: "/inquire",
    title: "Inquire",
    description: `Tell me about your event and I'll get back to you ${REPLY_WITHIN}.`,
  });
}

// The bundle a service page's link names, as the form needs it: worked out
// here, so the definitions stay out of the browser. An unknown one, or one
// without the service the link names, is none. One the site can't describe now
// is still named, without a price.
async function askedBundle(id: string | undefined, service: string | undefined): Promise<AskedBundle | undefined> {
  const bundle = bundleById(id);
  if (!bundle || (service && !bundleHasService(bundle, service))) return undefined;
  const { offered } = await getBundles();
  return {
    id: bundle.id,
    name: bundle.name,
    line: askingLine(offered.find((b) => b.id === bundle.id) ?? { name: bundle.name }),
    services: bundleServices(bundle),
  };
}

export default async function InquirePage({
  searchParams,
}: {
  searchParams: Promise<{
    service?: string;
    bundle?: string;
    project?: string;
    key?: string;
    fullName?: string;
    email?: string;
    phone?: string;
  }>;
}) {
  const [sp, settings, offered] = await Promise.all([searchParams, getSiteSettings(), getServiceNames()]);
  // A project's link (?project=&key=) opens with what it knows about the
  // client, read here; an older link's own fields still prefill. The form
  // posts the key beside the project, so the inquiry is trusted there.
  const [known, bundle, linked] = await Promise.all([
    knownDetails(sp.project, sp.key, "inquire"),
    askedBundle(sp.bundle, sp.service),
    sp.service ? getServiceName(sp.service) : undefined,
  ]);
  // An old link to a service hidden since still asks about that one, so it's
  // offered here and nowhere else. A service nobody knows fills in nothing.
  const services =
    linked && !offered.some((s) => s.slug === linked.slug) ? [...offered, linked] : offered;
  return (
    <section className={pageBox}>
      {/* The form comes right after the words, so on a phone its first question is
          on the first screen. On a wide one the form has the right side, and the
          other ways to start stand under the words. */}
      <div className="grid gap-x-22 gap-y-7 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.7fr)] lg:grid-rows-[auto_1fr] lg:gap-y-9">
        <PageHeader
          title={<>Let&rsquo;s talk.</>}
          line={`Tell me what you have in mind. I reply ${REPLY_WITHIN}.`}
        />
        <div className="min-w-0 lg:col-start-2 lg:row-span-2 lg:row-start-1">
          {/* One form per link: another one opens afresh, with what the tab
              kept and what that link fills in. */}
          <InquiryForm
            key={JSON.stringify([sp.project, sp.service, sp.bundle])}
            services={services}
            defaultService={linked?.slug}
            bundle={bundle}
            discoveryCall={settings.calls.discoveryCall}
            projectId={sp.project}
            projectKey={sp.key}
            defaultName={sp.fullName ?? known.fullName}
            defaultEmail={sp.email ?? known.email}
            defaultPhone={sp.phone ?? known.phone}
            aiEnabled={aiEnabled()}
          />
        </div>
        <PlaceRows
          label="Other ways to start"
          places={otherWaysToStart(settings)}
          className="self-start border-t border-border"
        />
      </div>
      <GoogleReviews className={sectionGap} />
    </section>
  );
}
