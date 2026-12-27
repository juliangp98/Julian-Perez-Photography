// The photo at the top of Home: how tall it stands, the file a screen asks for,
// and where its focus circle comes to. Pure, so the specs can run it.

type Size = { width: number; height: number };

// Its height, as the classes that set it. From 40rem up it leaves 170px of the
// window, so the headline under it and Inquire show without scrolling on a
// laptop. On a phone it leaves 44px, so a small one shows the headline's start.
// `svh` doesn't change as a phone hides its bar, and one held sideways is what
// the 320px is for. In px, as the headline is: in rem it would grow with the
// visitor's text and push the headline out of the window.
export const homePhotoHeight = "h-[clamp(320px,calc(100svh-44px),600px)] sm:h-[clamp(320px,calc(100svh-170px),832px)]";

// The most those two let it stand, from 40rem up and on a phone.
const TALLEST = [832, 600];

// How wide it's drawn, as an image's `sizes`: it fills its box, so it's as wide
// as the screen, or as its height makes it when that's more. Each 100vw stands
// alone, since next/image reads them to leave out the files too small for any
// screen, and misses one inside brackets.
export function homePhotoSizes({ width, height }: Size): string {
  const [wide, phone] = TALLEST.map((tall) => Math.ceil((tall * width) / height));
  return `(min-width: ${Math.max(640, wide)}px) 100vw, (min-width: 40rem) ${wide}px, (min-width: ${phone}px) 100vw, ${phone}px`;
}

// Its `object-position`, from the middle of the focus circle ("60% 40%"). The
// menu lies over the top, so where the photo has height to spare that point
// goes as far down what's left as it is down the photo. The clamp keeps the
// photo's own edges out of sight, with 100% as the least, since a photo taller
// than its box counts these backwards. Undefined, for the browser's centering,
// with no circle.
export function homePhotoPosition(focus?: string): string | undefined {
  if (!focus) return undefined;
  const [x, y] = focus.split(" ");
  const above = Number((1 - parseFloat(y) / 100).toFixed(3));
  return `${x} clamp(100%, calc(${y} + var(--menu) * ${above}), 0%)`;
}
