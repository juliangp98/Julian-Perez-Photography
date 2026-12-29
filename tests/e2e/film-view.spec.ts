import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test, expect } from "@playwright/test";
import {
  featuredFilm,
  fileProblem,
  filmDetails,
  filmEntry,
  filmLength,
  filmLine,
  filmPicture,
  filmSource,
  filmTitle,
  filmView,
  filmYear,
  linkProblem,
  pictureWarning,
  playsHere,
  shownFilms,
  smallerStill,
  youtubeProblem,
  type FilmDraft,
  type StudioFilm,
} from "../../src/lib/film-view";
import { showsWork } from "../../src/lib/services-data";
import type { VideoEntry, VideoSource } from "../../src/lib/types";

// What a film on the site is, read without Studio, which this suite's site
// doesn't have: where each entry plays, which films show and in what order,
// their pictures and words, what Studio says about an entry that can't play,
// and how one to four stand on a tablet, since the other suite's gallery always
// has three. The tiles and the viewer are drawn with films in them in
// public/films.spec.ts; wedding-films.spec.ts opens both pages with none.

const ID = "dQw4w9WgXcQ";
const FILE = "https://abc123.public.blob.vercel-storage.com/wedding-films/film.mp4";
const LINK = "https://films.example.com/a-day-in-june";
const PRIVATE_FILE = "https://abc123.private.blob.vercel-storage.com/portal/film.mp4";
const SITE_FILE = "https://example.com/files/8c2f7f0e-0000-4000-8000-000000000001/0123456789abcdef";

const youtube = (videoId = ID): VideoSource => ({ kind: "youtube", videoId });
const file = (url = FILE): VideoSource => ({ kind: "blob", url });
const link = (url = LINK): VideoSource => ({ kind: "link", url });

const film = (id: string, over: Partial<VideoEntry> = {}): VideoEntry => ({ id, title: id, source: youtube(), ...over });
const ids = (films: { id: string }[]) => films.map((f) => f.id);

// ── Where a film plays ──

test("a YouTube film plays from its id, however its address was pasted", () => {
  for (const value of [
    ID,
    ` ${ID} `,
    `https://www.youtube.com/watch?v=${ID}`,
    `https://www.youtube.com/watch?list=PL1&v=${ID}&t=10s`,
    `https://youtu.be/${ID}?si=share`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://www.youtube.com/embed/${ID}`,
    `https://www.youtube-nocookie.com/embed/${ID}?rel=0`,
    `https://www.youtube.com/live/${ID}?si=share`,
  ]) {
    expect(filmView({ source: youtube(value) }), value).toEqual({ kind: "youtube", videoId: ID });
    expect(youtubeProblem({ sourceKind: "youtube", youtubeId: value }), value).toBeUndefined();
  }
});

test("a YouTube value with no id in it isn't shown, and Studio says to paste the video's own address", () => {
  for (const value of ["https://www.youtube.com/@example", "https://www.youtube.com/playlist?list=PL123", "our film"]) {
    expect(filmView({ source: youtube(value) }), value).toBeNull();
    expect(shownFilms([film("a", { source: youtube(value) })]), value).toEqual([]);
    expect(youtubeProblem({ sourceKind: "youtube", youtubeId: value }), value).toBe(
      "There's no video in that address. Paste the address of the video itself.",
    );
  }
});

test("a video file and a link play from their address, and nobody is told when one doesn't open", () => {
  expect(filmView({ source: file() })).toEqual({ kind: "blob", url: FILE });
  expect(filmView({ source: file("https://example.com/gone.mp4") })).toEqual({ kind: "blob", url: "https://example.com/gone.mp4" });
  expect(filmView({ source: link(` ${LINK} `) })).toEqual({ kind: "link", url: LINK });
  // A page that isn't a film opens as it is.
  expect(filmView({ source: link("https://example.com/") })).toEqual({ kind: "link", url: "https://example.com/" });
  for (const draft of [{ sourceKind: "blob", blobUrl: "https://example.com/gone.mp4" }, { sourceKind: "link", linkUrl: "https://example.com/" }]) {
    expect(fileProblem(draft)).toBeUndefined();
    expect(linkProblem(draft)).toBeUndefined();
  }
});

