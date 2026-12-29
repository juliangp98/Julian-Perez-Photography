import { test, expect } from "@playwright/test";
import {
  addNext,
  comesNext,
  deliverablesWord,
  deliveriesOn,
  deliveryDue,
  deliveryOf,
  deliveryWas,
  emailedDeliveries,
  isDelivered,
  missing,
  owes,
  SOLO_HYBRID,
  stageAfter,
  type DeliveryProject,
} from "../../src/lib/deliveries";
import {
  CLIENT_DOCUMENT_TYPES,
  DOCUMENT_TYPES,
  LINK_WORDS,
  OWNER_DOCUMENT_TYPES,
  documentType,
} from "../../src/lib/labels";
import { bookingTerms, services, turnaroundLine } from "../../src/lib/services-data";

// What a project hands over at the end (src/lib/deliveries.ts): what its
// service and package owe, what is out by link or by email, the status each
// kind moves it to, and the words for what is missing. A first look
// (highlights, a highlight film) is never owed and never a delivery. Run
// without a browser or server.

const own = (...types: string[]) => types.map((type) => ({ type, uploadedBy: "julian" }));
const PHOTO: DeliveryProject = { serviceType: "weddings", package: "Silver" };
const FILM: DeliveryProject = { serviceType: "wedding-films", package: "Story Film" };
const BOTH: DeliveryProject = { serviceType: "wedding-films", package: SOLO_HYBRID };
const withLinks = (p: DeliveryProject, ...types: string[]) => ({ ...p, documents: own(...types) });

test("owes: a film for Wedding Films, both for Solo Hybrid, a gallery for everything else", () => {
  expect(owes(PHOTO)).toEqual(["gallery"]);
  expect(owes(FILM)).toEqual(["film"]);
  expect(owes(BOTH)).toEqual(["gallery", "film"]);
  // No package picked, none known, or no service yet.
  expect(owes({ serviceType: "wedding-films" })).toEqual(["film"]);
  expect(owes({ serviceType: "wedding-films", package: "Made for them" })).toEqual(["film"]);
  expect(owes({ serviceType: "newborn", package: "Made for them" })).toEqual(["gallery"]);
  expect(owes({})).toEqual(["gallery"]);
  // Only the exact name: a renamed Solo Hybrid reads as a film alone.
  for (const name of ["Solo Hybrid Film", "solo hybrid", "Hybrid", "Solo"]) {
    expect(owes({ serviceType: "wedding-films", package: name }), name).toEqual(["film"]);
  }
});

test("owes: every package in the built-in catalog, by its own name", () => {
  const films = services.find((s) => s.slug === "wedding-films")!;
  // The one name the rule matches is a real package of Wedding Films alone.
  expect(films.packages.filter((p) => p.name === SOLO_HYBRID)).toHaveLength(1);
  for (const s of services) {
    for (const p of s.packages) {
      const expected = s !== films ? ["gallery"] : p.name === SOLO_HYBRID ? ["gallery", "film"] : ["film"];
      expect(owes({ serviceType: s.slug, package: p.name }), `${s.slug}: ${p.name}`).toEqual(expected);
    }
  }
  // The hybrid packages are added to a photo package, whose own session owes
  // the gallery.
  const hybrid = films.packages.filter((p) => p.group === "Hybrid Photo + Video");
  expect(hybrid).toHaveLength(4);
  for (const p of hybrid) expect(owes({ serviceType: "wedding-films", package: p.name }), p.name).toEqual(["film"]);
  // Photos shot on film are photos: a package that includes them owes no film.
  const filmPhotos = services.flatMap((s) =>
    s.packages
      .filter((p) => p.inclusions?.some((i) => /film photos included/i.test(i)))
      .map((p) => ({ serviceType: s.slug as string, package: p.name })),
  );
  expect(filmPhotos.length).toBeGreaterThan(0);
  for (const p of filmPhotos) expect(owes(p), p.package).toEqual(["gallery"]);
});

