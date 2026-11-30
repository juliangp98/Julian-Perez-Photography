"use client";

// GA4, Vercel Analytics and Speed Insights, held to one rule: only a page
// src/lib/recording.ts says may be counted is counted, and a hit's addresses
// keep the origin and path plus campaign tags, never a private page or a query.
//
// GA4 decides after each page has rendered, in one effect keyed on the
// pathname (which runs once Next has pushed the new address). gtag.js loads on
// the first counted page of a visit, and each counted path sends one
// page_view of its own; gtag's automatic page_view stays off (send_page_view
// false here, and "Page changes based on browser history events" off in GA4
// Admin). Moving from a counted page into one that isn't turns GA4 off and
// reloads that page, so it arrives as a full load, where gtag.js never loads:
// nothing relies on gtag honouring its off switch once it's running. The
// router hook in instrumentation-client.ts turns the switch on even earlier,
// as the soft navigation starts.
//
// page_location and page_referrer are only ever given with `set`: a value in
// `config` would outrank it and pin every later event to the landing page.

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import {
  addressOnly,
  campaignAddress,
  gaSwitch,
  recordable,
  safeReferrer,
  speedInsightsEvent,
  vercelAnalyticsEvent,
} from "@/lib/recording";

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
    // The GA4 id once gtag is set up, for the router hook's off switch.
    __jppGa4Id?: string;
    [key: `ga-disable-${string}`]: boolean | undefined;
  }
}

// Module-level, so they last for the whole visit and a second mount (Strict
// Mode in dev) sees the first one's work: the last pathname seen, the last
// address a page_view was sent for (cut to origin and path, so campaign tags
// never travel on into a referrer), and whether gtag is set up.
let lastPath: string | null = null;
let lastSentRef: string | null = null;
let initialised = false;

export default function SiteAnalytics({ ga4Id }: { ga4Id?: string }) {
  const pathname = usePathname();

  useEffect(() => {
    if (!ga4Id) return;
    const prev = lastPath;
    if (pathname === lastPath) return;
    lastPath = pathname;

    const href = window.location.href;
    if (!recordable(href)) {
      if (initialised) {
        window[gaSwitch(ga4Id)] = true;
        window.location.reload();
      }
      return;
    }

    const origin = window.location.origin;
    const ref = lastSentRef ?? (prev === null ? safeReferrer(document.referrer, origin) : origin);
    const pageLocation = campaignAddress(href);

    if (!initialised) {
      initialised = true;
      window.__jppGa4Id = ga4Id;
      const dl = (window.dataLayer ??= []);
      // gtag.js only treats Arguments objects as commands; an array is ignored.
      // eslint-disable-next-line prefer-rest-params
      window.gtag = function gtag() { dl.push(arguments); };
      window.gtag("js", new Date());
      window.gtag("set", { page_location: pageLocation, page_referrer: ref });
      window.gtag("config", ga4Id, { send_page_view: false });
      const script = document.createElement("script");
      script.async = true;
      script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(ga4Id)}`;
      document.head.appendChild(script);
    }

    window[gaSwitch(ga4Id)] = false;
    const gtag = window.gtag;
    if (!gtag) return;
    gtag("set", { page_location: pageLocation, page_referrer: ref });
    gtag("event", "page_view", { page_location: pageLocation, page_referrer: ref, page_title: document.title });
    lastSentRef = addressOnly(href);
  }, [pathname, ga4Id]);

  return (
    <>
      <Analytics beforeSend={vercelAnalyticsEvent} />
      <SpeedInsights beforeSend={speedInsightsEvent} />
    </>
  );
}
