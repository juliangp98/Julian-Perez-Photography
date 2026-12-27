import type { Locator, Page } from "@playwright/test";
import { NOT_A_PAGE } from "../support/links";
import { tag } from "../support/page-tags";
import { structured } from "../support/structured-data";
import { slugOf } from "../support/studio-docs";
import { fileOf, publicStudio, type Photo } from "./support/studio";
import { test, expect } from "./support/test";

// What the pages draw from Studio's own documents, as the site was built: the
// photos in their places, the journal, and the picture a shared link shows.
// What's expected is read from those documents (support/studio.ts), so a page
// that fell back on the code's content has none of it. The cards, the galleries
// and the films are in session-cards, viewers and films.spec.ts, how Home's
// photo stands in home.spec.ts, what a photo's crop does in
// ../site-photos.spec.ts, and what a publish changes in publishing.spec.ts.

test.skip(({ isMobile }) => isMobile, "the same at every size");

type Block = { _type: string; style?: string; children?: { text: string }[]; alt?: string; caption?: string };
type Post = { path: string; title: string; excerpt: string; cover: Photo; body: (Block & Partial<Photo>)[] };

const docs = publicStudio();
const held = (_id: string) => docs.find((doc) => doc._id === _id)!;
const photoIn = (_id: string, field: string) => held(_id)[field] as Photo;
const galleryIn = (_id: string) => held(_id).gallery as Photo[];

const HOME = photoIn("siteSettings", "heroImage");
const HEADSHOT = photoIn("aboutPage", "headshotImage");
const WEDDINGS = photoIn("service-weddings", "heroPhoto");

// The posts that are out, newest first.
const POSTS: Post[] = docs
  .filter((doc) => doc._type === "journalPost" && Date.parse(String(doc.publishedAt)) < Date.now())
  .sort((a, b) => Date.parse(String(b.publishedAt)) - Date.parse(String(a.publishedAt)))
  .map((doc) => ({
    path: `/journal/${slugOf(doc)}`,
    title: String(doc.title),
    excerpt: String(doc.excerpt),
    cover: doc.coverImage as Photo,
    body: doc.body as Post["body"],
  }));
const BARN = POSTS.find((post) => post.title === "A Barn in June")!;
const SNOW = POSTS.find((post) => post.title === "First Snow")!;

// The one picture there is this photo, read out by its description.
async function expectPhoto(picture: Locator, photo: Photo, words = photo.alt!) {
  await expect(picture).toHaveAttribute("src", new RegExp(fileOf(photo)));
  await expect(picture).toHaveAttribute("alt", words);
}

test("Home opens on Studio's photo, and has the post marked as featured", async ({ page }) => {
  await page.goto("/");
  const main = page.getByRole("main");
  await expectPhoto(main.locator("img").first(), HOME);

  const latest = main.locator("section").filter({ has: page.getByRole("heading", { name: "Latest story", exact: true }) });
  await expect(latest.getByRole("heading", { level: 3 })).toHaveText(BARN.title);
  await expect(latest.getByText(BARN.excerpt, { exact: true })).toBeVisible();
  await expect(latest.getByRole("link").filter({ hasText: BARN.title })).toHaveAttribute("href", BARN.path);
  await expectPhoto(latest.locator("img"), BARN.cover);
  // Featured too, and newer, but dated ahead.
  expect(await page.content()).not.toContain("Not Out Yet");
});

test("a service has its own photo and Studio's name for it, and no picture without one", async ({ page }) => {
  const main = page.getByRole("main");
  await page.goto("/services/weddings");
  await expectPhoto(main.locator("img"), WEDDINGS);
  await page.goto("/services/engagements-couples");
  await expect(main.getByRole("heading", { level: 1 })).toHaveText("Engagements & Couples");
  await expect(main.locator("img")).toHaveCount(0);
  await page.goto("/services/graduation");
  await expect(main.getByRole("heading", { level: 1 })).toHaveText(String(held("service-graduation").title));
});

test("About has the portrait", async ({ page }) => {
  await page.goto("/about");
  await expectPhoto(page.getByRole("main").locator("img"), HEADSHOT);
});

test("the journal lists the posts that are out, newest first, each with its cover and its page", async ({ page }) => {
  await page.goto("/journal");
  const cards = page.getByRole("main").getByRole("link").filter({ has: page.getByRole("heading", { level: 2 }) });
  expect(POSTS).toHaveLength(3);
  await expect(cards.getByRole("heading")).toHaveText(POSTS.map((post) => post.title));
  for (const [i, post] of POSTS.entries()) {
    await expect(cards.nth(i)).toHaveAttribute("href", post.path);
    // Nobody has described First Snow's cover, so it's read out as the post.
    await expectPhoto(cards.nth(i).locator("img"), post.cover, post.cover.alt ?? post.title);
  }
  expect(SNOW.cover.alt).toBeUndefined();
});

test("a cover that can't be loaded leaves words in its place, and the others stay", async ({ page }) => {
  await page.route((url) => url.href.includes(fileOf(SNOW.cover)), (route) => route.abort());
  await page.goto("/journal");
  const cards = page.getByRole("main").getByRole("link").filter({ has: page.getByRole("heading", { level: 2 }) });
  const snow = cards.filter({ hasText: SNOW.title });
  await expect(snow.getByText("Image unavailable", { exact: true })).toBeVisible();
  await expect(snow.getByRole("img", { name: SNOW.title, exact: true })).toBeVisible();
  await expect(page.getByText("Image unavailable")).toHaveCount(1);
  await expect(cards.locator("img")).toHaveCount(POSTS.length - 1);
});

