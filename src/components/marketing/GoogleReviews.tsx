import { monthYear } from "@/lib/field-format";
import { fetchGoogleReviews } from "@/lib/google-reviews";
import { getSiteSettings } from "@/lib/content";
import type { Testimonial } from "@/lib/types";
import ReviewsCarousel, { Stars, type CarouselReview } from "./ReviewsCarousel";

// Client reviews from the Google Places API, falling back to the curated site
// settings testimonials; renders nothing when both are empty. API reviews keep
// Google's attribution requirements (name, photo, rating, time, unmodified text).
// The curated list is a part of what's on Google, so it shows no count and no
// average, which would read as Google's, and each review's month and year.

type Props = {
  heading?: string;
  limit?: number;
  className?: string;
  // "grid" (default) renders up to `limit` cards in a static responsive
  // grid. "carousel" renders ALL available reviews in a horizontally
  // scrolling client component with prev/next + dot pagination — used on
  // pages where visitors are likely to want to browse the full set
  // (/inquire, /client). The `limit` prop is ignored in carousel mode.
  variant?: "grid" | "carousel";
};

function testimonialToDisplay(t: Testimonial): CarouselReview {
  return {
    author: t.author,
    authorPhotoUrl: null,
    rating: t.rating,
    // "3 days ago" was true on the day it was typed, so it shows no date.
    when: monthYear(t.relativeTime),
    text: t.text,
  };
}

export default async function GoogleReviews({
  heading = "What clients say",
  limit = 3,
  className = "",
  variant = "grid",
}: Props) {
  const [{ reviews, rating, reviewCount, mapsUrl, businessName }, settings] =
    await Promise.all([fetchGoogleReviews(), getSiteSettings()]);

  // Prefer live API data; fall back to curated testimonials.
  let display: CarouselReview[];
  let aggregateRating: number | null = null;
  let aggregateCount: number | null = null;
  let attributionUrl: string | null;
  let attributionLabel: string;

  if (reviews.length > 0) {
    display = reviews.map(({ relativeTime, ...r }) => ({ ...r, when: relativeTime || null }));
    aggregateRating = rating;
    aggregateCount = reviewCount;
    attributionUrl = mapsUrl;
    attributionLabel = `Powered by Google${
      businessName ? ` · See all reviews for ${businessName}` : ""
    }`;
  } else if (settings.testimonials.length > 0) {
    display = settings.testimonials.map(testimonialToDisplay);
    attributionUrl = settings.googleProfileUrl ?? null;
    // An invitation to follow a link, so it's nothing without one.
    attributionLabel = attributionUrl ? "See all reviews on Google" : "";
  } else {
    return null;
  }

  // Carousel mode shows everything; grid mode obeys the `limit` prop.
  const shown = variant === "carousel" ? display : display.slice(0, limit);

  return (
    <section className={className}>
      <div className="flex items-end justify-between gap-6 flex-wrap mb-8">
        <div>
          <div className="text-xs uppercase tracking-[0.2em] text-muted">
            Reviews
          </div>
          <h2 className="mt-2 font-serif text-4xl">{heading}</h2>
        </div>
        {aggregateRating != null && (
          <div className="text-sm text-muted">
            <span className="text-accent font-medium">
              ★ {aggregateRating.toFixed(1)}
            </span>{" "}
            ·{" "}
            {aggregateCount != null && (
              <>
                {aggregateCount} review{aggregateCount === 1 ? "" : "s"} on{" "}
              </>
            )}
            {attributionUrl ? (
              <a
                href={attributionUrl}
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
        )}
      </div>

      {variant === "carousel" ? (
        <ReviewsCarousel reviews={shown} />
      ) : (
        <div
          className={`grid gap-5 ${
            shown.length >= 3
              ? "sm:grid-cols-2 lg:grid-cols-3"
              : "sm:grid-cols-2"
          }`}
        >
          {shown.map((r, i) => (
            <article
              key={`${r.author}-${i}`}
              className="border border-border rounded-lg p-6 bg-white flex flex-col"
            >
              <div className="flex items-center gap-3">
                {r.authorPhotoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={r.authorPhotoUrl}
                    alt={`${r.author} profile photo`}
                    width={40}
                    height={40}
                    className="rounded-full w-10 h-10 object-cover"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <div className="w-10 h-10 rounded-full bg-border/60 flex items-center justify-center text-xs font-medium">
                    {r.author.slice(0, 1)}
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium truncate">{r.author}</div>
                  {r.when && <div className="text-xs text-muted">{r.when}</div>}
                </div>
              </div>
              <div className="mt-3">
                <Stars rating={r.rating} />
              </div>
              <p className="mt-4 text-sm leading-relaxed text-foreground/90 line-clamp-6">
                {r.text}
              </p>
            </article>
          ))}
        </div>
      )}

      {attributionLabel && (
        <div className="mt-6 text-xs text-muted">
          {attributionUrl ? (
            <a
              href={attributionUrl}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-4 hover:text-foreground"
            >
              {attributionLabel}
            </a>
          ) : (
            attributionLabel
          )}
        </div>
      )}
    </section>
  );
}
