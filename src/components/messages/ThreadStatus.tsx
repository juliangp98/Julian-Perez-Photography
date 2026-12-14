"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import Button from "@/components/ui/Button";

// One result of an action on a row: the line, and a link to follow it with
// (Move's "Open it").
export type ThreadReport = { line: string; href?: string };

type ThreadStatusApi = { report(r: ThreadReport): void };

const ThreadStatusContext = createContext<ThreadStatusApi | null>(null);

// The status line's reporter for the actions on the owner's thread (Confirm,
// Release, Move and New project), or null outside a thread that has one, where
// each action keeps its own line on its row.
export function useThreadStatus(): ThreadStatusApi | null {
  return useContext(ThreadStatusContext);
}

// One status line above the owner's thread, for what the actions on its rows
// did. A row's action reports its success here instead of drawing its own
// line, so the result stays in view when the row closes or drops out of the
// filter after the refresh: the provider sits above the list and keeps its
// state through router.refresh(). Each report focuses the line and scrolls it
// into view, which also reads it out; the line holds the last result until
// the next one or a reload. Errors stay beside their buttons.
export default function ThreadStatus({ children }: { children: React.ReactNode }) {
  // `n` counts the reports, so the same line reported twice still moves focus.
  const [last, setLast] = useState<(ThreadReport & { n: number }) | null>(null);
  const lineRef = useRef<HTMLDivElement>(null);

  const report = useCallback((r: ThreadReport) => {
    setLast((prev) => ({ line: r.line, href: r.href, n: (prev?.n ?? 0) + 1 }));
  }, []);
  const api = useMemo(() => ({ report }), [report]);

  useEffect(() => {
    const line = lineRef.current;
    if (!last || !line) return;
    line.focus({ preventScroll: true });
    line.scrollIntoView({ block: "nearest" });
  }, [last]);

  return (
    <ThreadStatusContext value={api}>
      {/* Always in the page, so a screen reader is already watching it when
          a result comes in. */}
      <div
        ref={lineRef}
        id="thread-status"
        role="status"
        tabIndex={-1}
        className={`scroll-mt-24 text-sm text-muted focus:outline-none ${last ? "mb-4 flex flex-wrap items-center gap-3" : ""}`.trim()}
      >
        {last && (
          <>
            <span>{last.line}</span>
            {last.href && (
              <Button href={last.href} variant="text">
                Open it
              </Button>
            )}
          </>
        )}
      </div>
      {children}
    </ThreadStatusContext>
  );
}
