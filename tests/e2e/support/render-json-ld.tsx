// Prints the tag JsonLd writes for the object given as JSON in the first
// argument. Playwright compiles JSX for its own use, so a component that has
// to be drawn runs here, in a process of its own.
import { renderToStaticMarkup } from "react-dom/server";
import JsonLd from "../../../src/components/JsonLd";

process.stdout.write(renderToStaticMarkup(<JsonLd data={JSON.parse(process.argv[2])} />));
