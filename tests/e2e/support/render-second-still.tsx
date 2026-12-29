// Draws a film's picture (components/marketing/FilmStill) as it is once its large
// still has failed, and prints the HTML. Run with node --import tsx, under the
// NODE_ENV to draw it in: in development next/image checks what it's given.

import { createRequire } from "node:module";
import { ImageConfigContext } from "next/dist/shared/lib/image-config-context.shared-runtime";
import { imageConfigDefault } from "next/dist/shared/lib/image-config";
import { renderToStaticMarkup } from "react-dom/server";

const [large, smaller] = ["maxresdefault", "hqdefault"].map((name) => `https://i.ytimg.com/vi/abcdefghijk/${name}.jpg`);

// A picture fails only in a browser, so the one state that says so, which starts
// out undefined, starts as if it had.
const react = createRequire(__filename)("react") as { useState: (first?: unknown) => unknown };
const { useState: start } = react;
react.useState = (first) => start(first === undefined ? large : first);

async function main() {
  const { default: FilmStill } = await import("../../../src/components/marketing/FilmStill");
  // YouTube's pictures are allowed, as next.config.ts has it.
  const settings = { ...imageConfigDefault, remotePatterns: [{ hostname: "i.ytimg.com" }] };
  process.stdout.write(
    renderToStaticMarkup(
      <ImageConfigContext.Provider value={settings}>
        <FilmStill src={large} smaller={smaller} alt="" sizes="100vw" className="object-cover" style={{ objectPosition: "50% 20%" }} />
      </ImageConfigContext.Provider>,
    ),
  );
}

void main();
