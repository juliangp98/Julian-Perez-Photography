import type { RefObject } from "react";

// Gives the focus to the first of these that can hold it, once a menu has shut.
// Safari never gave the button that opened it the focus, so there's none to go
// back to by itself, and in a window grown wide the button is hidden.
export function focusBack(...to: RefObject<HTMLElement | null>[]) {
  for (const { current } of to) {
    current?.focus({ preventScroll: true });
    if (document.activeElement === current) break;
  }
}
