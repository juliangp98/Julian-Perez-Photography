import { useEffect } from "react";
import * as Sentry from "@sentry/nextjs";

// What every error page does with the error it was given: writes it to the
// browser's log and sends it to Sentry, once. `boundary` says which page caught
// it. A page that replaces the whole site is reported as fatal.
export function useReportedError(error: Error & { digest?: string }, boundary: "route" | "portal" | "hub" | "global") {
  useEffect(() => {
    // `digest` finds the same failure in the server's log.
    const digest = error.digest;
    console.error(`[${boundary}-error]`, digest ?? "(no digest)", error);
    Sentry.captureException(error, {
      tags: { boundary, digest: digest ?? "unknown" },
      ...(boundary === "global" && { level: "fatal" }),
    });
  }, [error, boundary]);
}
