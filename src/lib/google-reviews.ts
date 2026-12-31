// Server-only Google Places (New) reviews fetcher.
//
// Reads GOOGLE_PLACES_API_KEY + GOOGLE_PLACE_ID from env. If either is
// missing, returns an empty payload, and the reviews section shows the list
// typed into Studio instead. A failed call does the same, and is reported.
//
// Cached for 24h via Next's fetch cache so the site hits Google at most
// once per day per region. Next keeps only a good answer, so a failing call
// is made again with every page, and reported once a day (report-rarely.ts).

// Note: this module is server-only by virtue of reading non-public env
// vars and being imported only from async server components.

import { reportDaily } from "./report-rarely";

export type GoogleReview = {
  author: string;
  authorPhotoUrl: string | null;
  rating: number;
  relativeTime: string;
  text: string;
  language: string;
};

export type GoogleReviewsPayload = {
  reviews: GoogleReview[];
  rating: number | null;
  reviewCount: number | null;
  mapsUrl: string | null;
  businessName: string | null;
};

// Why Google refused, in its own code for it: API_KEY_HTTP_REFERRER_BLOCKED,
// SERVICE_DISABLED and the like. Its message is left out, since that can repeat
// what was sent.
async function refusal(res: Response): Promise<string | undefined> {
  const body = (await res.json().catch(() => null)) as PlacesApiError | null;
  const code = body?.error?.details?.find((d) => d.reason)?.reason ?? body?.error?.status;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]{1,62}$/.test(code) ? code : undefined;
}

// The status and Google's reason, when it answered, and never the key, which
// travels in a header.
async function reportFailure(failure: { extra?: { status: number; reason?: string }; cause?: unknown }) {
  await reportDaily("Google's reviews couldn't be read", { tags: { route: "google-reviews", stage: "fetch" }, ...failure });
}

const EMPTY: GoogleReviewsPayload = {
  reviews: [],
  rating: null,
  reviewCount: null,
  mapsUrl: null,
  businessName: null,
};

type PlacesApiReview = {
  rating?: number;
  text?: { text?: string; languageCode?: string };
  originalText?: { text?: string; languageCode?: string };
  relativePublishTimeDescription?: string;
  authorAttribution?: {
    displayName?: string;
    photoUri?: string;
  };
};

type PlacesApiResponse = {
  displayName?: { text?: string };
  rating?: number;
  userRatingCount?: number;
  googleMapsUri?: string;
  reviews?: PlacesApiReview[];
};

type PlacesApiError = {
  error?: { status?: string; details?: { reason?: string }[] };
};

export async function fetchGoogleReviews(): Promise<GoogleReviewsPayload> {
  const key = process.env.GOOGLE_PLACES_API_KEY;
  const placeId = process.env.GOOGLE_PLACE_ID;
  if (!key || !placeId) return EMPTY;

  try {
    const res = await fetch(
      `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`,
      {
        headers: {
          "X-Goog-Api-Key": key,
          "X-Goog-FieldMask":
            "displayName,rating,userRatingCount,googleMapsUri,reviews",
        },
        next: { revalidate: 86400 },
      },
    );
    if (!res.ok) {
      const reason = await refusal(res);
      await reportFailure({ extra: { status: res.status, ...(reason && { reason }) } });
      return EMPTY;
    }
    const data = (await res.json()) as PlacesApiResponse;

    const reviews: GoogleReview[] = (data.reviews ?? []).map((r) => {
      const original = r.originalText?.text ?? r.text?.text ?? "";
      return {
        author: r.authorAttribution?.displayName ?? "Google reviewer",
        authorPhotoUrl: r.authorAttribution?.photoUri ?? null,
        rating: r.rating ?? 0,
        relativeTime: r.relativePublishTimeDescription ?? "",
        text: original,
        language: r.text?.languageCode ?? r.originalText?.languageCode ?? "en",
      };
    });

    return {
      reviews,
      rating: data.rating ?? null,
      reviewCount: data.userRatingCount ?? null,
      mapsUrl: data.googleMapsUri ?? null,
      businessName: data.displayName?.text ?? null,
    };
  } catch (err) {
    await reportFailure({ cause: err });
    return EMPTY;
  }
}
