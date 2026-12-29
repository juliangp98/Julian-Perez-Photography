// Opens made-up files as the shoot plan does and prints what came of them:
// pictures redrawn (src/lib/pdf/files.ts), or a whole plan with its files read
// from a stand-in for storage, drawn, and handed back as a PDF
// (src/lib/pdf/plan-files.ts and plan.ts). Nothing leaves this computer. Run
// with node --import tsx.

import "./offline";
import { registerHooks } from "node:module";
import { join } from "node:path";
import * as Sentry from "@sentry/nextjs";
import sharp from "sharp";
import type { PlanFile } from "../../../src/lib/shoot-plan-files";
import type { ShootPlan } from "../../../src/lib/shoot-plan-pages";
import type { PlanFilesSaid } from "../../../src/lib/shoot-plan-pages";
import { FILES, type FileName } from "./made-up-files";

// A file to put on the plan: `stored` by its made-up file, or a name storage
// doesn't have. `slow` is how long reading each takes, in the plan's own clock.
export type FilesAsk =
  | { redraw: { name: FileName; edge: number; least?: number }[] }
  | { plan: { files: (Omit<PlanFile, "stored"> & { stored: { name: string; file: string }[] })[]; slow?: number; draw?: boolean } };

export type Redrawn = { name: FileName; kind: string | null; width: number; height: number; corners: number[][]; hides: string[] } | { name: FileName; kind: string | null; refused: true };
export type FilesOpened = {
  sheets: { title: string; under: string; small?: string; unshown?: string; shape: string; from: "picture" | "pdf" }[];
  pictures: { name: string; captions: string[] }[];
  words: PlanFilesSaid;
  // Every file storage was asked for, and how much of each was read.
  read: { file: string; bytes: number; size: number }[];
  // The most files that were open at one time.
  atOnce: number;
  // How much memory opening them took at its most, in megabytes, over what the
  // process had before.
  grew: number;
  reports: string[];
  pdf?: string;
};

async function redraw({ name, ...size }: Extract<FilesAsk, { redraw: unknown }>["redraw"][number]): Promise<Redrawn> {
  const { fileKind, redrawPicture } = await import("../../../src/lib/pdf/files");
  const bytes = await FILES[name]();
  const kind = fileKind(bytes);
  if (!kind || kind === "pdf") return { name, kind, refused: true };
  try {
    const { jpeg, width, height } = await redrawPicture(bytes, kind, size);
    const { data, info } = await sharp(jpeg).raw().toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number) => [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)];
    const corners = [at(2, 2), at(width - 3, 2), at(2, height - 3)];
    const text = jpeg.toString("latin1");
    return { name, kind, width, height, corners, hides: ["Exif", "HIDDEN", "Apple", "http", "ICC_PROFILE"].filter((word) => text.includes(word)) };
  } catch {
    return { name, kind, refused: true };
  }
}

async function plan(ask: Extract<FilesAsk, { plan: unknown }>["plan"]): Promise<FilesOpened> {
  registerHooks({
    resolve: (name, context, next) =>
      name === "./render" && context.parentURL?.includes("/lib/pdf/plan.ts")
        ? next(join(process.cwd(), "tests/e2e/support/one-renderer.tsx"), context)
        : next(name, context),
  });
  const reports: string[] = [];
  Sentry.init({
    dsn: "https://key@sentry.test/1",
    defaultIntegrations: false,
    sendClientReports: false,
    beforeSend: (event) => {
      reports.push(JSON.stringify(event));
      return null;
    },
  });
  const { openPlanFiles } = await import("../../../src/lib/pdf/plan-files");
  const { drawShootPlan } = await import("../../../src/lib/pdf/plan");
  const { shootPlan } = await import("../../../src/lib/shoot-plan-pages");

  let clock = 0;
  let open = 0;
  let atOnce = 0;
  const asked: FilesOpened["read"] = [];
  const chosen = ask.files.map((file): PlanFile => ({
    ...file,
    stored: file.stored.map(({ name, file: made }) => ({ key: made, url: made, name })),
  }));
  // Made before the clock starts, so only opening them is counted.
  const ready = new Map<string, Buffer>();
  for (const { url } of chosen.flatMap((file) => file.stored)) {
    if (Object.hasOwn(FILES, url) && !ready.has(url)) ready.set(url, await FILES[url as FileName]());
  }
  const most = () => process.resourceUsage().maxRSS / 1024;
  const before = most();
  const opened = await openPlanFiles(chosen, {
    route: "admin/shoot-plan",
    now: () => clock,
    read: async (url) => {
      clock += ask.slow ?? 0;
      const bytes = ready.get(url);
      if (!bytes) return null;
      const entry = { file: url, bytes: 0, size: bytes.length };
      asked.push(entry);
      atOnce = Math.max(atOnce, ++open);
      // In pieces, as a file arrives.
      return {
        contentType: "application/octet-stream",
        stream: new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              if (entry.bytes >= bytes.length) {
                open--;
                return controller.close();
              }
              const piece = new Uint8Array(bytes.subarray(entry.bytes, entry.bytes + 64 * 1024));
              entry.bytes += piece.length;
              controller.enqueue(piece);
            },
            cancel: () => void open--,
          },
          { highWaterMark: 0 },
        ),
      };
    },
  });
  const grew = Math.round(most() - before);
  const words: ShootPlan = shootPlan({
    project: { id: "p", serviceType: "weddings", clientName: "Avery Lane", eventDate: "2027-06-05" },
    full: true,
    made: new Date("2027-06-02T15:00:00Z"),
    files: opened.words,
  });
  const pdf = ask.draw ? await drawShootPlan(words, "admin/shoot-plan", opened) : undefined;
  if (ask.draw && !pdf) throw new Error("The plan couldn't be drawn.");
  await Sentry.flush(2000);
  return {
    sheets: opened.sheets.map(({ title, under, small, unshown, shape, picture }) => ({ title, under, ...(small ? { small } : {}), ...(unshown ? { unshown } : {}), shape, from: picture ? "picture" : "pdf" })),
    pictures: opened.pictures.map(({ name, pictures }) => ({ name, captions: pictures.map((p) => p.caption) })),
    words: opened.words,
    read: asked,
    atOnce,
    grew,
    reports,
    ...(pdf ? { pdf: Buffer.from(pdf).toString("base64") } : {}),
  };
}

async function main() {
  const ask = JSON.parse(process.argv[2]) as FilesAsk;
  const answer = "redraw" in ask ? await sequence(ask.redraw) : await plan(ask.plan);
  process.stdout.write(`\n${JSON.stringify(answer)}`);
}

async function sequence(all: Extract<FilesAsk, { redraw: unknown }>["redraw"]): Promise<Redrawn[]> {
  const done: Redrawn[] = [];
  for (const one of all) done.push(await redraw(one));
  return done;
}

void main();