// Where a page offers to go next.
const nextPlaces = (page: Page) =>
  page
    .getByRole("navigation", { name: "Where to next" })
    .getByRole("link")
    .evaluateAll((links) => links.map((link) => link.getAttribute("href")));

test("a post has the way back over its title, its cover, its body as it was written, the other posts, and where to go next", async ({ page, request }) => {
  await page.goto(BARN.path);
  const article = page.getByRole("article");
  await expect(article.getByRole("heading", { level: 1 })).toHaveText(BARN.title);
  await expectPhoto(article.locator("img").first(), BARN.cover);

  const DRAWN_AS: Record<string, string> = { normal: "P", h2: "H2", blockquote: "BLOCKQUOTE" };
  const body = article.locator("> .prose-journal");
  // Under a photo is the caption typed for it.
  expect(await body.locator("> *").evaluateAll((parts) => parts.map((part) => [part.tagName, part.textContent]))).toEqual(
    BARN.body.map(({ _type, style, children, caption }) =>
      _type === "image" ? ["FIGURE", caption] : [DRAWN_AS[style!], children!.map((part) => part.text).join("")],
    ),
  );
  await expectPhoto(body.locator("img"), BARN.body.find((part) => part._type === "image") as Photo);
  // What a screen reader is told of a photo, and what a post is filed under in
  // Studio, are never printed.
  for (const words of [BARN.cover.alt!, "Tagged", "summer"]) await expect(page.getByRole("main").getByText(words, { exact: true })).toHaveCount(0);
  await expect(body.getByRole("link", { name: "weddings page", exact: true })).toHaveAttribute("href", "/services/weddings");

  const more = page.locator("section").filter({ has: page.getByRole("heading", { name: "More stories", exact: true }) });
  const others = POSTS.filter((post) => post !== BARN);
  await expect(more.getByRole("heading", { level: 3 })).toHaveText(others.map((post) => post.title));
  for (const [i, post] of others.entries()) {
    const link = more.getByRole("link").filter({ has: page.getByRole("heading", { level: 3 }) }).nth(i);
    await expect(link).toHaveAttribute("href", post.path);
  }

  // The way back over its title, told to search engines too, and what comes after.
  const way = article.getByRole("navigation", { name: "Breadcrumb" });
  await expect(way.getByRole("listitem")).toHaveText([/^Journal$/, new RegExp(`${BARN.title}$`)]);
  await expect(way.getByRole("link", { name: "Journal", exact: true })).toHaveAttribute("href", "/journal");
  const [told] = structured(await (await request.get(BARN.path)).text()).BreadcrumbList;
  expect((told.itemListElement as { name: string }[]).map(({ name }) => name)).toEqual(["Journal", BARN.title]);
  await expect(page.getByRole("heading", { name: "Tell me what you’re planning." })).toBeVisible();
  expect(await nextPlaces(page)).toEqual(["/portfolio", "/services", "/journal"]);
});

test("a post that isn't there or isn't out is a missing page that offers the journal first, and any other missing page offers it last", async ({ page }) => {
  const others = ["/portfolio", "/services", "/faq", "/client"];
  for (const [path, places] of [
    ["/journal/not-out-yet", ["/journal", ...others]],
    ["/journal/not-a-story", ["/journal", ...others]],
    [NOT_A_PAGE, [...others, "/journal"]],
  ] as const) {
    expect((await page.goto(path))?.status(), path).toBe(404);
    await expect(page.getByRole("heading", { level: 1 }), path).toHaveText("This page wandered off.");
    expect(await nextPlaces(page), path).toEqual(places);
  }
});

test("a shared link shows the page's own photo, or else the home photo, cut to the size links use", async ({ request }) => {
  const SHOWN: [path: string, photo: Photo][] = [
    ["/", HOME],
    ["/faq", HOME],
    ["/about", HEADSHOT],
    ["/services/weddings", WEDDINGS],
    ["/services/maternity", HOME],
    ["/portfolio/weddings", photoIn("portfolio-weddings", "cover")],
    ["/portfolio/portraiture", galleryIn("portfolio-portraiture")[0]],
    ["/journal", BARN.cover],
    ["/journal/what-to-bring", photoIn("post-what-to-bring", "coverImage")],
  ];
  for (const [path, photo] of SHOWN) {
    const html = await (await request.get(path)).text();
    for (const name of ["og:image", "twitter:image"]) {
      // The tag's words are as they stand in the page.
      const { pathname, searchParams } = new URL(tag(html, name)?.replaceAll("&amp;", "&") ?? "none:");
      expect
        .soft(
          {
            file: pathname.split("/").at(-1),
            ...Object.fromEntries(["w", "h", "fm"].map((key) => [key, searchParams.get(key)])),
            words: tag(html, `${name}:alt`),
          },
          `${path}: ${name}`,
        )
        .toEqual({ file: `${fileOf(photo)}.jpg`, w: "1200", h: "630", fm: "jpg", words: photo.alt });
    }
  }
});
