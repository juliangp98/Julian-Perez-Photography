// Sentry for the Edge runtime (loaded by instrumentation.ts).
import * as Sentry from "@sentry/nextjs";
import { DSN, sentryEnabled, sharedOptions } from "./sentry.shared";

Sentry.init({
  ...sharedOptions,
  dsn: DSN,
  // Off in local dev (SENTRY_DEV=1 to debug Sentry itself) and in the e2e
  // suite, which sets NEXT_PUBLIC_SENTRY_OFF.
  enabled: sentryEnabled(process.env.SENTRY_DEV),
  enableLogs: true,
});
