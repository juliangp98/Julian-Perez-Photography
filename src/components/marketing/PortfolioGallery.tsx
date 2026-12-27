"use client";

// A gallery's photos, each at its own shape, one order for the eye, the
// keyboard and the viewer. Where each stands is worked out on the server
// (photoLayout in src/lib/gallery-photos.ts) and only drawn here: one column on
// a phone, and a row or columns from 640px. A press opens one in the viewer, and
// closing it leads back to the one last seen there.

import type { CSSProperties } from "react";
import Image from "next/image";
import { buttonClass } from "@/components/ui/Button";
import InPageLink from "@/components/ui/InPageLink";
import FadeUp from "@/components/ui/FadeUp";
import { photoGrow } from "@/components/ui/photo-look";
import { useViewer } from "@/components/marketing/useViewer";
import type { PhotoLayout } from "@/lib/gallery-photos";
import type { PortfolioImage } from "@/lib/types";

type Props = {
  // At least one.
  images: PortfolioImage[];
  layout: PhotoLayout;
  // The gallery's name.
  title: string;
};

const loadViewer = () => import("./PhotoViewer");

// From 640px up, by the kind of layout: the block the photos stand in, and each
// of them. The numbers come with the elements, since a class can't be made up
// while the page is drawn.
const BLOCK = {
  row: "sm:max-w-(--row) sm:flex-row sm:items-start sm:gap-5",
  columns: "sm:aspect-(--two) lg:aspect-(--three)",
};
const PHOTO = {
  row: "sm:basis-0",
  columns:
    "sm:absolute sm:left-(--two-left) sm:top-(--two-top) sm:w-(--two-width) lg:left-(--three-left) lg:top-(--three-top) lg:w-(--three-width)",
};

const blockNumbers = (layout: PhotoLayout) =>
  (layout.kind === "row"
    ? { "--row": `${layout.maxWidth}px` }
    : {
        "--two": `1 / ${layout.two.height}`,
        "--two-width": `${layout.two.photoWidth}%`,
        "--three": `1 / ${layout.three.height}`,
        "--three-width": `${layout.three.photoWidth}%`,
      }) as CSSProperties;

function photoNumbers(layout: PhotoLayout, index: number) {
  if (layout.kind === "row") {
    const { shape, grow } = layout.photos[index];
    return { aspectRatio: shape, flexGrow: grow };
  }
  const { shape, two, three } = layout.photos[index];
  return {
    aspectRatio: shape,
    "--two-left": `${two.left}%`,
    "--two-top": `${two.top}%`,
    "--three-left": `${three.left}%`,
    "--three-top": `${three.top}%`,
  } as CSSProperties;
}

export default function PortfolioGallery({ images, layout, title }: Props) {
  const { ask, open, viewer } = useViewer(loadViewer, { name: "Photo viewer", gallery: title, ready: true });

  return (
    <>
      <div onPointerEnter={ask} onFocus={ask} className="relative">
        {/* Out of sight until the keyboard is on it, then over the first
            photo's corner, so nothing moves. It leads to what the page draws
            after the photos. */}
        <div className="sr-only rounded-full bg-background focus-within:not-sr-only focus-within:absolute focus-within:z-10 focus-within:m-2">
          <InPageLink href="#after-photos" className={buttonClass("choice", "sm")}>
            Skip the photos
          </InPageLink>
        </div>
        <FadeUp
          className={`relative -mx-3 flex flex-col gap-3 sm:mx-0 ${BLOCK[layout.kind]}`}
          style={blockNumbers(layout)}
        >
          {images.map((img, index) => (
            <button
              // One photo can be in a gallery twice.
              key={index}
              type="button"
              // FadeUp draws the photos as its own children, and nothing else.
              onClick={({ currentTarget }) => open({ images, index, tiles: currentTarget.parentElement!.children }, currentTarget)}
              // The ground shows while a photo is on its way, and if it never
              // comes. The margins keep one that's scrolled to clear of the menu.
              className={`group relative w-full scroll-mt-24 scroll-mb-4 cursor-zoom-in overflow-hidden rounded-md bg-border/40 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 ${PHOTO[layout.kind]}`}
              style={photoNumbers(layout, index)}
            >
              <span className="sr-only">{`Open photo ${index + 1} of ${images.length}: `}</span>
              <Image
                src={img.src}
                alt={img.alt}
                fill
                sizes={layout.photos[index].sizes}
                // The first ones are in view as the page opens, and the very
                // first is its largest picture.
                loading={index < 3 ? "eager" : "lazy"}
                fetchPriority={index === 0 ? "high" : undefined}
                placeholder={img.blurDataURL ? "blur" : "empty"}
                blurDataURL={img.blurDataURL || undefined}
                className={`object-cover ${photoGrow}`}
              />
            </button>
          ))}
        </FadeUp>
      </div>

      {viewer}
    </>
  );
}
