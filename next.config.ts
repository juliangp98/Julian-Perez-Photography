import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";

// Permanent redirects from old service / portfolio slugs to the post-restructure
// slugs. Keeps any existing inbound links and indexed search results from 404ing.
const SLUG_REDIRECTS: { from: string; to: string }[] = [
  { from: "engagements", to: "engagements-couples" },
  { from: "family", to: "family-portraits" },
  { from: "promotional", to: "brand-commercial" },
  { from: "corporate-events", to: "corporate-community-events" },
  { from: "wedding-video", to: "wedding-films" },
];

// API paths folded into one route each. A 308 keeps the method and the body,
// so a page loaded before a deploy (a long-open questionnaire, say) still
// reaches the route that replaced the one it was built against.
const API_REDIRECTS: { from: string; to: string }[] = [
  { from: "/api/portal/upload", to: "/api/upload" },
  { from: "/api/questionnaire-upload", to: "/api/upload" },
  { from: "/api/wedding-plan", to: "/api/plan-pdf" },
  { from: "/api/wedding-films-plan", to: "/api/plan-pdf" },
];

// ---------------------------------------------------------------------------
// Security headers
// ---------------------------------------------------------------------------
//
// Site-wide hardening applied to every response. The set aligns with the
// OWSAP Secure Headers baseline:
//
//   - Strict-Transport-Security pins browsers to HTTPS for two years and
//     covers subdomains; `preload` marks the site as eligible for the
//     HSTS preload list once Julian submits it to hstspreload.org.
//   - X-Content-Type-Options stops browsers from MIME-sniffing a response
//     into an unexpected type (defence against polyglot attacks).
//   - X-Frame-Options + CSP `frame-ancestors` together block clickjacking
//     attempts that would embed the site inside another origin's iframe.
//   - Referrer-Policy prevents full URLs (which may contain inquiry
//     details) from leaking in the Referer header to third parties.
//   - Permissions-Policy denies powerful browser APIs the site never
//     uses, shrinking the surface any third-party script can request.
//
// The Content-Security-Policy ships in Report-Only mode. Inline scripts
// still in use (JSON-LD structured data, Next's own bootstrap) would block
// under a strict enforcing policy without a hash or nonce pipeline.
// Report-Only breaks nothing; each violation reaches Sentry through the
// site's /api/csp-report route (see report-uri below), so the policy can be
// enforced once the reports go quiet.
const SECURITY_HEADERS = [
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), interest-cohort=()",
  },
];

// Content-Security-Policy directives. The allowlists mirror the third-
// party origins actually in use: Sanity (CMS + CDN), Vercel (Analytics
// + Speed Insights, the Blob upload API, and Blob-hosted wedding
// films), Google (Analytics + Places review avatars), YouTube
// (wedding-films portfolio embeds + thumbnails served from
// i.ytimg.com), and Sentry (error
// reporting goes through the same-origin `/monitoring` tunnel; the
// direct ingest hosts are allowed as a fallback for when the tunnel is
// unavailable).
//
// The browser never fetches a stored file from Blob: the store is
// private, and every file opens through the site's own
// `/files/<projectId>/<key>` route. An upload from the browser calls
// Vercel's Blob API at `vercel.com/api/blob/`, which is all
// `connect-src` allows of Blob.
//
// GA4 sends a visit's hits to a host for the visitor's region
// (`region1.analytics.google.com`), and its script reports on itself
// with a picture from googletagmanager.com. Google's advertising hosts
// are left out: Google signals is off in SiteAnalytics, so nothing
// should call them, and with it on, each country's own google domain
// would need a place in `img-src`.
//
// Violation reports go to the site's own /api/csp-report route, which
// cuts their addresses to the origin and path and drops the script sample
// (scrubCspReport in sentry.shared.ts), then forwards them to the Sentry
// project's security endpoint. A report sent straight to Sentry would
// carry the full address of the visitor's page, query included.
const CSP_REPORT_ONLY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://www.googletagmanager.com https://*.vercel-insights.com https://va.vercel-scripts.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://cdn.sanity.io https://lh3.googleusercontent.com https://*.googleusercontent.com https://i.ytimg.com https://www.googletagmanager.com",
  "font-src 'self' data:",
  "connect-src 'self' https://*.sanity.io https://*.google-analytics.com https://analytics.google.com https://*.analytics.google.com https://www.google.com https://*.vercel-insights.com https://*.vercel-scripts.com https://vercel.com/api/blob/ https://*.sentry.io https://*.ingest.sentry.io",
  // `media-src` governs <audio>/<video> sources. Wedding films are
  // public content and play straight from a public Blob store's address,
  // unlike the private store's files; without this directive,
  // default-src 'self' blocks the cross-origin URL.
  "media-src 'self' https://*.blob.vercel-storage.com",
  "frame-src 'self' https://www.youtube-nocookie.com https://www.youtube.com",
  // Web Workers may come only from the site itself or a `blob:` URL.
  "worker-src 'self' blob:",
  "frame-ancestors 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  "report-uri /api/csp-report",
].join("; ");

