"use client";

// A film over the whole screen, with its words and the way to its prices under
// it: YouTube's in YouTube's own player, and a video file in the browser's. One
// at a time, since each starts by itself as it opens. Opened only through
// useViewer, which loads it on demand and draws the dark behind it. A film that
// is a link opens in a new tab from its tile, and never comes here.

import type { MouseEvent } from "react";
import Link from "next/link";
import type { ViewerProps } from "@/components/marketing/useViewer";
import ViewerBar from "@/components/marketing/ViewerBar";
import ViewerFrame from "@/components/marketing/ViewerFrame";
import { buttonClass } from "@/components/ui/Button";
import { filmDetails, filmPicture, filmTitle, type ShownFilm } from "@/lib/film-view";
import { photoAt } from "@/lib/photo-address";

// To a page, or to a place on the page the film is on ("#packages").
export type PricesLink = { href: string; words: string };

type Props = ViewerProps & {
  film: ShownFilm;
  prices?: PricesLink;
};

// The library counts slides and draws photos. It's given one, and what is drawn
// in its place is below.
const SLIDES = [{ src: "" }];

const POSTER_WIDTH = 1200;

function Player({ film, title }: { film: ShownFilm; title: string }) {
  const { source } = film;
  if (source.kind === "youtube") {
    return (
      <iframe
        // `playsinline` keeps an iPhone from playing it in a screen of its own,
        // over the words. The address never changes while it's open: a frame
        // given another adds a step to the history, for Back to go through.
        src={`https://www.youtube-nocookie.com/embed/${source.videoId}?autoplay=1&playsinline=1&rel=0`}
        title={title}
        allow="accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture"
        allowFullScreen
        className="size-full"
      />
    );
  }
  const picture = filmPicture(film);
  return (
    <video
      src={source.url}
      poster={picture ? photoAt(picture, POSTER_WIDTH) : undefined}
      aria-label={title}
      controls
      autoPlay
      playsInline
      preload="metadata"
      className="size-full object-contain"
    />
  );
}

export default function FilmViewer({ film, prices, gallery, landOn, ...frame }: Props) {
  const { title } = filmTitle(film.title);
  const details = filmDetails(film);
  const description = film.description?.trim();
  const close = () => frame.library.current?.close();

  // A plain press closes the film as any close does, and lands on the packages.
  // Any other (a new tab) is the browser's.
  const toPackages = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    landOn(document.querySelector<HTMLElement>(event.currentTarget.hash)!, "start");
    close();
  };

  const linkWords = prices && (
    <>
      {prices.words} <span aria-hidden>→</span>
    </>
  );

  return (
    <ViewerFrame
      {...frame}
      slides={SLIDES}
      labels={{ "Photo gallery": gallery, Carousel: "", Slide: "", "{index} of {total}": title }}
      // The library keeps every touch for itself, and here one scrolls.
      styles={{ container: { touchAction: "auto" } }}
      render={{
        // The bar too, since what the library draws around a slide comes after
        // it, and the keyboard would go through YouTube's window to reach Close.
        slide: () => (
          <>
            <ViewerBar gallery={gallery} onClose={close} />
            <div className="absolute inset-x-0 bottom-0 top-(--viewer-bar) flex flex-col overflow-y-auto wide:px-10">
              {/* In the middle of a phone held upright and as wide as it, and
                  under the bar on the rest. There it's as wide as leaves its
                  title in view under it, or on a phone held sideways, as tall as
                  the screen has left. */}
              <div className="m-auto w-full pb-24 wide:my-2 wide:w-[min(100%,1160px,(100dvh-14rem)*16/9)] wide:pb-4 short:w-[min(100%,(100dvh-var(--viewer-bar)-1rem)*16/9)]">
                <div className="aspect-video overflow-hidden bg-black wide:rounded-md">
                  <Player film={film} title={title} />
                </div>
                {/* The link drops under the words when it doesn't fit beside
                    them. */}
                <div className="mt-5 flex flex-col items-start gap-1 px-6 select-text wide:flex-row wide:flex-wrap wide:items-baseline wide:justify-between wide:gap-x-8 wide:px-0">
                  <div className="min-w-0 text-[0.9375rem] text-background/80 wrap-anywhere">
                    <h2 className="font-serif title-24 leading-tight text-background wide:title-28">{title}</h2>
                    {details && <p className="mt-1">{details}</p>}
                    {description && <p className="mt-3 max-w-[38em] whitespace-pre-line">{description}</p>}
                  </div>
                  {prices &&
                    (prices.href.startsWith("#") ? (
                      <a href={prices.href} onClick={toPackages} className={buttonClass("dark")}>
                        {linkWords}
                      </a>
                    ) : (
                      // In place of the film's own entry in the history, so one
                      // Back returns to the gallery.
                      <Link replace href={prices.href} className={buttonClass("dark")}>
                        {linkWords}
                      </Link>
                    ))}
                </div>
              </div>
            </div>
          </>
        ),
      }}
    />
  );
}
