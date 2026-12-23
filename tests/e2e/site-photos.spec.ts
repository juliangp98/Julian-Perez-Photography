import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test, expect } from "@playwright/test";
import { toSiteImage } from "../../src/lib/content";
import { getSharePicture, pageMetadata, pickSharePhoto, sharePicture } from "../../src/lib/page-metadata";
import { croppedSize, focusInCrop } from "../../src/lib/photo-crop";
import { SITE_URL } from "../../src/lib/site-settings-data";
import type { SiteImage } from "../../src/lib/types";
import type { SanityImageAsset } from "../../src/sanity/types";

// What a photo's crop and focus circle in Studio do to it on the site, and
// which photo a shared link shows. The test site has no Studio, so the photos
// here are made up. Run without a browser or server.

const circle = (x: number, y: number) => ({ x, y, width: 0.3, height: 0.3 });
// As Studio stores a circle nobody has moved.
const UNMOVED = { x: 0.5, y: 0.5, width: 1, height: 1 };
const NO_CROP = { top: 0, bottom: 0, left: 0, right: 0 };

const FILE = "https://cdn.sanity.io/images/example/production/abc123-4000x3000.jpg";
const raw = (over: Partial<SanityImageAsset> = {}): SanityImageAsset => ({
  asset: {
    url: FILE,
    metadata: { lqip: "data:image/jpeg;base64,AAAA", dimensions: { width: 4000, height: 3000, aspectRatio: 4 / 3 } },
  },
  alt: "Two people under a tree",
  ...over,
});
const query = (url?: string) => Object.fromEntries(new URL(url ?? "").searchParams);

const photo = (name: string, over: Partial<SiteImage> = {}): SiteImage => ({
  src: `https://example.com/${name}.jpg`,
  alt: name,
  width: 4000,
  height: 3000,
  blurDataURL: "",
  share: `https://example.com/${name}-share.jpg`,
  ...over,
});

test("the focus circle's middle is measured again on what the crop keeps", () => {
  expect(focusInCrop(circle(0.25, 0.4), undefined), "no crop").toBe("25% 40%");
  expect(focusInCrop(circle(0.25, 0.4), NO_CROP), "a crop that keeps it all").toBe("25% 40%");
  // The crop keeps 0.2 to 0.7 across and 0.1 to 0.9 down.
  const crop = { left: 0.2, right: 0.3, top: 0.1, bottom: 0.1 };
  expect(focusInCrop(circle(0.45, 0.5), crop), "the middle of the crop").toBe("50% 50%");
  expect(focusInCrop(circle(0.3, 0.7), crop)).toBe("20% 75%");
  expect(focusInCrop(circle(1 / 3, 2 / 3), NO_CROP), "to a tenth of a percent").toBe("33.3% 66.7%");
});

test("a focus the crop left out goes to the nearest edge", () => {
  const crop = { left: 0.4, right: 0.2, top: 0.3, bottom: 0.3 };
  expect(focusInCrop(circle(0.1, 0.9), crop)).toBe("0% 100%");
  // A crop with nothing left falls back to the middle.
  expect(focusInCrop(circle(0.1, 0.9), { left: 0.5, right: 0.5, top: 0, bottom: 0 })).toBe("50% 90%");
});

test("a photo with no focus circle, or one nobody has moved, stays centered", () => {
  expect(focusInCrop(undefined, undefined)).toBeUndefined();
  expect(focusInCrop(null, null), "Studio's empty fields arrive as null").toBeUndefined();
  expect(focusInCrop(UNMOVED, { left: 0.4, right: 0, top: 0, bottom: 0.4 })).toBeUndefined();
});

test("a photo's size is what the crop keeps", () => {
  const size = { width: 4000, height: 3000 };
  expect(croppedSize(size)).toEqual(size);
  expect(croppedSize(size, null)).toEqual(size);
  expect(croppedSize(size, NO_CROP)).toEqual(size);
  expect(croppedSize(size, { left: 0.1, right: 0.1, top: 0, bottom: 0.2 })).toEqual({ width: 3200, height: 2400 });
});