const nextConfig: NextConfig = {
  // Emit a minimal standalone server so the Docker image stays small.
  // Safe to keep enabled for Vercel deployments too — Vercel ignores it.
  output: "standalone",
  // Next's own upgrade reminders stop a build or a dev server that a coding
  // agent starts. Updates go through `npm run deps:check` instead.
  experimental: { agentUpgrade: false },
  // Whitelist hostnames that next/image is allowed to optimize.
  // `cdn.sanity.io` is required for the journal — all coverImage +
  // inline-image assets flow through that host. `i.ytimg.com` covers
  // the auto-fetched YouTube thumbnails on the wedding-films portfolio
  // for entries that don't supply a manual `/public` thumbnail. Without
  // these, <Image src="..."> would throw at runtime with "hostname not
  // configured".
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "cdn.sanity.io", pathname: "/**" },
      { protocol: "https", hostname: "i.ytimg.com", pathname: "/vi/**" },
    ],
  },
  async redirects() {
    return [
      ...SLUG_REDIRECTS.flatMap(({ from, to }) => [
        {
          source: `/services/${from}`,
          destination: `/services/${to}`,
          permanent: true,
        },
        {
          source: `/portfolio/${from}`,
          destination: `/portfolio/${to}`,
          permanent: true,
        },
      ]),
      ...API_REDIRECTS.map(({ from, to }) => ({
        source: from,
        destination: to,
        permanent: true,
      })),
    ];
  },
  async headers() {
    return [
      // Everything outside `/studio` gets the full set, including CSP.
      {
        source: "/((?!studio).*)",
        headers: [
          ...SECURITY_HEADERS,
          {
            key: "Content-Security-Policy-Report-Only",
            value: CSP_REPORT_ONLY,
          },
        ],
      },
      // Sanity Studio injects its own scripts and styles dynamically and
      // does not play nicely with a restrictive CSP. It still gets the
      // baseline security headers, but the content-security-policy is
      // omitted so the embedded editor loads without surprises.
      {
        source: "/studio/:path*",
        headers: SECURITY_HEADERS,
      },
    ];
  },
};

// Wrap with Sentry's build-time integration so errors thrown by API
// routes / server components / client components flow into the
// project's Sentry org. Whether Sentry runs, and which project it
// reports to, is settled in sentry.shared.ts, which the server's, the
// edge's and the browser's setups read (sentry.server.config.ts,
// sentry.edge.config.ts and src/instrumentation-client.ts). The
// build-time source-map upload is gated separately on
// `SENTRY_AUTH_TOKEN` being present, so local builds without that
// token skip the upload step cleanly.
export default withSentryConfig(nextConfig, {
  // For all available options, see:
  // https://www.npmjs.com/package/@sentry/webpack-plugin#options

  org: "julian-perez-photography",

  project: "julian-perez-photography",

  // Only print logs for uploading source maps in CI
  silent: !process.env.CI,

  // For all available options, see:
  // https://docs.sentry.io/platforms/javascript/guides/nextjs/manual-setup/

  // Upload a larger set of source maps for prettier stack traces (increases build time)
  widenClientFileUpload: true,

  // Route browser requests to Sentry through a Next.js rewrite to circumvent ad-blockers.
  // This can increase your server load as well as your hosting bill.
  // Note: Check that the configured route will not match with your Next.js middleware, otherwise reporting of client-
  // side errors will fail.
  tunnelRoute: "/monitoring",

  // Leave the lines Sentry logs about itself out of the scripts.
  bundleSizeOptimizations: { excludeDebugStatements: true },
});
