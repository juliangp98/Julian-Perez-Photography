// Draws "Planning something more?" (components/marketing/PlanningMore) and
// prints its HTML, once for each set of props in the first argument, a JSON
// list. Run with node --import tsx.

import { renderToStaticMarkup } from "react-dom/server";
import PlanningMore from "../../../src/components/marketing/PlanningMore";

const each: Omit<Parameters<typeof PlanningMore>[0], "className">[] = JSON.parse(process.argv[2]);
process.stdout.write(JSON.stringify(each.map((props) => renderToStaticMarkup(<PlanningMore {...props} className="" />))));
