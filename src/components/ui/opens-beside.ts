import type { MouseEvent } from "react";

// A press that opens a link beside this page (a new tab or window) and not in
// its place, which leaves what's on this one as it is.
export const opensBeside = (e: MouseEvent) => e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;
