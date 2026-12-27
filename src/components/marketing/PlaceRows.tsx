import Link from "next/link";

// Places a visitor may want next, a row to each and each one link: beside the
// block that closes a page (ClosingBlock), and on a page that isn't there
// (ProblemPage). They're worded in src/lib/closing-places.ts. Server-safe.

export type ClosingPlace = { title: string; line: string; href: string };

export default function PlaceRows({ places, className }: { places: ClosingPlace[]; className: string }) {
  return (
    <nav aria-label="Where to next" className={`flex min-w-0 flex-1 flex-col justify-center ${className}`}>
      {places.map((place, i) => (
        <Link
          key={place.href}
          href={place.href}
          className={`group flex min-h-19 items-center justify-between gap-5 py-3.5 ${i > 0 ? "border-t border-border" : ""}`}
        >
          <span className="min-w-0">
            <span className="block text-[17px] font-medium">{place.title}</span>{" "}
            <span className="mt-0.5 block text-[15px] text-muted">{place.line}</span>
          </span>
          <span
            aria-hidden
            className="shrink-0 text-xl text-accent transition-transform duration-250 motion-safe:group-hover:translate-x-1"
          >
            →
          </span>
        </Link>
      ))}
    </nav>
  );
}
