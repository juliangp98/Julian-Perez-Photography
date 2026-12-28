"use client";

// Stands in for a page of the portal that broke, under the portal's own header.
// "Try again" asks the server for the page once more and draws what comes.

import AreaProblem from "@/components/area/AreaProblem";
import Button from "@/components/ui/Button";
import { useReportedError } from "@/components/use-reported-error";

export default function PortalError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useReportedError(error, "portal");
  return (
    <AreaProblem
      title="Something went wrong on my side."
      line="Try again. If it keeps happening, reply to any of my emails."
      back={{ href: "/portal/dashboard", label: "Your projects" }}
    >
      <Button variant="main" onClick={() => retry()}>
        Try again
      </Button>
    </AreaProblem>
  );
}
