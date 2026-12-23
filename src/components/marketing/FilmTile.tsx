// A film's 16:9 tile, for the players (VideoGallery, FeaturedReel). A film that
// plays in the page is a button that opens the player's lightbox; a link film
// is a real link that opens its page in a new tab.

import type { ReactNode } from "react";
import type { ShownFilm } from "@/lib/film-view";

type Props = {
  film: ShownFilm;
  // Opens the lightbox. A link film never asks for it.
  onPlay: () => void;
  // The button's name, where the words on the tile aren't enough.
  playLabel?: string;
  className?: string;
  children: ReactNode;
};

export default function FilmTile({ film, onPlay, playLabel, className = "", children }: Props) {
  const box = {
    className: `group relative block w-full overflow-hidden rounded-lg bg-border/40 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 ${className}`,
    style: { aspectRatio: "16 / 9" },
  };
  if (film.source.kind === "link") {
    return (
      <a
        {...box}
        href={film.source.url}
        target="_blank"
        rel="noreferrer"
        aria-label={`Watch the film: ${film.title} (opens in a new tab)`}
      >
        {children}
      </a>
    );
  }
  return (
    <button {...box} type="button" onClick={onPlay} aria-label={playLabel}>
      {children}
    </button>
  );
}
