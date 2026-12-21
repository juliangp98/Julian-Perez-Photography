import { formatDateTime, formatHumanDate, studioDayOf } from "@/lib/field-format";
import type { ThreadEvent } from "@/lib/thread-events";

// One event among a thread's messages (threadEvents): a single line that
// doesn't open, with its time on the right. A paid invoice (dayOnly) shows
// its studio day alone ("Nov 20, 2026"), since only the day is kept.
// `session` names the booking session the event is on, after its time, in a
// thread of several sessions.
export default function EventRow({ event, session }: { event: ThreadEvent; session?: string }) {
  const at = event.dayOnly
    ? formatHumanDate(studioDayOf(event.at), { month: "short" })
    : formatDateTime(event.at);
  const when = session ? `${at} · ${session}` : at;
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-1 text-xs text-muted">
      <span>{event.text}</span>
      <span>{when}</span>
    </li>
  );
}
