// The featured film on its service's page, with a link to the rest under it.
// It opens in the same viewer as the gallery's films, and one that is a link
// opens in a new tab, as it does there.

"use client";

import Link from "next/link";
import FilmTile from "@/components/marketing/FilmTile";
import type { PricesLink } from "@/components/marketing/FilmViewer";
import { useViewer } from "@/components/marketing/useViewer";
import { goldLink } from "@/components/ui/tab-look";
import { playsHere, type ShownFilm } from "@/lib/film-view";

type Props = {
  video: ShownFilm;
  // The portfolio this video lives under, for the "View all" cross-link below
  // the film and the name over it as it plays.
  portfolioSlug: string;
  portfolioTitle: string;
  // To the packages on its page. Left out when it has none.
  prices?: PricesLink;
  // How wide its picture is drawn. Left out, it's beside the service's intro.
  sizes?: string;
};

const loadViewer = () => import("./FilmViewer");

export default function FeaturedReel({
  video,
  portfolioSlug,
  portfolioTitle,
  prices,
  sizes = "(min-width: 1280px) 451px, (min-width: 768px) 40vw, 100vw",
}: Props) {
  const { ask, open, viewer } = useViewer(loadViewer, { name: "Film viewer", gallery: portfolioTitle, ready: playsHere(video) });

  return (
    <div>
      <div onPointerEnter={ask} onFocus={ask}>
        <FilmTile film={video} onPlay={(tile) => open({ film: video, prices }, tile)} sizes={sizes} preload />
      </div>

      <div className="flex justify-end">
        <Link href={`/portfolio/${portfolioSlug}`} className={goldLink}>
          View all {portfolioTitle.toLowerCase()} →
        </Link>
      </div>

      {viewer}
    </div>
  );
}
