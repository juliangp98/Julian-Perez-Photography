// Draws the hub's line for the pages with no photos and prints its HTML, once
// for each list of pages in the first argument, a JSON list. Run with
// node --import tsx.

import { renderToStaticMarkup } from "react-dom/server";
import PagesWithoutPhotos from "../../../src/components/admin/PagesWithoutPhotos";

const each: Parameters<typeof PagesWithoutPhotos>[0]["pages"][] = JSON.parse(process.argv[2]);
process.stdout.write(JSON.stringify(each.map((pages) => renderToStaticMarkup(<PagesWithoutPhotos pages={pages} />))));
