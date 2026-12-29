import { test, expect } from "@playwright/test";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFStream, decodePDFRawStream } from "@cantoo/pdf-lib";
import type { ClientDocumentEntry } from "../../src/lib/clients";
import { CHANGEABLE_KINDS, CLIENT_DOCUMENT_TYPES, DOCUMENT_TYPES, documentType } from "../../src/lib/labels";
import { FRAMES } from "../../src/lib/pdf/sheets";
import { projectFiles } from "../../src/lib/project-files";
import { shootAnswers } from "../../src/lib/questionnaire-digest";
import { getQuestionnaire, QUESTIONNAIRE_SLUGS } from "../../src/lib/questionnaires";
import { readSections } from "../../src/lib/retired-questions";
import { NO_FILES, filesLine, planLines, roomLine, type PanelFile } from "../../src/lib/shoot-plan-lines";
import { chosenFiles, panelFiles, planFiles, type FilesProject, type PlanFile } from "../../src/lib/shoot-plan-files";
import { fileKey } from "../../src/lib/uploads";
import { BLOB_STORE_HOST } from "./support/blob";
import { upTo } from "./support/drawn-plans";
import type { FileName } from "./support/made-up-files";
import type { FilesAsk, FilesOpened, Redrawn } from "./support/open-files";
import { pdfText, plainly } from "./support/pdf-text";
import { runScript } from "./support/run-script";

// The shoot plan's maps and pictures: which of a project's files each copy can
// hold and which start ticked (src/lib/shoot-plan-files.ts), how each kind of
// file is opened, redrawn or left out, and what comes over from another PDF
// (src/lib/pdf/). Without a server or a store: files are made up and read from a
// stand-in for storage. The route, and the panel that asks it, are in
// shoot-plan-api.spec.ts.

const ID = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const at = (path: string) => `https://${BLOB_STORE_HOST}/${path}`;
const doc = (type: string, label: string, day: string, more: Partial<ClientDocumentEntry> = {}): ClientDocumentEntry => ({
  id: label,
  type,
  label,
  url: at(`portal/${ID}/${label.toLowerCase().replaceAll(" ", "-")}`),
  uploadedBy: "client",
  uploadedAs: "client",
  uploadedAt: `2027-05-${day}T16:00:00Z`,
  ...more,
});
const answerFile = (name: string) => ({ url: at(`questionnaires/weddings/1-${name}`), name, size: 1 });
const PHOTOS = [answerFile("one.jpg"), answerFile("two.HEIC"), answerFile("three.png")];

const project: FilesProject = {
  id: ID,
  serviceType: "weddings",
  clientName: "Avery Lane",
  partnerName: "Jordan Reed",
  email: "avery@example.com",
  partnerEmail: "jordan@example.com",
  package: "Premium",
  eventDate: "2027-06-05",
  documents: [
    doc("timeline", "Timeline first version", "01"),
    doc("timeline", "Timeline second version", "15"),
    doc("other", "Vendor handbook.pdf", "20"),
    doc("map", "Venue map", "20"),
    doc("contract", "Contract", "02", { uploadedBy: "julian", uploadedAs: undefined }),
    doc("invoice", "Invoice", "02"),
    doc("proposal", "Proposal", "02"),
    doc("gallery", "Gallery", "02"),
    doc("highlights", "Highlights", "02"),
    doc("film", "Film", "02"),
    doc("questionnaire-pdf", "Wedding Day Plan", "02", { url: at("client-plans/wedding-day-plan.pdf") }),
    doc("timeline", "Planner timeline.pdf", "28", { uploadedAs: "partner" }),
    doc("moodboard", "Our board", "10", { url: "https://www.pinterest.com/example/board", uploadedBy: "julian", uploadedAs: undefined }),
    doc("map", "Older map", "03", { uploadedBy: undefined, uploadedAs: undefined, uploadedAt: undefined }),
  ],
  questionnaireSnapshot: JSON.stringify({ package: "Premium", vibe: "Warm", inspirationFiles: JSON.stringify(PHOTOS) }),
};
const listOf = (full: boolean, more: Partial<Parameters<typeof planFiles<FilesProject>>[0]> = {}) =>
  planFiles({ project, full, storeHost: BLOB_STORE_HOST, ...more });
const rows = (files: PlanFile[]) => panelFiles(files).map((f) => `${f.ticked ? "x" : "-"} ${f.name}: ${f.detail}`);

// ── What there is to tick ──

test("his copy lists maps, timelines, moodboards, their pictures and general files, and only the useful ones start ticked", () => {
  expect(rows(listOf(true))).toEqual([
    "x Venue map: Map or floor plan, from Avery, May 20",
    // Nobody kept who sent it, or when.
    "x Older map: Map or floor plan",
    // The newest timeline alone, so an old version never prints by itself.
    "x Planner timeline.pdf: Timeline, from Jordan, May 28",
    "- Timeline second version: Timeline, from Avery, May 15",
    "- Timeline first version: Timeline, from Avery, May 1",
    "x Our board: Link, Moodboard, from you, May 10",
    "x 3 pictures: Inspiration photos, on the questionnaire",
    // It can be anything: a permit, a receipt, a 30-page handbook.
    "- Vendor handbook.pdf: General, from Avery, May 20",
  ]);
  // Each opens as the file links do, and a link where it leads.
  const [map, , , , , board, photos] = panelFiles(listOf(true));
  expect(map.href).toBe(`/files/${ID}/${fileKey(at(`portal/${ID}/venue-map`))}`);
  expect(board.href).toBe("https://www.pinterest.com/example/board");
  expect(photos).toMatchObject({ pictures: 3, keys: PHOTOS.map((p) => fileKey(p.url)) });
  // No kind but these four is ever listed.
  for (const { value } of DOCUMENT_TYPES) {
    const only = listOf(true, { project: { ...project, questionnaireSnapshot: undefined, documents: [doc(value, "A file", "01")] } });
    expect(only.length, value).toBe(["map", "timeline", "moodboard", "other"].includes(value) ? 1 : 0);
  }
});

