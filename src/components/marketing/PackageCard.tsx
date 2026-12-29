import type { ReactNode } from "react";
import type { Package } from "@/lib/types";

// The grid the package cards stand in, which lines them up: every card in a
// row shares its five lines (name, tagline, price, list, foot), so prices start
// level however the taglines wrap. A card brings its own space below in place
// of a row gap, which would open once for each line, the empty ones included.
// `pairs` is for a column of the hub's, which has room for two across at most and
// goes by its own width, not the window's.
export function PackageGrid({ pairs = false, children }: { pairs?: boolean; children: ReactNode }) {
  if (pairs) {
    return (
      <div className="@container">
        <div className="-mb-5 grid grid-cols-1 gap-x-5 @xl:grid-cols-2">{children}</div>
      </div>
    );
  }
  return <div className="-mb-5 grid grid-cols-1 gap-x-5 md:grid-cols-2 xl:grid-cols-3">{children}</div>;
}

// A price with words around its amount ("Starting at $2,500", "+$2,400 added to
// your photo package"), split so only the amount is large. One with no amount
// ("Custom quote") or with two stays whole.
function priceParts(price: string): { before?: string; amount: string; after?: string } {
  const parts = /^(?:(.*)\s)?(\+?\$\d\S*)(?:\s(.*))?$/.exec(price.trim());
  if (!parts || price.split("$").length > 2) return { amount: price };
  const [, before, amount, after] = parts;
  return { before, amount, after };
}

// A package or a bundle on a service page, inside a PackageGrid. `action` is a
// link at the card's foot, which the bundles have ("Ask about this bundle").
// With an `id` (packageId in service-guides.ts) a link on the page can lead to
// it, clear of the menu and with the focus. `mark` stands beside the price: the
// hub's, on one that isn't today's.
export default function PackageCard({
  pkg,
  action,
  mark,
  id,
}: {
  pkg: Package;
  action?: ReactNode;
  mark?: ReactNode;
  id?: string;
}) {
  const { before, amount, after } = priceParts(pkg.price);
  // One element with its spaces in it, so the whole price is copied and read out
  // as it was typed.
  const price = (
    <div data-price className="mt-3.5 font-serif title-36 leading-[1.3]">
      {before && (
        <>
          <span className="font-sans text-[0.9375rem] text-muted">{before}</span>{" "}
        </>
      )}
      {amount}
      {after && (
        <>
          {" "}
          <span className="block font-sans text-[0.9375rem] leading-normal text-muted">{after}</span>
        </>
      )}
    </div>
  );
  // Each part names its line, so a card without one leaves it empty rather than
  // moving up. The thicker edge takes its extra from the padding, so the words
  // stay level with the cards beside it.
  return (
    <div
      id={id}
      tabIndex={id ? -1 : undefined}
      className={`row-span-5 mb-5 grid lands grid-cols-1 grid-rows-subgrid rounded-lg bg-white wrap-break-word outline-offset-4 outline-accent focus-visible:outline-2 ${
        pkg.featured
          ? "border-2 border-accent p-[calc(1.75rem-1px)] enlarged:p-[calc(1rem-1px)] shadow-md shadow-send/8"
          : "border border-border p-7 enlarged:p-4"
      }`}
    >
      <div className="row-start-1 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="min-w-0 font-serif title-25 leading-tight">{pkg.name}</h3>
        {pkg.featured && (
          <span className="text-sm uppercase tracking-[0.08em] text-accent-text">
            Most popular
          </span>
        )}
      </div>
      {pkg.tagline && (
        <p className="row-start-2 mt-1.5 text-base text-muted italic">
          {pkg.tagline}
        </p>
      )}
      <div className="row-start-3">
        {mark ? (
          <div className="flex flex-wrap items-center gap-x-3">
            {price}
            <span className="mt-3.5">{mark}</span>
          </div>
        ) : (
          price
        )}
        {pkg.priceNote && (
          <div className="mt-1 text-sm text-muted">
            {pkg.priceNote}
          </div>
        )}
        {pkg.duration && (
          <div className="mt-1 text-[0.9375rem] text-muted">{pkg.duration}</div>
        )}
        {/* Who films, on the film tiers. A photo package leaves it unset. */}
        {pkg.crewSize && (
          <div className="text-[0.9375rem] text-muted">{pkg.crewSize}</div>
        )}
      </div>
      {/* Safari reads a list without bullets as no list, unless it's told. The
          dash is a drawn line, so nothing reads it out on every item, and a
          border, so it's still there in high contrast. */}
      <ul role="list" className="row-start-4 mt-5 space-y-2 border-t border-border pt-5 text-base">
        {pkg.inclusions.map((item) => (
          <li key={item} className="flex gap-3">
            <span aria-hidden className="mt-[0.7em] w-3 shrink-0 border-t-2 border-accent/60" />
            <span className="min-w-0">{item}</span>
          </li>
        ))}
      </ul>
      {(pkg.honestyNote || action) && (
        <div className="row-start-5">
          {/* The small print: a tradeoff the price reflects (the coverage gap
              on Solo Hybrid). Set apart from the list, so it doesn't read as
              one more thing included. */}
          {pkg.honestyNote && (
            <div className="mt-6 border-t border-border pt-4 text-sm leading-relaxed text-muted italic">
              {pkg.honestyNote}
            </div>
          )}
          {action && <div className="mt-6">{action}</div>}
        </div>
      )}
    </div>
  );
}
