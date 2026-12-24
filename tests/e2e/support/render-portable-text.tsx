// Prints the HTML of a journal post's body, given as JSON in the first
// argument. Playwright compiles JSX for its own use, so a component that has
// to be drawn runs here, in a process of its own.
import { renderToStaticMarkup } from "react-dom/server";
import { PortableText } from "../../../src/components/marketing/PortableText";

process.stdout.write(renderToStaticMarkup(<PortableText value={JSON.parse(process.argv[2])} />));
