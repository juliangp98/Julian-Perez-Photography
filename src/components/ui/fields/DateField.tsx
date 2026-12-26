"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { DayPicker } from "react-day-picker";
import "react-day-picker/style.css";
import Field, { controlClass, describedBy } from "./Field";
import { useTouched } from "./use-touched";
import { maskDate, displayToIso, isoToDisplay, isoFromDate } from "@/lib/field-format";

// Date entry that types as `MM/DD/YYYY` (slashes typed by hand stay, digits
// alone get them; `6/7/2027`, `2027-06-07` and `June 7, 2027` all count, and
// read `06/07/2027` once the box is left) and opens a site-styled
// react-day-picker calendar (a callout-card popover, the selected day ringed
// in the brand accent). The stored `value` is ISO `yyyy-MM-dd`; a hidden
// `name` input carries it for FormData-based forms.

// Map react-day-picker's theme variables onto the site palette: the selected
// day is ringed in --accent, today's number is --accent, hover/range tint is a
// soft accent wash.
const CALENDAR_THEME = {
  "--rdp-accent-color": "var(--accent)",
  "--rdp-accent-background-color":
    "color-mix(in srgb, var(--accent) 12%, white)",
} as React.CSSProperties;

// Whether a date box holds text that isn't a date yet. A DateField reads as
// empty until it is one, so without this a slip while typing would send no
// date, or clear the saved one. `box` is the field's input, found by its id,
// since not every form draws a <form>. The box says what's wrong once it's
// left, so it's left and focused again.
export function halfTyped(box: HTMLElement | null, value: string): boolean {
  if (value || !(box instanceof HTMLInputElement) || !box.value.trim()) return false;
  box.blur();
  box.focus();
  return true;
}

export default function DateField({
  id,
  name,
  label,
  value,
  onChange,
  required,
  help,
  error,
  placeholder = "MM/DD/YYYY",
}: {
  id: string;
  name?: string;
  label?: ReactNode;
  value: string; // ISO yyyy-MM-dd
  onChange: (iso: string) => void;
  required?: boolean;
  help?: ReactNode;
  error?: string;
  placeholder?: string;
}) {
  const [display, setDisplay] = useState(() => isoToDisplay(value));
  const [open, setOpen] = useState(false);
  const [touched, leave] = useTouched();
  const rootRef = useRef<HTMLDivElement>(null);

  // Re-sync the visible text when the ISO value changes from outside (prefill).
  // Guarded so an incomplete in-progress entry (which maps to "") isn't wiped.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (displayToIso(display) !== value) setDisplay(isoToDisplay(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  // Dismiss the popover on outside click or Escape.
  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const selected = value ? new Date(`${value}T00:00:00`) : undefined;
  // Bound the month/year dropdowns: a generous window around the current year,
  // widened to include the selected date so a far-out (or past) value stays
  // reachable. Only used inside the open popover, so this runs client-side.
  const thisYear = new Date().getFullYear();
  const selectedYear = selected?.getFullYear() ?? thisYear;
  const calStartMonth = new Date(Math.min(thisYear - 5, selectedYear), 0);
  const calEndMonth = new Date(Math.max(thisYear + 6, selectedYear), 11);
  const invalidTyped =
    touched && display.trim() !== "" && !displayToIso(display);
  const shownError =
    error || (invalidTyped ? "Enter the full date, like 06/07/2027, or leave it blank." : undefined);

  function onType(raw: string) {
    const masked = maskDate(raw, display);
    setDisplay(masked);
    onChange(displayToIso(masked)); // "" while incomplete
  }

  function onLeave() {
    const iso = displayToIso(display);
    if (iso) setDisplay(isoToDisplay(iso));
    leave();
  }

  function pick(date: Date | undefined) {
    if (!date) return;
    const iso = isoFromDate(date);
    setDisplay(isoToDisplay(iso));
    onChange(iso);
    leave();
    setOpen(false);
  }

  return (
    <Field id={id} label={label} required={required} help={help} error={shownError}>
      <div className="relative" ref={rootRef}>
        {name && <input type="hidden" name={name} value={value} />}
        <input
          id={id}
          type="text"
          inputMode="numeric"
          value={display}
          onChange={(e) => onType(e.target.value)}
          onBlur={onLeave}
          placeholder={placeholder}
          autoComplete="off"
          aria-invalid={shownError ? true : undefined}
          aria-describedby={describedBy(id, { error: shownError, help })}
          className={controlClass(!!shownError, "pr-11")}
        />
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-label={open ? "Close calendar" : "Open calendar"}
          aria-expanded={open}
          className="absolute right-0.5 top-1/2 inline-flex size-11 -translate-y-1/2 items-center justify-center rounded text-muted transition hover:text-accent"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-5 w-5"
            aria-hidden
          >
            <rect x="3" y="4.5" width="18" height="16" rx="2" />
            <path d="M3 9h18M8 3v3M16 3v3" />
          </svg>
        </button>
        {open && (
          <div className="fade-in absolute left-0 z-30 mt-2 rounded-lg border border-accent bg-white p-3 shadow-xl">
            {/* The theme vars go on the DayPicker root (not the wrapper): the
                base stylesheet sets `--rdp-accent-color` on `.rdp-root` itself,
                which beats an inherited value — only an inline style on the same
                element overrides it to the brand gold. */}
            <DayPicker
              mode="single"
              captionLayout="dropdown"
              startMonth={calStartMonth}
              endMonth={calEndMonth}
              selected={selected}
              onSelect={pick}
              defaultMonth={selected}
              showOutsideDays
              style={CALENDAR_THEME}
            />
          </div>
        )}
      </div>
    </Field>
  );
}
