// Draws plan PDFs for the specs, in a process of its own (render-plan.tsx), and
// reads how their pages break.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect } from "@playwright/test";
import type { ShootPlan } from "../../../src/lib/shoot-plan-pages";
import type { DrawnPlan, Placed } from "./render-plan";

export type CouplesPlan = "weddings" | "wedding-films";
export type Answers = Record<string, string | string[]>;

// A PDF for each of what's given, in order. `file` keeps the PDFs too.
export async function drawAll(plan: CouplesPlan, answers: Answers[], file?: boolean): Promise<DrawnPlan[]>;
export async function drawAll(plan: "shoot-plan", plans: ShootPlan[], file?: boolean): Promise<DrawnPlan[]>;
export async function drawAll(plan: string, given: unknown[], file = false): Promise<DrawnPlan[]> {
  const drawing = promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "tests/e2e/support/render-plan.tsx", plan, "-", ...(file ? ["pdf"] : [])],
    { timeout: 100_000, maxBuffer: 64 * 1024 * 1024 },
  );
  // Many plans are more than Linux takes as one argument.
  drawing.child.stdin?.end(JSON.stringify(given));
  const { stdout } = await drawing;
  const plans = JSON.parse(stdout.trim().split("\n").at(-1)!) as DrawnPlan[];
  // The fonts are in the file, so it's never a bare page.
  for (const { size } of plans) expect(size).toBeGreaterThan(5000);
  return plans;
}

// The line after a label, or undefined when the label isn't on the page.
export const after = (page: string[], label: string) => (page.includes(label) ? page[page.indexOf(label) + 1] : undefined);

// Text as it was given: where a tag keeps to one line, its spaces don't break.
export const plain = (text: string) => text.replaceAll("\u00a0", " ");

export const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

// Where a page's words end: its height less the margin at its foot.
const FOOT = 744;
export const isFoot = (t: Placed) => t.size === 9;

// What's wrong with how a plan's pages break: words past the foot, a page with
// nothing on it, or a title or a label with nothing under or beside it. A
// couple's plan has a cover, which has no foot. `names` are lines as big as
// what's read that stand over something, as a title does.
export function badBreaks({ placed }: DrawnPlan, { cover = true, names = [] }: { cover?: boolean; names?: string[] } = {}): string[] {
  const first = cover ? 1 : 0;
  return placed.slice(first).flatMap((page, i) => {
    const words = page.filter((t) => !isFoot(t) && t.text.trim());
    const on = `page ${i + first + 1}`;
    const isName = (t: Placed) => t.size !== 11 || names.includes(plain(t.text));
    const read = words.filter((t) => t.size === 11 && !names.includes(plain(t.text)));
    // A title may stand over another, or over the name of a list.
    const under = (t: Placed) => (t.size >= 18 ? words.filter((r) => r !== t && r.size !== 24) : names.includes(plain(t.text)) ? words : read);
    const room = (t: Placed) => (t.size >= 18 ? 60 : 24);
    const stands = (t: Placed) =>
      under(t).some((r) => (r.left > t.left && Math.abs(r.top - t.top) < 3) || (r.top > t.top && r.top - t.bottom < room(t)));
    return [
      ...(words.length ? [] : [`${on} is empty`]),
      ...words.filter((t) => t.bottom > FOOT + 1).map((t) => `${on}: "${t.text.slice(0, 40)}" goes past the foot`),
      // The timeline's two column names stand over its rows.
      ...words.filter((t) => isName(t) && !["Event", "Time"].includes(t.text) && !stands(t)).map((t) => `${on}: "${t.text}" stands alone`),
    ];
  });
}
