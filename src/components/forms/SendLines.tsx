"use client";

// The lines by a public form's send button: what stopped the last step or
// send, and, once a send has taken a while, that it's still going. The inquiry
// and the questionnaire both use it.

import { useEffect, useRef, useState } from "react";

// How long a send runs before the form says it's still going.
const SLOW_MS = 10_000;

export default function SendLines({
  error,
  sending,
  failed,
  className = "",
}: {
  error: string | null;
  sending: boolean;
  // How many sends have failed: each new one takes the focus to its line, so
  // it's read out and in view.
  failed: number;
  className?: string;
}) {
  const line = useRef<HTMLDivElement>(null);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    if (!sending) return;
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [sending]);

  useEffect(() => {
    if (failed) line.current?.focus();
  }, [failed]);

  return (
    <div className={`text-sm ${className}`.trim()}>
      <div ref={line} role="alert" aria-live="polite" tabIndex={-1} className="text-danger focus:outline-none">
        {error}
      </div>
      <p aria-live="polite" className="text-muted">
        {sending && slow && "Still sending. This can take a minute."}
      </p>
    </div>
  );
}