test("the copy to hand over lists only what a second photographer can open, says nobody sent it, and leaves their pictures unticked", () => {
  const handed = listOf(false);
  expect(rows(handed)).toEqual([
    "x Venue map: Map or floor plan",
    "x Older map: Map or floor plan",
    "x Planner timeline.pdf: Timeline",
    "- Timeline second version: Timeline",
    "- Timeline first version: Timeline",
    "x Our board: Link, Moodboard",
    "- 3 pictures: Inspiration photos, on the questionnaire",
    "- Vendor handbook.pdf: General",
  ]);
  // The very list their own page opens files from.
  const theirs = projectFiles(
    {
      serviceType: "weddings",
      documents: project.documents!.filter((d) => documentType(d.type)?.collaborator),
      questionnaireSnapshot: shootAnswers("weddings", project.questionnaireSnapshot),
    },
    BLOB_STORE_HOST,
    { answers: true },
  ).map((f) => f.key);
  for (const file of handed) for (const stored of file.stored) expect(theirs, file.name).toContain(stored.key);
  for (const { from, day, session } of handed) expect([from, day, session]).toEqual([undefined, undefined, undefined]);
});

test("what the page showed is looked up in that copy's own list: any other key is passed over and counted, and never opened", () => {
  const keyOf = (label: string) => fileKey(project.documents!.find((d) => d.label === label)!.url);
  // Held answers' files, an unlisted answer's, a contract's, and another project's.
  const held = answerFile("held.jpg");
  const unlisted = answerFile("unlisted.jpg");
  const full: FilesProject = {
    ...project,
    questionnaireSnapshot: JSON.stringify({ ...JSON.parse(project.questionnaireSnapshot!), engagementFiles: JSON.stringify([unlisted]) }),
    ...{ questionnairePending: JSON.stringify({ inspirationFiles: JSON.stringify([held]) }), questionnairePendingService: "weddings" },
  };
  for (const copy of [true, false]) {
    const files = listOf(copy, { project: full });
    const bad = [keyOf("Contract"), keyOf("Wedding Day Plan"), fileKey(held.url), fileKey(unlisted.url), "0123456789abcdef"];
    const { chosen, gone } = chosenFiles(files, { on: bad, off: [] });
    expect(gone, String(copy)).toBe(bad.length);
    expect(chosen).toEqual(chosenFiles(files).chosen);
    for (const file of files) for (const key of file.keys) expect(bad).not.toContain(key);
  }
  // A file it didn't show goes by its own tick.
  const files = listOf(true);
  const names = (ticks?: { on: string[]; off: string[] }) => chosenFiles(files, ticks).chosen.map((f) => f.name);
  expect(names({ on: [keyOf("Vendor handbook.pdf")], off: [keyOf("Venue map")] })).toEqual([
    "Older map",
    "Planner timeline.pdf",
    "Our board",
    "3 pictures",
    "Vendor handbook.pdf",
  ]);
  // One tick is for every picture a question was sent, whichever names it.
  expect(names({ on: [], off: [fileKey(PHOTOS[1].url)] })).not.toContain("3 pictures");
  // One he saw as on that's General since still prints, and one that's gone is
  // counted.
  const later = { ...project, documents: project.documents!.filter((d) => d.label !== "Older map").map((d) => (d.label === "Venue map" ? { ...d, type: "other" } : d)) };
  const shown = files.filter((f) => f.ticked).flatMap((f) => f.keys);
  const now = chosenFiles(listOf(true, { project: later }), { on: shown, off: [] });
  expect(now.chosen.map((f) => f.name)).toContain("Venue map");
  expect(now.chosen.map((f) => f.name)).not.toContain("Older map");
  expect(now.gone).toBe(1);
  expect(chosenFiles(listOf(false), { on: [fileKey(PHOTOS[0].url)], off: [] }).chosen.map((f) => f.name)).toContain("3 pictures");
});

test("on a booking his copy has the other sessions' maps and timelines, ticked on the same day, and never another couple's", () => {
  const session = (id: string, eventDate: string, more: Partial<FilesProject> = {}): FilesProject => ({
    id,
    serviceType: "wedding-films",
    clientName: "Avery Lane",
    email: "avery@example.com",
    partnerEmail: "jordan@example.com",
    eventDate,
    documents: [
      doc("map", `Floor plan ${id}`, "21", { url: at(`portal/${OTHER}/floor-${id}`) }),
      doc("timeline", `Old times ${id}`, "02", { url: at(`portal/${OTHER}/old-${id}`) }),
      doc("timeline", `Times ${id}`, "22", { url: at(`portal/${OTHER}/times-${id}`) }),
      doc("moodboard", `Board ${id}`, "22", { url: at(`portal/${OTHER}/board-${id}`) }),
      doc("other", `General ${id}`, "22", { url: at(`portal/${OTHER}/general-${id}`) }),
    ],
    ...more,
  });
  const sessions = [
    project,
    session("film", "June 5, 2027"),
    session("engagement", "2026-10-10"),
    session("stranger", "2027-06-05", { email: "someone@example.com" }),
  ];
  const opts = { sessions, nameOf: (s: FilesProject) => `the ${s.id}` };
  const others = panelFiles(listOf(true, opts)).filter((f) => f.session);
  expect(others.map((f) => `${f.ticked ? "x" : "-"} ${f.session}: ${f.name}`)).toEqual([
    "x the film: Floor plan film",
    "x the film: Times film",
    "- the film: Old times film",
    "- the engagement: Floor plan engagement",
    "- the engagement: Times engagement",
    "- the engagement: Old times engagement",
  ]);
  // All of this project's own come before them.
  expect(panelFiles(listOf(true, opts)).findIndex((f) => f.session)).toBe(listOf(true).length);
  // None on the copy to hand over, and none when the booking can't be read.
  expect(listOf(false, opts)).toEqual(listOf(false));
  expect(listOf(true, { sessions: [] })).toEqual(listOf(true));
  // The same file on two sessions is offered once.
  const twice = session("film", "2027-06-05", { documents: [project.documents!.find((d) => d.label === "Venue map")!] });
  expect(listOf(true, { sessions: [project, twice] })).toEqual(listOf(true));
});

