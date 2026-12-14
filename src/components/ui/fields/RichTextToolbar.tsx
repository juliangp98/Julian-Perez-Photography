"use client";

// The writing field's Formatting toolbar: Bold, Italic, Underline, Bulleted
// list, Numbered list, Quote, Link and Clear formatting. It only draws the
// buttons and says which one was pressed (`run`); the editor (RichTextEditor)
// owns what each one does and which are on (`active`). The six format
// buttons are toggles (`aria-pressed`), Link opens a dialog
// (`aria-haspopup`, and it looks on while the cursor is in a link), and
// Clear formatting is a plain button. One Tab stop: the arrow keys, Home and
// End move between the buttons. `disabled` draws the same row with every
// button off, for the field's box before its editor mounts, so nothing moves
// when the editor arrives. Pressing a button never takes focus from the
// text, and every button is type="button", so none submits a form around it.

import { Fragment, useState, type KeyboardEvent, type ReactNode } from "react";
import Button from "@/components/ui/Button";

export type FormatCommand =
  | "bold"
  | "italic"
  | "underline"
  | "bulletList"
  | "orderedList"
  | "blockquote"
  | "link"
  | "clear";

export type FormatState = Partial<Record<FormatCommand, boolean>>;

type Tool = {
  command: FormatCommand;
  label: string;
  kind: "toggle" | "dialog" | "action";
  icon: ReactNode;
  // Starts a new group, set apart by a rule.
  group?: boolean;
};

const svg = (path: ReactNode) => (
  <svg
    viewBox="0 0 16 16"
    width="16"
    height="16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
  >
    {path}
  </svg>
);

const TOOLS: Tool[] = [
  { command: "bold", label: "Bold", kind: "toggle", icon: <span aria-hidden className="font-bold">B</span> },
  { command: "italic", label: "Italic", kind: "toggle", icon: <span aria-hidden className="font-serif italic">I</span> },
  { command: "underline", label: "Underline", kind: "toggle", icon: <span aria-hidden className="underline">U</span> },
  {
    command: "bulletList",
    label: "Bulleted list",
    kind: "toggle",
    group: true,
    icon: svg(
      <>
        <path d="M6.5 4h7M6.5 8h7M6.5 12h7" />
        <circle cx="3" cy="4" r="0.9" fill="currentColor" stroke="none" />
        <circle cx="3" cy="8" r="0.9" fill="currentColor" stroke="none" />
        <circle cx="3" cy="12" r="0.9" fill="currentColor" stroke="none" />
      </>,
    ),
  },
  {
    command: "orderedList",
    label: "Numbered list",
    kind: "toggle",
    icon: svg(
      <>
        <path d="M6.5 4h7M6.5 8h7M6.5 12h7" />
        <path d="M2.2 2.8 3.2 2.2v3.6M2 10.2c.3-.7 2.1-.8 2.1.3 0 .8-2.1 1.5-2.1 2.6h2.2" strokeWidth="1.1" />
      </>,
    ),
  },
  {
    command: "blockquote",
    label: "Quote",
    kind: "toggle",
    icon: svg(<path d="M3 12.5V9.2c0-2.6 1.1-4.2 3.2-5M9.5 12.5V9.2c0-2.6 1.1-4.2 3.2-5M3 9h3v3.5H3zM9.5 9h3v3.5h-3z" />),
  },
  {
    command: "link",
    label: "Link",
    kind: "dialog",
    group: true,
    icon: svg(
      <path d="M6.6 9.4 9.4 6.6M7.3 4.6l.9-.9a2.6 2.6 0 0 1 3.7 3.7l-.9.9M8.7 11.4l-.9.9a2.6 2.6 0 0 1-3.7-3.7l.9-.9" />,
    ),
  },
  {
    command: "clear",
    label: "Clear formatting",
    kind: "action",
    icon: svg(<path d="M3.5 3.5h7M7 3.5v9M10.5 9.5l3 3M13.5 9.5l-3 3" />),
  },
];

const KEY_STEP: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1 };

export default function RichTextToolbar({
  active,
  run,
  disabled = false,
  controls,
}: {
  active?: FormatState;
  run?: (command: FormatCommand) => void;
  disabled?: boolean;
  // The editable element's id, once there is one.
  controls?: string;
}) {
  // The button that holds the toolbar's one Tab stop.
  const [current, setCurrent] = useState(0);

  function move(e: KeyboardEvent<HTMLDivElement>) {
    const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
    const from = buttons.indexOf(e.target as HTMLButtonElement);
    if (from < 0) return;
    let next: number | undefined;
    if (e.key === "Home") next = 0;
    else if (e.key === "End") next = buttons.length - 1;
    else if (KEY_STEP[e.key]) next = (from + KEY_STEP[e.key] + buttons.length) % buttons.length;
    if (next === undefined) return;
    e.preventDefault();
    setCurrent(next);
    buttons[next].focus();
  }

  return (
    <div
      role="toolbar"
      aria-label="Formatting"
      aria-controls={disabled ? undefined : controls}
      onKeyDown={move}
      // Keeps the text's focus and selection when a button is clicked.
      onMouseDown={(e) => e.preventDefault()}
      className="flex flex-wrap items-center gap-1 border-b border-border px-2 py-1.5"
    >
      {TOOLS.map((tool, i) => (
        <Fragment key={tool.command}>
          {tool.group && <span aria-hidden className="mx-1 h-5 w-px bg-border" />}
          <Button
            variant="ghost"
            size="icon"
            disabled={disabled}
            tabIndex={disabled ? undefined : i === current ? 0 : -1}
            pressed={tool.kind === "toggle" ? !disabled && !!active?.[tool.command] : undefined}
            aria-haspopup={tool.kind === "dialog" ? "dialog" : undefined}
            aria-label={tool.label}
            title={tool.label}
            data-on={tool.kind === "dialog" && !disabled && active?.[tool.command] ? "true" : undefined}
            className="data-[on=true]:border-foreground"
            onFocus={() => setCurrent(i)}
            onClick={() => run?.(tool.command)}
          >
            {tool.icon}
          </Button>
        </Fragment>
      ))}
    </div>
  );
}
