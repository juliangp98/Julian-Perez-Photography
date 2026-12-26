// Prints a questionnaire's question as its form first draws it, given
// FieldRenderer's props as JSON in the first argument. In a process of its
// own, as render-json-ld.tsx is.
import { renderToStaticMarkup } from "react-dom/server";
import FieldRenderer from "../../../src/components/forms/questionnaire/FieldRenderer";

process.stdout.write(
  renderToStaticMarkup(<FieldRenderer slug="portraiture" onChange={() => {}} {...JSON.parse(process.argv[2])} />),
);
