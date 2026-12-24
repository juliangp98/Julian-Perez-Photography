// Studio and Sentry as the site meets them over the network, for a script that
// runs the site's own code in a process of its own. Studio's answers are
// worked out from documents held here, by running the query it was sent, or
// fail the way they're told to. Sentry is the real SDK set up as the Node
// server's is, with a transport that only keeps what it's given. Nothing
// leaves this computer: a script that uses these imports ./offline first.

import * as Sentry from "@sentry/nextjs";
import { evaluate, parse } from "groq-js";
import type { StudioKind } from "../../../src/lib/studio-unread";
import { keepRepeats, sharedOptions } from "../../../sentry.shared";
import { STUDIO_DOCS, type StudioDoc } from "./studio-docs";

// How Studio answers a read:
// - "rows": from the documents.
// - "empty": as if it held no document of that kind.
// - "unusable": its documents have lost their addresses and umbrellas.
// - "500": an error in Studio's own words.
// - "gateway": a page of a gateway's in its place. The client asks again
//   after one of these.
// - "late": the same, 4 seconds after each time it's asked.
// - "dropped": the connection breaks.
// - "silent": no answer, ever, not even to the signal to stop.
export type StudioAnswer = "rows" | "empty" | "unusable" | "500" | "gateway" | "late" | "dropped" | "silent";

// A read as it was sent: the kind it's of, where to, and how Next is told to
// keep the answer.
export type Asked = { kind: string; host: string; next: unknown };

// Studio at the end of `fetch`. `answerFor` says how each kind is answered,
// and every read is kept in `asked`. A request to anywhere else gets null, for
// the script to answer itself.
export function studioStandIn(answerFor: (kind: StudioKind) => StudioAnswer, docs: () => StudioDoc[] = () => STUDIO_DOCS) {
  const asked: Asked[] = [];
  const answer = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response | null> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!url.hostname.endsWith(".sanity.io")) return null;
    const query = url.searchParams.get("query") ?? "";
    const params = Object.fromEntries(
      [...url.searchParams].filter(([name]) => name.startsWith("$")).map(([name, value]) => [name.slice(1), JSON.parse(value)]),
    );
    const kind = (/_type == "(\w+)"/.exec(query)?.[1] ?? params.kind) as StudioKind;
    asked.push({ kind, host: url.hostname, next: (init as { next?: unknown } | undefined)?.next });
    const how = answerFor(kind);
    if (how === "silent") return new Promise<Response>(() => {});
    if (how === "dropped") throw new TypeError("fetch failed", { cause: new Error("read ECONNRESET") });
    if (how === "500") {
      return Response.json({ statusCode: 500, error: "Internal Server Error", message: "Studio broke" }, { status: 500 });
    }
    if (how === "gateway" || how === "late") {
      if (how === "late") await new Promise((resolve) => setTimeout(resolve, 4000));
      return new Response("<html>Bad gateway</html>", { status: 502, headers: { "content-type": "text/html" } });
    }
    const dataset = docs().flatMap((doc) => {
      if (doc._type !== kind || how === "rows") return [doc];
      return how === "empty" ? [] : [{ ...doc, slug: undefined, umbrella: undefined }];
    });
    const result = await (await evaluate(parse(query, { params }), { dataset, params })).get();
    return Response.json({ ms: 1, query, result: result ?? null });
  };
  return { asked, answer };
}

// What Sentry would have been sent: a report's level, tags and extra, each
// error in it from the outermost in, and the whole of it as text but for the
// stack, which holds this process's own files.
export type Report = {
  level: unknown;
  tags: unknown;
  extra: unknown;
  errors: string[];
  text: string;
};

type Envelope = [unknown, [{ type?: string }, Record<string, unknown>][]];

export function keptReports(): { reports: Report[]; flush: () => Promise<unknown> } {
  const reports: Report[] = [];
  Sentry.init({
    ...sharedOptions,
    integrations: keepRepeats,
    dsn: "https://key@sentry.invalid/1",
    transport: () => ({
      send: async (envelope: unknown) => {
        const [, items] = envelope as Envelope;
        for (const [{ type }, event] of items) {
          if (type !== "event") continue;
          const values = (event.exception as { values?: { type?: string; value?: string }[] } | undefined)?.values ?? [];
          reports.push({
            level: event.level,
            tags: event.tags,
            extra: event.extra,
            // Sentry lists the cause first.
            errors: values.map((v) => `${v.type}: ${v.value}`).reverse(),
            text: JSON.stringify(event, (key, value) => (key === "stacktrace" ? undefined : value)),
          });
        }
        return {};
      },
      flush: async () => true,
    }),
  });
  return { reports, flush: () => Sentry.flush(2000) };
}
