// Video grid and lightbox for video portfolios. The featured entry spans two
// columns at md+; YouTube slides use a custom iframe renderer and blob videos
// use the lightbox Video plugin. A film that is a link opens in a new tab from
// its tile, so the lightbox neither holds nor counts it. Which films show, in
// what order and with what picture is decided in src/lib/film-view.ts.

"use client";

import { useMemo, useState } from "react";
import Image from "next/image";
import Lightbox from "yet-another-react-lightbox";
import Counter from "yet-another-react-lightbox/plugins/counter";
import Fullscreen from "yet-another-react-lightbox/plugins/fullscreen";
import Video from "yet-another-react-lightbox/plugins/video";
import "yet-another-react-lightbox/styles.css";
import "yet-another-react-lightbox/plugins/counter.css";
import { filmPicture, filmSlides, filmYear, shownFilms } from "@/lib/film-view";
import type { VideoEntry } from "@/lib/types";
import FilmTile from "@/components/marketing/FilmTile";
import ImageScrim from "@/components/ui/ImageScrim";

type Props = { videos: VideoEntry[] };

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export default function VideoGallery({ videos }: Props) {
  const films = useMemo(() => shownFilms(videos), [videos]);
  const [index, setIndex] = useState(-1);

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

  // Slides for the lightbox. The Video plugin recognizes `type: "video"`
  // with a `sources` array; the custom render below handles the YouTube
  // case via its videoId.
  const slides = filmSlides(films);

  return (
    <>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 lg:gap-6">
        {films.map((v, i) => {
          const thumbSrc = filmPicture(v);
          const featuredHero = v.featured && i === 0;
          return (
            <FilmTile
              key={v.id}
              film={v}
              onPlay={() => setIndex(slides.findIndex((s) => s.film === v))}
              className={featuredHero ? "md:col-span-2 md:row-span-2" : ""}
            >
              {thumbSrc ? (
                <Image
                  src={thumbSrc}
                  alt={v.title}
                  fill
                  sizes={
                    featuredHero
                      ? "(min-width: 1024px) 66vw, (min-width: 768px) 100vw, 100vw"
                      : "(min-width: 1024px) 33vw, (min-width: 768px) 50vw, 100vw"
                  }
                  placeholder={v.thumbnailBlurDataURL ? "blur" : "empty"}
                  blurDataURL={v.thumbnailBlurDataURL}
                  // First tile is above the fold and is the LCP
                  // candidate on the portfolio page. Eager-load it so
                  // Next/Image doesn't lazy-load and delay the
                  // largest contentful paint.
                  priority={i === 0}
                  className="object-cover transition duration-500 group-hover:scale-[1.02]"
                />
              ) : (
                <div className="absolute inset-0 flex items-center justify-center text-muted text-xs uppercase tracking-[0.18em]">
                  Thumbnail unavailable
                </div>
              )}
              {/* Bottom scrim + play affordance + metadata overlay */}
              <ImageScrim />
              <div className="absolute inset-0 flex items-center justify-center">
                <span
                  aria-hidden
                  className="flex h-14 w-14 items-center justify-center rounded-full bg-white/15 backdrop-blur-sm text-white text-2xl transition group-hover:bg-white/25"
                >
                  ▶
                </span>
              </div>
              {v.durationSeconds != null && (
                <span className="absolute top-3 right-3 rounded bg-foreground/65 px-2 py-1 text-[11px] font-medium text-white tabular-nums">
                  {formatDuration(v.durationSeconds)}
                </span>
              )}
              <div className="absolute bottom-0 left-0 right-0 p-4 text-left text-white">
                <div className="font-serif text-xl leading-tight">
                  {v.title}
                </div>
                {(v.venue || v.date) && (
                  <div className="mt-1 text-xs uppercase tracking-[0.16em] text-white/85">
                    {[v.venue, filmYear(v.date)]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                )}
              </div>
            </FilmTile>
          );
        })}
      </div>

      <Lightbox
        open={index >= 0}
        close={() => setIndex(-1)}
        index={index}
        // The lightbox's `Slide` union is extensible via module
        // augmentation, but for one custom slide type ("youtube") it's
        // cleaner to cast at the boundary than to declare an
        // augmentation file. The runtime shape is what matters and
        // the custom `render.slide` below handles the YouTube case.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        slides={slides as any}
        plugins={[Video, Counter, Fullscreen]}
        animation={{ fade: 250 }}
        carousel={{ finite: true }}
        controller={{ closeOnBackdropClick: true }}
        styles={{
          container: { backgroundColor: "color-mix(in srgb, var(--foreground) 96%, transparent)" },
        }}
        render={{
          // Custom slide renderer for YouTube — the Video plugin handles
          // type: "video" natively, but YouTube embeds need an iframe.
          // Returning `undefined` falls through to the next renderer in
          // the chain (Video plugin or the lightbox's default).
          //
          // The `offset` parameter is non-zero for pre-loaded
          // neighbour slides that the lightbox mounts ahead of the
          // user's swipe. Without gating on `offset === 0`, every
          // mounted iframe carrying `autoplay=1` starts playing
          // immediately — so opening one tile would kick off audio +
          // tracking from every YouTube video in the gallery. Active
          // slide gets the iframe; non-active slides render an empty
          // placeholder, so each video only starts when it actually
          // becomes the focused slide.
          slide: ({ slide, offset }) => {
            const s = slide as { type?: string; videoId?: string };
            if (s.type !== "youtube" || !s.videoId) return undefined;
            if (offset !== 0) {
              return (
                <div
                  style={{
                    width: "min(100%, 1200px)",
                    aspectRatio: "16 / 9",
                    margin: "0 auto",
                    background: "color-mix(in srgb, var(--foreground) 40%, transparent)",
                  }}
                />
              );
            }
            return (
              <div
                style={{
                  width: "min(100%, 1200px)",
                  aspectRatio: "16 / 9",
                  margin: "0 auto",
                }}
              >
                <iframe
                  src={`https://www.youtube-nocookie.com/embed/${s.videoId}?autoplay=1&rel=0`}
                  title="Video player"
                  allow="accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture"
                  allowFullScreen
                  style={{ width: "100%", height: "100%", border: 0 }}
                />
              </div>
            );
          },
        }}
      />
    </>
  );
}
