import PackageCard, { PackageGrid } from "@/components/marketing/PackageCard";
import Badge from "@/components/ui/Badge";
import { Fact, Facts } from "@/components/ui/Facts";
import Label from "@/components/ui/Label";
import { textLink } from "@/components/ui/tab-look";
import { webAddress } from "@/lib/admin-links";
import { bookingTerms } from "@/lib/services-data";
import type { ServiceCategory } from "@/lib/types";

const earlierPrice = (year?: string) => (year ? <Badge tone="muted">{`${year} price`}</Badge> : undefined);

// A service's collections and booking terms: each package on the site's own
// card, under its group's name where the service has groups, then the bundles
// it's part of (a line each, bundleHubLine), the add-ons and pricing note, the
// retainer, date hold and turnaround set in Studio, and the sample gallery. A
// project's Call tab and the Content page's Collections tab show the same, the
// Call tab at the prices the project began under (pricesFor in
// src/lib/price-history.ts), each marked where it isn't today's.
export default function ServiceCollections({
  service,
  bundles = [],
}: {
  service: Pick<
    ServiceCategory,
    | "slug"
    | "packages"
    | "addOns"
    | "pricingNote"
    | "retainerPercent"
    | "holdDays"
    | "turnaroundDays"
    | "sampleGalleryUrl"
  >;
  bundles?: string[];
}) {
  const packages = service.packages ?? [];
  const addOns = service.addOns ?? [];
  const gallery = webAddress(service.sampleGalleryUrl);
  // One left out of the groups is named as the site's page names it.
  const hasGroups = packages.some((p) => p.group);
  const groupOf = (p: (typeof packages)[number]) => p.group || (hasGroups ? "Other" : "");
  const groups = [...new Set(packages.map(groupOf))];
  return (
    <div className="space-y-6">
      {packages.length > 0 ? (
        groups.map((group) => (
          <div key={group}>
            {group && <h3 className="mb-3 font-serif text-lg">{group}</h3>}
            <PackageGrid pairs>
              {packages
                .filter((p) => groupOf(p) === group)
                .map((p, i) => (
                  <PackageCard key={`${i}-${p.name}`} pkg={p} mark={earlierPrice(p.priceYear)} />
                ))}
            </PackageGrid>
          </div>
        ))
      ) : (
        <p className="text-muted">No collections in Studio yet.</p>
      )}
      {bundles.length > 0 && (
        <div>
          <Label>Bundles</Label>
          <ul className="mt-1 space-y-1.5">
            {bundles.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
      {addOns.length > 0 && (
        <div>
          <Label>Add-ons</Label>
          <ul className="mt-1 space-y-2.5">
            {addOns.map((a, i) => (
              <li key={`${i}-${a.name}`}>
                <span className="flex flex-wrap items-center gap-x-3">
                  <span className="min-w-0">
                    <span className="font-medium">{a.name}</span>
                    {`: ${a.price}`}
                  </span>
                  {earlierPrice(a.priceYear)}
                </span>
                {a.description && <span className="block text-[0.9375rem] text-muted">{a.description}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {service.pricingNote && <p className="max-w-[44em] text-[0.9375rem] text-muted">{service.pricingNote}</p>}
      <Facts columns>
        {bookingTerms(service).map((t) => (
          <Fact key={t.label} label={t.label}>
            {t.value}
          </Fact>
        ))}
      </Facts>
      {gallery ? (
        <p>
          <a
            href={gallery}
            target="_blank"
            rel="noreferrer"
            className={textLink}
          >
            Sample gallery
          </a>
        </p>
      ) : (
        <p className="text-muted">No sample gallery in Studio yet.</p>
      )}
    </div>
  );
}
