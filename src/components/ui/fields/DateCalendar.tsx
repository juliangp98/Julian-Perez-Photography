"use client";

import { DayPicker } from "react-day-picker";
import "react-day-picker/style.css";
import { isoFromDate } from "@/lib/field-format";

// The calendar a date box opens (DateField, which loads it on demand and draws
// the box around it). The only file that brings react-day-picker and its
// stylesheet.

// Map react-day-picker's theme variables onto the site palette: the selected
// day is ringed in --accent, today's number is --accent, hover/range tint is a
// soft accent wash.
const CALENDAR_THEME = {
  "--rdp-accent-color": "var(--accent)",
  "--rdp-accent-background-color":
    "color-mix(in srgb, var(--accent) 12%, white)",
  "--rdp-nav_button-height": "44px",
  "--rdp-nav_button-width": "44px",
} as React.CSSProperties;

// The month and the year stand beside the two arrows. Where larger text leaves
// no room for both on one line, the year goes under the month, in the same
// height, rather than under the arrows, and neither makes the calendar wider.
// Alone on its line, each can be pressed over the line's whole height.
const CAPTION = {
  month_caption: { width: 0, minWidth: "100%", paddingInlineEnd: "88px", fontSize: "1.125rem", lineHeight: "1.375rem" },
  dropdowns: { flexWrap: "wrap", alignItems: "stretch", rowGap: 0 },
} as const;

export default function DateCalendar({
  value,
  onPick,
}: {
  value: string; // ISO yyyy-MM-dd, or ""
  onPick: (iso: string) => void;
}) {
  const selected = value ? new Date(`${value}T00:00:00`) : undefined;
  // Bound the month/year dropdowns: a generous window around the current year,
  // widened to include the selected date so a far-out (or past) value stays
  // reachable.
  const thisYear = new Date().getFullYear();
  const selectedYear = selected?.getFullYear() ?? thisYear;
  return (
    // The theme vars go on the DayPicker root (not the wrapper): the base
    // stylesheet sets `--rdp-accent-color` on `.rdp-root` itself, which beats
    // an inherited value, and only an inline style on the same element
    // overrides it to the brand gold.
    <DayPicker
      mode="single"
      // The chosen day pressed again is picked again, not taken back.
      required
      captionLayout="dropdown"
      startMonth={new Date(Math.min(thisYear - 5, selectedYear), 0)}
      endMonth={new Date(Math.max(thisYear + 6, selectedYear), 11)}
      selected={selected}
      onSelect={(day) => onPick(isoFromDate(day))}
      defaultMonth={selected}
      showOutsideDays
      style={CALENDAR_THEME}
      styles={CAPTION}
    />
  );
}
