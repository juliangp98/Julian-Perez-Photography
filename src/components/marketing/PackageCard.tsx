import type { ReactNode } from "react";
import type { Package } from "@/lib/types";

// A package or a bundle on a service page. `action` is a link at the card's
// foot, which the bundles have ("Ask about this bundle").
export default function PackageCard({ pkg, action }: { pkg: Package; action?: ReactNode }) {
  return (
    <div
      className={`rounded-lg border p-6 flex flex-col ${
        pkg.featured
          ? "border-accent bg-white shadow-sm"
          : "border-border bg-white"
      }`}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="font-serif text-2xl">{pkg.name}</h3>
        {pkg.featured && (
          <span className="text-sm uppercase tracking-[0.08em] text-accent-text">
            Most popular
          </span>
        )}
      </div>
      {pkg.tagline && (
        <p className="mt-2 text-sm text-muted italic">
          {pkg.tagline}
        </p>
      )}
      <div className="mt-3">
        <div className="text-3xl font-serif">{pkg.price}</div>
        {pkg.priceNote && (
          <div className="text-sm text-muted mt-1">
            {pkg.priceNote}
          </div>
        )}
        {pkg.duration && (
          <div className="text-sm text-muted mt-2">{pkg.duration}</div>
        )}
        {/* Crew configuration sits adjacent to duration since both are
            descriptive metadata about the offering. Photo packages leave
            this unset; wedding-films hybrid + Solo Story Film tiers
            populate it. */}
        {pkg.crewSize && (
          <div className="text-sm text-muted mt-1">
            <span className="text-accent mr-2" aria-hidden>·</span>
            {pkg.crewSize}
          </div>
        )}
      </div>
      <ul className="mt-5 space-y-2 text-sm flex-1">
        {pkg.inclusions.map((item) => (
          <li key={item} className="flex gap-2">
            <span className="text-accent">—</span>
            <span>{item}</span>
          </li>
        ))}
      </ul>
      {/* Honesty disclosure — surfaces a tradeoff that the tier's price
          reflects (e.g. the gear-switch coverage gap on Solo Hybrid).
          Visually distinct from the inclusions list above so it reads
          as a disclosure rather than a feature bullet. */}
      {pkg.honestyNote && (
        <div className="mt-5 pt-4 border-t border-border text-sm leading-relaxed text-muted italic">
          {pkg.honestyNote}
        </div>
      )}
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}