test("a file listed twice is offered once, no storage leaves the links alone, and a closed question's files aren't offered", () => {
  const again = { ...project, documents: [...project.documents!, { ...project.documents!.find((d) => d.label === "Venue map")!, label: "Venue map again" }] };
  expect(listOf(true, { project: again }).filter((f) => f.kind === "map").map((f) => f.name)).toEqual(["Venue map again", "Older map"]);
  expect(listOf(true, { storeHost: null }).map((f) => f.name)).toEqual(["Our board"]);
  // One that can't be opened never takes the newest timeline's tick.
  const gone = { ...project, documents: [...project.documents!, doc("timeline", "Elsewhere", "30", { url: "https://other.private.blob.vercel-storage.com/portal/x.pdf" })] };
  expect(listOf(true, { project: gone })).toEqual(listOf(true));
  // An address of no use to anyone is no link.
  const odd = { ...project, questionnaireSnapshot: undefined, documents: [doc("map", "Odd", "01", { url: "javascript:alert(1)" }), doc("map", "None", "01", { url: "" })] };
  expect(listOf(true, { project: odd })).toEqual([]);
  // Outfit pictures are asked for on Premium alone.
  const packages = getQuestionnaire("family-portraits")!.sections.flatMap((s) => s.fields).find((f) => f.id === "package")!.options!;
  const other = packages.find((name) => name !== "Premium" && name !== "Still deciding")!;
  const family = {
    ...project,
    serviceType: "family-portraits",
    documents: [],
    questionnaireSnapshot: JSON.stringify({ package: other, inspirationFiles: JSON.stringify(PHOTOS) }),
  };
  expect(listOf(true, { project: family, formPackage: other })).toEqual([]);
  expect(listOf(true, { project: family, formPackage: "Premium" })).toHaveLength(1);
});

test("every file question, asked now or once, says how what it's sent prints, and the kinds a client picks are the ones Julian can change", () => {
  for (const slug of QUESTIONNAIRE_SLUGS) {
    for (const field of readSections(getQuestionnaire(slug)!).flatMap((s) => s.fields)) {
      if (field.type === "file") expect(["pictures", "pages"], `${slug}.${field.id}: say what it prints as`).toContain(field.prints);
      else expect(field.prints, `${slug}.${field.id}`).toBeUndefined();
    }
  }
  expect(CLIENT_DOCUMENT_TYPES.map((t) => t.label)).toEqual(["Timeline", "Map or floor plan", "Moodboard", "General"]);
  expect(CHANGEABLE_KINDS).toEqual(CLIENT_DOCUMENT_TYPES.map((t) => t.value));
  // A second photographer sees all of them, so changing one shows nobody more.
  for (const kind of CHANGEABLE_KINDS) expect(documentType(kind)?.collaborator, kind).toBe(true);
});

test("the panel says what's on it and what isn't, and when more pictures are ticked than fit", () => {
  const row = (name: string, ticked: boolean, pictures = 0): PanelFile => ({ keys: [name], name, detail: "", ticked, pictures });
  const files = [row("Venue map", true), row("Venue handbook.pdf", false), row("Old times", false)];
  const isOn = (f: PanelFile) => f.ticked;
  expect(filesLine(files, isOn)).toBe("1 of 3. Not on it: Venue handbook.pdf, Old times");
  expect(filesLine([files[0]], isOn)).toBe("1 of 1");
  expect(roomLine([row("a", true, 12), row("b", false, 9)], isOn)).toBeUndefined();
  expect(roomLine([row("a", true, 10), row("b", true, 4)], isOn)).toBe("12 pictures fit. The last 2 will only be named.");
  expect(roomLine([row("a", true, 13)], isOn)).toBe("12 pictures fit. The last one will only be named.");
  expect(NO_FILES).toBe("No maps or pictures on this project yet. Add one in Files.");
  const facts = { waiting: false, answers: 0, brief: 0, briefOld: false, notes: false };
  expect(planLines({ ...facts, gone: 1 }, true)[0]).toBe("1 file you ticked is no longer on the project.");
  expect(planLines({ ...facts, gone: 2 }, false)[0]).toBe("2 files you ticked are no longer on the project.");
});

// ── Opening one ──

