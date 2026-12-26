"use client";

import type { KeyboardEvent, ReactNode } from "react";
import Field, { controlClass, describedBy } from "./Field";

// Plain text/url input on the shared chrome. Smart variants (phone, email,
// budget, date, location) live in their own files. `onKeyDown` lets a field
// act on a key itself (the link dialog saves on Enter without submitting the
// form it sits in).
export default function TextField({
  id,
  name,
  label,
  value,
  onChange,
  required,
  help,
  error,
  placeholder,
  type = "text",
  autoComplete,
  onBlur,
  onKeyDown,
  maxLength,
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
  type?: "text" | "url";
  autoComplete?: string;
  onBlur?: () => void;
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
  maxLength?: number;
}) {
  return (
    <Field id={id} label={label} required={required} help={help} error={error}>
      <input
        id={id}
        name={name}
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        autoComplete={autoComplete}
        maxLength={maxLength}
        aria-required={required || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, { error, help })}
        className={controlClass(!!error)}
      />
    </Field>
  );
}
