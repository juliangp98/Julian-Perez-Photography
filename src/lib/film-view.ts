// What a film on the site is, and which films show: where one plays (YouTube,
// a video file, or a link that opens in a new tab), its picture and its words,
// the order films show in, and what Studio says about an entry that can't play.
// The tiles, the viewer, the service page, showsWork (services-data.ts) and the
// Studio's checks all read it here. Pure, and it imports by relative path only,
// since the Studio loads it too.

import type { SiteImage, VideoEntry, VideoSource } from "./types";
import { isStoredFileLink } from "./uploads";

// The plain fields an entry holds in Studio for where its film plays: the
// source chosen, and one address for each. An address left in the field of a
// source that isn't chosen counts for nothing.
export type FilmFields = {
  sourceKind?: string | null;
  youtubeId?: string | null;
  blobUrl?: string | null;
  linkUrl?: string | null;
};

// An entry as Studio stores it, but for its poster.
export type StudioFilm = Omit<VideoEntry, "source"> & FilmFields;

// A film that shows. Its source is one that can play, with a YouTube address
// cut down to its id.
export type ShownFilm = VideoEntry & { source: VideoSource };

// ── Where it plays ──

// The id in a YouTube value: a bare one (11 characters), or a watch, share,
// embed, Shorts or live address, as pasted from the address bar. Null when it
// has none.
export function youtubeId(value: string | null | undefined): string | null {
  const text = value?.trim() ?? "";
  if (/^[A-Za-z0-9_-]{11}$/.test(text)) return text;
  const found =
    text.match(/youtu\.be\/([A-Za-z0-9_-]{11})/) ??
    text.match(/[?&]v=([A-Za-z0-9_-]{11})/) ??
    text.match(/youtube(?:-nocookie)?\.com\/(?:embed|shorts|live|v)\/([A-Za-z0-9_-]{11})/);
  return found?.[1] ?? null;
}

// An entry's source from its plain fields: the one chosen, or with none chosen
// (an old entry) the first that's filled. Null when its field is empty.
export function filmSource(fields: FilmFields): VideoSource | null {
  const videoId = fields.youtubeId?.trim();
  const file = fields.blobUrl?.trim();
  const link = fields.linkUrl?.trim();
  const filled: VideoSource[] = [];
  if (videoId) filled.push({ kind: "youtube", videoId });
  if (file) filled.push({ kind: "blob", url: file });
  if (link) filled.push({ kind: "link", url: link });
  return (fields.sourceKind ? filled.find((s) => s.kind === fields.sourceKind) : filled[0]) ?? null;
}

// Where a film plays, or null when it can't: no source, a YouTube value with
// no id in it, or a link that isn't one a visitor can open. Whether the video
// itself is there can't be told from here.
export function filmView(film: Partial<Pick<VideoEntry, "source">>): VideoSource | null {
  const { source } = film;
  if (!source) return null;
  if (source.kind === "youtube") {
    const videoId = youtubeId(source.videoId);
    return videoId ? { kind: "youtube", videoId } : null;
  }
  const url = source.url?.trim();
  if (!url || (source.kind === "link" && linkRefusal(url))) return null;
  return { kind: source.kind, url };
}

// ── Which films show ──

// Featured first, then the order number (lower first, and before a film with
// none), then the newest date.
function inOrder(a: VideoEntry, b: VideoEntry): number {
  if (!!a.featured !== !!b.featured) return a.featured ? -1 : 1;
  if (a.order != null && b.order != null) return a.order - b.order;
  if (a.order != null) return -1;
  if (b.order != null) return 1;
  if (a.date && b.date) return b.date.localeCompare(a.date);
  if (a.date) return -1;
  if (b.date) return 1;
  return 0;
}

// The films a page shows, in order: none that is hidden, and none that can't
// play, so one bad entry never breaks the page or leads it.
export function shownFilms(videos: readonly VideoEntry[] | null | undefined): ShownFilm[] {
  return (videos ?? [])
    .flatMap((film) => {
      const source = film.hidden ? null : filmView(film);
      return source ? [{ ...film, source }] : [];
    })
    .sort(inOrder);
}

// The film that leads its service's page: the first featured one that shows.
export function featuredFilm(videos: readonly VideoEntry[] | null | undefined): ShownFilm | undefined {
  return shownFilms(videos).find((film) => film.featured);
}

// ── What its tile and the viewer read ──

// Whether it plays in the page. A link opens its own page in a new tab.
export const playsHere = ({ source }: ShownFilm): boolean => source.kind !== "link";

// An entry as the site reads it. A poster uploaded in Studio takes the place
// of the /public thumbnail path, and brings its blur.
export function filmEntry(film: StudioFilm, poster: Pick<SiteImage, "src" | "blurDataURL"> | null): VideoEntry {
  const { sourceKind, youtubeId: videoId, blobUrl, linkUrl, ...entry } = film;
  return {
    ...entry,
    source: filmSource({ sourceKind, youtubeId: videoId, blobUrl, linkUrl }),
    ...(poster && { thumbnail: poster.src, thumbnailBlurDataURL: poster.blurDataURL || undefined }),
  };
}

