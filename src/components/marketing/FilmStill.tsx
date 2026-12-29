"use client";

// A film's picture, filling its box on a tile or a card. When the large still
// can't be had, YouTube's smaller one takes its place (smallerStill in
// src/lib/film-view.ts), and when that can't either, `onMissing` is told.

import { useState } from "react";
import Image, { type ImageProps } from "next/image";

// The smaller still is 4 by 3, with the picture across its middle and a black
// band over and under it. Drawn this much taller than its box, and centered,
// the bands fall outside, whatever the box's shape. Classes, over the style
// `fill` writes: next/image throws in development when a height is in `style`.
const PAST_THE_BANDS = "h-[136%]! top-[-18%]! bottom-auto!";

export default function FilmStill({
  src,
  smaller,
  onMissing,
  className = "",
  alt,
  ...rest
}: Omit<ImageProps, "src" | "fill" | "onError"> & {
  src: string;
  smaller?: string;
  onMissing?: () => void;
}) {
  // The one that failed, by its address, so another film's starts afresh.
  const [failed, setFailed] = useState<string>();
  const second = failed === src && smaller;
  return (
    <Image
      // A picture of its own, or the browser would keep the first one's state.
      key={second || src}
      {...rest}
      src={second || src}
      alt={alt}
      fill
      className={second ? `${className} ${PAST_THE_BANDS}` : className}
      onError={() => {
        if (smaller && !second) setFailed(src);
        else onMissing?.();
      }}
    />
  );
}