test("every kind of picture is redrawn the right way up, on grey where it's see-through, with nothing hidden in it", async () => {
  const names: FileName[] = ["photo.jpg", "sideways.jpg", "sideways.heic", "photo.webp", "moving.gif", "white-logo.png", "wide-color.heic", "two-pictures.heic", "second-is-main.heic", "tiles.heic"];
  // Among them a phone's photo cut short, which its reader draws with blocks of
  // green, and one that doesn't say which of its two pictures is the main one.
  const refused: FileName[] = ["cut-short.heic", "main-is-missing.heic", "huge.png", "over.png", "drawing.svg.png", "damaged.jpg", "words.pdf"];
  const all = await runScript<Redrawn[]>("open-files", { redraw: [...names, ...refused].map((name) => ({ name, edge: 300 })) } satisfies FilesAsk);
  const RED = [220, 20, 20];
  const BLUE = [20, 20, 220];
  const near = (a: number[], b: number[]) => a.every((n, i) => Math.abs(n - b[i]) < 14);
  // Its top left, top right and bottom left, and its size.
  for (const [i, [kind, width, height, corners]] of (
    [
      ["jpeg", 300, 200, [RED, BLUE, RED]],
      // Turned as the phone was held: what was its left is its top.
      ["jpeg", 200, 300, [RED, RED, BLUE]],
      ["heic", 80, 120, [RED, RED, BLUE]],
      ["webp", 300, 200, [RED, BLUE, RED]],
      // The first frame of a moving one.
      ["gif", 60, 40, [RED, RED, RED]],
      ["png", 60, 40, [[228, 228, 228], [228, 228, 228], [228, 228, 228]]],
      // The reddest red a screen has, as an iPhone writes it: 234, 51, 35.
      ["heic", 64, 64, [[255, 0, 0], [255, 0, 0], [255, 0, 0]]],
      // The main picture, wherever it is: the gray one, then the colored one.
      ["heic", 240, 160, [[127, 127, 127], [127, 127, 127], [127, 127, 127]]],
      ["heic", 240, 160, [[219, 21, 22], [20, 179, 21], [20, 21, 219]]],
      ["heic", 300, 220, [[2, 2, 128], [253, 2, 128], [2, 253, 128]]],
    ] as [string, number, number, number[][]][]
  ).entries()) {
    const made = all[i];
    expect(made, names[i]).toMatchObject({ kind, width, height, hides: [] });
    if ("corners" in made) made.corners.forEach((c, j) => expect(near(c, corners[j]), `${names[i]}: ${c}`).toBe(true));
  }
  for (const [i, name] of refused.entries()) expect(all[names.length + i], name).toMatchObject({ refused: true });
  // An SVG called .png, and text called .pdf, are told by what's in them.
  expect(all.slice(-3).map((f) => f.kind)).toEqual([null, "jpeg", null]);
});

type Ask = Extract<FilesAsk, { plan: unknown }>["plan"];
const open = (files: Ask["files"], more: Partial<Ask> = {}) => runScript<FilesOpened>("open-files", { plan: { files, ...more } } satisfies FilesAsk);
const one = (kind: PlanFile["kind"], name: string, file: string, more: Partial<Ask["files"][number]> = {}): Ask["files"][number] => ({
  kind,
  keys: [file],
  name,
  section: ({ map: "places", timeline: "timeline", other: "also", moodboard: "feel", answer: "feel" } as const)[kind],
  prints: kind === "moodboard" || kind === "answer" ? "pictures" : "pages",
  ticked: true,
  stored: [{ name, file }],
  ...more,
});
const inspiration = (files: string[]): Ask["files"][number] => ({
  ...one("answer", `${files.length} pictures`, files[0]),
  stored: files.map((file) => ({ name: file, file })),
  question: { id: "inspirationFiles", name: "Inspiration photos" },
});

test("a tall screenshot keeps enough across to be read, and says it's small on the page", async () => {
  const [tall, edge] = await runScript<Redrawn[]>("open-files", {
    redraw: [
      { name: "tall.png", edge: 2200, least: 1000 },
      { name: "tall.png", edge: 900 },
    ],
  } satisfies FilesAsk);
  expect(tall).toMatchObject({ width: 1000, height: 7634 });
  expect(edge).toMatchObject({ width: 118, height: 900 });
  const made = await open([one("timeline", "Screenshot", "tall.png"), one("map", "Photo", "photo.jpg")], { draw: true });
  expect(made.sheets.map((s) => s.small)).toEqual([undefined, "It's long, so it's small here. Zoom in on screen, or print the original."]);
  const plan = await PDFDocument.load(Buffer.from(made.pdf!, "base64"), { updateMetadata: false });
  const sizes = plan.context.enumerateIndirectObjects().flatMap(([, o]) =>
    o instanceof PDFStream && o.dict.has(PDFName.of("Height")) ? [["Width", "Height"].map((side) => o.dict.lookup(PDFName.of(side), PDFNumber).asNumber())] : [],
  );
  expect(sizes.toSorted((a, b) => a[1] - b[1])).toEqual([
    [1200, 800],
    [1000, 7634],
  ]);
});

test("the room goes to timelines first and the pages print maps first, with what doesn't fit named", async () => {
  const made = await open([
    one("other", "Handbook", "handbook.pdf"),
    one("map", "Venue map", "handbook.pdf", { from: "Avery", day: "May 20" }),
    one("timeline", "Planner timeline", "timeline.pdf"),
    one("map", "Floor plan", "map.pdf"),
    inspiration(["photo.jpg"]),
  ]);
  // Twelve of a timeline, four of the first map, and that's sixteen.
  expect(made.sheets.map((s) => s.title)).toEqual([...upTo(4).map(() => "Venue map"), ...upTo(12).map(() => "Planner timeline")]);
  expect([made.sheets[0].under, made.sheets[3].under, made.sheets[4].under]).toEqual([
    "From Avery, May 20. Page 1 of 30.",
    "From Avery, May 20. Page 4 of 30.",
    "Page 1 of 30.",
  ]);
  expect(made.words.said.map((s) => `${s.section}, ${s.label}: ${s.text}`)).toEqual([
    "places, At the end: Venue map, pages 1 to 4 of 30",
    "places, Not added: Not enough room for this one: Floor plan. It's in Files.",
    "timeline, At the end: Planner timeline, pages 1 to 12 of 30",
    "also, Not added: Not enough room for this one: Handbook. It's in Files.",
    "feel, At the end: 1 picture",
  ]);
  // A small picture has room of its own.
  expect(made.pictures).toEqual([{ name: "Inspiration photos, on the questionnaire", captions: [""] }]);
  // One there's no room for is never read through.
  expect(made.read.map((r) => r.file)).toEqual(["timeline.pdf", "handbook.pdf", "photo.jpg"]);
});

