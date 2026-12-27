// Draws a portfolio's films (components/marketing/VideoGallery) for each list
// it's given as JSON, without the ones that don't show, and prints their HTML as
// JSON. Run with node --import tsx and NODE_ENV=production, since in development
// next/image asks for a picture's host to be in the config it can't see.

import { renderToStaticMarkup } from "react-dom/server";
import VideoGallery from "../../../src/components/marketing/VideoGallery";
import { shownFilms } from "../../../src/lib/film-view";
import type { VideoEntry } from "../../../src/lib/types";

const galleries: VideoEntry[][] = JSON.parse(process.argv[2]);
process.stdout.write(
  JSON.stringify(galleries.map((videos) => renderToStaticMarkup(<VideoGallery films={shownFilms(videos)} opens title="Wedding Films" />))),
);
