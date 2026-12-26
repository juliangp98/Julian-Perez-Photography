// Sends the site's own handler of Studio's publish notices
// (src/app/api/sanity-webhook/route.tsx) one notice after another, signed with
// a secret made up here, and prints what it did, in order: what it read, what
// it marked for a refresh, what it answered and the pages it opened afterwards.
// Next's cache, its `after` and the site's own pages are stand-ins, since the
// handler runs outside a server, and the second it leaves a publish to settle
// is cut short. Run with node --import tsx.

import "./offline";
import "next/dist/server/node-environment-baseline";
import { createRequire } from "node:module";
import { encodeSignatureHeader, SIGNATURE_HEADER_NAME } from "@sanity/webhook";
import type { StudioKind } from "../../../src/lib/studio-unread";
import { STUDIO_DOCS, type StudioDoc } from "./studio-docs";
import { keptReports, studioStandIn, type Report, type StudioAnswer } from "./studio-stand-in";

export type Notice = {
  // The notice's body, sent as it is.
  body: Record<string, unknown>;
  studio?: StudioAnswer;
  // The kinds `studio` is about. The rest answer from their documents.
  only?: StudioKind[];
  // Signed with another secret, or not at all.
  signed?: "wrong" | "no";
  // Pages that fail when they're opened: with a status, or no answer at all.
  broken?: Record<string, number | "dropped">;
  // Of those, only the first time.
  onceOnly?: boolean;
  // How each page says it was answered, "STALE" unless it's here.
  copies?: Record<string, string>;
  // The documents in Studio, in place of the stand-in's own.
  docs?: StudioDoc[];
};
export type NoticeInput = { secret?: string; notices: Notice[] };
export type NoticeResult = {
  status: number;
  answer: Record<string, unknown>;
  // Everything the handler did, in order.
  did: string[];
  tags: string[];
  opened: string[];
  // The most pages being opened at one moment.
  atOnce: number;
  // How each page was asked for.
  asks: { cache?: string; redirect?: string; timed: boolean }[];
  // How Next was told to keep what the handler read first.
  firstRead: unknown;
  reports: Report[];
};

const ORIGIN = "https://site.example";

async function main() {
  const { secret, notices }: NoticeInput = JSON.parse(process.argv[2]);
  await import("./studio-env");
  process.env.NEXT_PUBLIC_SANITY_DATASET = "production";
  delete process.env.SANITY_WEBHOOK_SECRET;
  if (secret) process.env.SANITY_WEBHOOK_SECRET = secret;
  const { reports, flush } = keptReports();

  let notice: Notice = notices[0];
  let result: NoticeResult;
  const later: (() => unknown)[] = [];
  const nextOwn = createRequire(__filename);
  Object.assign(nextOwn("next/cache"), {
    revalidateTag: (tag: string, profile: unknown) => {
      result.did.push(`mark ${tag} ${JSON.stringify(profile)}`);
      result.tags.push(tag);
    },
    revalidatePath: () => {
      throw new Error("Nothing removes a page's old copy.");
    },
  });
  const later1s = globalThis.setTimeout;
  globalThis.setTimeout = ((work: () => void, ms?: number, ...rest: unknown[]) =>
    later1s(work, ms === 1_000 ? 0 : ms, ...rest)) as typeof setTimeout;
  Object.assign(nextOwn("next/server"), { after: (work: () => unknown) => void later.push(work) });

  const studio = studioStandIn(
    (kind) => (!notice.only || notice.only.includes(kind) ? (notice.studio ?? "rows") : "rows"),
    () => notice.docs ?? STUDIO_DOCS,
  );
  let opening = 0;
  globalThis.fetch = async (input, init) => {
    const asked = studio.asked.length;
    const fromStudio = studio.answer(input, init);
    if (studio.asked.length > asked) {
      if (!result.did.some((d) => d.startsWith("read"))) result.firstRead = studio.asked.at(-1)!.next;
      result.did.push(`read ${studio.asked.at(-1)!.kind}`);
    }
    const res = await fromStudio;
    if (res) return res;
    const { origin, pathname } = new URL(String(input));
    if (origin !== ORIGIN) throw new Error(`Nothing here answers ${String(input)}`);
    result.did.push(`open ${pathname}`);
    const first = !result.opened.includes(pathname);
    result.opened.push(pathname);
    result.asks.push({ cache: init?.cache, redirect: init?.redirect, timed: init?.signal instanceof AbortSignal });
    opening++;
    result.atOnce = Math.max(result.atOnce, opening);
    await new Promise((resolve) => setTimeout(resolve, 10));
    opening--;
    const broken = notice.onceOnly && !first ? undefined : notice.broken?.[pathname];
    if (broken === "dropped") throw new TypeError("fetch failed");
    return new Response("a page", {
      status: broken ?? 200,
      headers: { "x-nextjs-cache": notice.copies?.[pathname] ?? "STALE" },
    });
  };

  const { POST } = await import("../../../src/app/api/sanity-webhook/route");
  const results: NoticeResult[] = [];
  for (notice of notices) {
    result = { status: 0, answer: {}, did: [], tags: [], opened: [], atOnce: 0, asks: [], firstRead: null, reports: [] };
    reports.length = 0;
    later.length = 0;
    const body = JSON.stringify(notice.body);
    const key = notice.signed === "wrong" ? "another-secret" : (secret ?? "a-secret");
    const headers = notice.signed === "no" ? undefined : { [SIGNATURE_HEADER_NAME]: await encodeSignatureHeader(body, Date.now(), key) };
    const res = await POST(new Request(`${ORIGIN}/api/sanity-webhook`, { method: "POST", body, headers }));
    result.status = res.status;
    result.answer = await res.json();
    result.did.push(`answer ${res.status}`);
    for (const work of later) await work();
    await flush();
    results.push({ ...result, reports: [...reports] });
  }
  process.stdout.write(`\n${JSON.stringify(results)}`, () => process.exit(0));
}

void main();
