"use client";

// The board's one search box. "Search" narrows the lists to projects with every
// word on them (matchesSearch in src/lib/board.ts; the page reads ?q= and
// ?service=). "Ask", when AI is set up, reads the words as a plain-English
// question instead (/api/admin/search) and lists the projects that answer it,
// in the same lines, with how it read the question, or says why it couldn't.
// The box follows the address, so Clear, Back and Forward show the search the
// board is showing.

import { useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import ProjectLines from "@/components/admin/ProjectLines";
import Select from "@/components/ui/fields/Select";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import { compactInputClass } from "@/components/ui/fields/Field";
import type { BoardLine } from "@/lib/board";
import { postJson } from "@/lib/post-json";

const FAILED = "Couldn't search. Try again.";

export default function ProjectSearch({
  initialQuery,
  initialService,
  services,
  canAsk,
  filtered,
}: {
  initialQuery: string;
  initialService: string;
  // The services in play, for the dropdown: slug and title.
  services: { value: string; label: string }[];
  canAsk: boolean;
  // Whether the board is narrowed now, to offer Clear.
  filtered: boolean;
}) {
  const router = useRouter();
  const [query, setQuery] = useState(initialQuery);
  const [service, setService] = useState(initialService);
  const [status, setStatus] = useState<"idle" | "asking" | "done" | "error">("idle");
  const [error, setError] = useState("");
  const [summary, setSummary] = useState("");
  const [matches, setMatches] = useState<BoardLine[] | null>(null);
  // Each Ask is numbered, so one answered after the search changed (a Search,
  // Clear, Back or Forward) is dropped.
  const askNumber = useRef(0);
  useLayoutEffect(() => {
    askNumber.current++;
  }, [initialQuery, initialService]);

  // The address changed (a search, Clear it, Back or Forward): start from it.
  const [shown, setShown] = useState({ q: initialQuery, service: initialService });
  if (shown.q !== initialQuery || shown.service !== initialService) {
    setShown({ q: initialQuery, service: initialService });
    setQuery(initialQuery);
    setService(initialService);
    setMatches(null);
    setStatus("idle");
  }

  function search(e: React.FormEvent) {
    e.preventDefault();
    if (status === "asking") return;
    askNumber.current++;
    setMatches(null);
    setStatus("idle");
    const params = new URLSearchParams();
    if (query.trim()) params.set("q", query.trim());
    if (service) params.set("service", service);
    router.push(`/admin/projects${params.size ? `?${params}` : ""}`);
  }

  async function ask() {
    if (!query.trim() || status === "asking") return;
    const asking = ++askNumber.current;
    setStatus("asking");
    const sent = await postJson("/api/admin/search", { query }, { fallback: FAILED });
    if (asking !== askNumber.current) return;
    if (!sent.ok || !sent.json.searched) {
      setError(sent.ok ? FAILED : sent.error);
      setStatus("error");
      return;
    }
    setSummary(typeof sent.json.summary === "string" ? sent.json.summary : "");
    setMatches((sent.json.matches ?? []) as BoardLine[]);
    setStatus("done");
  }

  return (
    <div className="space-y-3">
      <form onSubmit={search} className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={
            canAsk
              ? "Search a name or email, or ask: “weddings in June with no contract yet”"
              : "Search a name, email or service"
          }
          aria-label="Search projects"
          className={`min-w-[min(16rem,100%)] flex-1 ${compactInputClass}`}
        />
        {services.length > 0 && (
          <Select
            density="compact"
            value={service}
            onChange={(e) => setService(e.target.value)}
            aria-label="Filter by service"
          >
            <option value="">All services</option>
            {services.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </Select>
        )}
        <Button type="submit" variant="main" size="sm" disabled={status === "asking"}>
          Search
        </Button>
        {canAsk && (
          <Button
            variant="second"
            onClick={ask}
            disabled={!query.trim()}
            loading={status === "asking"}
            loadingLabel="Asking…"
          >
            Ask
          </Button>
        )}
        {(filtered || matches) && (
          <Button
            variant="text"
            onClick={() => {
              askNumber.current++;
              setQuery("");
              setService("");
              setMatches(null);
              setStatus("idle");
              if (filtered) router.push("/admin/projects");
            }}
          >
            Clear
          </Button>
        )}
      </form>
      <FormStatus state={status === "error" ? "error" : "idle"} error={error} className="block" />

      {matches && (
        <div>
          <p role="status" className="text-[0.9375rem] text-muted">
            {matches.length} project{matches.length === 1 ? "" : "s"}
            {summary ? ` · ${summary}` : ""}
          </p>
          {matches.length > 0 && (
            <div className="mt-3">
              <ProjectLines lines={matches} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
