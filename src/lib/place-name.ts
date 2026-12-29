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

// A label for a part of the day, or several at one place ("Ceremony &
// reception"), which names no place.
const PART =
  "(?:the )?(?:getting ready|prep(?:aration)?|first look|ceremony|cocktail hour|reception|portraits|photos|rehearsal(?: dinner)?|session|shoot)";
const PART_OF_DAY = new RegExp(`^${PART}(?:\\s*(?:,\\s*and\\b|and\\b|[&+,/])\\s*${PART})*\\s*:?$`, "i");

// What a place is called beside its address, in a list of a day's places: its
// label, else the address. The inquiry's label counts as none. Anywhere it's
// named alone is placeShown's.
export const placeName = (place: Place | undefined): string | undefined =>
  labelOf(place) ?? words(place?.address);

// What people type for a venue they don't have yet.
const NO_PLACE_YET = new Set(["tbd", "tba", "not sure", "not sure yet", "undecided", "n/a", "none"]);

const named = (text: string | undefined) =>
  text && !NO_PLACE_YET.has(text.toLowerCase().replace(/[.!?\s]+$/, "").replace(/\s+/g, " ")) ? text : undefined;

// An email's venue ("at the Stone Barn"): the same as placeShown, but one that's
// only "TBD" or the like, or only a part of the day, is none, so the email keeps
// its bracket to fill and can't be sent with it.
export const emailPlaceName = (place: Place | undefined): string | undefined => {
  const label = named(labelOf(place));
  return label && !PART_OF_DAY.test(label) ? label : named(words(place?.address));
};

// A project's place where it's named alone, in a line, a call guide, a contract
// or a prompt: its name, unless that only says which part of the day is there
// and the address says where.
export const placeShown = (place: Place | undefined): string | undefined =>
  (PART_OF_DAY.test(labelOf(place) ?? "") && words(place?.address)) || placeName(place);
