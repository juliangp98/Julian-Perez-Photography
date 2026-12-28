import type { ReactNode } from "react";
import Label from "./Label";

// What's known about something, as a list of names with their words under them
// ("Guest count", "120"). `columns` puts them two across where there's room.
// Server-safe.
export function Facts({ columns = false, children }: { columns?: boolean; children: ReactNode }) {
  return <dl className={`grid gap-x-6 gap-y-3.5 ${columns ? "sm:grid-cols-2" : ""}`.trim()}>{children}</dl>;
}

// One of them, or nothing where there's nothing to say. `lines` keeps the line
// breaks in what was written, and `wide` takes the whole row.
export function Fact({
  label,
  lines = false,
  wide = false,
  children,
}: {
  label: string;
  lines?: boolean;
  wide?: boolean;
  children?: ReactNode;
}) {
  if (!children) return null;
  return (
    <div className={`min-w-0 ${wide ? "col-span-full" : ""}`.trim()}>
      <Label as="dt">{label}</Label>
      <dd className={`mt-0.5 wrap-anywhere ${lines ? "whitespace-pre-line" : ""}`.trim()}>{children}</dd>
    </div>
  );
}
