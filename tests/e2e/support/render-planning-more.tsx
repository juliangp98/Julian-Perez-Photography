// Draws "Planning something more?" (components/marketing/PlanningMore) and
// prints its HTML, once for each set of props in the JSON list piped in. Run with
// node --import tsx.

import { text } from "node:stream/consumers";
import { renderToStaticMarkup } from "react-dom/server";
import PlanningMore from "../../../src/components/marketing/PlanningMore";

async function main() {
  const each: Omit<Parameters<typeof PlanningMore>[0], "className">[] = JSON.parse(await text(process.stdin));
  process.stdout.write(JSON.stringify(each.map((props) => renderToStaticMarkup(<PlanningMore {...props} className="" />))));
}

void main();
