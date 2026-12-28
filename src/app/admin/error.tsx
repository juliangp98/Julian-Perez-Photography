"use client";

// Stands in for a page of the hub that broke, under the hub's own header. "Try
// again" asks the server for the page once more and draws what comes.

import AreaProblem from "@/components/area/AreaProblem";
import Button from "@/components/ui/Button";
import { useReportedError } from "@/components/use-reported-error";

export default function HubError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useReportedError(error, "hub");
  return (
    <AreaProblem title="Something went wrong." back={{ href: "/admin/projects", label: "Projects" }}>
      <Button variant="main" onClick={() => retry()}>
        Try again
      </Button>
    </AreaProblem>
  );
}
