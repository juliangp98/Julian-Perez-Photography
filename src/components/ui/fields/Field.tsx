import type { ReactNode } from "react";

// Shared chrome + classes for every form control on the site, so the input
// styling, required marker, help text, and inline-error wiring live in one place
// instead of being copy-pasted into each form. The typed fields in this folder
// (TextField, EmailField, PhoneField, DateField, BudgetField, NumberField,
// LocationField, SelectField, EmailListField) render their control as
// `children` inside this wrapper, and describe it with describedBy: the error
// while one shows, else the help text, so `aria-describedby` only ever names
// a node that is on the page.

export const inputClass =
  "w-full px-4 py-3 rounded border border-border bg-white focus:outline-none focus:border-foreground transition";
const inputErrorClass = "border-danger focus:border-danger";
export const labelClass = "block text-sm font-medium mb-1.5";

// Dense variant for inline tool bars (the project status select, list
// filters, upload rows) where the full field padding would overwhelm the row.
// No width — callers add
// `w-full`/`flex-1` as the layout needs.
export const compactInputClass =
  "px-3 py-2 rounded border border-border bg-white text-sm focus:outline-none focus:border-foreground";

// The control class with an error outline when `error` is set.
export function controlClass(error?: boolean, extra = ""): string {
  return `${inputClass} ${error ? inputErrorClass : ""} ${extra}`.trim();
}

// Stable id for a field's error node, referenced by `aria-describedby`.
export function errorId(id: string): string {
  return `${id}-error`;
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

export default function Field({
  id,
  label,
  required,
  help,
  error,
  children,
}: {
  id: string;
  label?: ReactNode;
  required?: boolean;
  help?: ReactNode;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div>
      {label && (
        <label htmlFor={id} className={labelClass}>
          {label}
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
        <p id={helpId(id)} className="mt-1.5 text-xs text-muted">
          {help}
        </p>
      )}
    </div>
  );
}
