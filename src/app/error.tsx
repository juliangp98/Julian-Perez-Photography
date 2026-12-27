"use client";

// Route-segment error boundary for pages and layouts below the root layout.
// "Try again" asks the server for the page once more and draws what comes.
// Root layout failures are handled by global-error.tsx.

import { useEffect } from "react";
import * as Sentry from "@sentry/nextjs";
import ProblemPage from "@/components/marketing/ProblemPage";
import Button from "@/components/ui/Button";

export default function RouteError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  useEffect(() => {
    // `digest` correlates the client error with the server log entry.
    console.error("[route-error]", error.digest ?? "(no digest)", error);
    Sentry.captureException(error, {
      tags: { boundary: "route", digest: error.digest ?? "unknown" },
    });
  }, [error]);

  return (
    <ProblemPage
      title="Something went wrong here."
      line="Trying again usually fixes it. If it doesn’t, send me a note and I’ll sort it out."
    >
      <Button variant="main" onClick={() => retry()}>
        Try again
      </Button>
      <Button href="/inquire" variant="second">
        Send me a note
      </Button>
    </ProblemPage>
  );
}
