import { formatDateTime, formatHumanDate, studioDayOf } from "@/lib/field-format";
import type { ThreadEvent } from "@/lib/thread-events";

// One event among a thread's messages (threadEvents): a single line that
// doesn't open, with its time on the right. A paid invoice (dayOnly) shows
// its studio day alone ("Nov 20, 2026"), since only the day is kept.
// `session` names the booking session the event is on, after its time, in a
// thread of several sessions. Where the thread has messages too (`beside`), the
// time stops short of the edge, in line with theirs, which have an arrow after it.
export default function EventRow({ event, session, beside }: { event: ThreadEvent; session?: string; beside: boolean }) {
  const at = event.dayOnly
    ? formatHumanDate(studioDayOf(event.at), { month: "short" })
    : formatDateTime(event.at);
  const when = session ? `${at} · ${session}` : at;
  return (
    <li
      className={`flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-3 text-sm text-muted ${beside ? "sm:pr-7" : ""}`.trim()}
    >
      <span className="min-w-0 wrap-anywhere">{event.text}</span>
      <span>{when}</span>
    </li>
  );
}
