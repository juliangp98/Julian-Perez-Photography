import Badge from "@/components/ui/Badge";
import Button from "@/components/ui/Button";
import CalloutCard from "@/components/ui/CalloutCard";
import Label from "@/components/ui/Label";
import type { AnswerGroup } from "@/lib/questionnaire-digest";

// One "Planning questionnaire" callout, shared by the admin project page and the
// client portal so both read identically. Two states:
//
// - Not started: a plain prompt via the shared CalloutCard, with the way to open
//   it and nothing to collapse yet. The way in is quiet (`asked`) where the
//   page's next step asks for the same.
// - Submitted: a collapsible <details> (the FAQ-accordion pattern, no JS,
//   keyboard- and screen-reader-accessible). Collapsed by default to a
//   "Submitted" card that pops out to the grouped answer read-out, an optional
//   raw-JSON disclosure (admin), and an optional action (the portal's, to
//   change them). An answer that lists uploaded files shows their names, each a
//   link when the viewer may open it (buildAnswerGroups decides).
//
// Submitted state is derived from the presence of answers or a raw snapshot.

export default function QuestionnaireCallout({
  groups,
  rawSnapshot,
  action,
  title,
  description,
  defaultOpen,
  level,
  asked = false,
}: {
  groups?: AnswerGroup[] | null;
  rawSnapshot?: string;
  action?: { label: string; href: string };
  title?: string;
  description?: React.ReactNode;
  defaultOpen?: boolean;
  // The not-started card's heading level: an h3 inside a booking's session
  // section, an h2 everywhere else.
  level?: 2 | 3;
  asked?: boolean;
}) {
  const hasGroups = !!groups && groups.length > 0;
  const submitted = hasGroups || !!rawSnapshot?.trim();

  // Not started — a clear, non-collapsible prompt in the same slot the submitted
  // card occupies, so the call to open the questionnaire is never hidden.
  if (!submitted) {
    return (
      <CalloutCard
        tone="neutral"
        size="md"
        level={level}
        title={title ?? "Your planning questionnaire"}
        description={description}
        actions={action ? [{ ...action, variant: asked ? "second" : "main" }] : undefined}
      />
    );
  }

  // Submitted — collapsible read-out.
  return (
    <details
      open={defaultOpen ?? false}
      className="group rounded-lg border border-border bg-white p-5"
    >
      <summary className="flex items-start justify-between gap-4 cursor-pointer list-none [&::-webkit-details-marker]:hidden">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <Label as="span">Planning questionnaire</Label>
            <Badge tone="gold">Submitted</Badge>
          </div>
          <div className="mt-1.5 font-serif text-xl">{title ?? "Your answers"}</div>
        </div>
        <span
          aria-hidden
          className="shrink-0 text-2xl leading-none text-accent transition-transform duration-200 group-open:rotate-45"
        >
          +
        </span>
      </summary>

      <div className="mt-5">
        {hasGroups ? (
          <div className="space-y-5">
            {groups!.map((g) => (
              <div key={g.section}>
                <Label tone="gold">{g.section}</Label>
                <dl className="mt-2 divide-y divide-border">
                  {g.items.map((it, i) => (
                    <div
                      key={i}
                      className="py-2 sm:grid sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-4"
                    >
                      <dt className="text-sm text-muted sm:pt-0.5">{it.label}</dt>
                      {"files" in it ? (
                        <dd className="mt-0.5 wrap-anywhere sm:mt-0">
                          <ul className="space-y-1">
                            {it.files.map((f, j) => (
                              <li key={j}>
                                {f.href ? (
                                  <a
                                    href={f.href}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="underline underline-offset-4 hover:text-accent"
                                  >
                                    {f.name}
                                  </a>
                                ) : (
                                  f.name
                                )}
                              </li>
                            ))}
                          </ul>
                        </dd>
                      ) : (
                        <dd className="mt-0.5 whitespace-pre-line wrap-anywhere sm:mt-0">
                          {it.value}
                        </dd>
                      )}
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted">
            Your answers are saved to this project.
          </p>
        )}

        {rawSnapshot?.trim() && (
          <details className="mt-4">
            <summary className="cursor-pointer text-sm text-muted">
              View raw JSON
            </summary>
            <pre className="mt-2 overflow-x-auto whitespace-pre-wrap rounded bg-border/30 p-4 text-sm">
              {rawSnapshot}
            </pre>
          </details>
        )}

        {action && (
          <div className="mt-5">
            <Button href={action.href} variant="main">
              {action.label}
            </Button>
          </div>
        )}
      </div>
    </details>
  );
}
