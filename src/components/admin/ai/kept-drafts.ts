"use client";

// The journal drafts this tab has, each with its body as Julian has edited it, so
// his edits outlive the part of the page they stand on: a project that isn't
// ready for a moment, this session or its whole booking, a step back, a link. One
// is kept by what it was drafted from, for as long as the tab is open and nowhere
// else, and goes when another takes its place, which the drafter asks about first
// (CopyDrafter.tsx). Closing or reloading the tab asks while one holds edits he
// hasn't copied. A draft from a topic or a page is kept by no name (NO_PROJECT),
// goes with the drafter it was made on, and asks nothing.

import { useCallback, useSyncExternalStore } from "react";

// `n` tells one draft from the next, for the editor that starts from its text.
// `html` is the body once he has edited it, and `copied` the last he copied.
export type KeptDraft<T> = { draft: T; n: number; html?: string; copied?: string };

const drafts = new Map<string, KeptDraft<unknown>>();
const listeners = new Set<() => void>();
let count = 0;

export const NO_PROJECT = "";

const unsaved = () => [...drafts].some(([from, { html, copied }]) => from !== NO_PROJECT && html !== undefined && html !== copied);

function warnOnLeave(e: BeforeUnloadEvent) {
  if (unsaved()) e.preventDefault();
}

function changed() {
  window.removeEventListener("beforeunload", warnOnLeave);
  if (unsaved()) window.addEventListener("beforeunload", warnOnLeave);
  for (const heard of listeners) heard();
}

export function keepDraft(from: string, draft: unknown) {
  drafts.set(from, { draft, n: ++count });
  changed();
}

export function editDraft(from: string, edit: { html?: string; copied?: string }) {
  const kept = drafts.get(from);
  if (!kept) return;
  drafts.set(from, { ...kept, ...edit });
  changed();
}

export function dropDrafts(...from: string[]) {
  if (!from.some((key) => drafts.has(key))) return;
  for (const key of from) drafts.delete(key);
  changed();
}

const subscribe = (heard: () => void) => {
  listeners.add(heard);
  return () => void listeners.delete(heard);
};

export function useKeptDraft<T>(from: string): KeptDraft<T> | undefined {
  const read = useCallback(() => drafts.get(from) as KeptDraft<T> | undefined, [from]);
  return useSyncExternalStore(subscribe, read, () => undefined);
}
