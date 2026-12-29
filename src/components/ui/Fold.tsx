import type { ReactNode } from "react";

// A row that opens to what's in it: its title, a short note across from it
// (`note`: how many there are, how long it takes), a line under it (`under`),
// and the plus that turns as it opens. The browser's own <details> works by
// keyboard and with no script, and what's in it is on the page while it's shut.
// Its list draws the lines between the rows. A question that opens to its answer
// is QuestionRow. Server and client safe.
export default function Fold({
  title,
  note,
  under,
  open,
  id,
  children,
}: {
  title: ReactNode;
  note?: ReactNode;
  under?: ReactNode;
  // Open to begin with.
  open?: boolean;
  // The row's own id, for what moves the focus to it.
  id?: string;
  children: ReactNode;
}) {
  return (
    <details open={open || undefined} className="group/fold">
      <summary
        id={id}
        className="flex min-h-15 cursor-pointer list-none items-center justify-between gap-5 py-3 [&::-webkit-details-marker]:hidden"
      >
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline justify-between gap-x-5">
            <span className="min-w-0 font-serif text-xl leading-snug wrap-break-word">{title}</span>
            {note && <span className="text-[0.9375rem] text-muted">{note}</span>}
          </span>
          {under && <span className="mt-0.5 block text-[0.9375rem] text-muted">{under}</span>}
        </span>
        <span
          aria-hidden
          className="shrink-0 text-2xl leading-none text-accent transition-transform duration-200 group-open/fold:rotate-45"
        >
          +
        </span>
      </summary>
      <div className="pt-1 pb-6">{children}</div>
    </details>
  );
}

// The rows between their thin lines.
export function Folds({ children }: { children: ReactNode }) {
  return <div className="divide-y divide-border border-y border-border">{children}</div>;
}
