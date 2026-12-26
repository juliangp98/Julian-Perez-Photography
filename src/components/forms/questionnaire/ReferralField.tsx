"use client";

import type { Field } from "@/lib/questionnaire-rules";
import { REFERRAL_OPTIONS, referralDetailPrompt } from "@/lib/referral";
import SelectField from "@/components/ui/fields/SelectField";
import { helpLines, inputClass } from "@/components/ui/fields/Field";

// ----------------------------------------------------------------------------
// Referral field: the curated dropdown, plus a companion input for the options
// that ask which group, venue or vendor (and "Other").
// Rendered in place of the generic text renderer for the `referral` field so
// the inquiry + questionnaire data stays normalized site-wide.
// ----------------------------------------------------------------------------

export default function ReferralField({
  field,
  note,
  value,
  otherValue,
  onChange,
  onOtherChange,
}: {
  field: Field;
  // A line of the form's own under the question (FieldRenderer).
  note?: string;
  value: string | undefined;
  otherValue: string | undefined;
  onChange: (v: string) => void;
  onOtherChange: (v: string) => void;
}) {
  const detailPrompt = referralDetailPrompt(value);
  return (
    <SelectField
      id={field.id}
      label={field.label}
      required={field.required}
      help={helpLines(note, field.help)}
      value={value || ""}
      onChange={(v) => {
        onChange(v);
        // A new choice clears the detail, so a venue name can't ride along
        // under a different channel.
        onOtherChange("");
      }}
      options={REFERRAL_OPTIONS}
    >
      {detailPrompt && (
        <input
          id="referralOther"
          name="referralOther"
          aria-label={detailPrompt}
          value={otherValue || ""}
          onChange={(e) => onOtherChange(e.target.value)}
          placeholder={detailPrompt}
          className={`${inputClass} mt-2`}
        />
      )}
    </SelectField>
  );
}