const youtubeStill = (videoId: string, name: "maxresdefault" | "hqdefault") => `https://i.ytimg.com/vi/${videoId}/${name}.jpg`;

// A film's picture: its poster or thumbnail path, else YouTube's own large
// still. Null when it has none.
export function filmPicture({ thumbnail, source }: ShownFilm): string | null {
  if (thumbnail) return thumbnail;
  return source.kind === "youtube" ? youtubeStill(source.videoId, "maxresdefault") : null;
}

// The still to show when the large one can't be had. YouTube makes no large one
// for some films, which shows only on asking, and makes this one for them all:
// smaller, with a black band over the picture and under it. Undefined for a
// film whose picture isn't YouTube's.
export function smallerStill({ thumbnail, source }: ShownFilm): string | undefined {
  return !thumbnail && source.kind === "youtube" ? youtubeStill(source.videoId, "hqdefault") : undefined;
}

// The year in a film's date ("YYYY-MM-DD"), read as written: a Date would read
// it as UTC, and January 1 as the year before.
export function filmYear(date: string | null | undefined): string | undefined {
  return date?.match(/^\d{4}/)?.[0];
}

// Between two things on one line. The space before the dot doesn't break, so no
// line starts with one.
const DOT = "\u00a0· ";

// A film's title and whose film it is. Studio asks for both in one field with a
// | between them; without one the whole of it is the title.
export function filmTitle(typed: string): { title: string; names?: string } {
  const [title, ...names] = typed.split("|").map((part) => part.trim()).filter(Boolean);
  if (!title) return { title: typed };
  return names.length ? { title, names: names.join(DOT) } : { title };
}

// The line under a film's title: whose it is, where, and the year unless
// something shown already says it. Empty when there's nothing to say.
export function filmLine({ title, venue, date }: Pick<VideoEntry, "title" | "venue" | "date">): string {
  const place = venue?.trim();
  const year = filmYear(date);
  const said = year && new RegExp(`\\b${year}\\b`).test(`${title} ${place ?? ""}`);
  return [filmTitle(title).names, place, said ? undefined : year].filter(Boolean).join(DOT);
}

// A film's length: "4:43", and "72:10" past an hour.
export function filmLength(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

// The line under an open film: its tile's, and its length, which stands on the
// picture there.
export function filmDetails(film: Pick<VideoEntry, "title" | "venue" | "date" | "durationSeconds">): string {
  const length = film.durationSeconds != null && filmLength(film.durationSeconds);
  return [filmLine(film), length].filter(Boolean).join(DOT);
}

// ── What Studio says ──

export const FILM_PROBLEMS = {
  youtubeEmpty: "Add the film's YouTube address.",
  youtubeNoVideo: "There's no video in that address. Paste the address of the video itself.",
  fileEmpty: "Add the video file's address.",
  linkEmpty: "Add the link to the film.",
  linkNotHttps: "Start the link with https://.",
  linkPrivate: "That's a private file, so visitors couldn't open it. Use a link to watch the film.",
  noPicture: 'This film has no picture, so its tile will say "Thumbnail unavailable". Add a poster.',
} as const;

// Why a link can't be a film's, or undefined when it can. Any other web
// address is taken, since the site can't open the page as a visitor would.
function linkRefusal(url: string): string | undefined {
  if (!/^https:\/\//i.test(url)) return FILM_PROBLEMS.linkNotHttps;
  try {
    new URL(url);
  } catch {
    return FILM_PROBLEMS.linkEmpty;
  }
  return isStoredFileLink(url) ? FILM_PROBLEMS.linkPrivate : undefined;
}

// An entry as Studio's checks read it, part filled in.
export type FilmDraft = FilmFields & { poster?: { asset?: unknown } | null; thumbnail?: string | null };

// Each check speaks only when its own source is the one chosen. Studio runs
// the checks of fields it isn't showing too, so without that an old value in
// one would stop a publish with nothing on screen to fix.
export function youtubeProblem(film: FilmDraft | undefined): string | undefined {
  if (film?.sourceKind !== "youtube") return undefined;
  if (!film.youtubeId?.trim()) return FILM_PROBLEMS.youtubeEmpty;
  return youtubeId(film.youtubeId) ? undefined : FILM_PROBLEMS.youtubeNoVideo;
}

export function fileProblem(film: FilmDraft | undefined): string | undefined {
  if (film?.sourceKind !== "blob") return undefined;
  const url = film.blobUrl?.trim();
  if (!url) return FILM_PROBLEMS.fileEmpty;
  return /^https:\/\//i.test(url) ? undefined : FILM_PROBLEMS.linkNotHttps;
}

export function linkProblem(film: FilmDraft | undefined): string | undefined {
  if (film?.sourceKind !== "link") return undefined;
  const url = film.linkUrl?.trim();
  return url ? linkRefusal(url) : FILM_PROBLEMS.linkEmpty;
}

// A video file or a link has no picture of its own, as YouTube does.
export function pictureWarning(film: FilmDraft | undefined): string | undefined {
  if (film?.sourceKind !== "blob" && film?.sourceKind !== "link") return undefined;
  return film.poster?.asset || film.thumbnail ? undefined : FILM_PROBLEMS.noPicture;
}
