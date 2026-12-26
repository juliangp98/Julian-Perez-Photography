"use client";

// The films that play in the page, one at a time over the whole screen: a
// video file in the library's own player, and a YouTube film in YouTube's.
// Opened only through useViewer, which loads it on demand and draws the dark
// behind it. A film that is a link opens in a new tab from its tile, so it's
// neither held nor counted here.

import { useMemo } from "react";
import Lightbox from "yet-another-react-lightbox";
import Counter from "yet-another-react-lightbox/plugins/counter";
import Fullscreen from "yet-another-react-lightbox/plugins/fullscreen";
import Video from "yet-another-react-lightbox/plugins/video";
import "yet-another-react-lightbox/styles.css";
import "yet-another-react-lightbox/plugins/counter.css";
import type { ViewerProps } from "@/components/marketing/useViewer";
import { filmSlides, type FilmSlide, type ShownFilm } from "@/lib/film-view";

type Props = ViewerProps & {
  films: readonly ShownFilm[];
  // The one it opens on.
  film: ShownFilm;
};

const FRAME = { width: "min(100%, 1200px)", aspectRatio: "16 / 9", margin: "0 auto" };

// YouTube's player, for the film in view alone. The library also draws the
// films on either side, and each frame would start playing as it's drawn.
function YouTubeSlide({ videoId, inView }: { videoId: string; inView: boolean }) {
  if (!inView) {
    return <div style={{ ...FRAME, background: "color-mix(in srgb, var(--foreground) 40%, transparent)" }} />;
  }
  return (
    <div style={FRAME}>
      <iframe
        src={`https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&rel=0`}
        title="Video player"
        allow="accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture"
        allowFullScreen
        style={{ width: "100%", height: "100%", border: 0 }}
      />
    </div>
  );
}

export default function FilmViewer({ films, film, name, pressShuts, onLeaving, onShut }: Props) {
  // Kept from one draw to the next: the library takes a new list for new
  // films, and goes back to where it opened.
  const slides = useMemo(() => filmSlides(films), [films]);

  return (
    <Lightbox
      open
      close={onShut}
      on={{ exiting: onLeaving }}
      index={slides.findIndex((slide) => slide.film === film)}
      // The library's slide types don't know "youtube", which is drawn below.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      slides={slides as any}
      plugins={[Video, Counter, Fullscreen]}
      labels={{ Lightbox: name }}
      animation={{ fade: 150 }}
      carousel={{ finite: true }}
      controller={{ closeOnBackdropClick: pressShuts }}
      render={{
        // Undefined leaves a video file to the Video plugin.
        slide: ({ slide, offset }) => {
          const shown = slide as unknown as FilmSlide;
          return shown.type === "youtube" ? <YouTubeSlide videoId={shown.videoId} inView={offset === 0} /> : undefined;
        },
      }}
    />
  );
}
