import { test, expect } from "./support/test";
import { publicPages } from "./support/pages";
import { PICTURE_SIZES, PUBLIC_ROUTES, onRoute, pictureSet, takePicture, type PictureSize } from "../support/pictures";

// The public pages' half of npm run pictures, over the stand-in Studio, once
// for each size's project.

test.skip(!pictureSet(), "pictures are taken only when PICTURES names a set (npm run pictures)");

test("a picture of every public page", async ({ page, request }, testInfo) => {
  // One test over every page of the site.
  test.setTimeout(20 * 60_000);
  const size = testInfo.project.name as PictureSize;
  expect(Object.keys(PICTURE_SIZES), "the project is named for a picture size").toContain(size);
  await page.setViewportSize(PICTURE_SIZES[size]);
  await page.emulateMedia({ reducedMotion: "reduce" });

  const paths = await publicPages(request);
  for (const path of paths) {
    const name = path === "/" ? "home" : path.slice(1).replace(/[^a-z0-9]+/gi, "-");
    try {
      await page.goto(path);
      await takePicture(page, "public", name, size);
    } catch (err) {
      // The other pages are still taken; this one reads as missing.
      expect.soft(String(err), path).toBe("");
    }
  }
  for (const route of PUBLIC_ROUTES) {
    expect.soft(paths.some((path) => onRoute(route, path)), `no address of ${route} was pictured`).toBe(true);
  }
});
