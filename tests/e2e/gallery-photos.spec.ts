import { test, expect } from "@playwright/test";
import { GENERAL_PLACES, galleryPlaces } from "../../src/lib/closing-places";
import { galleryPhotos, photoLayout, type PhotoLayout } from "../../src/lib/gallery-photos";
import { PHOTO_WIDTH, photoAt, photoFiles } from "../../src/lib/photo-address";
import { nextGallery, searchedName, services } from "../../src/lib/services-data";
import { SITE_URL } from "../../src/lib/site-settings-data";
import { breadcrumbList, imageGallery } from "../../src/lib/structured-data";
import type { PortfolioCategory, SiteImage, VideoEntry } from "../../src/lib/types";

// What a gallery's page is made of, worked out without a page: the photos it
// shows, the files each can be asked for as and where each one stands, the
// gallery and the places it offers next, and what search engines are told of it.

const photo = (name: string, over: Partial<SiteImage> = {}): SiteImage => ({
  src: `https://cdn.example.com/${name}.jpg?w=2400&auto=format`,
  alt: name,
  width: 2400,
  height: 1600,
  blurDataURL: "",
  ...over,
});
const film = (over: Partial<VideoEntry> = {}): VideoEntry => ({
  id: "film",
  title: "A Film",
  source: { kind: "blob", url: "https://example.com/film.mp4" },
  ...over,
});

// ── Which photos ──

test("a cover opens its gallery, unless it's one of the photos already", () => {
  const [one, two, cover] = ["one", "two", "cover"].map((name) => photo(name));
  const shown = (over: Partial<PortfolioCategory>) => galleryPhotos({ images: [], ...over });
  expect(shown({})).toEqual([]);
  expect(shown({ images: [one, two] })).toEqual([one, two]);
  expect(shown({ images: [one, two], coverPhoto: cover })).toEqual([cover, one, two]);
  expect(shown({ coverPhoto: cover })).toEqual([cover]);
  // Already there, it keeps its place, and so it does cropped another way.
  expect(shown({ images: [one, two], coverPhoto: two })).toEqual([one, two]);
  const cropped = photo("two", { src: "https://cdn.example.com/two.jpg?rect=0,200,2400,1200&w=2400&auto=format", height: 1200 });
  expect(shown({ images: [one, two], coverPhoto: cropped })).toEqual([one, two]);
  // Photos exported from Lightroom have no "?".
  const [first, other] = ["/portfolio/weddings/a.jpg", "/portfolio/weddings/b.jpg"].map((src) => photo("exported", { src }));
  expect(shown({ images: [first], coverPhoto: first })).toEqual([first]);
  expect(shown({ images: [first], coverPhoto: other })).toEqual([other, first]);
  // One photo put in twice stays twice, in its order.
  expect(shown({ images: [one, two, one], coverPhoto: cover })).toEqual([cover, one, two, one]);
});

test("a cover stays off a page that has films and no photos, and is the page when no film shows", () => {
  const [one, cover] = [photo("one"), photo("cover")];
  expect(galleryPhotos({ images: [], coverPhoto: cover, videos: [film()] })).toEqual([]);
  expect(galleryPhotos({ images: [one], coverPhoto: cover, videos: [film()] })).toEqual([cover, one]);
  for (const videos of [[], [film({ hidden: true })], [film({ source: null })]]) {
    expect(galleryPhotos({ images: [], coverPhoto: cover, videos })).toEqual([cover]);
  }
});

// ── Which file ──

test("a photo is asked for at another width by that number alone, its crop as it was", () => {
  const plain = "https://cdn.example.com/one.jpg?w=2400&auto=format";
  const cropped = "https://cdn.example.com/one.jpg?rect=0,200,2400,1200&w=2400&auto=format";
  expect(photoAt(plain, 800)).toBe("https://cdn.example.com/one.jpg?w=800&auto=format");
  expect(photoAt(cropped, 1200)).toBe("https://cdn.example.com/one.jpg?rect=0,200,2400,1200&w=1200&auto=format");
  for (const src of [plain, cropped]) expect(photoAt(src, PHOTO_WIDTH)).toBe(src);
  // The site's own files come at one width, and a name with "w=" in it is a name.
  for (const src of ["/portfolio/weddings/a.jpg", "/portfolio/w=2.jpg"]) expect(photoAt(src, 800)).toBe(src);
});

