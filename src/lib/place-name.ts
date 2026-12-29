// What a project's place is called. The inquiry form stores what they typed as
// an address under one label for every place (INQUIRY_PLACE), so the label
// alone names nothing. No imports, so client components read it too.

// The label the inquiry form stores its place under.
export const INQUIRY_PLACE = "Venue / location";

export type Place = { label?: string; address?: string };

const words = (text: string | undefined) => text?.trim() || undefined;

const labelOf = (place: Place | undefined) => {
  const label = words(place?.label);
  return label?.toLowerCase() === INQUIRY_PLACE.toLowerCase() ? undefined : label;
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

// ── Street addresses ──

// A word of a street's name: never one that makes it a phrase ("10 minutes down
// the road", "2 hours in the drive").
const STREET_WORD =
  "(?!(?:the|a|an|of|to|from|down|on|at|in|and|or|for|by|with|per|more|am|pm|mins?|minutes?|hrs?|hours?|days?|weeks?|months?|years?|miles?|steps?|people|guests?|kids?|photos?|songs?)\\b)[\\p{L}\\d'\u2019.-]+";
const STREET_KIND = "(?:st|street|ave|avenue|rd|road|dr|ln|lane|blvd|boulevard|ct|pkwy|parkway|hwy|highway)";
// Everyday words too ("2 cousins held court"), so only under a capital.
const STREET_KIND_NAMED =
  "(?:Drive|Court|Place|Pl|Way|Terrace|Ter|Circle|Cir|Square|Sq|Trail|Trl|Loop|Row|Alley|Plaza|Pike)";
// An apartment, then what follows an address up to its zip code.
const REST =
  "\\b\\.?(?:,?\\s*(?:[Aa]pt|[Aa]partment|[Uu]nit|[Ss]uite|[Ss]te|#)\\.?\\s*[\\w-]+)?(?:,?\\s+[\\p{L} .'\u2019-]{2,30},?\\s+[A-Za-z]{2}\\.?\\s+\\d{5}(?:-\\d{4})?)?";
const NUMBER = "(?<![\\p{L}\\d])\\d{1,6}[A-Za-z]?\\s+";
const COMPASS = "(?:[NS][EW]?|[EW]|North(?:east|west)?|South(?:east|west)?|East|West)\\b\\.?";
// A street's name with no word for a street after it: never a month, a day, a
// meal, a season or a unit.
const STREET_NAME =
  "(?!(?:Jan|Feb|Mar|Apr|May|June?|July?|Aug|Sep|Oct|Nov|Dec|Mon|Tue|Wed|Thu|Fri|Sat|Sun|Spring|Summer|Fall|Winter|AM|PM|EST|EDT|ET|SKUs?|Guests?|People|Photos?|Noon|Midnight)[a-z]*\\b)[A-Z][\\p{L}'\u2019.-]{2,}(?:\\s+[A-Z][\\p{L}'\u2019.-]{2,})?";
const ADDRESSES: readonly RegExp[] = [
  new RegExp(`${NUMBER}(?:${STREET_WORD}\\s+){1,4}?${STREET_KIND}${REST}`, "giu"),
  new RegExp(`${NUMBER}(?:[A-Z][\\p{L}\\d'\u2019.-]*\\s+){1,4}?${STREET_KIND_NAMED}${REST}`, "gu"),
  // A house number and a street's name alone: "1200 N Veitch", "4412 Wisteria NW",
  // "at 4412 Wisteria", "1200 Veitch, Arlington".
  new RegExp(`${NUMBER}${COMPASS}\\s+${STREET_NAME}`, "gu"),
  new RegExp(`${NUMBER}${STREET_NAME}\\s+(?:N[EW]|S[EW])\\b`, "gu"),
  new RegExp(`(?<=\\b(?:at|to|near|on|from|by|[Aa]ddress|[Hh]ouse|[Hh]ome|[Pp]lace)(?:\\s+is)?[\\s:]+)\\d{3,6}[A-Za-z]?\\s+${STREET_NAME}`, "gu"),
  new RegExp(`${NUMBER.replace("{1,6}", "{2,6}")}${STREET_NAME}(?=,\\s+[A-Z][a-z]{2,})`, "gu"),
  /\bp\.?\s?o\.?\s?box\s+\d+/gi,
  /\b(?:apt|apartment|unit|suite|ste)\.?\s*#?\d+[a-z]?\b/gi,
  // A state and a zip code.
  /\b[A-Z]{2}\.?,?\s+\d{5}(?:-\d{4})?\b/g,
];

// The parts of a stored address that say where a door is: the whole of it when
// it has a number, its first line, and its number with the street's name alone
// ("12 Oak" of "12 Oak Lane"). "The Stone Barn, Leesburg" has none.
const doorsOf = (address: string): string[] => {
  const line = address.split(/[,\n]/)[0];
  const short = line.match(new RegExp(`(?<![\\p{L}\\d])\\d{1,6}[a-z]?\\s+(?:${COMPASS}\\s+)?(?!${COMPASS}\\s)[\\p{L}'\u2019-]{3,}`, "iu"))?.[0] ?? "";
  return [address, line, short].map((part) => part.trim()).filter((part) => /\d/.test(part) && part.length > 5);
};

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");

const replaceAddresses = (text: string, known: readonly string[], put: (address: string) => string): string => {
  const doors = [...new Set(known.flatMap(doorsOf))].sort((x, y) => y.length - x.length);
  const said = doors.reduce((all, door) => all.replace(new RegExp(escaped(door), "gi"), put), text);
  return ADDRESSES.reduce((all, address) => all.replace(address, put), said);
};

// The same text with every street address in it written "[address]": one that
// reads like an address, and any of the `known` ones.
export const withoutAddresses = (text: string, known: readonly string[] = []): string =>
  replaceAddresses(text, known, () => "[address]");

// The street addresses in a text, as they're written there.
export function streetAddresses(text: string, known: readonly string[] = []): string[] {
  const found: string[] = [];
  replaceAddresses(text, known, (address) => {
    found.push(address);
    return "[address]";
  });
  return found;
}

export const namesAddress = (text: string, known: readonly string[] = []): boolean =>
  streetAddresses(text, known).length > 0;

const STREETS = new RegExp(`\\b(?:${STREET_KIND}|${STREET_KIND_NAMED})\\b`, "i");

// A place's own name where its address must never stand in for it (a journal
// post): the label he gave it, when that names a place. None for the inquiry's
// label, a part of the day, "TBD" and the like, or a label that is an address or
// the start of one: it begins with a house number, or as the stored one does. A
// venue's name often starts its own address ("The Stone Barn, 9 Farm Ln"), so one
// is fine there with a comma after it, no number in it and no word for a street.
export const placeLabel = (place: Place | undefined): string | undefined => {
  const label = named(labelOf(place))?.replace(/\s+/g, " ");
  const address = (place?.address ?? "").trim().replace(/\s+/g, " ");
  if (!label || PART_OF_DAY.test(label) || namesAddress(label, [address])) return undefined;
  if (/^\d{1,6}[a-z]?\s+\p{L}/iu.test(label)) return undefined;
  if (!address.toLowerCase().startsWith(label.toLowerCase())) return label;
  return /^\s?,/.test(address.slice(label.length)) && !/\d/.test(label) && !STREETS.test(label) ? label : undefined;
};

// A project's place where it's named alone, in a line, a call guide, a contract
// or a prompt: its name, unless that only says which part of the day is there
// and the address says where.
export const placeShown = (place: Place | undefined): string | undefined =>
  (PART_OF_DAY.test(labelOf(place) ?? "") && words(place?.address)) || placeName(place);
