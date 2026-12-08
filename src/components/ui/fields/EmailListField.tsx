"use client";

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import Field, { controlClass, describedBy } from "./Field";
import Button from "@/components/ui/Button";
import { isValidEmail, normalizeEmail } from "@/lib/field-format";

// A list of email addresses on the shared chrome: each address a chip with
// its own labelled remove button, an input and an Add button, and a count
// against `max` ("3 of 5"). The input is described by the help text (or the
// error, while one shows) and the count. The only check here is that the
// text looks like an address (isValidEmail); whoever saves the list decides,
// and its reason comes back as `error`. A full list keeps the input and Add
// enabled, and adding one more shows `fullMessage` without calling `onAdd`.
// An address already listed is taken as added.
//
// Focus: after an add the cleared input keeps it. After a remove, once the
// address has left `values` (at once for a local list, after the refresh for
// a saved one), focus moves to the next chip's remove button, else the
// previous one's, else the input. When `onRemove` answers false (a confirm
// dismissed), focus stays where it was.
export default function EmailListField({
  id,
  label,
  help,
  values,
  onAdd,
  onRemove,
  max,
  fullMessage,
  error,
  onEdit,
  placeholder = "name@example.com",
  addLabel = "Add",
  adding = false,
  chipExtra,
}: {
  id: string;
  label: ReactNode;
  help?: ReactNode;
  values: readonly string[];
  // Add an address (trimmed). True once it's added, so the input clears;
  // false to keep the text (the caller sets `error` with why).
  onAdd: (address: string) => boolean | Promise<boolean>;
  // Remove an address. False when it isn't being removed after all.
  onRemove: (address: string) => boolean | void | Promise<boolean | void>;
  max: number;
  // What a full list says when one more is added.
  fullMessage: string;
  // A reason from outside (the server's refusal), shown under the input.
  error?: string;
  // Called as the input is edited, so the caller can clear its own error.
  onEdit?: () => void;
  placeholder?: string;
  addLabel?: string;
  adding?: boolean;
  // More for one chip, drawn under it (Compose's Keep checkbox).
  chipExtra?: (address: string) => ReactNode;
}) {
  const [text, setText] = useState("");
  const [ownError, setOwnError] = useState<string | undefined>();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  // The address a remove button was pressed for, and where its chip stood,
  // until it leaves the list.
  const pending = useRef<{ address: string; index: number } | null>(null);
  const shownError = ownError || error;
  const countId = `${id}-count`;
  const described = [describedBy(id, { error: shownError, help }), countId].filter(Boolean).join(" ");
  const has = (address: string) => values.some((v) => normalizeEmail(v) === normalizeEmail(address));

  useEffect(() => {
    const p = pending.current;
    if (!p || has(p.address)) return;
    pending.current = null;
    const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>("button[data-remove]") ?? [];
    const next = buttons[p.index] ?? buttons[p.index - 1];
    (next ?? inputRef.current)?.focus();
    // `has` reads `values`, which is the dependency that matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values]);

  async function add() {
    const address = text.trim();
    if (!address) return;
    if (!isValidEmail(address)) {
      setOwnError("Enter a valid email address.");
      inputRef.current?.focus();
      return;
    }
    if (has(address)) {
      setText("");
      setOwnError(undefined);
      inputRef.current?.focus();
      return;
    }
    if (values.length >= max) {
      setOwnError(fullMessage);
      inputRef.current?.focus();
      return;
    }
    setOwnError(undefined);
    const added = await onAdd(address);
    if (added) setText("");
    inputRef.current?.focus();
  }

  async function remove(address: string, index: number) {
    pending.current = { address, index };
    const out = await onRemove(address);
    if (out === false && pending.current?.address === address) pending.current = null;
  }

  return (
    <Field id={id} label={label} help={help} error={shownError}>
      {values.length > 0 && (
        <ul ref={listRef} className="mb-2 space-y-2" aria-label={typeof label === "string" ? label : undefined}>
          {values.map((address, i) => (
            <li key={address} className="rounded-lg border border-border bg-white px-3 py-2">
              <div className="flex items-center justify-between gap-3">
                <span className="min-w-0 truncate text-sm">{address}</span>
                <Button
                  variant="text"
                  className="whitespace-nowrap"
                  data-remove=""
                  aria-label={`Remove ${address}`}
                  onClick={() => remove(address, i)}
                >
                  Remove
                </Button>
              </div>
              {chipExtra && <Fragment>{chipExtra(address)}</Fragment>}
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center gap-2">
        <input
          ref={inputRef}
          id={id}
          type="email"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setOwnError(undefined);
            onEdit?.();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void add();
            }
          }}
          placeholder={placeholder}
          autoComplete="off"
          aria-invalid={shownError ? true : undefined}
          aria-describedby={described || undefined}
          className={controlClass(!!shownError, "flex-1")}
        />
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void add()}
          disabled={!text.trim()}
          loading={adding}
          loadingLabel="Adding…"
        >
          {addLabel}
        </Button>
      </div>
      <p id={countId} className="mt-1 text-xs text-muted">
        {values.length} of {max}
      </p>
    </Field>
  );
}
