"use client";

// Route-segment error boundary for pages and layouts below the root layout.
// "Try again" asks the server for the page once more and draws what comes.
// Root layout failures are handled by global-error.tsx, and the portal's and the
// hub's by their own.

import ProblemPage from "@/components/marketing/ProblemPage";
import Button from "@/components/ui/Button";
import { useReportedError } from "@/components/use-reported-error";

export default function RouteError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  useReportedError(error, "route");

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
