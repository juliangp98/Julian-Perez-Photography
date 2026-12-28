// Prints the HTML of a journal post's body, given as JSON in the first
// argument. Playwright compiles JSX for its own use, so a component that has
// to be drawn runs here, in a process of its own.
import { renderToStaticMarkup } from "react-dom/server";

async function main() {
  // Before it's imported: a photo's address is made from these two.
  process.env.NEXT_PUBLIC_SANITY_PROJECT_ID = "e2eproject";
  process.env.NEXT_PUBLIC_SANITY_DATASET = "made-up";
  const { PortableText } = await import("../../../src/components/marketing/PortableText");
  process.stdout.write(renderToStaticMarkup(<PortableText value={JSON.parse(process.argv[2])} />));
}

void main();
