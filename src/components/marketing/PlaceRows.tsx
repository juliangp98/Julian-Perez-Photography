import Link from "next/link";

// Places a visitor may want next, a row to each and each one link: beside the
// block that closes a page (ClosingBlock), on a page that isn't there
// (ProblemPage), beside the inquiry form, and as the calls on Book. They're
// worded in src/lib/closing-places.ts. Server-safe.

export type ClosingPlace = {
  title: string;
  line: string;
  // A page of the site's, an email address (mailto:), or with `external`
  // somebody else's page, which opens in a tab of its own.
  href: string;
  external?: boolean;
};

const ROW =
  "group flex min-h-19 items-center justify-between gap-5 enlarged:gap-2 py-3.5 not-first:border-t not-first:border-border";

export default function PlaceRows({
  places,
  label = "Where to next",
  className = "",
}: {
  places: ClosingPlace[];
  // What the list is, for a screen reader.
  label?: string;
  className?: string;
}) {
  return (
    <nav aria-label={label} className={`flex min-w-0 flex-1 flex-col justify-center ${className}`}>
      {places.map(({ title, line, href, external }) => {
        const words = (
          <>
            <span className="min-w-0">
              <span className="block text-[1.0625rem] font-medium">{title}</span>{" "}
              <span className="mt-0.5 block text-[0.9375rem] text-muted">{line}</span>
            </span>
            <span
              aria-hidden
              className="shrink-0 text-xl text-accent transition-transform duration-250 motion-safe:group-hover:translate-x-1"
            >
              →
            </span>
          </>
        );
        if (href.startsWith("/")) {
          return (
            <Link key={title} href={href} className={ROW}>
              {words}
            </Link>
          );
        }
        return (
          <a key={title} href={href} className={ROW} {...(external && { target: "_blank", rel: "noreferrer" })}>
            {words}
          </a>
        );
      })}
    </nav>
  );
}
