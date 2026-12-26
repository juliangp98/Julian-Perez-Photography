"use client";

import type { ReactNode } from "react";
import Field, { controlClass, describedBy } from "./Field";
import { useTouched } from "./use-touched";
import { isValidEmail, suggestEmailFix } from "@/lib/field-format";

// Email input that, on blur, flags an invalid address and offers a one-click
// fix for a common domain typo ("Did you mean name@gmail.com?"). An external
// `error` (e.g. a required-on-submit error from the form) takes precedence.
export default function EmailField({
  id,
  name,
  label = "Email",
  value,
  onChange,
  required,
  help,
  error,
  placeholder,
  autoComplete = "email",
}: {
  id: string;
  name?: string;
  label?: ReactNode;
  value: string;
  onChange: (v: string) => void;
  required?: boolean;
  help?: ReactNode;
  error?: string;
  placeholder?: string;
  autoComplete?: string;
}) {
  const [touched, leave] = useTouched();
  const trimmed = value.trim();
  const formatError =
    touched && trimmed && !isValidEmail(trimmed)
      ? "Please enter a valid email address."
      : undefined;
  const suggestion = touched && trimmed ? suggestEmailFix(trimmed) : null;
  const shownError = error || formatError;
  return (
    <Field id={id} label={label} required={required} help={help} error={shownError}>
      <input
        id={id}
        name={name}
        type="email"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={leave}
        placeholder={placeholder}
        autoComplete={autoComplete}
        aria-required={required || undefined}
        aria-invalid={shownError ? true : undefined}
        aria-describedby={describedBy(id, { error: shownError, help })}
        className={controlClass(!!shownError)}
      />
      {suggestion && (
        <button
          type="button"
          onClick={() => onChange(suggestion)}
          className="mt-1 text-sm text-accent-text underline underline-offset-2 transition hover:text-foreground"
        >
          Did you mean {suggestion}?
        </button>
      )}
    </Field>
  );
}
