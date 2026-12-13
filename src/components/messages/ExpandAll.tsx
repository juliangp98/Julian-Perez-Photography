"use client";

import { useCallback, useSyncExternalStore } from "react";
import Button from "@/components/ui/Button";

// The thread's rows as the button reads them: none or one to open ("few"),
// every one open ("all"), or some closed ("some").
type RowsState = "few" | "all" | "some";

// The message rows of a thread list: each row's own <details>, never one
// inside a row's opened part.
function rowsOf(list: HTMLElement | null): HTMLDetailsElement[] {
  return list ? Array.from(list.querySelectorAll<HTMLDetailsElement>(":scope > li > details")) : [];
}

function stateOf(list: HTMLElement | null): RowsState {
  const rows = rowsOf(list);
  if (rows.length < 2) return "few";
  return rows.every((d) => d.open) ? "all" : "some";
}

// "Expand all" over a thread: opens every row of the list it names, and once
// they're all open reads "Collapse all" and closes them. It follows rows
// opened or closed by hand, and rows a refresh adds. It shows only once the
// page runs scripts and the list has two rows or more; without scripts the
// rows still open one by one.
export default function ExpandAll({ list }: { list: string }) {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const el = document.getElementById(list);
      if (!el) return () => {};
      const observer = new MutationObserver(onChange);
      observer.observe(el, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });
      return () => observer.disconnect();
    },
    [list],
  );
  // The server's answer, and the first render while the page hydrates, is
  // "few", so the button never shows in a page without scripts.
  const state = useSyncExternalStore<RowsState>(
    subscribe,
    () => stateOf(document.getElementById(list)),
    () => "few",
  );

  if (state === "few") return null;
  const open = state !== "all";
  return (
    <div className="mb-3 flex justify-end">
      <Button
        variant="text"
        aria-controls={list}
        onClick={() => {
          for (const row of rowsOf(document.getElementById(list))) row.open = open;
        }}
      >
        {open ? "Expand all" : "Collapse all"}
      </Button>
    </div>
  );
}
