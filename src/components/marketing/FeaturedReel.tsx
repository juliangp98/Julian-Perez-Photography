// The featured film on its service's page, with a link to the rest under it.
// It opens in the same viewer as the gallery's films, and one that is a link
// opens in a new tab, as it does there.

"use client";

import Link from "next/link";
import FilmTile from "@/components/marketing/FilmTile";
import { useViewer } from "@/components/marketing/useViewer";
import { goldLink } from "@/components/ui/tab-look";
import { filmSlides, type ShownFilm } from "@/lib/film-view";

type Props = {
  video: ShownFilm;
  // The portfolio slug this video lives under, for the "View all"
  // cross-link below the film. Optional: omitting it hides the link.
  portfolioSlug?: string;
  portfolioTitle?: string;
  // How wide its picture is drawn. Left out, it's beside the service's intro.
  sizes?: string;
};

const loadViewer = () => import("./FilmViewer");

export default function FeaturedReel({
  video,
  portfolioSlug,
  portfolioTitle,
  sizes = "(min-width: 1280px) 451px, (min-width: 768px) 40vw, 100vw",
}: Props) {
  const { ask, open, viewer } = useViewer(loadViewer, { name: "Film viewer", ready: filmSlides([video]).length > 0 });

  return (
    <div>
      <div onPointerEnter={ask} onFocus={ask}>
        <FilmTile film={video} onPlay={(tile) => open({ films: [video], film: video }, tile)} sizes={sizes} preload />
      </div>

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

      {viewer}
    </div>
  );
}
