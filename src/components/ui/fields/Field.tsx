import type { ReactNode } from "react";

// Shared chrome + classes for every form control on the site, so the input
// styling, required marker, help text, and inline-error wiring live in one place
// instead of being copy-pasted into each form. The typed fields in this folder
// (TextField, EmailField, PhoneField, DateField, BudgetField, NumberField,
// LocationField, SelectField, EmailListField, RichTextField) render their
// control as `children` inside this wrapper, and describe it with describedBy:
// the error while one shows, else the help text, so `aria-describedby` only
// ever names a node that is on the page. The label carries an id (labelId) as
// well as `for`, so a control a `for` label can't name (the rich-text editor,
// a contenteditable) points at it with `aria-labelledby` instead.

// What every box shares, without its edge. Tailwind writes `border-danger`
// before `border-field`, whatever order they're typed in, so a string that held
// both would lose the red: a box takes exactly one of the two edges.
const SHAPE = "rounded-md border transition focus:outline-hidden focus:ring-1";
const BOX = `${SHAPE} bg-white`;
const PLAIN_EDGE = "border-field focus:border-foreground focus:ring-foreground";
const ERROR_EDGE = "border-danger focus:border-danger focus:ring-danger";

// The size of words in a box that isn't at a field's full size. 16px wherever
// there's no mouse, or little width: under that an iPhone zooms the page in as
// the box takes the focus.
export const smallBoxText = "text-base sm:pointer-fine:text-sm";

// Its size is said here, since a box takes its words' size from the text around
// it.
const FULL = "w-full min-h-12 px-3.5 py-2.75 text-base";
const FULL_BOX = `${BOX} ${FULL}`;

export const inputClass = `${FULL_BOX} ${PLAIN_EDGE}`;
// The same box for a value that can't be typed over, on the page's grey. Added
// to `inputClass`, that grey would lose to its white as an edge does.
export const readOnlyInputClass = `${SHAPE} bg-background text-muted ${FULL} ${PLAIN_EDGE}`;
export const labelClass = "block text-base font-medium mb-1.5";

// Dense variant for inline tool bars (the project status select, list
// filters, upload rows) where the full field padding would overwhelm the row.
// As tall as the buttons beside it. No width: callers add `w-full`/`flex-1` as
// the layout needs.
export const compactInputClass = `${BOX} min-h-11 px-3 py-2 ${smallBoxText} ${PLAIN_EDGE}`;

// The control class, with the error's edge when `error` is set.
export function controlClass(error?: boolean, extra = ""): string {
  return `${FULL_BOX} ${error ? ERROR_EDGE : PLAIN_EDGE} ${extra}`.trim();
}

// Stable id for a field's error node, referenced by `aria-describedby`.
export function errorId(id: string): string {
  return `${id}-error`;
}

// Stable id for a field's label, referenced by `aria-labelledby`.
export function labelId(id: string): string {
  return `${id}-label`;
}

// Stable id for a field's help text, referenced by `aria-describedby`.
export function helpId(id: string): string {
  return `${id}-help`;
}

// What a field's control is described by, following Field's own render rule:
// the error while one shows, else the help text when there is some, else
// nothing.
export function describedBy(id: string, { error, help }: { error?: string; help?: ReactNode }): string | undefined {
  if (error) return errorId(id);
  if (help) return helpId(id);
  return undefined;
}

// Several lines of help under one control, those there are, each on its own
// line. They make one help text, so a screen reader hears them all.
export function helpLines(...lines: ReactNode[]): ReactNode {
  const shown = lines.filter(Boolean);
  if (shown.length < 2) return shown[0];
  return shown.map((line, i) => (
    <span key={i} className={i ? "mt-1 block" : "block"}>
      {line}
    </span>
  ));
}

export default function Field({
  id,
  label,
  required,
  sayRequired,
  help,
  error,
  onLabelClick,
  children,
}: {
  id: string;
  label?: ReactNode;
  required?: boolean;
  // For a control that can't carry `aria-required` (a group of boxes, a file
  // input): its label says a required one is, for a screen reader alone.
  sayRequired?: boolean;
  help?: ReactNode;
  error?: string;
  // For a control the label's `for` can't reach: a click on the label
  // focuses it this way instead.
  onLabelClick?: () => void;
  children: ReactNode;
}) {
  return (
    <div>
      {label && (
        <label id={labelId(id)} htmlFor={id} className={labelClass} onClick={onLabelClick}>
          {label}
          {required && sayRequired && <span className="sr-only"> (required)</span>}
          {required && (
            <span className="text-accent" aria-hidden>
              {" "}
              *
            </span>
          )}
        </label>
      )}
      {children}
      {error && (
        <p id={errorId(id)} className="mt-1 text-sm text-danger">
          {error}
        </p>
      )}
      {help && !error && (
        <p id={helpId(id)} className="mt-1.5 text-sm text-muted">
          {help}
        </p>
      )}
    </div>
  );
}
