"use client";

import { useState, type ReactNode } from "react";
import Field, { controlClass, describedBy } from "./Field";
import { formatBudget } from "@/lib/field-format";

// Budget input: free text ("around 3000", "2500 to 3500", "Not sure"), where a
// plain number gets its "$" and commas once the box is left. A stored budget
// changes only when it's edited.
export default function BudgetField({
  id,
  name,
  label = "Budget",
  value,
  onChange,
  required,
  help,
  error,
  placeholder = "e.g. $2,500 – $3,500",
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
}) {
  const [edited, setEdited] = useState(false);
  return (
    <Field id={id} label={label} required={required} help={help} error={error}>
      <input
        id={id}
        name={name}
        inputMode="text"
        value={value}
        onChange={(e) => {
          setEdited(true);
          onChange(e.target.value);
        }}
        onBlur={(e) => {
          if (edited) onChange(formatBudget(e.target.value));
        }}
        placeholder={placeholder}
        aria-required={required || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, { error, help })}
        className={controlClass(!!error)}
      />
    </Field>
  );
}
