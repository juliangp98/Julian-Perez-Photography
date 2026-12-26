import { test as base, expect } from "@playwright/test";

// The public specs' `test`. No page reaches past this computer: each picture is
// answered here with a made-up one, and any other outside address (the booking
// calendar, the galleries, a film's player, Google's tag) with nothing.
//
// The site's own picture route is answered too. Left alone it would have the
// server fetch the original from Studio, which no rule in the browser stops.

const THIS_COMPUTER = new Set(["localhost", "127.0.0.1"]);

// A plain picture of the size its address names, as Studio's do
// (...-1600x1067.jpg), so a photo takes the room on the page it really would.
function madeUpPicture(address: string) {
  const [, width, height] = /-(\d+)x(\d+)\.\w+/.exec(address) ?? ["", "1600", "1067"];
  return {
    contentType: "image/svg+xml",
    body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#a39a8c"/></svg>`,
  };
}

export const test = base.extend<{ nothingOutside: void }>({
  nothingOutside: [
    async ({ context }, provide) => {
      // The route added last is asked first, and a spec's own page.route
      // before any of these.
      await context.route(
        (url) => !THIS_COMPUTER.has(url.hostname),
        (route) => route.fulfill({ body: "" }),
      );
      for (const pictures of ["https://cdn.sanity.io/**", "**/_next/image**"]) {
        await context.route(pictures, (route) => route.fulfill(madeUpPicture(route.request().url())));
      }
      await provide();
    },
    { auto: true },
  ],
});

export { expect };
