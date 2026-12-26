"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import Field, { controlClass, describedBy } from "./Field";
import type { PlacePrediction } from "@/lib/places";

// Address / venue input with Google Places suggestions. What a person types
// (3 characters or more, once they pause) is looked up through
// `/api/places/autocomplete`, and the matches show in a keyboard-navigable
// combobox; picking one fills the field. A value filled in for them (a link's,
// a kept answer, a picked suggestion) is never looked up. The matches open
// only while the box is still focused on the same text, and leaving it closes
// them and drops a lookup under way. Free text is always kept as typed.
// `valueKind` picks whether a pick fills the venue name or the full address.

const PAUSE_MS = 250;
const MIN_CHARS = 3;

// The matches for some text; none when the lookup fails, since free text
// still works.
async function suggestionsFor(input: string, signal: AbortSignal): Promise<PlacePrediction[]> {
  try {
    const res = await fetch("/api/places/autocomplete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input }),
      signal,
    });
    const data = res.ok ? await res.json() : null;
    return Array.isArray(data?.predictions) ? data.predictions : [];
  } catch {
    return [];
  }
}

export default function LocationField({
  id,
  name,
  label,
  value,
  onChange,
  required,
  help,
  error,
  placeholder,
  valueKind = "address",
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
  valueKind?: "name" | "address";
}) {
  const [predictions, setPredictions] = useState<PlacePrediction[]>([]);
  const [active, setActive] = useState(-1);
  const boxRef = useRef<HTMLInputElement>(null);
  // Stops the lookup under way, waiting or asked.
  const stop = useRef<(() => void) | null>(null);
  const listId = useId();
  const open = predictions.length > 0;

  useEffect(() => () => stop.current?.(), []);

  function show(found: PlacePrediction[]) {
    setPredictions(found);
    setActive(-1);
  }

  function close() {
    stop.current?.();
    show([]);
  }

  function lookUp(text: string) {
    stop.current?.();
    setActive(-1);
    const input = text.trim();
    // A browser can fill the box without the person being in it.
    if (input.length < MIN_CHARS || document.activeElement !== boxRef.current) return show([]);
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      const found = await suggestionsFor(input, ctrl.signal);
      const box = boxRef.current;
      if (ctrl.signal.aborted || document.activeElement !== box || box?.value !== text) return;
      show(found);
    }, PAUSE_MS);
    stop.current = () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }

  function choose(p: PlacePrediction) {
    onChange(valueKind === "name" ? p.mainText : p.fullText);
    close();
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      // With the list open, Escape closes it and nothing around it.
      if (open) {
        e.preventDefault();
        e.stopPropagation();
      }
      close();
    } else if (!open) {
      return;
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, predictions.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter" && active >= 0) {
      e.preventDefault();
      choose(predictions[active]);
    }
  }

  return (
    <Field id={id} label={label} required={required} help={help} error={error}>
      <div className="relative">
        <input
          ref={boxRef}
          id={id}
          name={name}
          type="text"
          value={value}
          autoComplete="off"
          role="combobox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
          onChange={(e) => {
            onChange(e.target.value);
            lookUp(e.target.value);
          }}
          onBlur={close}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          aria-required={required || undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(id, { error, help })}
          className={controlClass(!!error)}
        />
        <span aria-live="polite" className="sr-only">
          {open && (predictions.length === 1 ? "1 suggestion" : `${predictions.length} suggestions`)}
        </span>
        {open && (
          <ul
            id={listId}
            role="listbox"
            // Pressing the list, or its scrollbar, leaves the box focused, so
            // it stays open for the pick.
            onMouseDown={(e) => e.preventDefault()}
            className="fade-in absolute left-0 right-0 z-30 mt-1 max-h-64 overflow-auto rounded-lg border border-border bg-white py-1 shadow-xl"
          >
            {predictions.map((p, i) => (
              <li
                key={p.placeId || `${i}`}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                onClick={() => choose(p)}
                onMouseEnter={() => setActive(i)}
                className={`cursor-pointer px-4 py-2 text-sm ${
                  i === active ? "bg-accent/10" : ""
                }`}
              >
                <div className="font-medium">{p.mainText}</div>
                {p.secondaryText && (
                  <div className="text-sm text-muted">
                    {p.secondaryText}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Field>
  );
}
