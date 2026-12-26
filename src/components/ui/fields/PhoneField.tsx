"use client";

import { useState, type ReactNode } from "react";
import Field, { controlClass, describedBy } from "./Field";
import { useTouched } from "./use-touched";
import { formatPhone, isCompletePhone, tidyPhone } from "@/lib/field-format";

// Phone input that masks a US number to "(703) 555-1234" as it's typed and
// leaves any other as it is: a number starting with +, or one with an
// extension. The value is the text in the box; `textableNumber` (sms.ts) reads
// it server-side. A number that isn't whole is pointed out once the box is
// left, and never stops a send or a save. A stored number changes only when
// it's edited.
export default function PhoneField({
  id,
  name,
  label = "Phone",
  value,
  onChange,
  required,
  help,
  error,
  placeholder = "(703) 555-1234",
  autoComplete = "tel",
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
  const [edited, setEdited] = useState(false);
  const internalError =
    touched && value.trim() && !isCompletePhone(value)
      ? "Enter a 10-digit US number, or start with + for another country."
      : undefined;
  const shownError = error || internalError;

  function onLeave(typed: string) {
    leave();
    const tidy = tidyPhone(typed);
    if (edited && tidy !== typed) onChange(tidy);
  }

  return (
    <Field id={id} label={label} required={required} help={help} error={shownError}>
      <input
        id={id}
        name={name}
        type="tel"
        inputMode="tel"
        value={value}
        onChange={(e) => {
          setEdited(true);
          onChange(formatPhone(e.target.value, value));
        }}
        onBlur={(e) => onLeave(e.target.value)}
        placeholder={placeholder}
        autoComplete={autoComplete}
        aria-required={required || undefined}
        aria-invalid={shownError ? true : undefined}
        aria-describedby={describedBy(id, { error: shownError, help })}
        className={controlClass(!!shownError)}
      />
    </Field>
  );
}
