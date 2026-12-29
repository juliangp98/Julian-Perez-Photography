// Hands the site's onRequestError (src/instrumentation.ts) errors as Next does
// and prints, for each, what Sentry would have been sent. Run with node
// --import tsx.

import "./offline";
import { PhotoTextUnread, StudioUnread } from "../../../src/lib/studio-unread";
import { keptReports } from "./studio-stand-in";

async function main() {
  const { reports, flush } = keptReports();
  const { onRequestError } = await import("../../../src/instrumentation");
  const errors: Record<string, unknown> = {
    thrown: new StudioUnread("siteSettings", new Error("no answer")),
    // An error can reach the hook as a copy, with one of the two left on it.
    named: Object.assign(new Error("a copy"), { name: "StudioUnread" }),
    digested: Object.assign(new Error("a copy"), { digest: "StudioUnread" }),
    // Another read a page is stopped by, reported where it's read as well.
    photoText: new PhotoTextUnread(new Error("no answer")),
    other: new Error("Something else broke"),
    otherDigest: Object.assign(new Error("Something else broke too"), { digest: "1234567" }),
    // Not an error at all.
    nothing: null,
  };
  const sent: Record<string, string[]> = {};
  for (const [name, err] of Object.entries(errors)) {
    reports.length = 0;
    await onRequestError(
      err,
      { path: "/services", method: "GET", headers: {} },
      { routerKind: "App Router", routePath: "/services", routeType: "render", renderSource: "react-server-components", revalidateReason: "stale" },
    );
    await flush();
    sent[name] = reports.flatMap((r) => r.errors);
  }
  process.stdout.write(`\n${JSON.stringify(sent)}`, () => process.exit(0));
}

void main();
