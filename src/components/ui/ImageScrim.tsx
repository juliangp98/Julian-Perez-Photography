// The shade under a film's words, the one place words stand on a photo
// (style-system.spec.ts holds it to that). A card's go under its photo.
//
// It goes inside the box that holds the words, not over the whole picture, so
// it is as tall as the words are however they wrap. That box is `relative` with
// `pt-12` above the words, and the words and the play button are `relative` too
// and come after it in the code. Without a position of their own they'd be
// painted under it.
//
// Never lighter than .58 behind a word, which keeps white readable (4.7 to 1)
// over a white dress. It clears in the 3rem above the words, the `pt-12` of the
// box it's in.
export default function ImageScrim() {
  return (
    <div
      aria-hidden
      className="absolute inset-0 bg-[linear-gradient(to_top,rgba(18,14,10,0.78),rgba(18,14,10,0.58)_calc(100%-3rem),rgba(18,14,10,0))]"
    />
  );
}
