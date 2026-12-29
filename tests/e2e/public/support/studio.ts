// What Studio holds for the public pages: the code's own content, as the seed
// script uploads it, with what only Studio can give laid over it (photos,
// films, journal posts), and a few things changed from the code's (EDITED), so
// a page that shows the code's in their place is seen to. The whole content is
// there because any list Studio holds takes the place of the code's. The people
// and places added here are made up, and no picture exists at its address:
// test.ts answers for them all.

import { createHash } from "node:crypto";
import { renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { studioDocuments, type StudioDoc } from "../../../../scripts/studio-documents";
import { siteSettingsFallback } from "../../../../src/lib/site-settings-data";

type Fields = Record<string, unknown>;

// The blur Studio keeps of a photo: here two tan pixels over two darker ones.
const LQIP =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAE0lEQVR42mO4eXozEDHsWNYFRAA/MQh/Xe1JrQAAAABJRU5ErkJggg==";

const WIDE = { width: 1600, height: 1067 };
const TALL = { width: 1067, height: 1600 };

// A photo as a document holds it.
export type Photo = { asset: { _ref: string }; alt?: string; hotspot?: { x: number; y: number } };

// Its file's name, which is in every address made from it, the site's own
// picture route's included.
export const fileOf = (photo: Photo) => photo.asset._ref.replace(/^image-|-jpg$/g, "");

// Studio gives every object in a list a key.
const keyed = (list: Fields[]) => list.map((item, i) => ({ _key: `item-${i}`, ...item }));

// Films as a gallery holds them.
const films = (list: Fields[]) => list.map((film, i) => ({ _key: `video-${i}`, _type: "videoEntry", ...film }));

const paragraph = (text: string, style = "normal"): Fields => ({
  _type: "block",
  style,
  markDefs: [],
  children: [{ _type: "span", _key: "text", text, marks: [] }],
});

const { calls, social } = siteSettingsFallback;
const { instagram, facebook } = social;

const toPet: Fields = {
  _key: "guide-0",
  _type: "guide",
  question: "Bringing the dog?",
  line: "Pets have sessions of their own.",
  service: { _type: "reference", _ref: "service-pet", _weak: true },
};

// What's been changed in Studio since the seed: a service and a gallery hidden
// that the code shows, a service and an umbrella renamed, two umbrellas in the
// other order, another booking line and a YouTube link taken out. One service
// still has its older note in place of the questions over its packages, and two
// have a question that leads to the hidden one, one of them with no common
// questions and the other with no add-ons. No page's own words link there.
export const EDITED: Record<string, Fields> = {
  "service-pet": { hidden: true },
  "portfolio-cultural-milestones": { hidden: true },
  "service-graduation": { title: "Caps & Gowns" },
  "service-engagements-couples": {
    guides: undefined,
    comboNote: "Booking a wedding? Some [wedding packages](/services/weddings) include an engagement session.",
  },
  "service-portraiture": { guides: [toPet], comboNote: "Old words about portraits.", faqs: undefined },
  "service-real-estate": {
    addOns: undefined,
    guides: [toPet, { _key: "guide-1", _type: "guide", question: "Selling at dusk?", line: "One package has both.", package: "listing + twilight" }],
  },
  "umbrella-brand-events": { title: "Business & Shows" },
  "umbrella-portraits-pro": { order: 1 },
  "umbrella-family-life": { order: 2 },
  siteSettings: {
    bookingStatus: "Booking well ahead",
    social: { instagram, facebook },
    calls: { ...calls, planningCall: { ...calls.planningCall, url: "https://book.squareup.com/appointments/made-up/planning" } },
  },
};

export function publicStudio(): StudioDoc[] {
  const files: StudioDoc[] = [];

  // A photo as a document holds it, and its file as a document of its own. The
  // site reads the file's id and size out of its name.
  const photo = (name: string, { width, height } = WIDE, fields: Fields = {}): Fields => {
    const id = `${createHash("sha1").update(name).digest("hex")}-${width}x${height}`;
    const _id = `image-${id}-jpg`;
    files.push({
      _id,
      _type: "sanity.imageAsset",
      url: `https://cdn.sanity.io/images/e2eproject/made-up/${id}.jpg`,
      metadata: { lqip: LQIP, dimensions: { _type: "sanity.imageDimensions", width, height, aspectRatio: width / height } },
    });
    return { _type: "image", asset: { _type: "reference", _ref: _id }, ...fields };
  };

  // A long gallery's photos, every third one tall.
  const stage = Array.from({ length: 39 }, (_, i) =>
    photo(`stage ${i + 1}`, i % 3 === 1 ? TALL : WIDE, { alt: `A band on stage, song ${i + 1}` }),
  );

  const added: Record<string, Fields> = {
    siteSettings: {
      heroImage: photo("home", WIDE, {
        alt: "Two people walking through tall grass at sunset",
        // Near the top, where the menu would cover it.
        hotspot: { _type: "sanity.imageHotspot", x: 0.6, y: 0.12, width: 0.3, height: 0.2 },
      }),
    },
    aboutPage: {
      headshotImage: photo("headshot", TALL, { alt: "A photographer holding a camera" }),
    },
    "service-weddings": {
      heroPhoto: photo("wedding service", WIDE, { alt: "A couple under a tree, seen from far off" }),
    },
    "portfolio-weddings": {
      gallery: keyed([
        photo("vows", WIDE, { alt: "A couple saying their vows on a lawn" }),
        photo("first dance", TALL, { alt: "A first dance under string lights" }),
        // Cropped, with the focus circle on what the crop keeps.
        photo("table", WIDE, {
          alt: "A long table set for dinner",
          crop: { _type: "sanity.imageCrop", top: 0.1, bottom: 0.1, left: 0.2, right: 0 },
          hotspot: { _type: "sanity.imageHotspot", x: 0.7, y: 0.5, width: 0.2, height: 0.2 },
        }),
        // Nobody has described this one yet.
        photo("rings"),
      ]),
      cover: photo("weddings cover", WIDE, { alt: "A couple laughing in the rain" }),
    },
    // No cover picked, so its first photo is the cover.
    "portfolio-portraiture": {
      gallery: keyed([
        photo("window light", TALL, { alt: "A woman beside a tall window" }),
        photo("stairs", WIDE, { alt: "A man sitting on stone stairs" }),
      ]),
    },
    // Every photo was taken out of it.
    "portfolio-maternity": { gallery: [] },
    // Three photos with its cover, and an emptied list of films.
    "portfolio-family-portraits": {
      gallery: keyed([
        photo("porch", WIDE, { alt: "A family on their front steps" }),
        photo("leaves", TALL, { alt: "Two kids throwing leaves" }),
      ]),
      cover: photo("family portraits cover", WIDE, { alt: "A family walking down a gravel road" }),
      videos: [],
    },
    // A cover and nothing else.
    "portfolio-family-celebrations": {
      cover: photo("candles", WIDE, { alt: "A birthday cake with its candles lit" }),
    },
    // Forty photos, the first of them put in again at the end, and a film. Its
    // cover is the second one, cropped another way.
    "portfolio-concerts-performances": {
      gallery: keyed([...stage, stage[0]]),
      cover: { ...stage[1], crop: { _type: "sanity.imageCrop", top: 0.1, bottom: 0.3, left: 0, right: 0 } },
      videos: films([
        {
          id: "one-night-in-november",
          title: "One Night in November",
          date: "2025-11-08",
          venue: "The Lantern Room",
          sourceKind: "youtube",
          youtubeId: "madeUpFilm3",
          durationSeconds: 184,
        },
      ]),
    },
    "portfolio-wedding-films": {
      videos: films([
        {
          id: "robin-and-sage",
          title: "A Day in June | Robin & Sage",
          date: "2025-06-14",
          venue: "Fernhill Barn",
          description: "An outdoor ceremony and a long dinner.",
          sourceKind: "youtube",
          youtubeId: "madeUpFilm1",
          durationSeconds: 372,
          featured: true,
        },
        {
          id: "quinn-and-avery",
          title: "Quinn & Avery",
          date: "2025-04-05",
          venue: "The Old Mill",
          sourceKind: "blob",
          // The site's own rules let a film file play from a Blob store alone.
          blobUrl: "https://abc123.public.blob.vercel-storage.com/wedding-films/quinn-and-avery.mp4",
          poster: photo("quinn and avery"),
          durationSeconds: 255,
        },
        {
          id: "jules-and-remy",
          title: "Jules & Remy",
          date: "2024-10-19",
          sourceKind: "link",
          linkUrl: "https://films.example.com/jules-and-remy",
          poster: photo("jules and remy"),
        },
        {
          id: "hidden-film",
          title: "A Hidden Film",
          date: "2025-09-06",
          sourceKind: "youtube",
          youtubeId: "madeUpFilm2",
          hidden: true,
        },
      ]),
    },
  };

  const post = (slug: string, title: string, publishedAt: string, fields: Fields): StudioDoc => ({
    _id: `post-${slug}`,
    _type: "journalPost",
    title,
    slug: { _type: "slug", current: slug },
    publishedAt,
    ...fields,
  });
  const posts = [
    post("a-barn-in-june", "A Barn in June", "2026-06-20T14:00:00.000Z", {
      excerpt: "A ceremony outside, dinner at one long table, and the light that held until nine.",
      coverImage: photo("barn", WIDE, { alt: "A barn with its doors open at dusk" }),
      featured: true,
      tags: ["weddings", "summer"],
      body: keyed([
        paragraph("Robin and Sage planned the whole day around the light, so we did too."),
        paragraph("The hour before dinner", "h2"),
        photo("field", WIDE, { alt: "Two people crossing a field at golden hour", caption: "Ten minutes before the light went" }),
        {
          _type: "block",
          style: "normal",
          markDefs: [{ _key: "weddings", _type: "link", href: "/services/weddings" }],
          children: [
            { _type: "span", _key: "before", text: "There's more about full days on the ", marks: [] },
            { _type: "span", _key: "link", text: "weddings page", marks: ["weddings"] },
            { _type: "span", _key: "after", text: ".", marks: [] },
          ],
        },
        paragraph("We kept walking until the field ran out.", "blockquote"),
      ]),
    }),
    post("what-to-bring", "What to Bring to a Portrait Session", "2026-04-11T14:00:00.000Z", {
      excerpt: "Two outfits, comfortable shoes, and one thing that's yours.",
      coverImage: photo("what to bring", TALL, { alt: "A coat over the back of a chair" }),
      featured: false,
      tags: ["portraits"],
      body: keyed([paragraph("Start with the outfit you'd wear if nobody were taking pictures.")]),
    }),
    post("first-snow", "First Snow", "2026-01-17T15:00:00.000Z", {
      excerpt: "An hour outside before the roads closed.",
      // Its description is left blank, as Studio allows.
      coverImage: photo("snow"),
      body: keyed([paragraph("It started while we were parking.")]),
    }),
    // The fourth that's out, so a post has three others to show after it.
    post("open-house", "An Open House in the Rain", "2025-11-08T15:00:00.000Z", {
      excerpt: "Forty people, one porch, and nobody left early.",
      coverImage: photo("open house", WIDE, { alt: "Umbrellas left by a front door" }),
      body: keyed([paragraph("The porch was the best room in the house.")]),
    }),
    // Dated so far ahead that it's never out while a run goes on.
    post("not-out-yet", "Not Out Yet", "2099-01-01T12:00:00.000Z", {
      excerpt: "Nobody should be able to read this.",
      coverImage: photo("not out yet"),
      featured: true,
      body: keyed([paragraph("Nobody should be able to read this either.")]),
    }),
  ];

  return [...studioDocuments().map((doc) => ({ ...doc, ...EDITED[doc._id], ...added[doc._id] })), ...posts, ...files];
}

// The dataset the site is built to read. It's named after what it holds as the
// site is built, so an answer Next kept from another version of these documents
// is never used. One kept from a publishing test's edits has this same name, and
// a build forgets those first (scripts/forget-studio-answers.mjs).
export const STUDIO_DATASET = `e2e-${createHash("sha256").update(JSON.stringify(publicStudio())).digest("hex").slice(0, 8)}`;

// Where the stand-in reads its documents from, each time it's asked
// (support/fake-providers.mjs).
export const STUDIO_FILE = join(tmpdir(), `${STUDIO_DATASET}.json`);

// Made up. What the site checks a publish notice's signature with.
export const STUDIO_SECRET = "e2e-studio-secret";

// Puts these in Studio, in place of everything it held. The file is written
// beside the old one and takes its place whole, so a read never meets half of it.
export function writeStudio(docs: StudioDoc[] = publicStudio()) {
  const next = `${STUDIO_FILE}.next`;
  writeFileSync(next, JSON.stringify(docs));
  renameSync(next, STUDIO_FILE);
}
