// How a photo's crop and focus circle, set in Studio, carry over to the site.
// Studio measures both on the whole photo, as shares of its width and height,
// while the site is given the photo already cropped. Pure, so the specs can
// run it without Studio.

import type { SanityImageAsset } from "@/sanity/types";

type Crop = SanityImageAsset["crop"] | null;
type Hotspot = SanityImageAsset["hotspot"] | null;
type Size = { width: number; height: number };

// The photo's size once cropped.
export function croppedSize({ width, height }: Size, crop?: Crop): Size {
  if (!crop) return { width, height };
  return {
    width: Math.round(width * (1 - crop.left - crop.right)),
    height: Math.round(height * (1 - crop.top - crop.bottom)),
  };
}

// A point along one side of the whole photo, as a percentage of what the crop
// keeps of that side. A point the crop left out goes to the nearest edge.
function alongCrop(at: number, before: number, after: number): number {
  const kept = 1 - before - after;
  const share = kept > 0 ? (at - before) / kept : 0.5;
  return Math.round(Math.min(Math.max(share, 0), 1) * 1000) / 10;
}

// The middle of the focus circle as an `object-position` for the cropped
// photo: that point stays in view whatever shape the photo is shown in.
// Undefined, for the browser's centering, when no circle is set or it still
// covers the whole photo, as Studio stores one nobody has moved.
export function focusInCrop(hotspot?: Hotspot, crop?: Crop): string | undefined {
  if (!hotspot || (hotspot.width >= 1 && hotspot.height >= 1)) return undefined;
  const x = alongCrop(hotspot.x, crop?.left ?? 0, crop?.right ?? 0);
  const y = alongCrop(hotspot.y, crop?.top ?? 0, crop?.bottom ?? 0);
  return `${x}% ${y}%`;
}
