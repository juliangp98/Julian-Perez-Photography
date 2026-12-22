import { useState } from "react";

// A form's text fields beside the values the page last read as saved. A
// field left as it was follows the page when its saved value changes, so an
// open form never writes back what another tab, or another part of the
// page, has changed since; one that was edited keeps what was typed. The
// form posts `changed`, the edited fields alone. Values are compared, not
// keystrokes: a field typed back to its saved value counts as untouched.
export function useSavedFields<T extends Record<string, string>>(saved: T) {
  // `page` is the saved values as the page last gave them, and `base` the
  // value each field was last in step with: the page's, or the one just
  // saved while the page is still refreshing.
  const [state, setState] = useState({ fields: saved, base: saved, page: saved });
  const keys = Object.keys(saved) as (keyof T)[];

  if (keys.some((k) => state.page[k] !== saved[k])) {
    const fields = { ...state.fields };
    const base = { ...state.base };
    for (const k of keys) {
      if (state.page[k] === saved[k]) continue;
      if (fields[k] === base[k]) fields[k] = saved[k];
      base[k] = saved[k];
    }
    setState({ fields, base, page: saved });
  }

  const changed: Partial<T> = {};
  for (const k of keys) if (state.fields[k] !== state.base[k]) changed[k] = state.fields[k];

  return {
    fields: state.fields,
    changed,
    dirty: Object.keys(changed).length > 0,
    set: (values: Partial<T>) => setState((s) => ({ ...s, fields: { ...s.fields, ...values } })),
    // After a save: `posted` as it went, and `kept`, the same fields as they
    // were saved (an amount tidied). A field edited again while the save was
    // on its way keeps the edit.
    settle: (posted: Partial<T>, kept: Partial<T> = posted) =>
      setState((s) => {
        const fields = { ...s.fields };
        for (const k of Object.keys(kept) as (keyof T)[]) {
          if (fields[k] === posted[k]) fields[k] = kept[k] as T[keyof T];
        }
        return { ...s, fields, base: { ...s.base, ...kept } };
      }),
  };
}