test("ten iPhone photos are opened one after another, since each fills the memory by itself", async () => {
  const made = await open([inspiration(upTo(10).map(() => "sideways.heic"))]);
  expect(made.pictures[0].captions).toHaveLength(10);
  expect(made.read).toHaveLength(10);
  expect(made.atOnce).toBe(1);
});

test("twelve pictures print and the rest are named, a PDF is full pages wherever it was sent, and moodboards stand together", async () => {
  const made = await open([
    inspiration([...upTo(13).map(() => "photo.webp"), "map.pdf"]),
    one("moodboard", "Colors", "photo.jpg"),
    one("moodboard", "Flowers", "white-logo.png"),
    one("moodboard", "Our board", "none", { stored: [], link: "https://www.pinterest.com/example/board" }),
  ]);
  expect(made.pictures).toEqual([
    { name: "Moodboard", captions: ["Colors", "Flowers"] },
    { name: "Inspiration photos, on the questionnaire", captions: upTo(10).map(() => "") },
  ]);
  expect(made.sheets).toEqual([{ title: "map.pdf", under: "Page 1 of 1.", shape: "upright", from: "pdf" }]);
  expect(made.words.said.map((s) => `${s.label}: ${s.text}`)).toEqual([
    "At the end: Colors",
    "At the end: Flowers",
    "Link: Our board",
    "At the end: 10 pictures",
    ...upTo(3).map(() => "Not added: Not enough room for this one: photo.webp. It's in their answers."),
    "At the end: map.pdf",
  ]);
  expect(made.words.said.find((s) => s.label === "Link")?.href).toBe("https://www.pinterest.com/example/board");
  // Those lines say what came with the form, so the form's own count doesn't.
  expect(made.words.questions).toEqual(["inspirationFiles"]);
});

