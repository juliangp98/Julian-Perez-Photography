import SectionHeading from "@/components/ui/SectionHeading";
import { goldLink } from "@/components/ui/tab-look";
import { monthYear } from "@/lib/field-format";
import { fetchGoogleReviews } from "@/lib/google-reviews";
import { getSiteSettings } from "@/lib/content";
import type { Testimonial } from "@/lib/types";

// Client reviews from the Google Places API, falling back to the curated site
// settings testimonials; renders nothing with none to show. API reviews keep
// Google's attribution requirements (name, photo, rating, time, unmodified text).
// The curated list is a part of what's on Google, so it shows no count and no
// average, which would read as Google's, and each review's month and year.
// Three stand side by side, two on a tablet, so no third stands alone, and one
// on a phone.

type Review = {
  author: string;
  authorPhotoUrl: string | null;
  rating: number;
  // Google's own words for one of its reviews ("a month ago"), or the month
  // and year of a typed-in one. Null when it isn't known, and nothing shows.
  when: string | null;
  text: string;
};

function Stars({ rating }: { rating: number }) {
  const rounded = Math.round(rating);
  return (
    <div role="img" aria-label={`${rating} out of 5 stars`} className="text-base tracking-[0.1875rem] text-accent">
      {"★".repeat(rounded)}
      <span className="text-border">{"★".repeat(5 - rounded)}</span>
    </div>
  );
}

function testimonialToDisplay(t: Testimonial): Review {
  return {
    author: t.author,
    authorPhotoUrl: null,
    rating: t.rating,
    // "3 days ago" was true on the day it was typed, so it shows no date.
    when: monthYear(t.relativeTime),
    text: t.text,
  };
}

export default async function GoogleReviews({ className = "" }: { className?: string }) {
  const [{ reviews, rating, reviewCount, mapsUrl, businessName }, settings] =
    await Promise.all([fetchGoogleReviews(), getSiteSettings()]);

  // Prefer live API data; fall back to curated testimonials.
  const fromGoogle = reviews.length > 0;
  const display: Review[] = fromGoogle
    ? reviews.map(({ relativeTime, ...r }) => ({ ...r, when: relativeTime || null }))
    : settings.testimonials.map(testimonialToDisplay);
  // Each has words: on Google one can be stars alone.
  const shown = display.filter((r) => r.text.trim()).slice(0, 3);
  if (shown.length === 0) return null;

  const allUrl = fromGoogle ? mapsUrl : settings.googleProfileUrl;
  const average = fromGoogle && rating != null && (
    <div className="text-sm text-muted">
      <span className="text-accent-text font-medium">
        ★ {rating.toFixed(1)}
      </span>{" "}
      ·{" "}
      {reviewCount != null && (
        <>
          {reviewCount} review{reviewCount === 1 ? "" : "s"} on{" "}
        </>
      )}
      {allUrl ? (
        <a
          href={allUrl}
          target="_blank"
          rel="noreferrer"
          className="underline underline-offset-4 hover:text-foreground"
        >
          Google
        </a>
      ) : (
        "Google"
      )}
    </div>
  );
  // Google asks for its credit under its own reviews. The typed-in list has a
  // link to all of them over it instead.
  const credit = fromGoogle && `Powered by Google${businessName ? ` · See all reviews for ${businessName}` : ""}`;

  return (
    <section className={className}>
      <SectionHeading
        title="What clients say"
        aside={
          average ||
          (allUrl && (
            <a href={allUrl} target="_blank" rel="noreferrer" className={goldLink}>
              All reviews on Google <span aria-hidden>→</span>
            </a>
          ))
        }
      />
      <div className={`grid gap-10 sm:grid-cols-2 ${shown.length === 3 ? "lg:grid-cols-3" : ""}`}>
        {shown.map((r, i) => (
          <figure
            key={`${r.author}-${i}`}
            className="flex min-w-0 flex-col gap-3 border-t border-border pt-5.5 max-sm:not-first:hidden max-lg:nth-3:hidden"
          >
            <Stars rating={r.rating} />
            <blockquote className="font-serif text-[1.3125rem] leading-normal line-clamp-8">{r.text}</blockquote>
            <figcaption className="flex items-center gap-3 text-[0.9375rem] text-muted">
              {r.authorPhotoUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={r.authorPhotoUrl}
                  alt={`${r.author} profile photo`}
                  width={40}
                  height={40}
                  className="rounded-full w-10 h-10 object-cover"
                  referrerPolicy="no-referrer"
                />
              )}
              <div className="min-w-0">
                <div>{r.author}</div>
                {r.when && <div>{r.when}</div>}
              </div>
            </figcaption>
          </figure>
        ))}
      </div>

      {credit && (
        <div className="mt-6 text-sm text-muted">
          {allUrl ? (
            <a
              href={allUrl}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-4 hover:text-foreground"
            >
              {credit}
            </a>
          ) : (
            credit
          )}
        </div>
      )}
    </section>
  );
}
