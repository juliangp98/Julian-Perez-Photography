// The sessions of a booking, in the header of the owner's project page: one
// link per session in session order (sessionOrder in src/lib/bookings.ts),
// each with its name in the booking (sessionNames in src/lib/project-name.ts,
// as the couple's booking page names them) and its status, the page's own
// marked as the current page. Each link keeps the tab the page is on, so
// moving between sessions keeps what's being looked at. Server-safe.

import Link from "next/link";
import Badge from "@/components/ui/Badge";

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
    <nav aria-label={`Sessions in ${label}`} className="mt-3">
      <ul className="flex flex-wrap gap-2">
        {sessions.map((s) => {
          const current = s.id === currentId;
          return (
            <li key={s.id}>
              <Link
                href={`/admin/projects/${s.id}${query}`}
                aria-current={current ? "page" : undefined}
                className={`inline-flex items-center gap-2 rounded-full border py-1 pl-3 text-sm transition ${
                  s.status ? "pr-1" : "pr-3"
                } ${current ? "border-foreground" : "border-border hover:border-foreground"}`}
              >
                <span>{s.name}</span>
                {s.status && (
                  <Badge tone="muted" className="whitespace-nowrap">
                    {s.status}
                  </Badge>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
