// Draws the block that closes a public page and prints its HTML, once for each
// set of props in the first argument, a JSON list. No page has the block's
// every shape. Run with node --import tsx.

import { renderToStaticMarkup } from "react-dom/server";
import ClosingBlock from "../../../src/components/marketing/ClosingBlock";

const each: Parameters<typeof ClosingBlock>[0][] = JSON.parse(process.argv[2]);
process.stdout.write(JSON.stringify(each.map((props) => renderToStaticMarkup(<ClosingBlock {...props} />))));
