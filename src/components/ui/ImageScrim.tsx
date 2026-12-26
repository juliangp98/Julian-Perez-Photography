// The shade over a photo that has words on it, dark only where the words are.
// One place owns the values: tune here, not per call site. Words stand on a
// photo in two places, Home's hero and a film's tile (style-system.spec.ts
// holds it to them). A card's words go under its photo.
//
//   edge="hero": laid over the whole photo. A gentle shade at the bottom on a
//     phone, where the words span the full width, and at the left on a wider
//     screen, where they stand, so most of the photo shines on the right. The
//     words take `overlayTextClass` too, a subtle shadow that lets the shade
//     stay light.
//   edge="film": for a film's tile. It goes inside the box that holds the words,
//     not over the whole picture, so it is as tall as the words are however
//     they wrap. That box is `relative` with `pt-12` above the words, and the
//     words and the play button are `relative` too and come after it in the
//     code. Without a position of their own they'd be painted under it. It's
//     dark enough alone.

const SCRIMS = {
  hero:
    "absolute inset-0 bg-gradient-to-t from-black/45 via-transparent via-38% to-transparent md:bg-gradient-to-r md:from-black/50 md:via-transparent md:via-30% md:to-transparent",
  // Never lighter than .58 behind a word, which keeps white readable (4.7 to 1)
  // over a white dress. It clears in the 3rem above the words, the `pt-12` of
  // the box it's in.
  film:
    "absolute inset-0 bg-[linear-gradient(to_top,rgba(18,14,10,0.78),rgba(18,14,10,0.58)_calc(100%-3rem),rgba(18,14,10,0))]",
} as const;

// The shadow of words over the hero: this, not a heavy shade, carries most of
// the legibility.
export const overlayTextClass =
  "[text-shadow:0_1px_14px_rgba(0,0,0,0.55)]";

export default function ImageScrim({ edge }: { edge: keyof typeof SCRIMS }) {
  return <div aria-hidden className={SCRIMS[edge]} />;
}
