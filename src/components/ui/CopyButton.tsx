"use client";

import { useRef, useState } from "react";
import Button from "./Button";

// A small "Copy" action that says "Copied" for a moment after the copy works,
// and "Couldn't copy" when the browser refuses it. With `html`, it copies the
// writing both ways at once, so a paste into a rich editor (Gmail, Studio)
// keeps its formatting and named links and a plain box gets `text`. A browser
// without ClipboardItem, or one that refuses the pair, gets `text` alone.
// `onCopied` hears of a copy that worked.
// `what` names the thing copied for screen readers ("Copy Title"), so a page
// of Copy buttons doesn't read as the same button over and over.

type Shown = "idle" | "copied" | "failed";

// The clipboard write starts inside the click, before anything is awaited,
// since browsers only allow a write during the gesture.
async function copyToClipboard(text: string, html?: string): Promise<boolean> {
  if (html !== undefined && typeof ClipboardItem !== "undefined") {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([html], { type: "text/html" }),
          "text/plain": new Blob([text], { type: "text/plain" }),
        }),
      ]);
      return true;
    } catch {
      // Refused or unsupported for HTML: the text alone below.
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // No clipboard here (an insecure context, or permission refused).
    return false;
  }
}

export default function CopyButton({
  text,
  html,
  label = "Copy",
  what,
  onCopied,
}: {
  text: string;
  html?: string;
  label?: string;
  what?: string;
  onCopied?: () => void;
}) {
  const [shown, setShown] = useState<Shown>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  async function copy() {
    const copied = await copyToClipboard(text, html);
    if (copied) onCopied?.();
    clearTimeout(timer.current);
    setShown(copied ? "copied" : "failed");
    timer.current = setTimeout(() => setShown("idle"), 1500);
  }
  return (
    <Button variant="text" onClick={copy}>
      {shown === "copied" ? "Copied" : shown === "failed" ? "Couldn't copy" : label}
      {what && <span className="sr-only"> {what}</span>}
    </Button>
  );
}
