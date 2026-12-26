import type { Locator } from "@playwright/test";
import { tag } from "../support/page-tags";
import { slugOf } from "../support/studio-docs";
import { publicStudio } from "./support/studio";
import { test, expect } from "./support/test";

// What the pages draw from Studio's own documents, as the site was built: the
// photos in their places, the journal, and the picture a shared link shows.
// What's expected is read from those documents (support/studio.ts), so a page
// that fell back on the code's content has none of it. The cards, the galleries
// and the films are in session-cards, viewers and films.spec.ts, what a photo's
// crop does in ../site-photos.spec.ts, and what a publish changes in
// publishing.spec.ts.

test.skip(({ isMobile }) => isMobile, "the same at every size");

type Photo = { asset: { _ref: string }; alt?: string };
type Block = { _type: string; style?: string; children?: { text: string }[]; alt?: string };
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

// A photo is known by its file's name, which is in every address made from it,
// the site's own picture route's included.
const fileOf = (photo: Photo) => photo.asset._ref.replace(/^image-|-jpg$/g, "");

// The one picture there is this photo, read out by its description.
async function expectPhoto(picture: Locator, photo: Photo, words = photo.alt!) {
  await expect(picture).toHaveAttribute("src", new RegExp(fileOf(photo)));
  await expect(picture).toHaveAttribute("alt", words);
}

test("Home opens on Studio's photo, kept on its focus, and has the post marked as featured", async ({ page }) => {
  await page.goto("/");
  const main = page.getByRole("main");
  const hero = main.locator("section").filter({ has: page.getByRole("heading", { level: 1 }) }).locator("img");
  await expectPhoto(hero, HOME);
  await expect(hero).toHaveCSS("object-position", "60% 40%");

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

test("About has the headshot, then the other photo", async ({ page }) => {
  await page.goto("/about");
  const pictures = page.getByRole("main").locator("img");
  await expect(pictures).toHaveCount(2);
  await expectPhoto(pictures.nth(0), HEADSHOT);
  await expectPhoto(pictures.nth(1), galleryIn("aboutPage")[0]);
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

test("a post has its cover, then its body as it was written, then the other posts", async ({ page, request }) => {
  await page.goto(BARN.path);
  const article = page.getByRole("article");
  await expect(article.getByRole("heading", { level: 1 })).toHaveText(BARN.title);
  const cover = article.locator("> figure");
  await expectPhoto(cover.locator("img"), BARN.cover);
  await expect(cover.locator("figcaption")).toHaveText(BARN.cover.alt!);

  const DRAWN_AS: Record<string, string> = { normal: "P", h2: "H2", blockquote: "BLOCKQUOTE" };
  const body = article.locator("> .prose-journal");
  // A photo's own words are its caption.
  expect(await body.locator("> *").evaluateAll((parts) => parts.map((part) => [part.tagName, part.textContent]))).toEqual(
    BARN.body.map(({ _type, style, children, alt }) =>
      _type === "image" ? ["FIGURE", alt] : [DRAWN_AS[style!], children!.map((part) => part.text).join("")],
    ),
  );
  await expectPhoto(body.locator("img"), BARN.body.find((part) => part._type === "image") as Photo);
  await expect(body.getByRole("link", { name: "weddings page", exact: true })).toHaveAttribute("href", "/services/weddings");

  const more = article.locator("section").filter({ has: page.getByRole("heading", { name: "More stories", exact: true }) });
  const others = POSTS.filter((post) => post !== BARN);
  await expect(more.getByRole("heading", { level: 3 })).toHaveText(others.map((post) => post.title));
  for (const [i, post] of others.entries()) {
    const link = more.getByRole("link").filter({ has: page.getByRole("heading", { level: 3 }) }).nth(i);
    await expect(link).toHaveAttribute("href", post.path);
  }

  for (const path of ["/journal/not-out-yet", "/journal/not-a-story"]) {
    expect((await request.get(path)).status(), path).toBe(404);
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
