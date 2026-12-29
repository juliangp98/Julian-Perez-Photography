// A list of projects in the hub, one line each (boardLine in src/lib/board.ts),
// between thin rules: the projects page's lists, and what Ask found. The whole
// line opens the project. On a computer it's five columns. Under that the name
// and the day share the first line and the rest follow, one under another.
// Server and client safe.

import Link from "next/link";
import type { BoardLine } from "@/lib/board";

export default function ProjectLines({ lines }: { lines: readonly BoardLine[] }) {
  return (
    <ul className="divide-y divide-border border-y border-border">
      {lines.map((line) => (
        <li key={line.id}>
          <Link
            href={`/admin/projects/${line.id}`}
            className="group/line grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-5 py-4 lg:min-h-16.5 lg:grid-cols-[7rem_minmax(0,1.35fr)_minmax(0,1fr)_minmax(0,1.35fr)_11.5rem] lg:items-center lg:py-2.5"
          >
            <span className="min-w-0 wrap-anywhere">
              <span className="block font-serif text-xl leading-snug transition group-hover/line:text-accent-text">
                {line.name}
              </span>
              {line.booking && <span className="block text-sm text-muted">{line.booking}</span>}
            </span>
            <span className="max-w-36 text-right text-[0.9375rem] wrap-anywhere lg:order-first lg:text-left lg:font-medium">
              {line.date}
            </span>
            <span className="col-span-2 min-w-0 text-[0.9375rem] text-muted lg:col-span-1 lg:text-base">{line.kind}</span>
            <span
              className={`col-span-2 min-w-0 text-[0.9375rem] wrap-anywhere empty:hidden lg:col-span-1 lg:text-base lg:empty:block ${
                line.onToday ? "font-medium text-accent-text" : "text-muted"
              }`}
            >
              {line.next}
            </span>
            <span className="col-span-2 min-w-0 text-sm text-muted empty:hidden lg:col-span-1 lg:text-right lg:text-[0.9375rem] lg:empty:block">
              {line.contact}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
