"use client";

// The questions on /faq: a search over their words and their answers, a filter by
// kind of session with one by service under it, and what's found, in groups by
// service. The filter is a row of words, or a list to pick from on a screen too
// narrow for the words to keep to one row.

import { useMemo, useState } from "react";
import Link from "next/link";
import QuestionRow from "@/components/marketing/QuestionRow";
import Button from "@/components/ui/Button";
import { inputClass, labelClass } from "@/components/ui/fields/Field";
import SelectField from "@/components/ui/fields/SelectField";
import { groupTitle } from "@/components/ui/GroupDivider";
import type { FaqItem } from "@/lib/faq";
import type { Umbrella } from "@/lib/types";

type UmbrellaFilter = "all" | "general" | Umbrella;

export type FaqBrowserProps = {
  items: FaqItem[];
  umbrellas: { id: Umbrella; title: string }[];
};

export default function FaqBrowser({ items, umbrellas }: FaqBrowserProps) {
  const [query, setQuery] = useState("");
  const [umbrella, setUmbrella] = useState<UmbrellaFilter>("all");
  const [service, setService] = useState<string>("all");

  function pickUmbrella(next: UmbrellaFilter) {
    setUmbrella(next);
    setService("all"); // service options are scoped to the umbrella
  }

  // Service sub-filter options — distinct services within the active umbrella.
  const serviceOptions = useMemo(() => {
    if (umbrella === "all" || umbrella === "general") return [];
    const seen = new Map<string, string>();
    for (const it of items) {
      if (it.umbrella === umbrella && it.serviceSlug && it.serviceTitle) {
        seen.set(it.serviceSlug, it.serviceTitle);
      }
    }
    return [...seen.entries()].map(([slug, title]) => ({ slug, title }));
  }, [items, umbrella]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((it) => {
      if (umbrella === "general" && it.scope !== "general") return false;
      if (
        umbrella !== "all" &&
        umbrella !== "general" &&
        it.umbrella !== umbrella
      )
        return false;
      if (service !== "all" && it.serviceSlug !== service) return false;
      if (q && !`${it.question} ${it.answer}`.toLowerCase().includes(q))
        return false;
      return true;
    });
  }, [items, umbrella, service, query]);

  // Group results by service (General first), preserving the source order.
  const groups = useMemo(() => {
    const map = new Map<string, FaqItem[]>();
    for (const it of filtered) {
      const label = it.scope === "general" ? "General" : it.serviceTitle ?? "Other";
      if (!map.has(label)) map.set(label, []);
      map.get(label)!.push(it);
    }
    return [...map.entries()];
  }, [filtered]);

  const kinds: { id: UmbrellaFilter; title: string }[] = [
    { id: "all", title: "All" },
    { id: "general", title: "General" },
    ...umbrellas,
  ];

  return (
    <div>
      <label htmlFor="faq-search" className={labelClass}>
        Search the questions
      </label>
      <input
        id="faq-search"
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        className={inputClass}
      />

      <div role="group" aria-label="Show" className="mt-3.5 flex flex-wrap gap-x-4.5 max-xl:hidden">
        {kinds.map(({ id, title }) => (
          <Button key={id} variant="filter" pressed={umbrella === id} onClick={() => pickUmbrella(id)}>
            {title}
          </Button>
        ))}
      </div>
      <div className="mt-4.5 sm:max-w-sm xl:hidden">
        <SelectField
          id="faq-show"
          label="Show"
          value={umbrella}
          onChange={(id) => pickUmbrella(id as UmbrellaFilter)}
          options={kinds.map(({ id, title }) => ({ value: id, label: id === "all" ? "All questions" : title }))}
        />
      </div>

      {serviceOptions.length > 0 && (
        <div className="mt-4.5 sm:max-w-sm">
          <SelectField
            id="faq-service"
            label="Service"
            value={service}
            onChange={setService}
            options={[
              { value: "all", label: "All of them" },
              ...serviceOptions.map(({ slug, title }) => ({ value: slug, label: title })),
            ]}
          />
        </div>
      )}

      <p className="mt-6 text-[0.9375rem] text-muted" aria-live="polite">
        {filtered.length} {filtered.length === 1 ? "question" : "questions"}
      </p>

      {groups.length === 0 ? (
        <p className="mt-8 text-muted">
          No questions match that search. Try a different term, or{" "}
          <Link href="/inquire" className="underline underline-offset-4">
            send an inquiry
          </Link>
          .
        </p>
      ) : (
        <div className="mt-6 space-y-9 sm:space-y-12">
          {groups.map(([label, faqs]) => (
            <section key={label}>
              <h2 className={groupTitle}>{label}</h2>
              <div className="mt-3.5 divide-y divide-border border-y border-border">
                {faqs.map((faq) => (
                  <QuestionRow key={faq.id} question={faq.question} answer={faq.answer}>
                    {faq.serviceSlug && (
                      <Link
                        href={`/services/${faq.serviceSlug}`}
                        className="mt-3 inline-block text-[0.9375rem] text-accent-text underline underline-offset-4 hover:text-foreground"
                      >
                        View {faq.serviceTitle}{" "}details &amp; pricing →
                      </Link>
                    )}
                  </QuestionRow>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
