// Prints a questionnaire's question as its form first draws it, given
// FieldRenderer's props as JSON in the first argument. In a process of its
// own, as render-json-ld.tsx is.
import { createRequire } from "node:module";
import { renderToStaticMarkup } from "react-dom/server";

// The calendar brings its stylesheet along, which only a bundler can read. It
// is skipped before the renderer loads, so the renderer isn't imported above.
createRequire(__filename).extensions[".css"] = () => {};

import("../../../src/components/forms/questionnaire/FieldRenderer").then(({ default: FieldRenderer }) =>
  process.stdout.write(
    renderToStaticMarkup(<FieldRenderer slug="portraiture" onChange={() => {}} {...JSON.parse(process.argv[2])} />),
  ),
);