test("a photo's files go up to its own size and never past it, each at its shape", () => {
  const sizes = (width: number, height: number) => photoFiles(photo("one", { width, height })).map((file) => [file.width, file.height]);
  expect(sizes(6000, 4000)).toEqual([[800, 533], [1200, 800], [1600, 1067], [2400, 1600]]);
  expect(sizes(1600, 2400)).toEqual([[800, 1200], [1200, 1800], [1600, 2400]]);
  expect(sizes(1250, 1000)).toEqual([[800, 640], [1200, 960], [1250, 1000]]);
  expect(sizes(700, 500)).toEqual([[700, 500]]);

  const one = photo("one", { width: 6000, height: 4000 });
  expect(photoFiles(one).map((file) => file.src)).toEqual([800, 1200, 1600, 2400].map((width) => photoAt(one.src, width)));
  // The largest is the address the photo already has.
  expect(photoFiles(one).at(-1)!.src).toBe(one.src);
  expect(photoFiles(photo("own", { src: "/portfolio/weddings/a.jpg" }))).toEqual([]);
});

// ── Where each one stands ──

const TALL = { width: 1600, height: 2400 };
const WIDE = { width: 2400, height: 1600 };
const PANORAMA = { width: 3000, height: 1000 };
const PHONE = { width: 900, height: 1600 };

// The page's column on a screen this wide, 1.5rem in from each side and 2.5 from
// 64rem. `rem` is the browser's font size, which the page grows with.
const columnOn = (screen: number, rem: number) => Math.min(screen, 80 * rem) - (screen < 64 * rem ? 3 : 5) * rem;

// How wide each photo of a layout is drawn there, from 40rem up.
function widthsOn(screen: number, layout: PhotoLayout, rem = 16): number[] {
  const column = columnOn(screen, rem);
  if (layout.kind === "columns") {
    const { photoWidth } = screen < 64 * rem ? layout.two : layout.three;
    return layout.photos.map(() => (column * photoWidth) / 100);
  }
  const room = Math.min(column, layout.maxWidth) - 1.25 * rem * (layout.photos.length - 1);
  const total = layout.photos.reduce((sum, { grow }) => sum + grow, 0);
  return layout.photos.map(({ grow }) => (room * grow) / total);
}
const heightsOn = (screen: number, layout: PhotoLayout) => widthsOn(screen, layout).map((width, i) => width / layout.photos[i].shape);

// The width a `sizes` asks for on a screen this wide: its first line that fits.
function asked(sizes: string, screen: number, rem = 16): number {
  const pixels = (length: string) => {
    const amount = parseFloat(length);
    if (length.endsWith("vw")) return (amount * screen) / 100;
    return length.endsWith("rem") ? amount * rem : amount;
  };
  const fits = (line: string) => [...line.matchAll(/min-width: ([^)]+)/g)].every(([, from]) => screen >= pixels(from));
  return pixels(sizes.split(", ").find(fits)!.split(" ").at(-1)!);
}

// Whole pixels, as the drawings give them.
const near = (drawn: number, said: number) => expect(Math.abs(drawn - said), `${drawn}, not ${said}`).toBeLessThan(1);

test("no photos is an empty row", () => {
  expect(photoLayout([])).toEqual({ kind: "row", maxWidth: 0, photos: [] });
});

test("one photo is as large as the page lets it be, and at most 640px tall", () => {
  for (const [size, screen, width, height] of [
    [TALL, 1280, 427, 640],
    [TALL, 768, 427, 640],
    [WIDE, 1280, 960, 640],
    [WIDE, 768, 720, 480],
    [PANORAMA, 1280, 1200, 400],
  ] as const) {
    const layout = photoLayout([size]);
    expect(layout.kind).toBe("row");
    near(widthsOn(screen, layout)[0], width);
    near(heightsOn(screen, layout)[0], height);
  }
});

