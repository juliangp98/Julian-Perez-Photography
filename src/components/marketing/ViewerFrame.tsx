"use client";

// The viewers' library as the site uses it: a dialog that fades as every other
// does, over the dark that useViewer draws, with none of the library's own
// buttons and one rule for a press beside what it shows. For PhotoViewer and
// FilmViewer alone, since a file that imports it brings the library along.

import { useRef, type MouseEvent, type PointerEvent } from "react";
import Lightbox, { type Callbacks, type LightboxExternalProps } from "yet-another-react-lightbox";
import "yet-another-react-lightbox/styles.css";
import type { ViewerProps } from "@/components/marketing/useViewer";

type Props = Omit<ViewerProps, "gallery" | "landOn"> &
  Pick<LightboxExternalProps, "index" | "plugins" | "render" | "className" | "styles" | "labels"> & {
    slides: NonNullable<LightboxExternalProps["slides"]>;
    // Each one it shows, the first included.
    onView?: Callbacks["view"];
  };

// What a press may land on without being a press beside it.
const SHOWN = "img, video, iframe, h2, p, a, button";

// A press that moves further than this is a swipe.
const SWIPE_PX = 10;

const isBeside = ({ target }: PointerEvent | MouseEvent) => !(target as Element).closest(SHOWN);

const nothing = () => null;

export default function ViewerFrame({
  name,
  pressShuts,
  library,
  onEntered,
  onLeaving,
  onShut,
  onView,
  slides,
  render,
  className = "",
  labels,
  ...shown
}: Props) {
  // Where a press that began beside it began.
  const began = useRef<{ x: number; y: number } | null>(null);
  const alone = slides.length === 1;
  // With one and no zoom there's nothing to step to or move, so two fingers
  // drawn across a Mac's trackpad stay the browser's own Back.
  const fixed = alone && !shown.plugins?.length;

  return (
    <Lightbox
      {...shown}
      open
      close={onShut}
      on={{ view: onView, entered: onEntered, exiting: onLeaving }}
      slides={slides}
      // One slide would otherwise have itself on either side: an arrow key
      // would lead to it again, and a film would play three times at once. Of
      // several, only the next one each way is fetched ahead.
      carousel={{ finite: alone, preload: 1, padding: 0 }}
      render={{ buttonPrev: nothing, buttonNext: nothing, ...render }}
      toolbar={{ buttons: [] }}
      className={`text-background ${fixed ? "[--yarl__controller_overscroll_behavior:auto]" : ""} ${className}`}
      labels={{ Lightbox: name, ...labels }}
      animation={{ fade: 150 }}
      controller={{ ref: library, preventDefaultWheelX: !fixed }}
      // The library's own rule hears a press on its slide alone, and the room
      // left around that is outside it.
      portal={{
        container: {
          // With Alt or Cmd an arrow is the browser's own Back or Forward, and
          // the library would step on it too.
          onKeyDownCapture: (event) => {
            if (event.key.startsWith("Arrow") && (event.altKey || event.metaKey)) event.stopPropagation();
          },
          // On the way down, since a zoomed photo keeps its presses to itself.
          onPointerDownCapture: (event) => {
            began.current = isBeside(event) ? { x: event.clientX, y: event.clientY } : null;
          },
          onClick: (event) => {
            const from = began.current;
            began.current = null;
            if (!pressShuts || !from || !isBeside(event)) return;
            if (Math.hypot(event.clientX - from.x, event.clientY - from.y) < SWIPE_PX) library.current?.close();
          },
        },
      }}
    />
  );
}
