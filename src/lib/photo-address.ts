// A Studio photo at other widths, for a viewer that asks for a file its screen's
// own size. Studio's file store reads the width from the photo's address, so
// only that number changes: the descriptions approved in the hub are kept by the
// address toSiteImage builds (content.ts). Imports nothing, since the browser
// runs it.

// The width that address asks for, and the largest any screen is given.
export const PHOTO_WIDTH = 2400;

const SMALLER = [800, 1200, 1600];

const WIDTH = /([?&])w=\d+/;

type PhotoFile = { src: string; width: number; height: number };

// The same photo asked for at another width. Not through URLSearchParams, which
// would rewrite the commas of a crop. An address that names no width, a photo
// of the site's own, is left as it is.
export const photoAt = (src: string, width: number): string => src.replace(WIDTH, `$1w=${width}`);

// The files a photo can be asked for as, narrowest first. None is wider than the
// photo, which Studio's store would only stretch, so the last is as large as it
// really gets. Empty for a photo that comes at one width alone.
export function photoFiles({ src, width, height }: PhotoFile): PhotoFile[] {
  if (!WIDTH.test(src)) return [];
  const largest = Math.min(PHOTO_WIDTH, width);
  return [...SMALLER.filter((smaller) => smaller < largest), largest].map((at) => ({
    src: photoAt(src, at),
    width: at,
    height: Math.round((height * at) / width),
  }));
}