test("two or three share a row of one height, at most 640px, whatever their shapes", () => {
  const rows: [sizes: { width: number; height: number }[], widths: number[], height: number][] = [
    [[TALL, WIDE], [363, 817], 545],
    [[TALL, TALL], [427, 427], 640],
    [[TALL, TALL, WIDE], [273, 273, 614], 409],
    [[PANORAMA, PHONE], [994, 186], 331],
    // Shapes that add up to less than 1 fill their row too.
    [[{ width: 400, height: 1000 }, { width: 400, height: 1000 }], [256, 256], 640],
  ];
  for (const [sizes, widths, height] of rows) {
    const layout = photoLayout(sizes);
    if (layout.kind !== "row") throw new Error(`${sizes.length} photos in columns`);
    widthsOn(1280, layout).forEach((width, i) => near(width, widths[i]));
    near(heightsOn(1280, layout)[0], height);
    for (const screen of [640, 768, 1024, 1280, 1920]) {
      const heights = heightsOn(screen, layout);
      for (const each of heights) expect(each).toBeCloseTo(heights[0], 6);
      expect(heights[0]).toBeLessThanOrEqual(640.001);
    }
    // Flex items whose shares add up to less than 1 leave part of the row empty.
    expect(layout.photos.reduce((sum, { grow }) => sum + grow, 0)).toBeGreaterThan(1);
  }
});

// Shapes from a phone's to a panorama's, in an order that's the same every run.
function shapes(count: number, seed: number) {
  let at = seed;
  return Array.from({ length: count }, () => {
    at = (at * 48_271) % 2_147_483_647;
    return { width: Math.round(1000 * (9 / 16 + (at / 2_147_483_647) * (3 - 9 / 16))), height: 1000 };
  });
}

test("four or more go under the shortest column, in their order, and the columns end within one photo of each other", () => {
  // Every fault is kept and looked at once: there are some 80,000 places.
  const faults: string[] = [];
  const off = (a: number, b: number) => Math.abs(a - b) > 0.001;
  for (const count of [4, 5, 40, 150]) {
    for (let seed = 1; seed <= 200; seed++) {
      const sizes = shapes(count, seed);
      const layout = photoLayout(sizes);
      if (layout.kind !== "columns") throw new Error(`${count} photos in a row`);
      if (layout.photos.length !== count || layout.photos.some(({ shape }, i) => off(shape, sizes[i].width / 1000))) {
        faults.push(`${count} photos, set ${seed}: not the photos given, in their order`);
      }
      for (const [name, columns, gap] of [["two", 2, 1 / 40], ["three", 3, 1 / 60]] as const) {
        // All of it with the block's width as 1.
        const { height, photoWidth } = layout[name];
        const width = photoWidth / 100;
        const fault = (what: string) => faults.push(`${count} photos, set ${seed}, ${name} columns: ${what}`);
        const ends = Array<number>(columns).fill(-gap);
        let before = 0;
        layout.photos.forEach(({ shape, [name]: place }, i) => {
          const top = (place.top / 100) * height;
          const column = Math.round(place.left / 100 / (width + gap));
          if (off(place.left / 100, column * (width + gap))) fault(`photo ${i + 1} stands between columns`);
          if (off(top, Math.min(...ends) + gap) || off(top, ends[column] + gap)) fault(`photo ${i + 1} isn't under the shortest`);
          if (top < before - 0.001) fault(`photo ${i + 1} starts above the one before it`);
          ends[column] = top + width / shape;
          before = top;
        });
        const tallest = Math.max(...layout.photos.map(({ shape }) => width / shape));
        if (Math.max(...ends) - Math.min(...ends) > tallest + gap + 0.001) fault("one ends more than a photo below another");
        if (off(Math.max(...ends), height)) fault("the block isn't as tall as its photos");
        if (off(columns * width + (columns - 1) * gap, 1)) fault("the columns don't fill it");
      }
    }
  }
  expect(faults).toEqual([]);
});

