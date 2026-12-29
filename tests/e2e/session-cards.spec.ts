import { test, expect } from "@playwright/test";
import { services } from "../../src/lib/services-data";
import { cardRows, plainPrice, startingPrice, workPhoto } from "../../src/lib/session-cards";
import type { Package, PortfolioCategory, ServiceCategory, SiteImage, VideoEntry } from "../../src/lib/types";

// What a card for one kind of session shows, read without a page: where its
// price starts, its picture, and how many stand in a row.

const pkg = (price: string, priceNote?: string): Package => ({ name: "A package", price, priceNote, inclusions: [] });

// ── Where a price starts ──

// Typed out, so a changed price is looked at here, and so is a new service.
const FROM = {
  weddings: "$900",
  "wedding-films": "$2,500",
  "engagements-couples": "$350",
  maternity: "$400",
  newborn: "$350",
  "family-portraits": "$300",
  "family-celebrations": "$500",
  "cultural-milestones": "$550",
  pet: "$300",
  portraiture: "$300",
  graduation: "$250",
  "corporate-headshots": "$250",
  "corporate-community-events": "$800",
  "concerts-performances": "$450",
  "brand-commercial": "$400",
  "real-estate": "$250",
  modeling: "$250",
};

test("every service starts at the lowest price someone pays for one package by itself", () => {
  expect(Object.fromEntries(services.map((s) => [s.slug, startingPrice(s)]))).toEqual(FROM);
});

test("a plain amount is read however it's typed", () => {
  for (const [price, cents] of [
    ["$900", 90_000],
    ["900", 90_000],
    [" $1,400 ", 140_000],
    ["$1,400.50", 140_050],
    ["$900+", 90_000],
    ["from $300", 30_000],
    ["From $300", 30_000],
    ["Starts at $450", 45_000],
    ["Starting at $2,500", 250_000],
    ["Starting at $2,500+", 250_000],
  ] as const) {
    expect(plainPrice(pkg(price)), price).toBe(cents);
  }
});

test("a quote, an added price, a range, a rate and a blank are no starting price", () => {
  for (const price of [
    "Custom quote",
    "By Inquiry",
    "TBD",
    "",
    "$0",
    "+$2,400",
    "+$2,400 added to your photo package",
    "$900 to $1,200",
    "$50/hr",
    "$50 each",
  ]) {
    expect(plainPrice(pkg(price)), price).toBeUndefined();
  }
});

test("a package with a minimum order isn't where a price starts, and one priced by the person is", () => {
  for (const note of [
    "Per person · minimum 5 people",
    "Per listing · Minimum 4 listings/month",
    "Per person, at least 4",
    "5 or more people",
    "For groups of 10+ people",
    "10+ people, 20+ photos each",
    "Minimum 5 people · 20+ photos each",
    "At least 4 people per photo",
    "10+ people in each photo",
  ]) {
    expect(plainPrice(pkg("$150", note)), note).toBeUndefined();
  }
  for (const note of [
    undefined,
    "",
    "Per person",
    "Base (2 graduates) · +$50 per additional graduate",
    // How many photos come back, which is no minimum order.
    "20+ photos",
    "Per person · 40+ fully edited images",
    "At least 20 edited photos",
    "At least 20 fully edited photos",
    "40+ fully edited high-res images",
    "30 or more pictures",
  ]) {
    expect(plainPrice(pkg("$150", note)), note).toBe(15_000);
  }
});

test("a service with no plain price has none to show", () => {
  expect(startingPrice({ packages: [] })).toBeUndefined();
  expect(startingPrice({ packages: [pkg("Custom quote"), pkg("+$2,400"), pkg("$150", "minimum 5 people")] })).toBeUndefined();
  expect(startingPrice({ packages: [pkg("Custom quote"), pkg("$1,100"), pkg("$450.50")] })).toBe("$450.50");
});

test("what Studio leaves empty comes as null, and is no price", () => {
  expect(startingPrice({ packages: null } as unknown as ServiceCategory)).toBeUndefined();
  expect(startingPrice({ packages: [{ ...pkg(""), price: null, priceNote: null }] } as unknown as ServiceCategory)).toBeUndefined();
  expect(plainPrice({ price: "$300", priceNote: null } as unknown as Package)).toBe(30_000);
});