test("missing: what's owed less what's out, by a link of Julian's or by its email", () => {
  expect(missing(PHOTO)).toEqual(["gallery"]);
  expect(missing(withLinks(PHOTO, "gallery"))).toEqual([]);
  expect(missing(PHOTO, ["gallery"])).toEqual([]);
  expect(missing(FILM)).toEqual(["film"]);
  expect(missing(withLinks(FILM, "film", "film"))).toEqual([]);
  expect(missing(FILM, ["film"])).toEqual([]);
  expect(missing(BOTH)).toEqual(["gallery", "film"]);
  expect(missing(withLinks(BOTH, "gallery"))).toEqual(["film"]);
  expect(missing(withLinks(BOTH, "film"))).toEqual(["gallery"]);
  // One by its link and the other by its email.
  expect(missing(withLinks(BOTH, "film"), ["gallery"])).toEqual([]);
  // A film on a photo project, or a gallery on a film one, stands for nothing.
  expect(missing(withLinks(PHOTO, "film"))).toEqual(["gallery"]);
  expect(missing(withLinks(FILM, "gallery"))).toEqual(["film"]);
  // A client's own upload never counts.
  expect(missing({ ...PHOTO, documents: [{ type: "gallery", uploadedBy: "client" }] })).toEqual(["gallery"]);
  expect(missing({ ...FILM, documents: [{ type: "film", uploadedBy: "client" }] })).toEqual(["film"]);
});

test("a first look changes nothing owed, on any project", () => {
  for (const p of [PHOTO, FILM, BOTH]) {
    const looks = withLinks(p, "highlights", "highlight-film");
    expect(missing(looks), p.package).toEqual(owes(p));
    expect(deliveriesOn(looks), p.package).toEqual([]);
    expect(isDelivered(looks), p.package).toBe(false);
  }
});

test("the deliveries on a project come in the order they were first added", () => {
  expect(deliveriesOn(withLinks(BOTH, "film", "highlights", "gallery", "film"))).toEqual(["film", "gallery"]);
  expect(deliveriesOn(withLinks(BOTH, "gallery", "film"))).toEqual(["gallery", "film"]);
  expect(deliveriesOn({})).toEqual([]);
});

test("a delivery's email has gone once its template was sent or noted, and no other email counts", () => {
  expect(emailedDeliveries(new Set<string>())).toEqual([]);
  expect(emailedDeliveries(new Set(["sneak-peek", "highlight-film", "review-request"]))).toEqual([]);
  expect(emailedDeliveries(new Map([["gallery-delivery", "2026-11-01"]]))).toEqual(["gallery"]);
  // Noted with no day still counts.
  expect(emailedDeliveries(new Map([["film-delivery", ""]]))).toEqual(["film"]);
  expect(emailedDeliveries(new Set(["film-delivery", "gallery-delivery"]))).toEqual(["gallery", "film"]);
  expect(deliveryOf("gallery-delivery")).toBe("gallery");
  expect(deliveryOf("film-delivery")).toBe("film");
  for (const id of ["highlight-film", "sneak-peek", "review-request", ""]) expect(deliveryOf(id), id).toBeUndefined();
});

test("stageAfter: Delivered once nothing owed is missing, Editing at most until then", () => {
  // A project that owes one thing moves as soon as it's there.
  expect(stageAfter("gallery", PHOTO)).toBe("delivered");
  expect(stageAfter("film", FILM)).toBe("delivered");
  // Solo Hybrid, in either order, by link or by email.
  for (const [first, second] of [["gallery", "film"], ["film", "gallery"]] as const) {
    expect(stageAfter(first, BOTH), first).toBe("editing");
    expect(stageAfter(first, withLinks(BOTH, first)), first).toBe("editing");
    expect(stageAfter(second, withLinks(BOTH, first, second)), second).toBe("delivered");
    expect(stageAfter(second, withLinks(BOTH, second), [first]), second).toBe("delivered");
    // The one being sent counts, with no link of it on the project.
    expect(stageAfter(second, BOTH, [first]), second).toBe("delivered");
  }
  // A film on a photo project waits for the gallery, and the other way round.
  expect(stageAfter("film", withLinks(PHOTO, "film"))).toBe("editing");
  expect(stageAfter("film", withLinks(PHOTO, "gallery", "film"))).toBe("delivered");
  expect(stageAfter("gallery", withLinks(FILM, "gallery"))).toBe("editing");
  // A first look never moves one past Editing, whatever is out.
  for (const look of ["highlights", "highlight-film"]) {
    expect(stageAfter(look, FILM), look).toBe("editing");
    expect(stageAfter(look, withLinks(BOTH, "gallery", "film")), look).toBe("editing");
  }
  // The other kinds move nothing.
  for (const kind of ["contract", "invoice", "timeline", "made-up", undefined]) {
    expect(stageAfter(kind, PHOTO), kind).toBeUndefined();
  }
});

