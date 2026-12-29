"use client";

import { useRef, useState } from "react";
import { postJson } from "@/lib/post-json";

const EMPTY = "Nothing came back. Try again.";

type Status = "idle" | "loading" | "done" | "empty" | "error";

// The request plumbing every AI panel shares: POST a body, keep the result,
// and say plainly when it fails or comes back empty. `pick` reads the result
// from the route's JSON and returns null when there's none (AI off, nothing to
// read, an empty answer). `initial` is a result the page already has (one
// saved on the project). A run that brings none leaves the shown result where
// it is, with the line saying so beside it: it may have been edited since.
// `typed` is true where the post carries something typed (post-json.ts).
// `onFailed` hears the status of a request that didn't work (0 for no answer).
// `line` is the last run's outcome as FormStatus takes it. `reset` clears the
// result, status and error (a panel whose subject changed), and a reply to a
// request made before it is dropped.
export function useAiAction<T>(
  url: string,
  pick: (json: Record<string, unknown>) => T | null | undefined,
  {
    initial = null,
    typed = false,
    onFailed,
  }: { initial?: T | null; typed?: boolean; onFailed?: (status: number) => void } = {},
) {
  const [status, setStatus] = useState<Status>("idle");
  const [result, setResult] = useState<T | null>(initial);
  const [error, setError] = useState("");
  // Which request is current: a reply to an older one is dropped.
  const latest = useRef(0);

  async function run(body: unknown): Promise<T | null> {
    const request = ++latest.current;
    setStatus("loading");
    setError("");
    const answer = await postJson(url, body, { fallback: "That didn't work. Try again.", typed });
    if (request !== latest.current) return null;
    if (!answer.ok) {
      setError(answer.error);
      setStatus("error");
      onFailed?.(answer.status);
      return null;
    }
    const value = pick(answer.json) ?? null;
    if (value) setResult(value);
    else setError(EMPTY);
    setStatus(value ? "done" : "empty");
    return value;
  }

  function reset() {
    latest.current++;
    setResult(null);
    setStatus("idle");
    setError("");
  }

  const line = { state: status === "done" ? "ok" : status === "empty" ? "error" : status, error };
  return { run, status, line, result, setResult, error, reset };
}
