// Sentry in the browser. Off in local dev (NEXT_PUBLIC_SENTRY_DEV=1 to debug
// it) and in the e2e suite (sentryEnabled). It records errors, traces and
// breadcrumbs, scrubbed of client details (see sentry.shared.ts), and no
// Session Replay: a replay keeps link addresses and each page's full address,
// which no scrub reaches.
//
// The router hook also turns GA4 off before a soft navigation into a page
// analytics may not count (src/lib/recording.ts), covering the moment between
// Next's push and SiteAnalytics reloading that page. It only ever turns GA4
// off; SiteAnalytics turns it back on for a page that is counted.
import * as Sentry from "@sentry/nextjs";
import { DSN, sentryEnabled, sharedOptions } from "../sentry.shared";
import { gaSwitch, recordable, transitionTarget } from "@/lib/recording";

Sentry.init({
  ...sharedOptions,
  dsn: DSN,
  enabled: sentryEnabled(process.env.NEXT_PUBLIC_SENTRY_DEV),
});

export function onRouterTransitionStart(href: string, navigationType: "push" | "replace" | "traverse") {
  Sentry.captureRouterTransitionStart(href, navigationType);
  const id = window.__jppGa4Id;
  if (id && !recordable(transitionTarget(href, location.href))) window[gaSwitch(id)] = true;
}
