// A film as it stands on a page: its picture, with its title, whose it is,
// where and when, its length and a play mark. A film that plays in the page is
// a button that opens the viewer; a link film is a real link that opens its
// page in a new tab.
//
// The words and the play mark share one row at the foot, so they never meet,
// and the tile is 16:9 at the least and grows with its words. What a wide tile
// draws larger follows the tile's own width, not the page's.

"use client";

import { useState } from "react";
import Image from "next/image";
import ImageScrim from "@/components/ui/ImageScrim";
import { photoGrow } from "@/components/ui/photo-look";
import { filmLine, filmPicture, filmTitle, type ShownFilm } from "@/lib/film-view";

type Props = {
  film: ShownFilm;
  // Opens the viewer, and is given the tile that was pressed. A link film never
  // asks for it.
  onPlay: (tile: HTMLElement) => void;
  // How wide the picture is drawn, as an image's `sizes`.
  sizes: string;
  // The first on its page, which is taller on a phone.
  lead?: boolean;
  // Its picture is the page's largest, and is asked for ahead of everything.
  preload?: boolean;
  // Its place in the grid.
  className?: string;
};

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export default function FilmTile({ film, onPlay, sizes, lead = false, preload = false, className = "" }: Props) {
  // YouTube has no large picture for some films, which shows only on asking.
  const [pictureFailed, setPictureFailed] = useState(false);
  const picture = pictureFailed ? null : filmPicture(film);
  const { title } = filmTitle(film.title);
  const line = filmLine(film);
  const link = film.source.kind === "link" ? film.source.url : undefined;

  // `overflow-clip`, since a box that hides its overflow wouldn't grow with it.
  const box = `group @container relative flex w-full flex-col justify-end overflow-clip rounded-lg bg-border/40 text-left text-white focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 ${
    lead ? "aspect-5/4 sm:aspect-video" : "aspect-video"
  } ${className}`;

  const inside = (
    <>
      {picture ? (
        <Image
          src={picture}
          alt=""
          fill
          sizes={sizes}
          placeholder={film.thumbnailBlurDataURL ? "blur" : "empty"}
          blurDataURL={film.thumbnailBlurDataURL}
          preload={preload}
          fetchPriority={preload ? "high" : undefined}
          onError={() => setPictureFailed(true)}
          className={`object-cover ${photoGrow}`}
        />
      ) : (
        <span aria-hidden className="absolute left-4.5 top-4 text-sm text-muted @xl:left-7 @xl:top-6">
          Thumbnail unavailable
        </span>
      )}
      {/* The space over the words keeps them clear of what stands at the top. */}
      <span className="relative flex items-end justify-between gap-4 px-4.5 pb-4 pt-12 @xl:px-7 @xl:pb-6.5">
        <ImageScrim edge="film" />
        <span className="relative min-w-0 wrap-anywhere">
          <span className="sr-only">{link ? "Watch the film: " : "Play the film: "}</span>
          <span className="block font-serif text-[21px] leading-[1.2] text-balance @xl:text-[34px]">{title}</span>
          {line && <span className="mt-1.5 block text-sm leading-[1.4] @xl:text-base">{line}</span>}
        </span>
        <span
          aria-hidden
          className="relative flex size-12 shrink-0 items-center justify-center rounded-full border border-white/75 bg-black/28 transition-colors duration-250 group-hover:bg-black/55 @xl:size-17"
        >
          <svg width="22" height="22" viewBox="0 0 22 22">
            <path d="M7 4l11 7-11 7z" fill="currentColor" />
          </svg>
        </span>
      </span>
      {film.durationSeconds != null && (
        <span className="absolute right-3.5 top-3.5 rounded bg-foreground/65 px-2 py-1 text-sm font-medium tabular-nums @xl:right-6 @xl:top-6">
          {formatDuration(film.durationSeconds)}
        </span>
      )}
      {link && <span className="sr-only"> (opens in a new tab)</span>}
    </>
  );

  return link ? (
    <a href={link} target="_blank" rel="noreferrer" className={box}>
      {inside}
    </a>
  ) : (
    <button type="button" onClick={(event) => onPlay(event.currentTarget)} className={box}>
      {inside}
    </button>
  );
}
