import Image, { type ImageProps } from "next/image";
import Link from "next/link";
import FilmStill from "@/components/marketing/FilmStill";
import { photoGrow } from "@/components/ui/photo-look";
import type { CardPhoto } from "@/lib/session-cards";

// One kind of session: its name and its line, under its photo when it has one,
// and the whole card is the link. Drawn by SessionCards, which works out where
// it stands. A page gives the words and never a look.

export type SessionCardWords = {
  href: string;
  title: string;
  line?: string;
  photo?: CardPhoto;
  // The foot: what a press does, in gold with an arrow. Without it the card
  // has no foot.
  go?: string;
  // Beside it: the price the service starts from ("$900"), or a few words.
  from?: string;
  note?: string;
};

// How the photo is cut. `banner` is wide and low. `tall` is as high in every
// card of a row, so the names under them line up. `beside` is a tall one with
// other cards stacked next to it, and fills the height they come to.
const PHOTO = {
  banner: "aspect-[16/10]",
  tall: "aspect-square sm:aspect-[7/5] lg:aspect-auto lg:h-[420px]",
  beside: "aspect-square sm:aspect-[7/5] lg:aspect-auto lg:min-h-[420px] lg:flex-1",
};

export default function SessionCard({
  href,
  title,
  line,
  photo,
  go,
  from,
  note,
  shape,
  sizes,
  loading,
  fetchPriority,
  className,
}: SessionCardWords & {
  shape: keyof typeof PHOTO;
  // The width the photo is drawn at, for the browser to ask for a file that
  // size, and how soon it asks. Left out, a photo waits until it's near.
  sizes: string;
  loading?: ImageProps["loading"];
  fetchPriority?: ImageProps["fetchPriority"];
  // Its place in the grid, and nothing else.
  className: string;
}) {
  const drawn = photo && {
    sizes,
    loading,
    fetchPriority,
    placeholder: photo.blurDataURL ? ("blur" as const) : ("empty" as const),
    blurDataURL: photo.blurDataURL || undefined,
    className: `object-cover ${photoGrow}`,
    style: { objectPosition: photo.focus },
  };
  return (
    <Link
      href={href}
      className={`group flex flex-col overflow-hidden rounded-lg border border-border bg-white transition duration-250 hover:border-accent active:border-accent focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 ${className}`}
    >
      {photo && (
        // The ground shows while a photo is on its way, and if it never comes.
        <div className={`relative overflow-hidden bg-border/40 ${PHOTO[shape]}`}>
          {/* The name under it says what it's of. */}
          {photo.smaller ? (
            <FilmStill src={photo.src} smaller={photo.smaller} alt="" {...drawn} />
          ) : (
            <Image src={photo.src} alt="" fill {...drawn} />
          )}
        </div>
      )}
      {/* Beside a stack the photo takes all the height to spare. */}
      <div className={`flex flex-1 flex-col p-6 enlarged:p-4 wrap-break-word ${shape === "beside" ? "lg:flex-none" : ""}`}>
        <h3 className="font-serif title-24 leading-tight text-balance">{title}</h3>
        {line && <p className="mt-2 text-base text-muted">{line}</p>}
        {go && (
          <div className="mt-auto flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 pt-5 text-[0.9375rem]">
            <span className="font-medium text-accent-text">
              {go}{" "}
              <span
                aria-hidden
                className="inline-block transition-transform duration-250 motion-safe:group-hover:translate-x-1"
              >
                →
              </span>
            </span>
            {from && (
              <span className="text-muted">
                from <span className="font-serif text-[1.1875rem] text-foreground">{from}</span>
              </span>
            )}
            {note && <span className="text-muted">{note}</span>}
          </div>
        )}
      </div>
    </Link>
  );
}
