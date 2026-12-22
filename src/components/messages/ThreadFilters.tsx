import Link from "next/link";
import { buttonClass } from "@/components/ui/Button";
import { SHOW_KEYS, SHOW_LABELS, type ShowKey } from "@/lib/admin-tabs";

// The owner's thread filters on the project page's Messages tab: All, then
// one link per `?show=` key (SHOW_KEYS), each with its count. The filters
// overlap, so the counts can add up to more than the thread holds.

// What a filter link keeps of the current address: the tab and the hand-off
// (compose, doc, pay). So the page's composeKey stays, and Compose isn't remounted:
// a hand-off's prefill, the inquiry panel and the open bar all stay.
export type ShowQuery = { tab?: string; compose?: string; doc?: string; pay?: string };

// The project page's address under a filter, or All with none.
export function showHref(page: string, keep: ShowQuery, show?: ShowKey): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...keep, show })) if (value) params.set(key, value);
  const query = params.toString();
  return query ? `${page}?${query}` : page;
}

export default function ThreadFilters({
  page,
  keep,
  show,
  counts,
}: {
  page: string;
  keep: ShowQuery;
  // The filter showing; none is All.
  show?: ShowKey;
  // How many messages each filter holds.
  counts: Record<ShowKey, number>;
}) {
  const links: { key?: ShowKey; label: string; count?: number }[] = [
    { label: "All" },
    ...SHOW_KEYS.map((key) => ({ key, label: SHOW_LABELS[key], count: counts[key] })),
  ];
  return (
    <nav aria-label="Message filters" className="flex flex-wrap gap-2">
      {links.map(({ key, label, count }) => {
        const current = key === show;
        return (
          <Link
            key={key ?? "all"}
            href={showHref(page, keep, key)}
            scroll={false}
            aria-current={current ? "page" : undefined}
            className={buttonClass(current ? "primary" : "ghost", "sm")}
          >
            {label}
            {count !== undefined && (
              <>
                {" "}
                <span className={current ? undefined : "text-muted"}>({count})</span>
              </>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