test("a link that isn't https, or is a private file, isn't shown, and Studio says why", () => {
  const notHttps = "Start the link with https://.";
  const privateFile = "That's a private file, so visitors couldn't open it. Use a link to watch the film.";
  for (const [url, said] of [
    ["http://films.example.com/a-day-in-june", notHttps],
    ["javascript:alert(1)", notHttps],
    ["films.example.com/a-day-in-june", notHttps],
    [PRIVATE_FILE, privateFile],
    [`${PRIVATE_FILE}?download=1`, privateFile],
    [`${PRIVATE_FILE}#t=10`, privateFile],
    [SITE_FILE, privateFile],
    // Nothing after the https:// that could be an address.
    ["https://", "Add the link to the film."],
  ]) {
    expect(filmView({ source: link(url) }), url).toBeNull();
    expect(linkProblem({ sourceKind: "link", linkUrl: url }), url).toBe(said);
  }
});

test("an entry with no source chosen plays from the field that's filled: YouTube, then the file, then the link", () => {
  const all = { youtubeId: ID, blobUrl: FILE, linkUrl: LINK };
  expect(filmSource(all)).toEqual(youtube());
  expect(filmSource({ ...all, sourceKind: null, youtubeId: null })).toEqual(file());
  expect(filmSource({ sourceKind: "", youtubeId: " ", blobUrl: "", linkUrl: LINK })).toEqual(link());
  expect(filmSource({})).toBeNull();
  expect(filmSource({ sourceKind: null, youtubeId: null, blobUrl: null, linkUrl: null })).toBeNull();
});

test("a source chosen plays from its own field, whatever an old field still holds, and shows nothing with it empty", () => {
  const all = { youtubeId: ID, blobUrl: FILE, linkUrl: LINK };
  expect(filmSource({ ...all, sourceKind: "youtube" })).toEqual(youtube());
  expect(filmSource({ ...all, sourceKind: "blob" })).toEqual(file());
  expect(filmSource({ ...all, sourceKind: "link" })).toEqual(link());

  const empty: [FilmDraft, (film: FilmDraft) => string | undefined, string][] = [
    [{ ...all, sourceKind: "youtube", youtubeId: null }, youtubeProblem, "Add the film's YouTube address."],
    [{ ...all, sourceKind: "blob", blobUrl: undefined }, fileProblem, "Add the video file's address."],
    [{ ...all, sourceKind: "link", linkUrl: "  " }, linkProblem, "Add the link to the film."],
  ];
  for (const [draft, check, said] of empty) {
    expect(filmSource(draft), said).toBeNull();
    expect(check(draft)).toBe(said);
  }
});

test("Studio's checks speak only for the source chosen, so an old value in a hidden field never stops a publish", () => {
  const old: FilmDraft = { youtubeId: "not a video", blobUrl: "", linkUrl: "javascript:alert(1)", thumbnail: "/a.jpg" };
  expect([youtubeProblem, fileProblem, linkProblem, pictureWarning].map((check) => check({ ...old, sourceKind: "youtube" }))).toEqual([
    "There's no video in that address. Paste the address of the video itself.",
    undefined,
    undefined,
    undefined,
  ]);
  expect([youtubeProblem, fileProblem, linkProblem].map((check) => check({ ...old, sourceKind: "blob" }))).toEqual([
    undefined,
    "Add the video file's address.",
    undefined,
  ]);
  expect([youtubeProblem, fileProblem, linkProblem].map((check) => check({ ...old, sourceKind: "link" }))).toEqual([
    undefined,
    undefined,
    "Start the link with https://.",
  ]);
  // An address typed without its start, as a file's too.
  expect(fileProblem({ sourceKind: "blob", blobUrl: "files.example.com/film.mp4" })).toBe("Start the link with https://.");
  expect(fileProblem({ sourceKind: "link", blobUrl: "files.example.com/film.mp4" })).toBeUndefined();
  // None chosen, and no entry at all: Source Kind's own check speaks.
  for (const draft of [old, undefined]) {
    expect([youtubeProblem, fileProblem, linkProblem, pictureWarning].map((check) => check(draft))).toEqual(Array(4).fill(undefined));
  }
});

