// Draws one plan PDF from the answers given as JSON in the second argument
// (the first names the plan: weddings or wedding-films), and prints the words
// on each of its pages with the size of the finished file. The words are read
// from the document itself, since a PDF keeps them as glyph numbers. Run with
// node --import tsx.

import { isValidElement, type FunctionComponent, type ReactElement, type ReactNode } from "react";
import { renderToBuffer, type DocumentProps } from "@react-pdf/renderer";
import { WeddingDayPlan } from "../../../src/lib/pdf/wedding-day-plan";
import { WeddingFilmsPlan } from "../../../src/lib/pdf/wedding-films-plan";

const PLANS = { weddings: WeddingDayPlan, "wedding-films": WeddingFilmsPlan };

type Drawn = ReactElement<{ children?: ReactNode }>;

// Every block of text under a node, each as one string, page by page.
function pagesOf(node: ReactNode, pages: string[][] = []): string[][] {
  if (Array.isArray(node)) for (const child of node) pagesOf(child, pages);
  if (!isValidElement(node)) return pages;
  const { type, props } = node as Drawn;
  if (typeof type === "function") return pagesOf((type as FunctionComponent)(props) as ReactNode, pages);
  if (type === "PAGE") pages.push([]);
  if (type === "TEXT") pages.at(-1)!.push([props.children].flat(9).join(""));
  else pagesOf(props.children, pages);
  return pages;
}

async function main() {
  const Plan = PLANS[process.argv[2] as keyof typeof PLANS];
  const answers = JSON.parse(process.argv[3]);
  const pdf = await renderToBuffer((<Plan answers={answers} />) as ReactElement<DocumentProps>);
  if (!pdf.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw new Error("That isn't a PDF.");
  process.stdout.write(JSON.stringify({ pages: pagesOf(<Plan answers={answers} />), size: pdf.length }));
}

void main();
