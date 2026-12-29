// Draws a service's collections as the hub lists them and prints the HTML. The
// service comes in the first argument, as JSON: the catalog in code has a group
// on every package of a service that uses groups, and Studio needn't. Run with
// node --import tsx.

import { renderToStaticMarkup } from "react-dom/server";
import ServiceCollections from "../../../src/components/admin/ServiceCollections";

const service: Parameters<typeof ServiceCollections>[0]["service"] = JSON.parse(process.argv[2]);
process.stdout.write(renderToStaticMarkup(<ServiceCollections service={service} />));
