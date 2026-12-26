import type { ReactNode } from "react";
import Link from "next/link";
import Button from "@/components/ui/Button";
import { REPLY_WITHIN } from "@/lib/site-settings-data";

// The block that closes a public page: one invitation to write, and beside it
// the places a visitor may want next. Each place is one link. A page passes
// only places that exist, and with none the invitation stands alone. Stacked
// until the screen is wide enough for both. Server-safe.

export type ClosingPlace = { title: string; line: string; href: string };

export default function ClosingBlock({
  call,
  places = [],
  inquireHref = "/inquire",
  line = `Send a date and a few details. I reply ${REPLY_WITHIN}.`,
}: {
  // The discovery call's own address, which opens in a new tab.
  call: string;
  places?: ClosingPlace[];
  // The inquiry form, with a service filled in when the page is about one.
  inquireHref?: string;
  line?: ReactNode;
}) {
  return (
    <div className="flex flex-col rounded-lg border border-border bg-white wrap-break-word lg:flex-row">
      <div className="min-w-0 flex-1 px-6 py-8 lg:p-14">
        <h2 className="font-serif text-[32px] leading-[1.18] text-balance sm:text-[42px]">
          Tell me what you&rsquo;re planning.
        </h2>
        <p className="mt-3.5 max-w-[26em] text-muted">{line}</p>
        <Button href={inquireHref} variant="main" className="mt-6">
          Start an inquiry
        </Button>
        <p className="mt-2 flex flex-wrap items-center gap-x-1.5 text-[15px] text-muted">
          Rather talk it through?{" "}
          <a
            href={call}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-11 items-center text-foreground underline underline-offset-4 hover:text-accent-text"
          >
            Schedule a discovery call
          </a>
        </p>
      </div>
      {places.length > 0 && (
        <nav
          aria-label="Where to next"
          className="flex min-w-0 flex-1 flex-col justify-center border-t border-border px-6 py-2 lg:border-t-0 lg:border-l lg:px-14 lg:py-8"
        >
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
      )}
    </div>
  );
}
