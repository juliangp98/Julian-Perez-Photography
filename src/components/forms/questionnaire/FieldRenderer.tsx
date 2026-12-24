"use client";

import { useRef } from "react";
import AssistedTextarea, {
  type AssistContext,
} from "@/components/forms/AssistedTextarea";
import TextField from "@/components/ui/fields/TextField";
import EmailField from "@/components/ui/fields/EmailField";
import PhoneField from "@/components/ui/fields/PhoneField";
import NumberField from "@/components/ui/fields/NumberField";
import DateField from "@/components/ui/fields/DateField";
import LocationField from "@/components/ui/fields/LocationField";
import SelectField from "@/components/ui/fields/SelectField";
import Button from "@/components/ui/Button";
import FieldChrome, { describedBy, helpLines, inputClass, labelId } from "@/components/ui/fields/Field";
import type { Field } from "@/lib/questionnaires";
import { resolvePackageOptions } from "@/lib/questionnaires";
import type { Value } from "./types";
import FileField from "./FileField";

// Canonical venue/address field ids that render with Google-Places autocomplete
// (free text retained). Matched by id so the harmonized venue fields across
// every questionnaire pick it up without retyping each schema entry; an explicit
// `type: "location"` works too.
const LOCATION_FIELD_IDS = new Set([
  "venueName",
  "venueAddress",
  "gettingReadyAddress",
  "partnerGettingReadyAddress",
  "receptionVenue",
]);

// ----------------------------------------------------------------------------
// Field renderer
// ----------------------------------------------------------------------------

export default function FieldRenderer({
  field,
  value,
  onChange,
  slug,
  note,
  clearable = false,
  aiEnabled,
  getAssistContext,
}: {
  field: Field;
  value: Value | undefined;
  onChange: (v: Value) => void;
  slug: string;
  // A line of the form's own under the question, before its help text: what
  // became of an earlier answer to it.
  note?: string;
  // Whether a dropdown or a single choice can go back to nothing picked.
  clearable?: boolean;
  aiEnabled?: boolean;
  getAssistContext?: () => AssistContext;
}) {
  const help = helpLines(note, field.help);
  // What the kit's chrome draws around every control.
  const chrome = { id: field.id, label: field.label, required: field.required, help };
  // The kit's star is never read out, so the controls drawn here say that a
  // question must be answered. A group of boxes and a file input can't, so
  // their labels do (sayRequired).
  const required = field.required || undefined;
  // A group of choices has no one control for its label to name.
  const group = { "aria-labelledby": labelId(field.id), "aria-describedby": describedBy(field.id, { help }) };
  const choices = useRef<HTMLDivElement>(null);
  const str = (value as string) || "";

  // Address / venue fields → Places autocomplete (free text retained). Matched
  // by explicit type or canonical id.
  if (field.type === "location" || LOCATION_FIELD_IDS.has(field.id)) {
    return (
      <LocationField
        {...chrome}
        value={str}
        onChange={(v) => onChange(v)}
        valueKind={field.id === "venueName" ? "name" : "address"}
        placeholder={field.placeholder ?? "Search a venue or address…"}
      />
    );
  }

  switch (field.type) {
    case "text":
      return (
        <TextField
          {...chrome}
          value={str}
          onChange={(v) => onChange(v)}
          placeholder={field.placeholder}
        />
      );
    case "email":
      return (
        <EmailField
          {...chrome}
          value={str}
          onChange={(v) => onChange(v)}
          placeholder={field.placeholder}
        />
      );
    case "tel":
      return (
        <PhoneField
          {...chrome}
          value={str}
          onChange={(v) => onChange(v)}
          placeholder={field.placeholder}
        />
      );
    case "number":
      return (
        <NumberField
          {...chrome}
          value={str}
          onChange={(v) => onChange(v)}
          placeholder={field.placeholder}
        />
      );
    case "date":
      return (
        <DateField
          {...chrome}
          value={str}
          onChange={(v) => onChange(v)}
        />
      );
    case "time":
      return (
        <FieldChrome {...chrome}>
          <input
            id={field.id}
            type="time"
            value={(value as string) || ""}
            onChange={(e) => onChange(e.target.value)}
            aria-required={required}
            aria-describedby={describedBy(field.id, { help })}
            className={inputClass}
          />
        </FieldChrome>
      );
    case "textarea":
      return (
        <FieldChrome {...chrome}>
          <AssistedTextarea
            id={field.id}
            rows={4}
            value={(value as string) || ""}
            onChange={(v) => onChange(v)}
            placeholder={field.placeholder}
            textareaClassName={inputClass}
            aria-required={required}
            describedBy={describedBy(field.id, { help })}
            assist={{
              kind: "questionnaire",
              question: field.label,
              service: slug,
              enabled: !!aiEnabled,
              getContext: getAssistContext,
            }}
          />
        </FieldChrome>
      );
    case "select":
      return (
        <SelectField
          {...chrome}
          value={(value as string) || ""}
          onChange={onChange}
          placeholder="Select…"
          clearable={clearable}
          options={field.options || []}
        />
      );
    case "radio":
      return (
        <FieldChrome {...chrome}>
          <div ref={choices} role="radiogroup" {...group} aria-required={required} className="grid gap-2 mt-1">
            {(field.options || []).map((opt) => (
              <label
                key={opt}
                className="flex items-start gap-3 cursor-pointer text-sm"
              >
                <input
                  type="radio"
                  name={field.id}
                  value={opt}
                  checked={value === opt}
                  onChange={() => onChange(opt)}
                  className="mt-1"
                />
                <span>{opt}</span>
              </label>
            ))}
          </div>
          {/* It goes once nothing is picked, so the focus goes back to the
              choices. */}
          {clearable && str && (
            <Button
              variant="text"
              className="mt-2"
              aria-label={`Clear: ${field.label}`}
              onClick={() => {
                onChange("");
                choices.current?.querySelector("input")?.focus();
              }}
            >
              Clear
            </Button>
          )}
        </FieldChrome>
      );
    case "checkbox": {
      // A single-checkbox URL prefill arrives as a lone string (Next returns a
      // string, not an array, for a non-repeated key) — wrap it so it checks.
      const arr = Array.isArray(value) ? value : value ? [value] : [];
      return (
        <FieldChrome {...chrome} sayRequired>
          <div role="group" {...group} className="grid gap-2 mt-1">
            {(field.options || []).map((opt) => (
              <label
                key={opt}
                className="flex items-start gap-3 cursor-pointer text-sm"
              >
                <input
                  type="checkbox"
                  value={opt}
                  checked={arr.includes(opt)}
                  onChange={(e) => {
                    if (e.target.checked) onChange([...arr, opt]);
                    else onChange(arr.filter((v) => v !== opt));
                  }}
                  className="mt-1"
                />
                <span>{opt}</span>
              </label>
            ))}
          </div>
        </FieldChrome>
      );
    }
    case "package": {
      const opts = resolvePackageOptions(slug);
      return (
        <SelectField
          {...chrome}
          value={(value as string) || ""}
          onChange={onChange}
          placeholder="Select a package…"
          clearable={clearable}
          options={opts}
        />
      );
    }
    case "file":
      return (
        <FileField
          field={field}
          value={value}
          onChange={onChange}
          slug={slug}
          help={help}
        />
      );
    default:
      return null;
  }
}

