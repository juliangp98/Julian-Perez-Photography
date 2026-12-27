// The films of a portfolio, in a grid, at least one. Which show, in what order
// and with what picture is decided in src/lib/film-view.ts, and the page hands
// over those alone, since what it hands over is written into it. A press on one
// that plays in the page opens the viewer on it.

"use client";

import FilmTile from "@/components/marketing/FilmTile";
import type { PricesLink } from "@/components/marketing/FilmViewer";
import { useViewer } from "@/components/marketing/useViewer";
import { playsHere, type ShownFilm } from "@/lib/film-view";

type Props = {
  films: ShownFilm[];
  // Nothing stands over them, so the first one's picture is the page's largest
  // and in view as it opens.
  opens: boolean;
  // The gallery's name.
  title: string;
  // Left out when its service isn't on the site.
  prices?: PricesLink;
};

const loadViewer = () => import("./FilmViewer");

// Where the film at `index` of `count` stands, and how wide its picture is
// drawn. `led` says the first is featured, so it leads: with two or more beside
// it, it's as tall as the two. On a tablet it has a row to itself, and so has
// the last one where half of its row would be empty. The first is 5:4 on a
// phone, which crops a wide still at its sides, so its picture is asked for
// wider than the screen.
function placeOf(index: number, count: number, led: boolean): { className: string; sizes: string } {
  const leads = led && index === 0;
  const inPairs = led ? count - 1 : count;
  const alone = leads || (index === count - 1 && inPairs % 2 === 1);
  const phone = index === 0 ? "(min-width: 640px) 100vw, 142vw" : "100vw";
  const narrow = alone ? phone : `(min-width: 768px) 50vw, ${phone}`;
  if (count === 1) return { className: "md:col-span-2", sizes: `(min-width: 1024px) 66vw, ${narrow}` };
  if (leads && count > 2) {
    return { className: "md:col-span-2 lg:row-span-2 lg:aspect-auto lg:h-full", sizes: `(min-width: 1024px) 66vw, ${narrow}` };
  }
  return {
    className: alone ? "md:col-span-2 lg:col-span-1" : "",
    sizes: `(min-width: 1024px) ${count === 2 ? "50vw" : "33vw"}, ${narrow}`,
  };
}

export default function VideoGallery({ films, opens, title, prices }: Props) {
  const { ask, open, viewer } = useViewer(loadViewer, { name: "Film viewer", gallery: title, ready: films.some(playsHere) });

  return (
    <>
      <div
        onPointerEnter={ask}
        onFocus={ask}
        className={`grid items-stretch grid-cols-1 md:grid-cols-2 gap-4 lg:gap-5 ${films.length === 2 ? "" : "lg:grid-cols-3"}`}
      >
        {films.map((film, i) => (
          <FilmTile
            key={film.id}
            film={film}
            onPlay={(tile) => open({ film, prices }, tile)}
            lead={i === 0}
            preload={opens && i === 0}
            {...placeOf(i, films.length, !!films[0].featured)}
          />
        ))}
      </div>

      {viewer}
    </>
  );
}
