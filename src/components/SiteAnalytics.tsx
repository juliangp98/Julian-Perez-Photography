"use client";

// GA4, Vercel Analytics and Speed Insights, held to one rule: only a page
// src/lib/recording.ts says may be counted is counted, and a hit's addresses
// keep the origin and path plus campaign tags, never a private page or a query.
//
// GA4 decides after each page has rendered, in one effect keyed on the
// pathname (which runs once Next has pushed the new address). The queue gtag.js
// reads is set up on the first counted page of a visit, and each counted path
// sends one page_view of its own; gtag's automatic page_view stays off
// (send_page_view false here, and "Page changes based on browser history
// events" off in GA4 Admin). Moving from a counted page into one that isn't
// turns GA4 off and reloads that page, so it arrives as a full load, where
// gtag.js never loads: nothing relies on gtag honouring its off switch once
// it's running. The router hook in instrumentation-client.ts turns the switch
// on even earlier, as the soft navigation starts.
//
// gtag.js itself comes later than its queue, so it never competes with the page
// (bringScript): once the page has loaded and gone quiet, at the visitor's
// first use of it, or after 4 seconds, whichever is first. What was queued by
// then is sent when it arrives. A visitor from an ad gets it at once. It's
// never asked for on the way into a page that isn't counted, so a first press
// that goes there leaves that visit's one view unsent.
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
  fromAd,
  gaSwitch,
  recordable,
  safeReferrer,
  speedInsightsEvent,
  vercelAnalyticsEvent,
} from "@/lib/recording";
import { whenQuiet } from "@/lib/when-quiet";

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
    // The GA4 id once gtag's queue is set up, which is before its script is
    // asked for, for the router hook's off switch.
    __jppGa4Id?: string;
    [key: `ga-disable-${string}`]: boolean | undefined;
  }
}

// Module-level, so they last for the whole visit and a second mount (Strict
// Mode in dev) sees the first one's work: the last pathname seen, the last
// address a page_view was sent for (cut to origin and path, so campaign tags
// never travel on into a referrer), whether gtag's queue is set up, and how far
// its script has come.
let lastPath: string | null = null;
let lastSentRef: string | null = null;
let initialised = false;
let tag: "none" | "waiting" | "asked" = "none";

const LONGEST_WAIT_MS = 4_000;
// A visitor's first use of the page. `wheel` and `touchmove` stand for a scroll,
// since the browser scrolls by itself on a reload or a link to a place on the
// page. A press is its `click`, never `pointerdown`, which comes before the
// router hook has said where the press goes.
const FIRST_USE = ["click", "keydown", "wheel", "touchmove"];

// Adds gtag.js, once a visit: now, or when the wait is over. By hand, since
// next/script's lazy form waits for `load` with no limit, and the booking
// calendar can hold that for many seconds.
function bringScript(id: string, now: boolean) {
  if (tag !== "none") return;
  const add = () => {
    // A page that isn't counted is on its way, or already here, and about to
    // reload. A press turns the switch on before the address changes; Back
    // changes the address first. The next counted page starts a new wait, or
    // nothing after a refusal would ever be sent.
    if (window[gaSwitch(id)] || !recordable(window.location.href)) {
      tag = "none";
      return;
    }
    tag = "asked";
    const script = document.createElement("script");
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`;
    document.head.appendChild(script);
  };
  if (now) return add();

  tag = "waiting";
  const wait = new AbortController();
  const { signal } = wait;
  const go = () => {
    if (signal.aborted) return;
    wait.abort();
    clearTimeout(longest);
    // A task later, since the first use may be the press that leaves for a page
    // that isn't counted. By then the router hook has turned the switch on.
    setTimeout(add);
  };
  const longest = setTimeout(go, LONGEST_WAIT_MS);
  for (const use of FIRST_USE) window.addEventListener(use, go, { capture: true, passive: true, signal });
  const quiet = () => void whenQuiet(go);
  if (document.readyState === "complete") quiet();
  else window.addEventListener("load", quiet, { signal });
}

export default function SiteAnalytics({ ga4Id }: { ga4Id?: string }) {
  const pathname = usePathname();

  useEffect(() => {
    if (!ga4Id) return;
    const prev = lastPath;
    if (pathname === lastPath) return;
    lastPath = pathname;

    const href = window.location.href;
    if (!recordable(href)) {
      // Whether or not the script was asked for: the reload empties its queue.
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
      // Google signals ties a visit to the visitor's Google account for ads,
      // with a call to doubleclick.net and to their country's google domain.
      window.gtag("config", ga4Id, { send_page_view: false, allow_google_signals: false });
    }

    window[gaSwitch(ga4Id)] = false;
    const gtag = window.gtag;
    if (!gtag) return;
    gtag("set", { page_location: pageLocation, page_referrer: ref });
    gtag("event", "page_view", { page_location: pageLocation, page_referrer: ref, page_title: document.title });
    lastSentRef = addressOnly(href);
    bringScript(ga4Id, fromAd(href));
  }, [pathname, ga4Id]);

  return (
    <>
      <Analytics beforeSend={vercelAnalyticsEvent} />
      <SpeedInsights beforeSend={speedInsightsEvent} />
    </>
  );
}
