// A small chip: a status read at a glance (fit, urgency, where a project
// stands), a booking's name or a tag. Gold is for a client's status and a
// booking's name. A name can run to 100 letters, so a chip wraps, and its
// corners are rounded rather than full: a full round would cut into the letters
// at the ends of a second line.
const TONES = {
  good: "bg-green-50 text-green-800 border-green-200",
  warn: "bg-amber-50 text-amber-800 border-amber-200",
  bad: "bg-red-50 text-danger border-red-200",
  muted: "bg-border/40 text-muted border-border",
  gold: "bg-accent/10 text-accent-text border-accent/30",
};
export type BadgeTone = keyof typeof TONES;

export default function Badge({
  tone,
  children,
  className = "",
}: {
  tone: BadgeTone;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      data-badge=""
      className={`inline-block max-w-full rounded-2xl border px-2.5 py-0.5 text-sm font-medium wrap-break-word ${TONES[tone]} ${className}`.trim()}
    >
      {children}
    </span>
  );
}
