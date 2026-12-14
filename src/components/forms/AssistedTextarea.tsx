"use client";

// A controlled <textarea> with an opt-in "Help me write this" assistant
// (WritingAssist), seeded from what's typed. The draft replaces the field's
// text only on "Use this". The inquiry and questionnaire fields use it; they
// stay plain text.

import WritingAssist, { type AssistConfig } from "@/components/forms/WritingAssist";
import { inputClass } from "@/components/ui/fields/Field";

export type { AssistConfig, AssistContext } from "@/components/forms/WritingAssist";

export default function AssistedTextarea({
  id,
  name,
  value,
  onChange,
  rows = 4,
  required,
  placeholder,
  textareaClassName = inputClass,
  invalid,
  errorId,
  assist,
}: {
  id: string;
  name?: string;
  value: string;
  onChange: (v: string) => void;
  rows?: number;
  required?: boolean;
  placeholder?: string;
  textareaClassName?: string;
  // Validation hooks the caller wires to its own error state, so the field
  // announces itself as invalid and points at the message.
  invalid?: boolean;
  errorId?: string;
  assist: AssistConfig;
}) {
  return (
    <div>
      <textarea
        id={id}
        name={name}
        rows={rows}
        required={required}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={invalid || undefined}
        aria-describedby={errorId}
        className={textareaClassName}
      />
      <WritingAssist id={id} assist={assist} seedText={() => value} onUse={onChange} />
    </div>
  );
}