test("isDelivered: by its status, or by the links it owes", () => {
  expect(isDelivered({ ...PHOTO, status: "editing" })).toBe(false);
  expect(isDelivered({ ...withLinks(PHOTO, "gallery"), status: "editing" })).toBe(true);
  expect(isDelivered({ ...withLinks(FILM, "film"), status: "editing" })).toBe(true);
  expect(isDelivered({ ...withLinks(BOTH, "gallery"), status: "editing" })).toBe(false);
  expect(isDelivered({ ...withLinks(BOTH, "gallery", "film"), status: "editing" })).toBe(true);
  // Set by hand, or handed over before there was a kind for a film.
  for (const status of ["delivered", "complete"]) {
    expect(isDelivered({ ...BOTH, status }), status).toBe(true);
    expect(isDelivered({ ...withLinks(FILM, "gallery"), status }), status).toBe(true);
  }
});

test("the words for what's missing and what comes next", () => {
  const looks = (highlights: boolean, highlightFilm: boolean) => ({ highlights, highlightFilm });
  const none = looks(false, false);
  const all = looks(true, true);
  expect(addNext(["gallery"], none)).toBe("Add the highlights or the gallery");
  expect(addNext(["gallery"], looks(false, true))).toBe("Add the highlights or the gallery");
  expect(addNext(["gallery"], all)).toBe("Add the gallery");
  expect(addNext(["film"], none)).toBe("Add the highlight film, or the full film");
  expect(addNext(["film"], looks(true, false))).toBe("Add the highlight film, or the full film");
  expect(addNext(["film"], all)).toBe("Add the full film");
  expect(addNext(["gallery", "film"], none)).toBe("Add the highlights, the gallery or a film");
  expect(addNext(["gallery", "film"], looks(true, false))).toBe("Add the gallery or a film");
  expect(addNext(["gallery", "film"], looks(false, true))).toBe("Add the highlights, the gallery or the full film");
  expect(addNext(["gallery", "film"], all)).toBe("Add the gallery or the full film");

  expect(comesNext([])).toBeUndefined();
  expect(comesNext(["film"])).toBe("Your full film comes next.");
  expect(comesNext(["gallery", "film"])).toBe("Your gallery and full film come next.");
  expect(deliveryDue(["gallery"])).toBe("The gallery is due");
  expect(deliveryDue(["film"])).toBe("The full film is due");
  expect(deliveryDue(["gallery", "film"])).toBe("The gallery and full film are due");
  // Both owed names neither: Today can't tell which one is out.
  expect([PHOTO, FILM, BOTH].map(deliveryWas)).toEqual(["Gallery", "Full film", "Delivery"]);
  expect(deliverablesWord(["gallery"])).toBe("photos");
  expect(deliverablesWord(["film"])).toBe("film");
  expect(deliverablesWord(["film", "gallery"])).toBe("photos and film");
});

test("a map or floor plan is a kind of its own: the client's to add as well as Julian's, and a second photographer sees it", () => {
  expect(documentType("map")).toEqual({ value: "map", label: "Map or floor plan", addedBy: "both", collaborator: true });
  for (const list of [OWNER_DOCUMENT_TYPES, CLIENT_DOCUMENT_TYPES]) expect(list.map((t) => t.value)).toContain("map");
});

test("the two film links: after Gallery in every list, Julian's to add, as links alone", () => {
  for (const list of [DOCUMENT_TYPES, OWNER_DOCUMENT_TYPES]) {
    const kinds = list.map((t) => t.value);
    expect(kinds.slice(kinds.indexOf("gallery"), kinds.indexOf("gallery") + 3)).toEqual(["gallery", "highlight-film", "film"]);
  }
  for (const [kind, label, words, template] of [
    ["highlight-film", "Highlight film", "your highlight film", "highlight-film"],
    ["film", "Full film", "your full film", "film-delivery"],
  ] as const) {
    // A second photographer never sees either, as with a gallery.
    expect(documentType(kind), kind).toMatchObject({ label, addedBy: "owner", collaborator: false, linkOnly: true, template });
    expect(LINK_WORDS[kind]).toBe(words);
    expect(CLIENT_DOCUMENT_TYPES.map((t) => t.value)).not.toContain(kind);
  }
  // Every other kind still takes a file.
  expect(DOCUMENT_TYPES.filter((t) => t.linkOnly).map((t) => t.value)).toEqual(["highlight-film", "film"]);
});

test("a service's turnaround is its film's for Wedding Films, the gallery's everywhere else", () => {
  for (const s of services) {
    const label = s.slug === "wedding-films" ? "Film turnaround" : "Gallery turnaround";
    expect(bookingTerms({ slug: s.slug, turnaroundDays: 60 }).at(-1), s.slug).toEqual({ label, value: "60 days" });
    expect(turnaroundLine({ slug: s.slug, turnaroundDays: 60 }), s.slug).toBe(`${label}: 60 days after the shoot.`);
  }
});
