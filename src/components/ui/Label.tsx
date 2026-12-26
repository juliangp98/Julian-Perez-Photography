import type { ElementType, HTMLAttributes } from "react";

// A small line naming what's under it ("Where", "Your next step"), in plain
// words. `as` keeps the element the place needs: a heading, a list's term, a
// field's label or a group's legend. A form control's own label is Field's.
// Server-safe.

const TONES = { muted: "text-muted", gold: "text-accent-text", danger: "text-danger" };

export default function Label({
  as = "div",
  tone = "muted",
  className = "",
  ...rest
}: {
  as?: "div" | "span" | "p" | "h2" | "h3" | "dt" | "legend" | "label";
  tone?: keyof typeof TONES;
  // For `as="label"`: the id of the control it names.
  htmlFor?: string;
} & HTMLAttributes<HTMLElement>) {
  const Tag: ElementType = as;
  return <Tag {...rest} className={`text-sm ${TONES[tone]} ${className}`.trim()} />;
}