// ── Pictures ──

test("a poster comes before the thumbnail path, which comes before YouTube's own picture", () => {
  const poster = { src: "https://cdn.sanity.io/images/p/d/still.jpg", blurDataURL: "data:image/jpeg;base64,abc" };
  const studio: StudioFilm = { id: "a", title: "A Day in June", sourceKind: "youtube", youtubeId: ID, thumbnail: "/a.jpg" };
  const picture = (entry: VideoEntry) => filmPicture(shownFilms([entry])[0]);

  const withPoster = filmEntry(studio, poster);
  expect(withPoster).toEqual({
    id: "a",
    title: "A Day in June",
    source: youtube(),
    thumbnail: poster.src,
    thumbnailBlurDataURL: poster.blurDataURL,
  });
  expect(picture(withPoster)).toBe(poster.src);
  expect(filmEntry(studio, { ...poster, blurDataURL: "" }).thumbnailBlurDataURL).toBeUndefined();

  expect(picture(filmEntry(studio, null))).toBe("/a.jpg");
  const youtubes = `https://i.ytimg.com/vi/${ID}/maxresdefault.jpg`;
  expect(picture(filmEntry({ ...studio, thumbnail: undefined }, null))).toBe(youtubes);
  expect(picture(film("b", { source: youtube(`https://youtu.be/${ID}`) }))).toBe(youtubes);
  // With YouTube's large one missing, the smaller, and only where it's YouTube's.
  const smaller = (entry: VideoEntry) => smallerStill(shownFilms([entry])[0]);
  expect(smaller(filmEntry({ ...studio, thumbnail: undefined }, null))).toBe(`https://i.ytimg.com/vi/${ID}/hqdefault.jpg`);
  expect([withPoster, filmEntry(studio, null), film("c", { source: file() })].map(smaller)).toEqual([undefined, undefined, undefined]);
  // A video file and a link have none of their own.
  expect(picture(film("c", { source: file() }))).toBeNull();
  expect(picture(film("d", { source: link() }))).toBeNull();
  expect(picture(filmEntry({ id: "e", title: "e", sourceKind: "link", linkUrl: LINK }, poster))).toBe(poster.src);
});

test("Studio warns about a video file or a link with no poster and no thumbnail", () => {
  const said = 'This film has no picture, so its tile will say "Thumbnail unavailable". Add a poster.';
  for (const sourceKind of ["blob", "link"]) {
    expect(pictureWarning({ sourceKind }), sourceKind).toBe(said);
    // A poster whose picture was taken out again is no picture.
    expect(pictureWarning({ sourceKind, poster: {}, thumbnail: "" }), sourceKind).toBe(said);
    expect(pictureWarning({ sourceKind, poster: { asset: { _ref: "image-a" } } }), sourceKind).toBeUndefined();
    expect(pictureWarning({ sourceKind, thumbnail: "/a.jpg" }), sourceKind).toBeUndefined();
  }
  expect(pictureWarning({ sourceKind: "youtube" })).toBeUndefined();
});

// ── Which films show ──

test("films show featured first, then by order number, then newest, without the hidden ones or any that can't play", () => {
  const films = [
    film("old", { date: "2024-05-01" }),
    film("undated"),
    film("new", { date: "2026-05-01", order: null as never }),
    film("second", { order: 2, date: "2026-12-01" }),
    film("first", { order: 1 }),
    film("lead", { featured: true, date: "2023-01-01" }),
    film("hidden", { featured: true, order: 0, hidden: true }),
    film("no source", { featured: true, order: 0, source: null }),
    film("no video", { order: 0, source: youtube("our film") }),
  ];
  expect(ids(shownFilms(films))).toEqual(["lead", "first", "second", "new", "old", "undated"]);
  // The entries themselves are left as they were.
  expect(films[0].id).toBe("old");
  expect(shownFilms(undefined)).toEqual([]);
  expect(shownFilms(null)).toEqual([]);
  expect(shownFilms([film("no source", { source: null })])).toEqual([]);
});