test("columns that are level but for a pixel of the export fill from the left", () => {
  const sizes = [{ width: 1600, height: 1067 }, { width: 1500, height: 1000 }, WIDE, WIDE, WIDE, WIDE];
  const layout = photoLayout(sizes);
  if (layout.kind !== "columns") throw new Error("six photos in a row");
  const lefts = (name: "two" | "three") => layout.photos.map((p) => Math.round(p[name].left));
  expect(lefts("three")).toEqual([0, 34, 68, 0, 34, 68]);
  expect(lefts("two")).toEqual([0, 51, 0, 51, 0, 51]);
});

test("a photo that doesn't say its size takes a place of its own, and so does one put in twice", () => {
  const none = { width: 0, height: 0 };
  expect(photoLayout([none])).toEqual(photoLayout([WIDE]));
  expect(photoLayout([TALL, { width: undefined, height: undefined } as never])).toEqual(photoLayout([TALL, WIDE]));
  expect(photoLayout([TALL, none, none, WIDE, TALL]).photos.map((p) => p.shape)).toEqual([0.6667, 1.5, 1.5, 1.5, 0.6667]);
});

test("each photo asks for a file at least as wide as it's drawn, whatever the browser's font size, and no wider on a large screen", () => {
  const galleries = [[TALL], [WIDE], [PANORAMA], [TALL, TALL], [TALL, WIDE], [PANORAMA, PHONE], [TALL, TALL, WIDE], shapes(4, 1), shapes(40, 1)];
  for (const sizes of galleries) {
    const layout = photoLayout(sizes);
    // A browser's usual size, and two a visitor can set.
    for (const rem of [16, 20, 32]) {
      for (const screen of [640, 700, 768, 900, 1023, 1024, 1100, 1279, 1280, 1920, 2560]) {
        if (screen < 40 * rem) continue;
        widthsOn(screen, layout, rem).forEach((width, i) => {
          const file = asked(layout.photos[i].sizes, screen, rem);
          expect(file, `${sizes.length} photos, photo ${i + 1} at ${screen}px, font ${rem}px`).toBeGreaterThanOrEqual(width - 0.001);
          if (rem === 16 && screen >= 1280) expect(file).toBeLessThan(width + 1.001);
        });
      }
      // One column until then.
      for (const screen of [390, 40 * rem - 1]) {
        for (const { sizes: line } of layout.photos) expect(asked(line, screen, rem)).toBe(screen);
      }
    }
    for (const { sizes: line } of layout.photos) {
      // The only kind next/image reads.
      expect(line).not.toMatch(/calc|\.\d+vw/);
    }
  }
});

// ── What comes next ──

const gallery = (slug: PortfolioCategory["slug"], over: Partial<PortfolioCategory> = {}): PortfolioCategory => ({
  slug,
  umbrella: "weddings-couples",
  title: slug,
  description: "",
  coverImage: "/portfolio/placeholder.svg",
  images: [],
  ...over,
});

test("the next gallery is the next with work on it, going round, and never the same one", () => {
  const images = [photo("one")];
  const today = [
    gallery("weddings", { images }),
    gallery("engagements-couples"),
    gallery("wedding-films", { videos: [film()] }),
    gallery("maternity"),
    gallery("newborn", { images, hidden: true }),
    gallery("pet", { videos: [film({ hidden: true })] }),
  ];
  const next = (from: string, inOrder = today) => nextGallery(inOrder, from)?.slug;
  expect(next("weddings")).toBe("wedding-films");
  expect(next("wedding-films")).toBe("weddings");
  // An empty one starts from its own place.
  expect(next("engagements-couples")).toBe("wedding-films");
  expect(next("maternity")).toBe("weddings");
  // One that isn't on the list starts from the top.
  expect(next("graduation")).toBe("weddings");
  // The only one with work has none after it, and every other leads to it.
  const alone = [gallery("maternity"), gallery("weddings", { images }), gallery("newborn")];
  expect(next("weddings", alone)).toBeUndefined();
  expect(next("newborn", alone)).toBe("weddings");
  expect(next("weddings", [gallery("weddings"), gallery("newborn")])).toBeUndefined();
  expect(next("weddings", [])).toBeUndefined();
});

