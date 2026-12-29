// Narrows a project's rows to what one of the couple reads of them, as the
// portal's pages do (coupleRows in src/lib/messages.ts, a server module), and
// prints what's left. Run with node --import tsx.

import "./offline";
import type { ClientMessage, ClientView } from "../../../src/lib/messages";

export type CoupleRowsInput = { rows: ClientMessage[]; view: ClientView };

async function main() {
  const { rows, view }: CoupleRowsInput = JSON.parse(process.argv[2]);
  const { coupleRows } = await import("../../../src/lib/messages");
  // The rows given stay as they were: the page counts what was sent from them.
  const before = JSON.stringify(rows);
  const shown = coupleRows(rows, view);
  console.log(JSON.stringify({ shown, untouched: JSON.stringify(rows) === before }));
}

void main();
