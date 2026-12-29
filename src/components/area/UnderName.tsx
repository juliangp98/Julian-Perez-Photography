import type { ReactNode } from "react";

// A line under a project's name in either area, its parts apart from one another
// and on lines of their own where they don't fit. `strong` is for what the hub
// says of the day itself, over the quieter line with who to write to.
export default function UnderName({
  parts,
  strong = false,
  className = "mt-2",
}: {
  parts: ReactNode[];
  strong?: boolean;
  className?: string;
}) {
  const shown = parts.filter(Boolean);
  if (!shown.length) return null;
  return (
    <p className={`flex flex-wrap gap-x-7 gap-y-0.5 ${strong ? "" : "text-muted"} sm:text-[1.0625rem] ${className}`}>
      {shown.map((part, i) => (
        <span key={i} className="min-w-0 wrap-anywhere">
          {part}
        </span>
      ))}
    </p>
  );
}
