import type { Metadata } from "next";
import InquiryForm, { type AskedBundle } from "@/components/forms/InquiryForm";
import GoogleReviews from "@/components/marketing/GoogleReviews";
import { askingLine, bundleById, bundleHasService, bundleServices } from "@/lib/bundles";
import { getBundles } from "@/lib/bundle-catalog";
import { getServiceName, getServiceNames, getSiteSettings } from "@/lib/content";
import { aiEnabled } from "@/lib/ai/ai";
import { knownDetails } from "@/lib/form-key";
import CalloutCard from "@/components/ui/CalloutCard";
import PageHeader from "@/components/ui/PageHeader";
import SubNav, { FUNNEL_TABS } from "@/components/ui/SubNav";
import { pageBox } from "@/components/ui/page-spacing";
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
      <SubNav items={FUNNEL_TABS} />
      <PageHeader
        title={<>Let&rsquo;s talk.</>}
        line={
          <>
            This form is for general inquiries: questions about availability,
            pricing, custom packages, or anything you want to chat through
            before booking. I&rsquo;ll reply {REPLY_WITHIN}. Prefer email?
            Reach me directly at{" "}
            <a
              href={`mailto:${settings.contactEmail}`}
              className="underline underline-offset-4 wrap-break-word"
            >
              {settings.contactEmail}
            </a>
            .
          </>
        }
      />
      <div className="mt-12 lg:grid lg:grid-cols-3 lg:gap-12 lg:items-start">
        {/* The callout sits in a sticky right column on desktop; on mobile it
            stays on top (above the form), as it was. */}
        <aside className="lg:order-2 lg:sticky lg:top-24">
          <CalloutCard
            eyebrow="Already booked or seriously considering?"
            title="Skip the back-and-forth"
            description="Start your service-specific planning questionnaire instead. It autosaves in your browser and gives me everything I need to show up prepared."
            actions={[
              {
                label: "Browse planning questionnaires →",
                href: "/questionnaire",
                variant: "second",
              },
            ]}
          />
        </aside>
        <div className="mt-8 lg:mt-0 lg:order-1 lg:col-span-2">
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
      </div>
      <div className="mt-20 pt-12 border-t border-border">
        <GoogleReviews heading="What clients say" variant="carousel" />
      </div>
    </section>
  );
}
