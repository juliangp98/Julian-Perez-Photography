"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import * as Sentry from "@sentry/nextjs";
import FormStatus from "@/components/ui/FormStatus";
import { useOnDemand } from "@/components/ui/use-on-demand";
import Field, { controlClass, describedBy, labelId } from "./Field";
import { useTouched } from "./use-touched";
import { maskDate, displayToIso, isoToDisplay } from "@/lib/field-format";

// Date entry that types as `MM/DD/YYYY` (slashes typed by hand stay, digits
// alone get them; `6/7/2027`, `2027-06-07` and `June 7, 2027` all count, and
// read `06/07/2027` once the box is left) and opens a site-styled calendar (a
// callout-card popover, the selected day ringed in the brand accent). The
// stored `value` is ISO `yyyy-MM-dd`; a hidden `name` input carries it for
// FormData-based forms.
//
// Most dates are typed, so the calendar (DateCalendar) isn't loaded with the
// page: it's asked for once the box or its button is pointed at or reached by
// key. A press opens its box at full size at once, and the calendar arrives
// inside it. If it can't be loaded, the box shuts, a line says to type the date,
// and the next press asks again.
const loadCalendar = () => import("./DateCalendar");

const DIDNT_OPEN = "The calendar didn't open. Type the date as MM/DD/YYYY.";

// The room the calendar takes on the month it opens on, from its stylesheet:
// seven days across and a row a week, each 44px, under the month's name and the
// weekdays.
function calendarSize(value: string) {
  const day = value ? new Date(`${value}T00:00:00`) : new Date();
  const first = new Date(day.getFullYear(), day.getMonth(), 1);
  const last = new Date(day.getFullYear(), day.getMonth() + 1, 0);
  const weeks = Math.ceil((first.getDay() + last.getDate()) / 7);
  return { width: 7 * 44, height: `calc(5rem + ${weeks * 44}px)` };
}

// What's left between the open calendar and the screen's right edge, in pixels.
const EDGE = 8;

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
  const [failed, setFailed] = useState(false);
  const [touched, leave] = useTouched();
  const { Part: Calendar, bring, ask } = useOnDemand(loadCalendar);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  // Counts the presses and the shuts, so a calendar that fails to load after
  // its box was shut, or left with the form's section, says nothing.
  const presses = useRef(0);
  useEffect(
    () => () => {
      presses.current++;
    },
    [],
  );

  // The focus would be lost with the box it's in, so it goes to the button.
  const shut = useCallback(() => {
    presses.current++;
    if (popoverRef.current?.contains(document.activeElement)) buttonRef.current?.focus({ preventScroll: true });
    setOpen(false);
  }, []);

  function onPress() {
    if (open) return shut();
    const press = ++presses.current;
    setFailed(false);
    setOpen(true);
    bring().catch((err) => {
      if (presses.current !== press) return;
      Sentry.captureException(err, { level: "warning", tags: { boundary: "calendar" } });
      setOpen(false);
      setFailed(true);
    });
  }

  // Re-sync the visible text when the ISO value changes from outside (prefill).
  // Guarded so an incomplete in-progress entry (which maps to "") isn't wiped.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (displayToIso(display) !== value) setDisplay(isoToDisplay(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  // The calendar opens in line with its box, or further left where it would run
  // past the screen's edge. A screen with no room to spare has it in the middle.
  useLayoutEffect(() => {
    if (!open) return;
    function place() {
      const [root, popover] = [rootRef.current, popoverRef.current];
      if (!root || !popover) return;
      const { left } = root.getBoundingClientRect();
      const room = document.documentElement.clientWidth - popover.offsetWidth;
      popover.style.left = `${Math.min(left, Math.max(room - EDGE, room / 2)) - left}px`;
    }
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);

  // Dismiss the popover on Escape, and on a press or the focus landing outside
  // it. Focus that goes nowhere shuts nothing: Safari gives a pressed button
  // none.
  useEffect(() => {
    if (!open) return;
    function onElsewhere(e: Event) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) shut();
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") shut();
    }
    document.addEventListener("mousedown", onElsewhere);
    document.addEventListener("focusin", onElsewhere);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onElsewhere);
      document.removeEventListener("focusin", onElsewhere);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, shut]);

  const invalidTyped =
    touched && display.trim() !== "" && !displayToIso(display);
  const shownError =
    error || (invalidTyped ? "Enter the full date, like 06/07/2027, or leave it blank." : undefined);

  function onType(raw: string) {
    setFailed(false);
    const masked = maskDate(raw, display);
    setDisplay(masked);
    onChange(displayToIso(masked)); // "" while incomplete
  }

  function onLeave() {
    const iso = displayToIso(display);
    if (iso) setDisplay(isoToDisplay(iso));
    leave();
  }

  function pick(iso: string) {
    setDisplay(isoToDisplay(iso));
    onChange(iso);
    leave();
    shut();
  }

  const calendarId = `${id}-calendar`;
  const buttonId = `${id}-calendar-button`;

  return (
    <Field id={id} label={label} required={required} help={help} error={shownError}>
      <div className="relative" ref={rootRef} onPointerEnter={ask} onFocus={ask}>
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
          aria-required={required || undefined}
          aria-invalid={shownError ? true : undefined}
          aria-describedby={describedBy(id, { error: shownError, help })}
          className={controlClass(!!shownError, "pr-11")}
        />
        {/* Named by its own words and the box's label, so two date boxes on a
            form don't sound alike. */}
        <button
          ref={buttonRef}
          id={buttonId}
          type="button"
          onClick={onPress}
          aria-label={open ? "Close calendar" : "Open calendar"}
          aria-labelledby={label ? `${buttonId} ${labelId(id)}` : undefined}
          aria-expanded={open}
          aria-controls={open ? calendarId : undefined}
          className="absolute right-0.5 top-1/2 inline-flex size-11 -translate-y-1/2 items-center justify-center rounded text-muted transition hover:text-accent area-print:hidden"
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
          // The days are 44px at any text size, so on a narrow phone the space
          // around them gives way as the text grows, with a little to spare.
          <div
            ref={popoverRef}
            id={calendarId}
            className="fade-in absolute left-0 z-30 mt-2 w-max rounded-lg border border-accent bg-white p-1 enlarged:p-px text-base shadow-xl min-[22rem]:p-2 sm:p-3"
          >
            {Calendar ? <Calendar value={value} onPick={pick} /> : <div style={calendarSize(value)} />}
          </div>
        )}
      </div>
      {/* Below the box and not in it, or the button would move down with it. */}
      <FormStatus state={failed ? "error" : "idle"} error={DIDNT_OPEN} className="mt-1 block" />
    </Field>
  );
}
