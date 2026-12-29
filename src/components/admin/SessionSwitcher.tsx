// The sessions of a booking, in the header of the owner's project page: one
// link per session in session order (sessionOrder in src/lib/bookings.ts),
// each with its name in the booking (sessionNames in src/lib/project-name.ts,
// as the couple's booking page names them) and its status, the page's own
// marked as the current page and not underlined. Each link keeps the tab the page is on, so
// moving between sessions keeps what's being looked at. Server-safe.

import Link from "next/link";
import { buttonClass } from "@/components/ui/Button";

export type SwitcherSession = { id: string; name: string; status: string };

export default function SessionSwitcher({
  label,
  sessions,
  currentId,
  tab,
}: {
  // The booking's name.
  label: string;
  sessions: SwitcherSession[];
  // The session the page is on.
  currentId: string;
  // The tab the page is on (none for the Overview).
  tab?: string;
}) {
  const query = tab ? `?tab=${tab}` : "";
  return (
    <nav aria-label={`Sessions in ${label}`}>
      <ul className="flex flex-wrap gap-x-6">
        {sessions.map((s) => {
          const current = s.id === currentId;
          const words = (
            <span className="min-w-0 wrap-anywhere">
              {s.name}
              {s.status && <span className="font-normal text-muted">, {s.status}</span>}
            </span>
          );
          return (
            <li key={s.id} className="max-w-full">
              <Link
                href={`/admin/projects/${s.id}${query}`}
                aria-current={current ? "page" : undefined}
                className={current ? "inline-flex min-h-11 max-w-full items-center text-[0.9375rem] font-medium" : buttonClass("text")}
              >
                {words}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