test("the service page leads with the first featured film that can play: the lowest order number, then the latest date", () => {
  const broken = film("broken", { featured: true, order: 0, source: youtube("") });
  const later = film("later", { featured: true, date: "2026-06-01" });
  const earlier = film("earlier", { featured: true, date: "2025-06-01" });
  expect(featuredFilm([broken, earlier, later])?.id).toBe("later");
  expect(featuredFilm([broken, { ...earlier, order: 1 }, later])?.id).toBe("earlier");
  expect(featuredFilm([broken, film("plain")])).toBeUndefined();
  expect(featuredFilm(undefined)).toBeUndefined();
});

test("a films page counts as showing work only with a film that shows on it", () => {
  const page = (videos?: VideoEntry[], hidden = false) => showsWork({ images: [], videos, hidden });
  expect(page([film("a")])).toBe(true);
  expect(page([film("a", { source: link() })])).toBe(true);
  expect(page([film("a")], true)).toBe(false);
  expect(page([film("a", { hidden: true })])).toBe(false);
  expect(page([film("a", { source: null })])).toBe(false);
  expect(page([])).toBe(false);
  expect(page()).toBe(false);
});

test("a film's year is the one its date is written with, January 1 included", () => {
  expect(filmYear("2026-01-01")).toBe("2026");
  expect(filmYear("2025-12-31")).toBe("2025");
  for (const none of [undefined, null, ""]) expect(filmYear(none)).toBeUndefined();
});

// ── Words ──

// The table is typed with plain spaces. The one before a dot doesn't break.
const tied = (text: string) => text.replaceAll(" · ", "\u00a0· ");

test("a film's title is what comes before the bar, and the line under it says whose it is, where and when", () => {
  const rows: [entry: Partial<VideoEntry>, title: string, line: string][] = [
    [{ title: "A Day in June | Robin & Sage", venue: "Fernhill Barn", date: "2025-06-14" }, "A Day in June", "Robin & Sage · Fernhill Barn · 2025"],
    [{ title: "Quinn & Avery", venue: "The Old Mill", date: "2025-04-05" }, "Quinn & Avery", "The Old Mill · 2025"],
    [{ title: "A | B | C" }, "A", "B · C"],
    // Nothing on one side of the bar, and no empty line for it.
    [{ title: "| Robin & Sage" }, "Robin & Sage", ""],
    [{ title: "Robin & Sage |" }, "Robin & Sage", ""],
    [{ title: "Robin & Sage|", venue: " " }, "Robin & Sage", ""],
    // Only bars: the text as it was typed.
    [{ title: " | " }, " | ", ""],
    // The year is said once, wherever it's said.
    [{ title: "Summer 2025 | Robin & Sage", date: "2025-06-14" }, "Summer 2025", "Robin & Sage"],
    [{ title: "Robin & Sage | June 2025", date: "2025-06-14" }, "Robin & Sage", "June 2025"],
    [{ title: "Robin & Sage", venue: "Barn Fair 2025", date: "2025-06-14" }, "Robin & Sage", "Barn Fair 2025"],
    // A longer number that has it inside isn't the year.
    [{ title: "Robin & Sage", venue: "12025 Mill Road", date: "2025-06-14" }, "Robin & Sage", "12025 Mill Road · 2025"],
    [{ title: "Robin & Sage", date: "2024-10-19" }, "Robin & Sage", "2024"],
    [{ title: "Robin & Sage", venue: "The Old Mill" }, "Robin & Sage", "The Old Mill"],
    [{ title: "Robin & Sage" }, "Robin & Sage", ""],
  ];
  for (const [entry, title, line] of rows) {
    const one = film("a", entry);
    expect(filmTitle(one.title).title, one.title).toBe(title);
    expect(filmLine(one), one.title).toBe(tied(line));
  }
});