test("a file that can't be opened is one line and the rest still prints, and a report says only its kind", async () => {
  const bad: FileName[] = ["locked.pdf", "damaged.pdf", "damaged.jpg", "huge.png", "drawing.svg.png", "words.pdf", "too-big.jpg"];
  const made = await open([
    ...bad.map((file) => one("map", `SECRET-NAME ${file}`, file)),
    one("map", "SECRET-NAME gone.pdf", "storage-lost-it.pdf"),
    inspiration(["damaged.jpg", "sideways.heic"]),
    one("map", "Good map", "map.pdf"),
  ]);
  expect(made.sheets.map((s) => s.title)).toEqual(["Good map"]);
  expect(made.words.said.filter((s) => s.section === "places").map((s) => s.text)).toEqual([
    ...bad.map((file) => `Couldn't add this one: SECRET-NAME ${file}. It's in Files.`),
    "Couldn't add this one: SECRET-NAME gone.pdf. It's in Files.",
    "Good map",
  ]);
  expect(made.words.said.filter((s) => s.section === "feel").map((s) => s.text)).toEqual([
    "1 picture",
    "Couldn't add this one: damaged.jpg. It's in their answers.",
  ]);
  // What isn't a picture or a PDF is no error, nor is one that's gone or too long.
  const told = made.reports.map((r) => JSON.parse(r) as { tags: Record<string, string>; level: string });
  expect(told.map((r) => r.tags.kind)).toEqual(["pdf", "pdf", "jpeg", "png", "jpeg"]);
  for (const r of told) expect(r).toMatchObject({ level: "warning", tags: { route: "admin/shoot-plan", stage: "file" } });
  // Never the error's own words, whatever library they're from.
  const said = made.reports.map((r) => (JSON.parse(r) as { exception: { values: { value: string }[] } }).exception.values.map((v) => v.value));
  for (const words of said) expect(words).toEqual([expect.stringMatching(/^A file couldn't be opened for a shoot plan \(\w+\)$/)]);
  for (const report of made.reports) expect(report).not.toMatch(/SECRET-NAME|blob\.vercel|locked\.pdf|damaged\./);
  // Reading stops at the most an upload may be, and at the first bytes of
  // what's no use.
  const read = Object.fromEntries(made.read.map((r) => [r.file, r]));
  expect(read["too-big.jpg"].size).toBeGreaterThan(17 * 1024 * 1024);
  expect(read["too-big.jpg"].bytes).toBeLessThanOrEqual(15 * 1024 * 1024 + 64 * 1024);
});

test("no new file is started after forty seconds, and the rest are named", async () => {
  const made = await open(upTo(6).map((n) => one("map", `Map ${n}`, "map.pdf")), { slow: 15_000 });
  expect(made.read).toHaveLength(3);
  expect(made.sheets.map((s) => s.title)).toEqual(["Map 1", "Map 2", "Map 3"]);
  expect(made.words.said.slice(3).map((s) => s.text)).toEqual([4, 5, 6].map((n) => `Couldn't add this one: Map ${n}. It's in Files.`));
});

// ── Another PDF's page ──

type Matrix = [number, number, number, number, number, number];
const times = (a: Matrix, b: Matrix): Matrix => [
  a[0] * b[0] + a[1] * b[2],
  a[0] * b[1] + a[1] * b[3],
  a[2] * b[0] + a[3] * b[2],
  a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4],
  a[4] * b[1] + a[5] * b[3] + b[5],
];
const move = (m: Matrix, [x, y]: [number, number]): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

const textOf = (stream: PDFStream): string =>
  stream instanceof PDFRawStream ? Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1") : stream.getContentsString();

// The same, or nothing for one packed as a picture is.
function wordsIn(stream: PDFStream): string {
  try {
    return textOf(stream);
  } catch {
    return "";
  }
}

// The marks made on a page, each drawn on its own.
function marksOf(form: PDFStream): { form: PDFStream; words: string }[] {
  const forms = form.dict.lookup(PDFName.of("Resources"), PDFDict).lookup(PDFName.of("XObject"), PDFDict);
  return forms
    .keys()
    .filter((key) => key.decodeText().startsWith("Mark"))
    .map((key) => forms.lookup(key, PDFStream))
    .map((mark) => ({ form: mark, words: textOf(mark) }));
}

// Whether another PDF's page is drawn on this page of the plan at all.
const holdsPage = (document: PDFDocument, index: number) =>
  !!document.getPage(index).node.Resources()?.lookupMaybe(PDFName.of("XObject"), PDFDict)?.keys().some((key) => key.decodeText().startsWith("EmbeddedPdfPage"));

// The page of another PDF drawn on this one: how it's laid on the paper, the
// part of it that shows, and its own drawing.
function drawnOn(document: PDFDocument, index: number): { on: Matrix; box: number[]; words: string; form: PDFStream } {
  const page = document.getPage(index);
  const contents = page.node.Contents();
  const parts = contents instanceof PDFArray ? contents.asArray().map((ref) => document.context.lookup(ref, PDFStream)) : [contents as PDFStream];
  const drawing = parts.map(textOf).join("\n");
  const [, before, name] = drawing.match(/([\s\S]*)\/(EmbeddedPdfPage\S*) Do/)!;
  const lines = before.slice(before.lastIndexOf("\nq\n")).split("\n").filter((line) => / cm$/.test(line));
  const laid = lines.map((line) => line.split(" ").slice(0, 6).map(Number) as Matrix).reduce((all, m) => times(m, all), [1, 0, 0, 1, 0, 0] as Matrix);
  const form = page.node.Resources()!.lookup(PDFName.of("XObject"), PDFDict).lookup(PDFName.of(name), PDFStream);
  const numbers = (key: string) => form.dict.lookup(PDFName.of(key), PDFArray).asArray().map((n) => (n as PDFNumber).asNumber());
  return { on: times(numbers("Matrix") as Matrix, laid), box: numbers("BBox"), words: textOf(form), form };
}

test("another PDF's page fills its frame however it's turned, cropped or measured, with its name, whose it is and its number over it", async () => {
  const made = await open([one("map", "Every way.pdf", "every-way.pdf", { from: "Avery", day: "May 20", session: "Wedding Films" })], { draw: true });
  // The first four of its five pages.
  expect(made.sheets.map(({ shape, small }) => [shape, small])).toEqual([
    ["upright", undefined],
    ["wide", undefined],
    ["wide", undefined],
    ["upright", "Made for 24 x 36 in, so it's small here. Zoom in on screen, or print the original."],
  ]);
  expect(made.sheets[1].under).toBe("From Avery, May 20, on Wedding Films. Page 2 of 5.");
  expect(made.words.said[0].text).toBe("Every way.pdf, on Wedding Films, pages 1 to 4 of 5");
  const plan = await PDFDocument.load(Buffer.from(made.pdf!, "base64"), { updateMetadata: false });
  const first = plan.getPageCount() - 4;
  // Each page's shown top left corner, on its own page, and how large it reads.
  const pages: [[number, number], number, number][] = [
    [[0, 792], 612, 792],
    // Turned a quarter: its bottom left is read as its top left.
    [[0, 0], 792, 612],
    [[100, 600], 300, 200],
    [[0, 2592], 1728, 2592],
  ];
  for (const [i, [corner, width, height]] of pages.entries()) {
    const { frame, page } = FRAMES[made.sheets[i].shape as keyof typeof FRAMES];
    const { width: paperWidth, height: paperHeight } = plan.getPage(first + i).getSize();
    expect([Math.round(paperWidth), Math.round(paperHeight)]).toEqual(page);
    const { on } = drawnOn(plan, first + i);
    const scale = Math.min(frame.width / width, frame.height / height);
    const [x, y] = move(on, corner);
    expect(x, `page ${i + 1}`).toBeCloseTo(frame.x + (frame.width - width * scale) / 2, 1);
    expect(y, `page ${i + 1}`).toBeCloseTo(frame.y + frame.height - (frame.height - height * scale) / 2, 1);
  }
  // A page that counts two points to a step reads twice the size.
  const steps = await open([{ ...one("timeline", "Every way.pdf", "every-way.pdf") }]);
  expect(steps.sheets[4]).toMatchObject({ small: "Made for 17 x 22 in, so it's small here. Zoom in on screen, or print the original." });
});

test("a blank page prints blank, and a PDF with a page that can't be taken is one line, not a failed plan", async () => {
  const made = await open(
    [one("map", "Blank.pdf", "blank-page.pdf"), one("map", "Bad.pdf", "bad-page.pdf"), one("map", "Good.pdf", "map.pdf")],
    { draw: true },
  );
  expect(made.sheets.map((s) => `${s.title}: ${s.under}`)).toEqual([
    "Blank.pdf: Page 1 of 3.",
    "Blank.pdf: Page 2 of 3.",
    "Blank.pdf: Page 3 of 3.",
    "Good.pdf: Page 1 of 1.",
  ]);
  expect(made.words.said.map((s) => s.text)).toEqual(["Blank.pdf", "Couldn't add this one: Bad.pdf. It's in Files.", "Good.pdf"]);
  const plan = await PDFDocument.load(Buffer.from(made.pdf!, "base64"), { updateMetadata: false });
  const last = plan.getPageCount() - 1;
  const drawings = (index: number) => plan.getPage(index).node.Resources()?.lookupMaybe(PDFName.of("XObject"), PDFDict)?.keys().length ?? 0;
  expect([last - 3, last - 2, last - 1, last].map(drawings)).toEqual([1, 0, 1, 1]);
});

test("a PDF made to swell when it's opened is one line, and never fills the memory", async () => {
  // Each asks for a gigabyte or more.
  for (const file of ["swells.pdf", "swells-by-name.pdf", "swells-in-lists.pdf", "swells-as-objects.pdf", "says-a-billion.pdf", "a-billion-pages.pdf"] as const) {
    const made = await open([one("map", "Swells", file), one("map", "Good map", "map.pdf")]);
    expect(made.words.said.map((s) => s.text), file).toEqual(["Couldn't add this one: Swells. It's in Files.", "Good map"]);
    expect(made.grew, file).toBeLessThan(200);
  }
  // Packed the same ways, but no more than a large map is.
  const fine = await open([one("map", "Large map", "swells-a-little.pdf")]);
  expect(fine.words.said.map((s) => s.text)).toEqual(["Large map"]);
});

test("one locked only against changes prints, as it opens anywhere", async () => {
  const made = await open([one("map", "No changes.pdf", "no-changes.pdf")], { draw: true });
  expect(made.sheets.map((s) => s.title)).toEqual(["No changes.pdf"]);
  const plan = await PDFDocument.load(Buffer.from(made.pdf!, "base64"), { updateMetadata: false });
  expect(drawnOn(plan, plan.getPageCount() - 1).words).toContain(Buffer.from("NO CHANGES").toString("hex").toUpperCase());
});

test("a filled-in box that leaves its drawing to the reader is drawn, and a mark that can't be is said on its page", async () => {
  const made = await open(
    [
      one("map", "Filled in", "filled-in.pdf"),
      one("map", "Other letters", "filled-in-other-letters.pdf"),
      one("map", "Loose", "loose-mark.pdf"),
      // Hidden marks, links, a pop-up, and boxes with nothing in them.
      one("map", "Nothing loose", "nothing-loose.pdf"),
      { ...inspiration(["loose-mark.pdf"]) },
    ],
    { draw: true },
  );
  expect(made.sheets.map((s) => [s.title, s.unshown])).toEqual([
    ["Filled in", undefined],
    ["Other letters", "Some marks on it aren't shown here. Open the original in Files."],
    ["Loose", "Some marks on it aren't shown here. Open the original in Files."],
    ["Nothing loose", undefined],
    ["loose-mark.pdf", "Some marks on it aren't shown here. Open the original in their answers."],
  ]);
  const plan = await PDFDocument.load(Buffer.from(made.pdf!, "base64"), { updateMetadata: false });
  const { form } = drawnOn(plan, plan.getPageCount() - 5);
  const [box] = marksOf(form);
  expect(box.words).toContain(Buffer.from("CEREMONY AT 4").toString("hex").toUpperCase());
  // With the font it's written in.
  const fonts = box.form.dict.lookup(PDFName.of("Resources"), PDFDict).lookup(PDFName.of("Font"), PDFDict);
  expect(fonts.lookup(fonts.keys()[0], PDFDict).lookup(PDFName.of("BaseFont"))?.toString()).toBe("/Helvetica");
});

test("what a page carries beside its drawing stays behind, and what its pages share comes over once", async () => {
  const made = await open([one("map", "Carries more.pdf", "carries-more.pdf")], { draw: true });
  const plan = await PDFDocument.load(Buffer.from(made.pdf!, "base64"), { updateMetadata: false });
  const all = plan.context.enumerateIndirectObjects().map(([, o]) => (o instanceof PDFStream ? `${o.dict} ${wordsIn(o)}` : String(o)));
  expect(all.length).toBeGreaterThan(10);
  for (const never of ["HIDDEN", "JavaScript", "Illustrator", "Metadata", Buffer.from("HIDDEN-PAGE").toString("hex").toUpperCase()]) {
    expect(all.filter((object) => object.includes(never)), never).toEqual([]);
  }

  // Twelve pages over one picture.
  const twelve = await open([one("timeline", "Times.pdf", "shared.pdf")], { draw: true });
  expect(twelve.sheets).toHaveLength(12);
  const pictures = (await PDFDocument.load(Buffer.from(twelve.pdf!, "base64"), { updateMetadata: false })).context
    .enumerateIndirectObjects()
    .filter(([, o]) => o instanceof PDFStream && o.dict.lookup(PDFName.of("Subtype"))?.toString() === "/Image");
  expect(pictures).toHaveLength(1);
});

test("only what's on the page comes over: its drawing, the marks made on it and what was filled in", async () => {
  const made = await open([one("map", "Extras.pdf", "extras.pdf"), one("map", "Marked.pdf", "marked.pdf")], { draw: true });
  const plan = await PDFDocument.load(Buffer.from(made.pdf!, "base64"), { updateMetadata: false });
  const last = plan.getPageCount() - 1;
  const [extras, marked] = [drawnOn(plan, last - 1), drawnOn(plan, last)];
  // The drawing, then the box that was filled in and the one that was ticked,
  // and not the button or the link over the page.
  expect(extras.words.match(/\/Mark\S* Do/g)).toHaveLength(2);
  const marks = (form: PDFStream) => marksOf(form).map((mark) => mark.words);
  // "FILLED IN", as its font writes it.
  expect(marks(extras.form).join("\n")).toContain(Buffer.from("FILLED IN").toString("hex").toUpperCase());
  // A circle drawn on it with Apple's own tools is there, as curves.
  expect(marks(marked.form)).toHaveLength(1);
  expect(marks(marked.form)[0].match(/\sc\s/g)).toHaveLength(4);

  // Nothing else: read through every object of the plan.
  const all = await PDFDocument.load(Buffer.from(made.pdf!, "base64"), { updateMetadata: false });
  const raw = Buffer.from(await all.save({ useObjectStreams: false })).toString("latin1");
  const streams = all.context.enumerateIndirectObjects().flatMap(([, o]) => (o instanceof PDFStream ? [wordsIn(o)] : []));
  for (const never of ["HIDDEN", "JavaScript", "app.alert", "hidden-link", "EmbeddedFile", "AcroForm", "/Subtype /Link", "/Subtype /Ink", "/Subtype /Widget", "/URI", Buffer.from("HIDDEN-BUTTON").toString("hex").toUpperCase()]) {
    expect(raw.includes(never), never).toBe(false);
    expect(streams.some((s) => s.includes(never)), never).toBe(false);
  }
  for (const page of all.getPages()) expect(page.node.Annots()?.asArray() ?? []).toEqual([]);
  // The plan's own hidden title and author are still only its name.
  expect([all.getTitle(), all.getAuthor()]).toEqual(["Shoot plan", "Shoot plan"]);
});

test("a layer that's switched off in a map stays off on the plan", async () => {
  const made = await open([one("map", "Layers.pdf", "layers.pdf")], { draw: true });
  const plan = await PDFDocument.load(Buffer.from(made.pdf!, "base64"), { updateMetadata: false });
  const list = plan.catalog.lookup(PDFName.of("OCProperties"), PDFDict);
  const names = (array: PDFArray) => upTo(array.size()).map((i) => array.lookup(i - 1, PDFDict).lookup(PDFName.of("Name"))?.toString());
  expect(names(list.lookup(PDFName.of("OCGs"), PDFArray)).toSorted()).toEqual(["(Caterer)", "(Tables)"]);
  expect(names(list.lookup(PDFName.of("D"), PDFDict).lookup(PDFName.of("OFF"), PDFArray))).toEqual(["(Caterer)"]);
  // The very layer the drawing names is the one that's off.
  const { form } = drawnOn(plan, plan.getPageCount() - 1);
  const named = form.dict.lookup(PDFName.of("Resources"), PDFDict).lookup(PDFName.of("Properties"), PDFDict);
  const off = list.lookup(PDFName.of("D"), PDFDict).lookup(PDFName.of("OFF"), PDFArray).get(0);
  expect(String(named.get(PDFName.of("L1")))).toBe(String(off));
  // A plan with no layers on it has no list of them.
  const plain = await open([one("map", "Map.pdf", "map.pdf")], { draw: true });
  const other = await PDFDocument.load(Buffer.from(plain.pdf!, "base64"), { updateMetadata: false });
  expect(other.catalog.has(PDFName.of("OCProperties"))).toBe(false);
});

test("the words say what's at the end, and every page of it has the same foot and its number", async () => {
  const made = await open(
    [
      one("map", "A map with a name so long that it runs well past the end of the one line it's given, and then some more.pdf", "map.pdf"),
      one("timeline", "Photo of the timeline", "sideways.jpg"),
      inspiration(upTo(8).map(() => "photo.webp")),
      one("moodboard", "Our board", "none", { stored: [], link: "https://www.pinterest.com/example/board" }),
    ],
    { draw: true },
  );
  const plan = await PDFDocument.load(Buffer.from(made.pdf!, "base64"), { updateMetadata: false });
  // What the pages say, read back from the file.
  const words = pdfText(await plainly(Buffer.from(made.pdf!, "base64"))).replace(/\s+/g, " ");
  for (const said of ["At the end Photo of the timeline", "At the end 8 pictures", "Link Our board", "Pictures to go by Inspiration photos, on the questionnaire"]) {
    expect(words).toContain(said);
  }
  // The words, a map, the timeline's photo, and eight pictures on two pages.
  const count = plan.getPageCount();
  for (const n of upTo(count)) expect(words).toContain(`Page ${n} of ${count}`);
  expect(words.match(/Shoot plan, made June 2, 2027\./g)).toHaveLength(count);
  expect(made.sheets.map((s) => s.from)).toEqual(["pdf", "picture"]);
  expect(count).toBe(1 + 2 + 2);
  // The map stands on the page with its name, and on no page of pictures.
  expect(upTo(count).map((n) => holdsPage(plan, n - 1))).toEqual([false, true, false, false, false]);
  // The board opens from the screen, and it's the only link on the plan.
  const links = plan.getPages().flatMap((page) => page.node.Annots()?.asArray() ?? []);
  expect(links).toHaveLength(1);
  const link = plan.context.lookup(links[0], PDFDict).lookup(PDFName.of("A"), PDFDict).lookup(PDFName.of("URI"));
  expect(link?.toString()).toBe("(https://www.pinterest.com/example/board)");
});
