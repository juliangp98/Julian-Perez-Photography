import Link from "next/link";
import Badge from "@/components/ui/Badge";
import { shownLabel, stageLine, stagesFor, type StageProject } from "@/lib/client-status";
import { formatEventDate } from "@/lib/field-format";

// A project's steps, small: the ones reached filled in. The dashboard's
// project cards and a booking card's sessions draw the same bar, with the
// step line as its name; a closed project, or one with no status yet, has
// none.
export function StageBar({ stage }: { stage: StageProject }) {
  const { stages, closed } = stagesFor(stage);
  if (closed || !stage.status) return null;
  return (
    <div className="mt-3 flex items-center gap-1" role="img" aria-label={stageLine(stage)}>
      {stages.map((s) => (
        <span key={s.key} className={`h-1 flex-1 rounded-full ${s.state === "upcoming" ? "bg-border" : "bg-accent"}`} />
      ))}
    </div>
  );
}

// One booking on the portal's dashboard: an article named by its name,
// which links to the booking's page, then a line per session in session
// order (its name, status, date and stage bar), each linking to its own
// section on that page. The links sit side by side, never one inside
// another.
export default function BookingCard({
  id,
  label,
  sessions,
}: {
  id: string;
  label: string;
  sessions: { id: string; name: string; status?: string; eventDate?: string; stage: StageProject }[];
}) {
  const headingId = `booking-${id}`;
  return (
    <article aria-labelledby={headingId} className="rounded-lg border-2 border-accent/40 bg-accent/[0.03] p-5 lg:p-6">
      <h2 id={headingId} className="wrap-break-word font-serif text-2xl">
        <Link href={`/portal/bookings/${id}`} className="transition hover:text-accent">
          {label}
        </Link>
      </h2>
      <ul className="mt-5 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
        {sessions.map((s) => (
          <li key={s.id} className="min-w-0">
            <Link
              href={`/portal/bookings/${id}#session-${s.id}`}
              className="block h-full rounded-lg border border-accent bg-white p-5 transition hover:border-foreground"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <div className="min-w-0 wrap-break-word font-serif text-xl">{s.name}</div>
                <Badge tone="gold">{shownLabel(s.stage, s.status)}</Badge>
              </div>
              <div className="mt-2 text-sm text-muted">{formatEventDate(s.eventDate) || "Date to be set"}</div>
              <StageBar stage={s.stage} />
            </Link>
          </li>
        ))}
      </ul>
    </article>
  );
}
