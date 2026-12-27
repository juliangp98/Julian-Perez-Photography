import SessionCard, { type SessionCardWords } from "@/components/marketing/SessionCard";
import { cardRows } from "@/lib/session-cards";

// A list of kinds of session, as rows of cards: Home, Services, Portfolio and
// Plan your session. It works out each card's width and its photo's from how
// many there are, so a page gives the words alone. The cards stand in the page
// in the order they're seen, which is the order Tab takes.
//
//   shape="banner"  a list of services: his order, a photo cut wide and low
//   shape="tall"    a list of galleries: the ones with a photo first, tall, and
//                   the plain ones in rows of their own under them. One photo
//                   alone takes half the row, never a wide strip, with up to
//                   three plain cards stacked beside it.
//
// On a phone it's one column, and on a tablet two. `opens` is for the first list
// on a page whose photos are in view as it opens: the first three are asked for
// at once, the very first ahead of everything.

// By how many share a row on a wide screen. Four wait for a screen wide enough
// for a card's foot to stay on one line, and are two and two until then.
const ACROSS: Record<number, string> = {
  1: "lg:col-span-12",
  2: "lg:col-span-6",
  3: "lg:col-span-4",
  4: "lg:col-span-6 xl:col-span-3",
};

// The lone photo card, by how many stand beside it.
const STACKED: Record<number, string> = { 2: "lg:row-span-2", 3: "lg:row-span-3" };

const across = (rows: number[]) => rows.flatMap((n) => Array<number>(n).fill(n));

// A list's cards with the number each shares its row with. On a tablet the last
// of an odd list has a row to itself.
function placed(cards: SessionCardWords[], inRow: number[]) {
  return cards.map((card, i) => {
    const alone = i === cards.length - 1 && cards.length % 2 === 1;
    // A photo is never stretched over a whole row.
    const share = inRow[i] === 1 && card.photo ? 2 : inRow[i];
    return { card, share, alone, className: `col-span-12 ${alone ? "sm:col-span-12" : "sm:col-span-6"} ${ACROSS[share]}` };
  });
}

// The width a photo is drawn at. A tall one is asked for at 600px on a wide
// screen however wide its card is: a wide photo cut to 420px tall needs that
// much of its width to stay sharp.
function photoSizes(shape: "banner" | "tall", share: number, alone: boolean): string {
  const tablet = alone ? "100vw" : "50vw";
  if (shape === "tall") return `(max-width: 639px) 100vw, (max-width: 1023px) ${tablet}, 600px`;
  return `(max-width: 640px) 100vw, (max-width: 1024px) ${tablet}, ${share > 2 ? "33vw" : "50vw"}`;
}

export default function SessionCards({
  cards,
  shape,
  opens = false,
}: {
  cards: SessionCardWords[];
  shape: "banner" | "tall";
  opens?: boolean;
}) {
  const photos = shape === "tall" ? cards.filter((card) => card.photo) : [];
  const others = shape === "tall" ? cards.filter((card) => !card.photo) : cards;
  // How many stand beside a lone photo, each half the row like the photo.
  const beside = photos.length === 1 ? Math.min(others.length, 3) : 0;
  const places = [
    ...placed(photos, across(cardRows(photos.length, 3))),
    ...placed(others, [...Array<number>(beside).fill(2), ...across(cardRows(others.length - beside, 4))]),
  ];
  return (
    // No space between the columns on a phone, where a card takes them all:
    // eleven of them would grow with the visitor's text past the screen.
    <div className="grid grid-cols-12 gap-y-4 sm:gap-5">
      {places.map(({ card, share, alone, className }, i) => {
        const fills = i === 0 && beside > 0;
        return (
          <SessionCard
            key={card.href}
            {...card}
            shape={fills ? "beside" : shape}
            sizes={photoSizes(shape, share, alone)}
            loading={opens && i < 3 ? "eager" : undefined}
            fetchPriority={opens && i === 0 ? "high" : undefined}
            className={fills && STACKED[beside] ? `${className} ${STACKED[beside]}` : className}
          />
        );
      })}
    </div>
  );
}
