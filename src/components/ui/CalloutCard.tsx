import Button from "./Button";
import Label from "./Label";
import Panel from "./Panel";

// A page's closing call to action: an optional label, a serif title, a short
// description, and what to do. An action is the outlined one unless it says
// `second`, the quiet words beside it. The title is an h2 unless `level` says
// otherwise (an h3 inside a booking session's section).

export type CalloutAction = {
  label: string;
  href: string;
  variant?: "main" | "second";
  external?: boolean;
};

export default function CalloutCard({
  eyebrow,
  title,
  description,
  actions,
  tone = "accent",
  level = 2,
  className = "",
  children,
}: {
  eyebrow?: string;
  title: string;
  description?: React.ReactNode;
  actions?: CalloutAction[];
  tone?: "accent" | "neutral";
  level?: 2 | 3;
  className?: string;
  children?: React.ReactNode;
}) {
  const Title = level === 3 ? "h3" : "h2";
  return (
    <Panel tone={tone === "accent" ? "accent" : "default"} size="lg" className={className}>
      {eyebrow && <Label tone="gold">{eyebrow}</Label>}
      <Title className={`font-serif text-2xl ${eyebrow ? "mt-2" : ""}`}>{title}</Title>
      {description && (
        <p className="mt-2 text-sm text-muted leading-relaxed">
          {description}
        </p>
      )}
      {actions && actions.length > 0 && (
        <div className="mt-5 flex flex-wrap gap-x-6 gap-y-2">
          {actions.map((a) => (
            <Button
              key={`${a.href}-${a.label}`}
              href={a.href}
              external={a.external}
              variant={a.variant ?? "main"}
            >
              {a.label}
            </Button>
          ))}
        </div>
      )}
      {children}
    </Panel>
  );
}
