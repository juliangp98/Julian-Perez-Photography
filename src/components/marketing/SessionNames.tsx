import Link from "next/link";
import { groupLabel } from "@/components/ui/GroupDivider";
import type { MenuGroup } from "@/lib/types";

// Every kind of session by its name alone, on a white card for each group. A
// page that says more of them uses SessionCards. Server-safe.

// How many share a row on a wide screen. Four wait for one where the longest
// name still fits on a line, and are two and two until then.
const ACROSS: Record<number, string> = { 3: "lg:grid-cols-3", 4: "xl:grid-cols-4" };

export default function SessionNames({ groups }: { groups: MenuGroup[] }) {
  return (
    <div className={`grid gap-4 sm:grid-cols-2 sm:gap-5 ${ACROSS[groups.length] ?? ""}`}>
      {groups.map((group) => (
        <div
          key={group.id}
          className="rounded-lg border border-border bg-white px-5.5 enlarged:px-4 pt-5.5 pb-3 wrap-anywhere sm:pt-6 sm:pb-4"
        >
          {/* It may run on into the card's side. With four in a row the longest
              is a few pixels too wide without it, and on a second line it would
              push its list below the others. */}
          <h3 className={`-mr-4 ${groupLabel}`}>{group.title}</h3>
          <ul className="mt-3 border-t border-border pt-2.5">
            {group.items.map((service) => (
              <li key={service.slug}>
                <Link
                  href={`/services/${service.slug}`}
                  className="flex min-h-11 items-center leading-snug transition hover:text-accent-text sm:min-h-9.5"
                >
                  {service.title}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