const service = (slug: string) => services.find((s) => s.slug === slug)!;

test("a gallery offers its prices, its questionnaire and the next gallery", () => {
  const films = gallery("wedding-films", { title: "Wedding Films", description: "Short films, cut from the whole day." });
  expect(galleryPlaces(service("weddings"), films)).toEqual([
    { title: "Packages and pricing", line: "From $900", href: "/services/weddings" },
    {
      title: "Wedding planning questionnaire",
      line: "Booked or seriously considering? About 30 minutes, saves as you go",
      href: "/questionnaire/weddings",
    },
    { title: "Next gallery: Wedding Films", line: "Short films, cut from the whole day.", href: "/portfolio/wedding-films" },
  ]);
});

test("a place with nothing behind it gives way to one that has, and each is offered once", () => {
  const next = gallery("weddings", { title: "Weddings", description: "Full wedding days." });
  const hrefs = (...given: Parameters<typeof galleryPlaces>) => galleryPlaces(...given).map((place) => place.href);
  // No questionnaire for the service.
  expect(services.filter((s) => hrefs(s, next).includes("/faq")).map((s) => s.slug)).toEqual(["pet", "real-estate", "modeling"]);
  // The service is hidden, so its questionnaire is too.
  expect(hrefs(undefined, next)).toEqual(["/faq", "/portfolio/weddings"]);
  // No other gallery has work.
  expect(hrefs(service("weddings"), undefined)).toEqual(["/services/weddings", "/questionnaire/weddings", "/portfolio"]);
  // No plain price: the service's own line.
  const custom = { ...service("weddings"), packages: [{ name: "Custom", price: "Custom quote", inclusions: [] }] };
  expect(galleryPlaces(custom, next)[0].line).toBe("Your whole day, told honestly.");
  for (const places of [GENERAL_PLACES, galleryPlaces(undefined, undefined), ...services.map((s) => galleryPlaces(s, next))]) {
    expect(new Set(places.map((place) => place.href)).size).toBe(places.length);
    for (const { title, line } of places) expect([title, line]).not.toContain("");
  }
});

// ── What search engines are told ──

// As it reaches the page, where what's undefined is left out.
const written = (data: object) => JSON.parse(JSON.stringify(data));

test("the way to a page is told step by step, the page itself last with no address", () => {
  expect(written(breadcrumbList([{ label: "Portfolio", href: "/portfolio" }, { label: "Weddings" }]))).toEqual({
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Portfolio", item: `${SITE_URL}/portfolio` },
      { "@type": "ListItem", position: 2, name: "Weddings" },
    ],
  });
});

test("a gallery's photos are told one by one, and one nobody has described goes without a description", () => {
  const creator = { "@type": "Person", name: "Julian Perez" };
  const weddings = gallery("weddings", {
    title: "Weddings",
    description: "Full wedding days.",
    images: [
      photo("bouquets", { alt: "Two bouquets on a table" }),
      photo("vows", { alt: "Weddings" }),
      photo("exported", { src: "/portfolio/weddings/a.jpg", alt: "" }),
    ],
  });
  expect(written(imageGallery(weddings, searchedName(weddings)))).toEqual({
    "@context": "https://schema.org",
    "@type": "ImageGallery",
    name: "Weddings Photography",
    description: "Full wedding days.",
    url: `${SITE_URL}/portfolio/weddings`,
    image: [
      {
        "@type": "ImageObject",
        contentUrl: "https://cdn.example.com/bouquets.jpg?w=2400&auto=format",
        description: "Two bouquets on a table",
        creator,
      },
      { "@type": "ImageObject", contentUrl: "https://cdn.example.com/vows.jpg?w=2400&auto=format", creator },
      { "@type": "ImageObject", contentUrl: `${SITE_URL}/portfolio/weddings/a.jpg`, creator },
    ],
  });
});