test("a film's length is its minutes and seconds, past an hour too", () => {
  const lengths = { 0: "0:00", 5: "0:05", 283: "4:43", 4330: "72:10" };
  for (const [seconds, words] of Object.entries(lengths)) expect(filmLength(Number(seconds))).toBe(words);
  expect(filmLength(59.9)).toBe("0:59");
});

test("the line under an open film ends with its length, and is only what there is to say", () => {
  const rows: [entry: Partial<VideoEntry>, line: string][] = [
    [{ title: "A Day in June | Robin & Sage", venue: "Fernhill Barn", date: "2025-06-14", durationSeconds: 372 }, "Robin & Sage · Fernhill Barn · 2025 · 6:12"],
    [{ title: "Robin & Sage", date: "2024-10-19" }, "2024"],
    [{ title: "Robin & Sage", durationSeconds: 255 }, "4:15"],
    [{ title: "Robin & Sage" }, ""],
  ];
  for (const [entry, line] of rows) expect(filmDetails(film("a", entry)), line).toBe(tied(line));
});

test("a film plays in the page unless it's a link", () => {
  const films = shownFilms([film("one", { order: 1 }), film("file", { order: 2, source: file() }), film("link", { order: 3, source: link() })]);
  expect(films.map(playsHere)).toEqual([true, true, false]);
});

test("the smaller still is drawn past its black bands in development as on the live site", async () => {
  const drawn = await Promise.all(
    (["development", "production"] as const).map(async (NODE_ENV) => {
      const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", "tests/e2e/support/render-second-still.tsx"], {
        timeout: 30_000,
        env: { ...process.env, NODE_ENV },
      });
      return stdout;
    }),
  );
  for (const html of drawn) {
    expect(html).toContain("hqdefault");
    expect(html).toContain('class="object-cover h-[136%]! top-[-18%]! bottom-auto!"');
    expect(html).toContain("object-position:50% 20%");
  }
});

test("on a tablet a featured film has a row to itself, and so has the last when no other is left to share one", async () => {
  const lead = film("lead", { featured: true });
  const galleries: Record<string, VideoEntry[]> = {
    one: [film("a")],
    "a featured one alone": [lead],
    two: [film("a"), film("b")],
    "a featured one and another": [film("a"), lead],
    "a featured one and two more": [film("a"), lead, film("b")],
    three: [film("a"), film("b"), film("c")],
    "a featured one and three more": [lead, film("a"), film("b"), film("c")],
    four: [film("a"), film("b"), film("c"), film("d")],
  };
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "tests/e2e/support/render-films.tsx", JSON.stringify(Object.values(galleries))],
    { timeout: 30_000, env: { ...process.env, NODE_ENV: "production" } },
  );
  const drawn = (JSON.parse(stdout) as string[]).map((html) =>
    [...html.matchAll(/<button\b[\s\S]*?<\/button>/g)].map(([tile]) => {
      const row = /^<button[^>]*\bmd:col-span-2\b/.test(tile);
      // Its picture is asked for at the width it has there.
      expect(/\bsizes="[^"]*\(min-width: 768px\) 50vw/.test(tile), tile).toBe(!row);
      return row ? "row" : "half";
    }),
  );
  expect(Object.fromEntries(Object.keys(galleries).map((name, i) => [name, drawn[i]]))).toEqual({
    one: ["row"],
    "a featured one alone": ["row"],
    two: ["half", "half"],
    "a featured one and another": ["row", "row"],
    "a featured one and two more": ["row", "half", "half"],
    three: ["half", "half", "row"],
    "a featured one and three more": ["row", "half", "half", "row"],
    four: ["half", "half", "half", "half"],
  });
});
