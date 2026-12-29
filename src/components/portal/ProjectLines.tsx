// The dashboard's cards: each project is a white card of its own, one across, and
// a booking is one card with a line for each of its sessions. Server-rendered.

import Link from "next/link";
import type { ReactNode } from "react";
import type { ClientRecordSafe } from "@/lib/clients";
import { shownLabel, stageLine, stagesFor, type StageProject } from "@/lib/client-status";
import { formatEventDate } from "@/lib/field-format";
import { projectDisplayName, serviceNoun } from "@/lib/project-name";

const card = "rounded-lg border border-border bg-white px-5 sm:px-7";

// A project's steps, small: the ones reached filled in, with the step's line as
// its name. A closed project, or one with no status yet, has none.
function StageBar({ stage }: { stage: StageProject }) {
  const { stages, closed } = stagesFor(stage);
  if (closed || !stage.status) return null;
  return (
    <span className="flex w-full items-center gap-1" role="img" aria-label={stageLine(stage)}>
      {stages.map((s) => (
        <span key={s.key} className={`h-1 flex-1 rounded-full ${s.state === "upcoming" ? "bg-rule" : "bg-accent"}`} />
      ))}
    </span>
  );
}

// One project or session as a line that opens it: its name, a line under it, and
// across from them its status and how far it has come.
function ProjectLine({
  href,
  name,
  detail,
  status,
  stage,
}: {
  href: string;
  name: string;
  detail?: string;
  status: string;
  stage: StageProject;
}) {
  return (
    <Link href={href} className="group/line flex flex-col gap-x-8 gap-y-2.5 py-4.5 sm:flex-row sm:items-center sm:justify-between">
      <span className="min-w-0">
        <span className="block font-serif text-[1.375rem] leading-snug text-balance wrap-break-word transition group-hover/line:text-accent-text">
          {name}
        </span>
        {detail && <span className="block text-muted">{detail}</span>}
      </span>
      <span className="grid shrink-0 gap-2 sm:w-45 sm:justify-items-end">
        <span className="text-[0.9375rem] text-muted">{status}</span>
        <StageBar stage={stage} />
      </span>
    </Link>
  );
}

export function ProjectCards({ projects, stages }: { projects: ClientRecordSafe[]; stages: Map<string, StageProject> }) {
  return (
    <ul className="space-y-4">
      {projects.map((p) => {
        const stage = stages.get(p.id) ?? { status: p.status };
        return (
          <li key={p.id} className={card}>
            <ProjectLine
              href={`/portal/projects/${p.id}`}
              name={projectDisplayName(p)}
              detail={[serviceNoun(p.serviceType), formatEventDate(p.eventDate)].filter(Boolean).join(", ")}
              status={shownLabel(stage, p.status)}
              stage={stage}
            />
          </li>
        );
      })}
    </ul>
  );
}

// An article named by the booking's name, which links to its page; each line
// links to its own session's section there. The links stand one after another,
// never one inside another.
export function BookingCard({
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
    <article aria-labelledby={headingId} className={card}>
      <h2 id={headingId} className="font-serif text-[1.625rem] leading-tight text-balance wrap-break-word">
        <Link href={`/portal/bookings/${id}`} className="block pt-5 pb-3.5 transition hover:text-accent-text">
          {label}
        </Link>
      </h2>
      <ul>
        {sessions.map((s) => (
          <li key={s.id} className="border-t border-border">
            <ProjectLine
              href={`/portal/bookings/${id}#session-${s.id}`}
              name={s.name}
              detail={formatEventDate(s.eventDate, { weekday: true }) || "Date to be set"}
              status={shownLabel(s.stage, s.status)}
              stage={s.stage}
            />
          </li>
        ))}
      </ul>
    </article>
  );
}

// The gold words over a group of cards, with a line out to the edge.
export function CardsDivider({ children }: { children: ReactNode }) {
  return (
    <h2 className="flex items-center gap-4 text-[0.9375rem] font-medium text-accent-text after:h-px after:flex-1 after:bg-rule">
      {children}
    </h2>
  );
}
