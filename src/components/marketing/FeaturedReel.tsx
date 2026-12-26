// A single featured video as a 16:9 hero tile that opens in a lightbox, used
// at the top of /services/wedding-films. Playback matches VideoGallery, and a
// film that is a link opens in a new tab, as it does there.

"use client";

import { useState } from "react";
import Image from "next/image";
import Link from "next/link";
import Lightbox from "yet-another-react-lightbox";
import Counter from "yet-another-react-lightbox/plugins/counter";
import Fullscreen from "yet-another-react-lightbox/plugins/fullscreen";
import Video from "yet-another-react-lightbox/plugins/video";
import "yet-another-react-lightbox/styles.css";
import "yet-another-react-lightbox/plugins/counter.css";
import FilmTile from "@/components/marketing/FilmTile";
import ImageScrim from "@/components/ui/ImageScrim";
import { goldLink } from "@/components/ui/tab-look";
import { filmPicture, filmSlides, filmYear, type ShownFilm } from "@/lib/film-view";

type Props = {
  video: ShownFilm;
  // The portfolio slug this video lives under, for the "View all"
  // cross-link below the hero. Optional — omitting it hides the link.
  portfolioSlug?: string;
  portfolioTitle?: string;
};

export default function FeaturedReel({
  video,
  portfolioSlug,
  portfolioTitle,
}: Props) {
  const [open, setOpen] = useState(false);

  const thumbSrc = filmPicture(video);

  return (
    <div>
      <FilmTile
        film={video}
        onPlay={() => setOpen(true)}
        playLabel={`Play featured film: ${video.title}`}
      >
        {thumbSrc ? (
          <Image
            src={thumbSrc}
            alt={video.title}
            fill
            sizes="(min-width: 1024px) 1024px, 100vw"
            placeholder={video.thumbnailBlurDataURL ? "blur" : "empty"}
            blurDataURL={video.thumbnailBlurDataURL}
            priority
            className="object-cover transition duration-500 group-hover:scale-[1.02]"
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center text-muted text-sm">
            Thumbnail unavailable
          </div>
        )}
        <ImageScrim />
        <div className="absolute inset-0 flex items-center justify-center">
          <span
            aria-hidden
            className="flex h-12 w-12 sm:h-14 sm:w-14 lg:h-16 lg:w-16 items-center justify-center rounded-full bg-white/15 backdrop-blur-sm text-white text-xl sm:text-2xl transition group-hover:bg-white/25"
          >
            ▶
          </span>
        </div>
        {/* Overlay metadata sized to scale down with narrower tile
            widths — the featured reel can land in a 2/5-column slot at
            md+, so absolute sizes like `text-3xl` overflow before the
            mobile-stack breakpoint kicks in. Padding + font ramps
            mirror the tile's own width breakpoints. Title is clamped
            to two lines so longer film names don't push the date row
            below the play affordance, and the line under it is set
            tight so that a second one still stops short of the play
            button on a phone. */}
        <div className="absolute bottom-0 left-0 right-0 p-3 sm:p-4 lg:p-5 text-left text-white">
          <div className="text-sm text-white/85">
            Featured film
          </div>
          <div className="mt-1 font-serif text-base sm:text-lg lg:text-xl leading-tight line-clamp-2">
            {video.title}
          </div>
          {(video.venue || video.date) && (
            <div className="mt-0.5 text-sm leading-tight text-white/80 line-clamp-1">
              {[video.venue, filmYear(video.date)]
                .filter(Boolean)
                .join(" · ")}
            </div>
          )}
        </div>
      </FilmTile>

      {portfolioSlug && (
        <div className="flex justify-end">
          <Link
            href={`/portfolio/${portfolioSlug}`}
            className={goldLink}
          >
            View all {portfolioTitle?.toLowerCase() ?? "films"} →
          </Link>
        </div>
      )}

      <Lightbox
        open={open}
        close={() => setOpen(false)}
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        slides={filmSlides([video]) as any}
        plugins={[Video, Counter, Fullscreen]}
        animation={{ fade: 250 }}
        carousel={{ finite: true }}
        controller={{ closeOnBackdropClick: true }}
        styles={{
          container: { backgroundColor: "color-mix(in srgb, var(--foreground) 96%, transparent)" },
        }}
        render={{
          slide: ({ slide: s }) => {
            const ytSlide = s as { type?: string; videoId?: string };
            if (ytSlide.type !== "youtube" || !ytSlide.videoId) return undefined;
            return (
              <div
                style={{
                  width: "min(100%, 1200px)",
                  aspectRatio: "16 / 9",
                  margin: "0 auto",
                }}
              >
                <iframe
                  src={`https://www.youtube-nocookie.com/embed/${ytSlide.videoId}?autoplay=1&rel=0`}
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
    </div>
  );
}
