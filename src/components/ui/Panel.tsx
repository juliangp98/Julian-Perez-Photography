import type { ReactNode } from "react";

// The site's white content box. CalloutCard (a closing call to action) and
// the hub's and the portal's parts are built on it. `tone` sets the border:
// `next` is the gold edge along the top of the one step a page leads with. `size`
// is the padding; `surface` the fill, white or the page's own color for a
// box set inside another. Extra classes append via `className`.
const TONES = {
  default: "border-border",
  accent: "border-accent",
  next: "border-border border-t-3 border-t-accent",
  danger: "border-danger/40",
};

const SIZES = { md: "p-5 enlarged:p-4", roomy: "p-5 enlarged:p-4 sm:px-7 sm:py-6", lg: "p-8 enlarged:p-4" };

export default function Panel({
  tone = "default",
  size = "md",
  surface = "white",
  className = "",
  children,
}: {
  tone?: keyof typeof TONES;
  size?: keyof typeof SIZES;
  surface?: "white" | "background";
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={`rounded-lg border ${surface === "white" ? "bg-white" : "bg-background"} ${TONES[tone]} ${SIZES[size]} ${className}`.trim()}
    >
      {children}
    </div>
  );
}
