"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { homePhotoHeight, homePhotoPosition, homePhotoSizes } from "@/lib/home-photo";
import type { SiteImage } from "@/lib/types";

// The photo Home opens on. It starts at the top of the window, behind the menu,
// and dissolves into the page at its foot, where the headline begins. The box
// owns the height, the ground a photo shows on until it comes, and the mark the
// rest goes by: `data-home-photo` turns the menu to glass (globals.css), and as
// a `peer` it takes away the space over the headline. So a photo that never
// comes takes its box with it, and leaves the page as it is with none.
//
// On paper the menu is solid, so the photo starts under it and the headline
// under the photo.
export default function HomePhoto({ photo }: { photo: SiteImage }) {
  const image = useRef<HTMLImageElement>(null);
  const [failed, setFailed] = useState(false);

  // `decode` hears of a failure from before this ran as well as after. It also
  // refuses when the window's size changes which file is wanted, which is no
  // failure, so it's asked again while that file is on its way. It waits a
  // moment first: a browser that blocks the photo can refuse at once every time.
  // Not `onError`: given one, next/image sets the photo's address again as the
  // page wakes, which starts a slow phone's download over. A browser with no
  // `decode` (some robots' have none) keeps the photo as it comes: calling it
  // there would put the error page in Home's place.
  useEffect(() => {
    const el = image.current!;
    if (typeof el.decode !== "function") return;
    let left = false;
    let again: number | undefined;
    const watch = () =>
      el.decode().catch(() => {
        if (left) return;
        if (!el.complete) again = window.setTimeout(watch, 500);
        else if (!el.naturalWidth) setFailed(true);
      });
    watch();
    return () => {
      left = true;
      window.clearTimeout(again);
    };
  }, []);

  if (failed) return null;
  return (
    <div
      data-home-photo
      className={`peer relative -mt-(--menu) -mb-5.5 overflow-hidden bg-border sm:-mb-11 print:my-0 ${homePhotoHeight}`}
    >
      <Image
        ref={image}
        src={photo.src}
        alt={photo.alt}
        fill
        preload
        fetchPriority="high"
        sizes={homePhotoSizes(photo)}
        placeholder={photo.blurDataURL ? "blur" : "empty"}
        blurDataURL={photo.blurDataURL || undefined}
        // In the style and not as a class, which next/image can't read: it cuts
        // the blur the same way, where it would squeeze it into the box.
        style={{ objectFit: "cover", objectPosition: homePhotoPosition(photo.focus) }}
      />
      <div aria-hidden className="home-fade absolute inset-x-0 -bottom-px h-2/5" />
    </div>
  );
}