// ── A card's picture ──

const photo = (name: string, over: Partial<SiteImage> = {}): SiteImage => ({
  src: `/photos/${name}.jpg`,
  alt: name,
  width: 1200,
  height: 800,
  blurDataURL: `data:${name}`,
  ...over,
});
const film = (id: string, over: Partial<VideoEntry> = {}): VideoEntry => ({
  id,
  title: id,
  source: { kind: "blob", url: `https://example.com/${id}.mp4` },
  ...over,
});
const gallery = (over: Partial<PortfolioCategory>): Pick<PortfolioCategory, "coverPhoto" | "images" | "videos"> => ({ images: [], ...over });
const youtube = (videoId: string) => ({ source: { kind: "youtube", videoId } as const });

test("a gallery shows the cover picked for it, with or without photos, else its first photo", () => {
  const cover = photo("cover", { focus: "30% 40%" });
  const images = [photo("one"), photo("two")];
  expect(workPhoto(gallery({ coverPhoto: cover, images }))).toMatchObject({ src: cover.src, focus: "30% 40%", blurDataURL: "data:cover" });
  expect(workPhoto(gallery({ coverPhoto: cover }))?.src).toBe(cover.src);
  expect(workPhoto(gallery({ images }))?.src).toBe("/photos/one.jpg");
  // A photo comes before a film, and a cover before both.
  const videos = [film("a", { thumbnail: "/photos/still.jpg" })];
  expect(workPhoto(gallery({ images, videos }))?.src).toBe("/photos/one.jpg");
  expect(workPhoto(gallery({ coverPhoto: cover, videos }))?.src).toBe(cover.src);
});

test("a gallery of films shows the still of the first that has one, in the order its page shows them", () => {
  const still = film("still", { thumbnail: "/photos/still.jpg", thumbnailBlurDataURL: "data:still" });
  const later = film("later", { thumbnail: "/photos/later.jpg" });
  expect(workPhoto(gallery({ videos: [still, later] }))).toEqual({ src: "/photos/still.jpg", blurDataURL: "data:still" });
  expect(workPhoto(gallery({ videos: [still, { ...later, featured: true }] }))?.src).toBe("/photos/later.jpg");
  // A file or a link has no picture of its own, so the next film's is used.
  expect(workPhoto(gallery({ videos: [film("bare", { featured: true }), later] }))?.src).toBe("/photos/later.jpg");
  // YouTube brings its own, with no blur, and a smaller one behind it.
  expect(workPhoto(gallery({ videos: [film("yt", youtube("dQw4w9WgXcQ"))] }))).toEqual({
    src: "https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg",
    blurDataURL: undefined,
    smaller: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
  });
});

test("a gallery with no picture to show has none, whatever else is in it", () => {
  const thumbnail = "/photos/still.jpg";
  expect(workPhoto(gallery({}))).toBeUndefined();
  expect(workPhoto(gallery({ videos: [] }))).toBeUndefined();
  // Films that play, none with a picture.
  expect(workPhoto(gallery({ videos: [film("bare"), film("link", { source: { kind: "link", url: "https://example.com/film" } })] }))).toBeUndefined();
  // A hidden film, and one that can't play, lend no picture.
  expect(workPhoto(gallery({ videos: [film("hidden", { thumbnail, hidden: true }), film("broken", { thumbnail, source: null })] }))).toBeUndefined();
});

// ── The rows ──

test("cards stand in rows of three, with none left alone under a full row", () => {
  const rows = (most: 3 | 4) => Array.from({ length: 13 }, (_, count) => cardRows(count, most));
  expect(rows(3)).toEqual([
    [], [1], [2], [3], [2, 2], [3, 2], [3, 3], [3, 2, 2], [3, 3, 2], [3, 3, 3], [3, 3, 2, 2], [3, 3, 3, 2], [3, 3, 3, 3],
  ]);
  expect(rows(4)).toEqual([
    [], [1], [2], [3], [4], [3, 2], [3, 3], [4, 3], [3, 3, 2], [3, 3, 3], [4, 3, 3], [3, 3, 3, 2], [3, 3, 3, 3],
  ]);
});
