// Draws a plan PDF and prints what stands on each of its pages, with the size
// of the finished file. The first argument names the plan (weddings,
// wedding-films or shoot-plan) and the second gives the answers as JSON, a list
// of them for a plan each, "-" to read that from what's piped in, or "made-up"
// for a whole plan of made-up ones. The shoot plan is given what it says
// (ShootPlan) in place of answers. A third, "pdf", prints the file itself too,
// in base64. The words are read from the pages as
// they were laid out, since a PDF keeps them as glyph numbers. Run with node
// --import tsx.

import { text } from "node:stream/consumers";
import { cloneElement, type ReactElement } from "react";
import { renderToBuffer, type DocumentProps } from "@react-pdf/renderer";
import { WeddingDayPlan } from "../../../src/lib/pdf/wedding-day-plan";
import { ShootPlanPdf } from "../../../src/lib/pdf/shoot-plan";
import { WeddingFilmsPlan } from "../../../src/lib/pdf/wedding-films-plan";
import type { ShootPlan } from "../../../src/lib/shoot-plan-pages";
import { MADE_UP } from "./made-up-plans";

type Answers = Record<string, string | string[]>;

const PLANS = {
  weddings: (answers: Answers) => WeddingDayPlan({ answers }),
  "wedding-films": (answers: Answers) => WeddingFilmsPlan({ answers }),
  "shoot-plan": (plan: unknown) => ShootPlanPdf({ plan: plan as ShootPlan }),
};

// One piece of text on a page: what it says there, where it stands, in points
// from the page's top left, and its size.
export type Placed = { text: string; top: number; left: number; bottom: number; size: number };
export type DrawnPlan = { pages: string[][]; placed: Placed[][]; size: number; pdf?: string };

// A node of the library's own layout, as far as this reads it.
type Laid = {
  type: string;
  box?: { top: number; left: number; height: number };
  style?: { fontSize?: number };
  lines?: { string: string }[];
  children?: Laid[];
};

function textsOf(node: Laid, top = 0, left = 0, out: Placed[] = []): Placed[] {
  const y = top + (node.box?.top ?? 0);
  const x = left + (node.box?.left ?? 0);
  if (node.type !== "TEXT") for (const child of node.children ?? []) textsOf(child, y, x, out);
  else if (node.lines?.length) {
    // Lines that broke at a space keep it; one that broke at a new line doesn't.
    const text = node.lines.map((line) => line.string).reduce((all, line) => all + (/[\s-]$/.test(all) ? "" : " ") + line);
    out.push({ text, top: y, left: x, bottom: y + (node.box?.height ?? 0), size: node.style?.fontSize ?? 0 });
  }
  return out;
}

async function draw(plan: keyof typeof PLANS, answers: Answers, withFile: boolean): Promise<DrawnPlan> {
  let laid: Laid | undefined;
  const onRender = (made: unknown) => (laid = (made as { _INTERNAL__LAYOUT__DATA_: Laid })._INTERNAL__LAYOUT__DATA_);
  const pdf = await renderToBuffer(cloneElement(PLANS[plan](answers) as ReactElement<DocumentProps>, { onRender }));
  if (!pdf.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw new Error("That isn't a PDF.");
  const placed = (laid?.children ?? []).map((page) => textsOf(page));
  return {
    pages: placed.map((page) => page.map(({ text }) => text)),
    placed,
    size: pdf.length,
    ...(withFile ? { pdf: pdf.toString("base64") } : {}),
  };
}

async function main() {
  const [plan, given, file] = process.argv.slice(2) as [keyof typeof PLANS, string, string?];
  const answers: Answers | Answers[] =
    given === "made-up" ? MADE_UP[plan as keyof typeof MADE_UP] : JSON.parse(given === "-" ? await text(process.stdin) : given);
  const drawn: DrawnPlan[] = [];
  for (const one of [answers].flat()) drawn.push(await draw(plan, one, file === "pdf"));
  process.stdout.write(`\n${JSON.stringify(Array.isArray(answers) ? drawn : drawn[0])}`);
}

void main();