test("a Studio photo carries its focus and its share cut, at the address it always had", () => {
  const plain = toSiteImage(raw());
  expect(plain).toMatchObject({ alt: "Two people under a tree", width: 4000, height: 3000 });
  expect(plain?.focus).toBeUndefined();
  // Reviewed alt text is stored by this address.
  expect(query(plain?.src)).toEqual({ w: "2400", auto: "format" });
  // 4:3 cut to 1200x630 across the middle.
  expect(query(plain?.share)).toEqual({ rect: "0,450,4000,2100", w: "1200", h: "630", fit: "crop", fm: "jpg" });

  const set = toSiteImage(raw({ hotspot: circle(0.2, 0.3), crop: { left: 0.1, right: 0.1, top: 0, bottom: 0.2 } }));
  expect(set).toMatchObject({ width: 3200, height: 2400, focus: "12.5% 37.5%" });
  expect(query(set?.src)).toEqual({ rect: "400,0,3200,2400", w: "2400", auto: "format" });
  // 1680 tall, around the circle's middle at 900.
  expect(query(set?.share)).toMatchObject({ rect: "400,60,3200,1680", w: "1200", h: "630" });

  const low = toSiteImage(raw({ hotspot: circle(0.5, 0.95) }));
  expect(query(low?.share).rect, "a circle by the edge keeps the cut on the photo").toBe("0,900,4000,2100");

  expect(toSiteImage(undefined)).toBeNull();
  expect(toSiteImage({ alt: "Its file was deleted" })).toBeNull();
});

test("a shared link shows the page's photo, then the Share photo, the home photo and the Weddings cover", async () => {
  const own = photo("own");
  const shareImage = photo("share");
  const heroImage = photo("home");
  let reads = 0;
  const cover = async () => {
    reads += 1;
    return photo("weddings");
  };
  expect(await pickSharePhoto(own, { shareImage, heroImage }, cover)).toBe(own);
  expect(await pickSharePhoto(null, { shareImage, heroImage }, cover)).toBe(shareImage);
  expect(await pickSharePhoto(undefined, { heroImage }, cover)).toBe(heroImage);
  expect(reads, "the cover isn't read while another photo stands").toBe(0);
  expect(await pickSharePhoto(undefined, {}, cover)).toMatchObject({ alt: "weddings" });
  expect(await pickSharePhoto(undefined, {}, async () => undefined)).toBeUndefined();
});

test("the picture is the share cut, or the whole photo at its full address", () => {
  expect(sharePicture(photo("own"))).toEqual({
    url: "https://example.com/own-share.jpg",
    width: 1200,
    height: 630,
    alt: "own",
  });
  // A photo from /public: no cut, so no size is claimed for it.
  expect(sharePicture(photo("own", { src: "/portfolio/weddings/01.jpg", alt: "", share: undefined }))).toEqual({
    url: `${SITE_URL}/portfolio/weddings/01.jpg`,
    alt: undefined,
  });
});

test("a page's metadata names its own address, and its picture everywhere a link is read", async () => {
  const picture = { url: "https://example.com/own-share.jpg", width: 1200, height: 630, alt: "own" };
  const meta = await pageMetadata({
    path: "/services/weddings",
    title: "Weddings · Pricing",
    description: "Full days.",
    image: photo("own"),
  });
  const url = `${SITE_URL}/services/weddings`;
  expect(meta).toEqual({
    title: "Weddings · Pricing",
    description: "Full days.",
    alternates: { canonical: url },
    openGraph: {
      siteName: "Julian Perez Photography",
      locale: "en_US",
      type: "website",
      title: "Weddings · Pricing",
      description: "Full days.",
      images: [picture],
      url,
    },
    twitter: {
      card: "summary_large_image",
      title: "Weddings · Pricing",
      description: "Full days.",
      images: [picture],
    },
  });
  // Left out rather than set to nothing, which would drop the layout's own.
  expect(meta).not.toHaveProperty("robots");
});

test("with no photo anywhere the picture is left out, and the extras go through", async () => {
  expect(await getSharePicture()).toBeUndefined();
  const form = await pageMetadata({
    path: "/questionnaire/weddings",
    title: "Weddings",
    description: "Your day.",
    robots: { index: false, follow: true },
  });
  expect(form.robots).toEqual({ index: false, follow: true });
  expect(form.openGraph).not.toHaveProperty("images");
  expect(form.twitter).toEqual({ card: "summary", title: "Weddings", description: "Your day." });

  const post = await pageMetadata({
    path: "/journal/a-day-in-may",
    title: "A day in May",
    description: "Notes.",
    article: { publishedTime: "2026-05-02T12:00:00Z" },
  });
  expect(post.openGraph).toMatchObject({ type: "article", publishedTime: "2026-05-02T12:00:00Z" });

  const home = await pageMetadata({ path: "/", title: "Home", description: "Hello." });
  expect(home.alternates?.canonical).toBe(SITE_URL);
});

test("a service card's photo is asked for at the width it's drawn: the whole of a phone, less on a wider screen", async () => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "tests/e2e/support/render-service-cards.tsx"],
    { timeout: 30_000, env: { ...process.env, NODE_ENV: "production" } },
  );
  const pages: Record<string, string> = JSON.parse(stdout);
  expect(Object.keys(pages)).toEqual(["home", "services"]);
  for (const [page, html] of Object.entries(pages)) {
    const sizes = [...html.matchAll(/<img[^>]*\bsizes="([^"]*)"/g)].map((m) => m[1]);
    expect(sizes, page).toEqual(["(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"]);
  }
});
