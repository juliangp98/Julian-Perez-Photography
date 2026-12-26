"use client";

// A gallery's photos, one at a time over the whole screen. Opened only through
// useViewer, which loads it on demand and draws the dark behind it.

import { useMemo } from "react";
import Lightbox from "yet-another-react-lightbox";
import Counter from "yet-another-react-lightbox/plugins/counter";
import Fullscreen from "yet-another-react-lightbox/plugins/fullscreen";
import Zoom from "yet-another-react-lightbox/plugins/zoom";
import "yet-another-react-lightbox/styles.css";
import "yet-another-react-lightbox/plugins/counter.css";
import type { ViewerProps } from "@/components/marketing/useViewer";
import type { PortfolioImage } from "@/lib/types";

type Props = ViewerProps & {
  images: PortfolioImage[];
  // Where it opens.
  index: number;
};

export default function PhotoViewer({ images, index, name, pressShuts, onLeaving, onShut }: Props) {
  // Kept from one draw to the next: the library takes a new list for new
  // photos, and goes back to where it opened.
  const slides = useMemo(() => images.map(({ src, alt, width, height }) => ({ src, alt, width, height })), [images]);

  return (
    <Lightbox
      open
      close={onShut}
      on={{ exiting: onLeaving }}
      index={index}
      slides={slides}
      plugins={[Zoom, Counter, Fullscreen]}
      labels={{ Lightbox: name }}
      animation={{ fade: 150 }}
      controller={{ closeOnBackdropClick: pressShuts }}
    />
  );
}
