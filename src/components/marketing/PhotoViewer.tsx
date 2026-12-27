"use client";

// A gallery's photos, one at a time over the whole screen, with the way to the
// one before and the one after. A swipe goes there too, and a pinch or a double
// tap zooms. Opened only through useViewer, which loads it on demand and draws
// the dark behind it.

import { useMemo } from "react";
import { useController, useLightboxState } from "yet-another-react-lightbox";
import Zoom from "yet-another-react-lightbox/plugins/zoom";
import type { ViewerProps } from "@/components/marketing/useViewer";
import ViewerBar from "@/components/marketing/ViewerBar";
import ViewerFrame from "@/components/marketing/ViewerFrame";
import Button from "@/components/ui/Button";
import { photoFiles } from "@/lib/photo-address";
import type { PortfolioImage } from "@/lib/types";

type Props = ViewerProps & {
  images: PortfolioImage[];
  // Where it opens.
  index: number;
  // The same photos on the page, in the same order, where closing goes back to
  // the one last seen.
  tiles: HTMLCollection;
};

// The room at a photo's sides and under it, which its arrows stand in: beside
// it, or under it on a phone held upright (`--foot` there is set below, by how
// many photos there are). In rem, so text made larger keeps its own.
const ROOM = "[--side:0rem] sm:[--side:6rem] lg:[--side:7.5rem] short:[--side:6rem] wide:[--foot:2.5rem] short:[--foot:0.75rem]";

const DIDNT_LOAD = "This photo didn't load.";

const ARROWS = {
  prev: { name: "Previous photo", path: "M12.5 4L6.5 10l6 6" },
  next: { name: "Next photo", path: "M7.5 4l6 6-6 6" },
};

function Arrow({ way }: { way: keyof typeof ARROWS }) {
  const go = useController()[way];
  const { name, path } = ARROWS[way];
  return (
    <Button variant="dark" size="round" aria-label={name} onClick={() => go()} className="pointer-events-auto">
      <svg aria-hidden width="20" height="20" viewBox="0 0 20 20">
        <path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </Button>
  );
}

// What stands around the photo. The library draws it inside its own dialog,
// where it can be asked which photo is up.
function Around({ gallery }: { gallery: string }) {
  const { close } = useController();
  const { slides, currentIndex } = useLightboxState();
  return (
    <>
      <ViewerBar gallery={gallery} onClose={close} />
      {slides.length > 1 && (
        // It lies over the photo where the arrows are beside it, so only they
        // and the count take a press.
        <div className="pointer-events-none absolute inset-x-0 bottom-0 flex h-(--foot) items-center justify-between px-6 wide:bottom-(--foot) wide:top-(--viewer-bar) wide:h-auto lg:px-10 short:px-6">
          <Arrow way="prev" />
          {/* Between the arrows, or in the middle of the bar. The photo itself
              is named by its number, so this isn't read out again. */}
          <p
            aria-hidden
            className="pointer-events-auto wide:absolute wide:inset-x-0 wide:bottom-full wide:mx-auto wide:flex wide:h-(--viewer-bar) wide:w-fit wide:items-center"
          >
            {`${currentIndex + 1} of ${slides.length}`}
          </p>
          <Arrow way="next" />
        </div>
      )}
    </>
  );
}

export default function PhotoViewer({ images, tiles, gallery, landOn, ...frame }: Props) {
  // Kept from one draw to the next: the library takes a new list for new
  // photos, and goes back to where it opened.
  const slides = useMemo(
    () =>
      images.map((image) => {
        const srcSet = photoFiles(image);
        // It zooms to the size it's said to be, which is that of its largest
        // file and not of the original.
        const { width, height } = srcSet.at(-1) ?? image;
        return { src: image.src, alt: image.alt, width, height, srcSet };
      }),
    [images],
  );

  return (
    <ViewerFrame
      {...frame}
      slides={slides}
      plugins={[Zoom]}
      onView={({ index }) => landOn(tiles[index] as HTMLElement, "nearest")}
      // With no arrows to make room for, one photo has as much under it as over.
      className={`${ROOM} ${images.length > 1 ? "[--foot:6rem]" : "[--foot:var(--viewer-bar)]"}`}
      styles={{ container: { padding: "var(--viewer-bar) var(--side) var(--foot)" } }}
      render={{
        controls: () => <Around gallery={gallery} />,
        buttonZoom: () => null,
        // Its holder leaves text no line height.
        iconError: () => <p className="whitespace-nowrap leading-normal">{DIDNT_LOAD}</p>,
      }}
    />
  );
}
