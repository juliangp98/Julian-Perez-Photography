"use client";

// A gallery's photos in columns, each at its own shape. A press opens it in
// the viewer.

import Image from "next/image";
import { photoGrow } from "@/components/ui/photo-look";
import { useViewer } from "@/components/marketing/useViewer";
import type { PortfolioImage } from "@/lib/types";

type Props = { images: PortfolioImage[] };

const loadViewer = () => import("./PhotoViewer");

export default function PortfolioGallery({ images }: Props) {
  const { ask, open, viewer } = useViewer(loadViewer, { name: "Photo viewer", ready: images.length > 0 });

  return (
    <>
      <div onPointerEnter={ask} onFocus={ask} className="columns-1 sm:columns-2 lg:columns-3 gap-4 [column-fill:_balance]">
        {images.map((img, index) => (
          <button
            key={img.src}
            type="button"
            onClick={(event) => open({ images, index }, event.currentTarget)}
            className="group mb-4 w-full rounded break-inside-avoid overflow-hidden block cursor-zoom-in focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
          >
            <Image
              src={img.src}
              alt={img.alt}
              width={img.width}
              height={img.height}
              placeholder={img.blurDataURL ? "blur" : "empty"}
              blurDataURL={img.blurDataURL || undefined}
              sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
              className={`w-full h-auto rounded ${photoGrow}`}
            />
          </button>
        ))}
      </div>

      {viewer}
    </>
  );
}
