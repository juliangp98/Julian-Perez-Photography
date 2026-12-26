// The films of a portfolio, in a grid. Which show, in what order and with what
// picture is decided in src/lib/film-view.ts. A press on one that plays in the
// page opens the viewer on it.

"use client";

import { useMemo } from "react";
import FilmTile from "@/components/marketing/FilmTile";
import { useViewer } from "@/components/marketing/useViewer";
import { filmSlides, shownFilms } from "@/lib/film-view";
import type { VideoEntry } from "@/lib/types";

type Props = { videos: VideoEntry[] };

const loadViewer = () => import("./FilmViewer");

// Where the film at `index` of `count` stands, and how wide its picture is
// drawn. `led` says the first is featured, so it leads: with two or more beside
// it, it's as tall as the two. On a tablet it has a row to itself, and so has a
// lone one after it, which would leave half of its row empty. The first is 5:4
// on a phone, which crops a wide still at its sides, so its picture is asked
// for wider than the screen.
function placeOf(index: number, count: number, led: boolean): { className: string; sizes: string } {
  const phone = index === 0 ? "(min-width: 640px) 100vw, 142vw" : "100vw";
  if (count === 1) return { className: "md:col-span-2", sizes: `(min-width: 1024px) 66vw, ${phone}` };
  if (count === 2) {
    return led
      ? { className: "md:col-span-2 lg:col-span-1", sizes: `(min-width: 1024px) 50vw, ${phone}` }
      : { className: "", sizes: `(min-width: 768px) 50vw, ${phone}` };
  }
  return led && index === 0
    ? { className: "md:col-span-2 lg:row-span-2 lg:aspect-auto lg:h-full", sizes: `(min-width: 1024px) 66vw, ${phone}` }
    : { className: "", sizes: `(min-width: 1024px) 33vw, (min-width: 768px) 50vw, ${phone}` };
}

export default function VideoGallery({ videos }: Props) {
  const films = useMemo(() => shownFilms(videos), [videos]);
  const { ask, open, viewer } = useViewer(loadViewer, { name: "Film viewer", ready: filmSlides(films).length > 0 });

  if (films.length === 0) {
    return (
      <div className="mt-16 p-10 border border-dashed border-border rounded-lg text-center">
        <p className="text-muted">
          Wedding films coming soon. Recent films will be added here as they
          finish post-production.
        </p>
      </div>
    );
  }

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
            onPlay={(tile) => open({ films, film }, tile)}
            lead={i === 0}
            // The page's largest picture, and in view as it opens.
            preload={i === 0}
            {...placeOf(i, films.length, !!films[0].featured)}
          />
        ))}
      </div>

      {viewer}
    </>
  );
}
