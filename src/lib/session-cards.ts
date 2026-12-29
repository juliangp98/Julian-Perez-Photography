// What a card for one kind of session shows (Home, Services, Portfolio, Plan
// your session): the price it starts from, its picture, and how many cards
// stand in a row. Pure, and it imports by relative path only, so a spec reads
// it without the site.

import { filmPicture, shownFilms, smallerStill } from "./film-view";
import { formatDollars, parseDollars } from "./money";
import type { Package, PortfolioCategory, ServiceCategory, SiteImage } from "./types";

// ── Where a price starts ──

// A note that says the price is one of several bought together, so nobody pays
// it alone: "minimum 5 people", "at least 4", "5 or more", "10+ people". A count
// of the photos that come back ("20+ fully edited photos") isn't one, and one of
// the people in them ("10+ people per photo") is.
const MINIMUM = /\bminimum\b|(?:\bat least\b|\bor more\b|\b\d+\+)(?!(?:\s+(?!people\b|per\b)[\w-]+){0,3}\s+(?:photo|image|picture)s?\b)/i;

// The one amount a package costs by itself, in cents. Undefined for a quote, a
// price added to another package ("+$2,400 added to your photo package"), a
// range, a rate, and a package with a minimum order.
export function plainPrice({ price, priceNote }: Pick<Package, "price" | "priceNote">): number | undefined {
  if (MINIMUM.test(priceNote ?? "")) return undefined;
  const amount = (price ?? "")
    .trim()
    .replace(/^(?:starting at|starts at|from)\s+/i, "")
    .replace(/\+$/, "");
  return parseDollars(amount).cents ?? undefined;
}

// What a service starts at ("$900"): its lowest plain price, or undefined when
// it has none. A price that can't be read is left out, which can only make this
// higher. A minimum order worded in a way MINIMUM misses would make it too low,
// so Studio's help for the price note says to write "minimum".
export function startingPrice({ packages }: Pick<ServiceCategory, "packages">): string | undefined {
  const plain = (packages ?? []).flatMap((p) => plainPrice(p) ?? []);
  return plain.length ? formatDollars(Math.min(...plain)) : undefined;
}

// ── A card's picture ──

// A blur that's empty or absent means there is none to show. `smaller` is what
// to show when the picture itself can't be had (smallerStill in film-view.ts).
export type CardPhoto = Pick<SiteImage, "src" | "focus"> & { blurDataURL?: string; smaller?: string };

// The picture a kind of session shows: the cover picked in Studio, its first
// photo, or the still of its first film that has one. Undefined is a plain card.
//
// `showsWork` (services-data.ts) asks something else, whether the gallery's own
// page has work on it, which is what lets an email link it. A film with no
// picture is work on that page and a plain card here.
export function workPhoto(p: Pick<PortfolioCategory, "coverPhoto" | "images" | "videos">): CardPhoto | undefined {
  const photo = p.coverPhoto ?? p.images[0];
  if (photo) return photo;
  for (const film of shownFilms(p.videos)) {
    const src = filmPicture(film);
    if (src) return { src, blurDataURL: film.thumbnailBlurDataURL, smaller: smallerStill(film) };
  }
  return undefined;
}

// ── The rows ──

// How many cards stand in each row on a wide screen, first row first. Rows of
// three, and no card left alone under a full row: two share the last one, and
// where one would be over, four stand together (`most` 4) or as two and two.
export function cardRows(count: number, most: 3 | 4): number[] {
  if (count < 2) return count === 1 ? [1] : [];
  const threes = (cards: number) => Array<number>(cards / 3).fill(3);
  if (count % 3 === 0) return threes(count);
  if (count % 3 === 2) return [...threes(count - 2), 2];
  return most === 4 ? [4, ...threes(count - 4)] : [...threes(count - 4), 2, 2];
}
