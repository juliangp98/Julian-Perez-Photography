// What a project's place is called. The inquiry form stores what they typed as
// an address under one label for every place (INQUIRY_PLACE), so the label
// alone names nothing. No imports, so client components read it too.

// The label the inquiry form stores its place under.
export const INQUIRY_PLACE = "Venue / location";

export type Place = { label?: string; address?: string };

const words = (text: string | undefined) => text?.trim() || undefined;

const labelOf = (place: Place | undefined) => {
  const label = words(place?.label);
  return label === INQUIRY_PLACE ? undefined : label;
};

// A place's name: its label, else its address. The inquiry's label counts as
// none.
export const placeName = (place: Place | undefined): string | undefined =>
  labelOf(place) ?? words(place?.address);

// What people type for a venue they don't have yet.
const NO_PLACE_YET = new Set(["tbd", "tba", "not sure", "not sure yet", "undecided", "n/a", "none"]);

const named = (text: string | undefined) =>
  text && !NO_PLACE_YET.has(text.toLowerCase().replace(/[.!?\s]+$/, "").replace(/\s+/g, " ")) ? text : undefined;

// The same for an email's venue, where a place that's only "TBD" or the like
// is none, so the email keeps its bracket to fill and can't be sent with it.
export const emailPlaceName = (place: Place | undefined): string | undefined =>
  named(labelOf(place)) ?? named(words(place?.address));

// A label for a part of the day, which names no place.
const PART_OF_DAY =
  /^(?:the )?(?:getting ready|prep(?:aration)?|first look|ceremony|cocktail hour|reception|portraits|photos|rehearsal(?: dinner)?|session|shoot)$/i;

// A place where it stands alone under a project's name: its name, unless that
// only says which part of the day is there and the address says where.
export const placeShown = (place: Place | undefined): string | undefined =>
  (PART_OF_DAY.test(labelOf(place) ?? "") && words(place?.address)) || placeName(place);
