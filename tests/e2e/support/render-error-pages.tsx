// Draws the page for something that broke, the portal's and the hub's own, and the
// last-resort one that stands in for the whole site, and prints their HTML as a
// JSON list. None can be reached by an address. Run with node --import tsx.

import { renderToStaticMarkup } from "react-dom/server";
import HubError from "../../../src/app/admin/error";
import RouteError from "../../../src/app/error";
import GlobalError from "../../../src/app/global-error";
import PortalError from "../../../src/app/portal/error";

const props = { error: new Error("Made up"), retry: () => {} };
const pages = [<RouteError key="page" {...props} />, <GlobalError key="site" {...props} />, <PortalError key="portal" {...props} />, <HubError key="hub" {...props} />];
process.stdout.write(JSON.stringify(pages.map((page) => renderToStaticMarkup(page))));
