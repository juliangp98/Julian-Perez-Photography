// Draws the page for something that broke, and the last-resort one that stands in
// for the whole site, and prints their HTML as a JSON list. Neither can be
// reached by an address. Run with node --import tsx.

import { renderToStaticMarkup } from "react-dom/server";
import RouteError from "../../../src/app/error";
import GlobalError from "../../../src/app/global-error";

const props = { error: new Error("Made up"), retry: () => {} };
const pages = [<RouteError key="page" {...props} />, <GlobalError key="site" {...props} />];
process.stdout.write(JSON.stringify(pages.map((page) => renderToStaticMarkup(page))));
