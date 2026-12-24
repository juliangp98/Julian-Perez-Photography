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
  "aria-required": ariaRequired,
  placeholder,
  textareaClassName = inputClass,
  invalid,
  describedBy,
  assist,
}: {
  id: string;
  name?: string;
  value: string;
  onChange: (v: string) => void;
  rows?: number;
  required?: boolean;
  // For a required one the browser's own check doesn't stop.
  "aria-required"?: boolean;
  placeholder?: string;
  textareaClassName?: string;
  // Whether the caller's own check refused it, and the lines that describe it
  // (describedBy in fields/Field.tsx), its error among them.
  invalid?: boolean;
  describedBy?: string;
  assist: AssistConfig;
}) {
  return (
    <div>
      <textarea
        id={id}
        name={name}
        rows={rows}
        required={required}
        aria-required={ariaRequired}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        className={textareaClassName}
      />
      <WritingAssist id={id} assist={assist} seedText={() => value} onUse={onChange} />
    </div>
  );
}
