import type { SelectHTMLAttributes } from "react";
import { compactInputClass, controlClass } from "./Field";

// The site's one dropdown control. SelectField wraps it with a label; use it
// bare for compact pickers in tool bars and filters (give those an
// aria-label). Options and optgroups go in as children. `select-look`
// (globals.css) gives it the site's own arrow, and the height of the box beside
// it in Safari.
export default function Select({
  density = "regular",
  invalid = false,
  className = "",
  ...rest
}: Omit<SelectHTMLAttributes<HTMLSelectElement>, "size"> & {
  density?: "regular" | "compact";
  invalid?: boolean;
}) {
  // Its longest option never makes it wider than what it stands in.
  const base = density === "compact" ? `${compactInputClass} max-w-full` : controlClass(invalid, "disabled:opacity-50");
  return <select {...rest} className={`${base} select-look pr-10 ${className}`.trim()} />;
}
