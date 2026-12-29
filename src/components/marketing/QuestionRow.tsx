import type { ReactNode } from "react";

// One question with its answer folded under it, on a service's page and on
// Common questions. Its list draws the lines between the rows. The browser's
// own <details> works by keyboard and with no script, and the answer is in the
// page while it's folded, which search engines ask for. `children` follow the
// answer. Server-safe.

export default function QuestionRow({
  question,
  answer,
  children,
}: {
  question: string;
  answer: string;
  children?: ReactNode;
}) {
  return (
    <details className="group">
      <summary className="flex min-h-15 cursor-pointer list-none items-center justify-between gap-6 enlarged:gap-3 py-3 text-[1.0625rem] font-medium [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">{question}</span>
        <span
          aria-hidden
          className="shrink-0 text-2xl leading-none text-accent transition-transform duration-200 group-open:rotate-45"
        >
          +
        </span>
      </summary>
      <div className="max-w-[44em] pb-5 leading-relaxed text-muted">
        <p className="whitespace-pre-line">{answer}</p>
        {children}
      </div>
    </details>
  );
}
