import Image from "next/image";
import { pressItems } from "@/lib/press-data";

// "Featured in" on Home: one slim row between two hairlines, with a link to each
// interview and feature in `src/lib/press-data.ts`. Nothing shows when that list
// is empty. More of them wrap in the same row.
export default function PressStrip({ className = "" }: { className?: string }) {
  if (pressItems.length === 0) return null;
  return (
    <section className={className}>
      <div className="flex flex-wrap items-center gap-x-14 gap-y-3.5 border-y border-border py-6 sm:gap-y-5 sm:py-7">
        <p className="w-full text-[0.9375rem] text-muted sm:w-auto">Featured in</p>
        {pressItems.map((p) => (
          <a
            key={p.url}
            href={p.url}
            target="_blank"
            rel="noreferrer"
            className="flex min-h-11 max-w-full items-center gap-4 enlarged:flex-wrap enlarged:gap-y-1 transition hover:text-accent-text"
          >
            {/* The name beside it says whose it is. */}
            {p.logo && <Image src={p.logo} alt="" width={64} height={64} className="shrink-0 rounded-full" />}
            <span className="min-w-0">
              <span className="block font-serif text-[1.3125rem] leading-[1.3]">{p.name}</span>{" "}
              <span className="mt-0.5 block text-[0.9375rem] text-muted">
                {p.title}{" "}
                <span aria-hidden className="text-accent">
                  →
                </span>
              </span>
            </span>
          </a>
        ))}
      </div>
    </section>
  );
}
