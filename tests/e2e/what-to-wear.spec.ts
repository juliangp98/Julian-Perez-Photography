import { test, expect } from "@playwright/test";
import { realPackage } from "../../src/lib/bundles";
import { discoveryGuide } from "../../src/lib/discovery-guides";
import { EMAIL_TEMPLATES, fillTemplate } from "../../src/lib/email/email-pipeline";
import { linkRegistry, linkTokens, richFromText, swapOutfitTips } from "../../src/lib/email/link-markers";
import { QUESTIONNAIRES } from "../../src/lib/questionnaires";
import { services } from "../../src/lib/services-data";
import { SURPRISE_TIP, asksWhatToWear, outfitAnswer, outfitLine, prepEmailFor, whatToWear } from "../../src/lib/what-to-wear";

// What to wear (src/lib/what-to-wear.ts): two or three tips for each kind of
// session that has any, in the session prep email, the drafter and the
// service pages. Clients bring their own outfits: looking at photos of them
// is a favor, so no service, form or call guide sells wardrobe, styling or
// props. Run without a browser or server.

const WITH_TIPS = [
  "maternity",
  "newborn",
  "engagements-couples",
  "family-portraits",
  "portraiture",
  "graduation",
  "corporate-headshots",
  "pet",
] as const;

test("each kind of session has two or three short tips of its own, and an event, a wedding or a product shoot none", () => {
  for (const { slug } of services) {
    const tips = whatToWear(slug);
    if (!(WITH_TIPS as readonly string[]).includes(slug)) {
      expect(tips, slug).toEqual([]);
      continue;
    }
    expect(tips.length, slug).toBeGreaterThanOrEqual(2);
    expect(tips.length, slug).toBeLessThanOrEqual(3);
    for (const tip of tips) {
      expect(tip, slug).toMatch(/^[A-Z].*\.$/);
      // Nothing an email would hold back, and none of what templates avoid.
      expect(tip, slug).not.toMatch(/[[\]{};—!]/);
      expect(tip.length, slug).toBeLessThanOrEqual(110);
    }
  }
  for (const none of [undefined, "", "constructor", "Not sure yet"]) expect(whatToWear(none), String(none)).toEqual([]);
  expect(whatToWear("maternity").join(" ")).toContain("shows the bump");
  expect(whatToWear("newborn").join(" ")).toContain("I'll bring the wraps and accessories for the baby.");
  expect(whatToWear("family-portraits")[0]).toContain("hardest person to dress");
  expect(whatToWear("pet").join(" ")).toContain("fur color");
});

test("the wraps are promised for the newborn session, and not for an older baby's", () => {
  const packages = services.find((s) => s.slug === "newborn")!.packages.map((p) => p.name);
  const promised = (packageName?: string) => whatToWear("newborn", { packageName }).join(" ").includes("wraps");
  expect(packages.filter((name) => !promised(name))).toEqual(["Cake Smash", "Milestone Mini"]);
  expect(promised()).toBe(true);
  for (const packageName of ["Cake Smash", "Milestone Mini"]) {
    const tips = whatToWear("newborn", { packageName });
    expect(tips.length, packageName).toBe(3);
    expect(tips.join(" "), packageName).not.toMatch(/I'll bring|newborn|accessories/);
  }
});

test("a surprise proposal's tips go only to the one asking", () => {
  const surprise = SURPRISE_TIP;
  const asked = { packageName: "Surprise Proposal", alone: true };
  expect(whatToWear("engagements-couples", asked).join(" ")).toContain(surprise);
  for (const [service, options] of [
    ["engagements-couples", { ...asked, alone: false }],
    ["engagements-couples", { packageName: "Surprise Proposal" }],
    ["engagements-couples", { ...asked, packageName: "Premium" }],
    ["family-portraits", asked],
  ] as const) {
    expect(whatToWear(service, options).join(" "), JSON.stringify(options)).not.toContain(surprise);
  }
});

test("in a bundle's booking the tips go by what each session is, not by the package stored on it", () => {
  type Session = { id: string; serviceType: string; package?: string; projectName?: string };
  const tips = (packageName: string, sessions: Session[], alone = true) =>
    Object.fromEntries(
      sessions.map((s) => [
        s.id,
        whatToWear(s.serviceType, { packageName: realPackage(s, { packageName, sessions }), alone }),
      ]),
    );
  const newborn = (packageName?: string) => whatToWear("newborn", { packageName });

  // The project holds the bundle's name, and the others no package.
  const firstYear = tips("Maternity + First Year", [
    { id: "bump", serviceType: "maternity", package: "Maternity + First Year" },
    { id: "home", serviceType: "newborn" },
    { id: "sitter", serviceType: "newborn", projectName: "6-month sitter session" },
    { id: "cake", serviceType: "newborn", projectName: "1-year cake smash" },
  ]);
  expect(firstYear.bump).toEqual(whatToWear("maternity"));
  expect(firstYear.home).toEqual(newborn());
  expect(firstYear.sitter).toEqual(newborn("Milestone Mini"));
  expect(firstYear.cake).toEqual(newborn("Cake Smash"));
  expect(firstYear.sitter).not.toEqual(newborn());

  // The proposal's own tips, whichever session the project was, and only
  // while the one asking is alone on it.
  for (const project of ["proposal", "engagement"]) {
    const sessions = [
      { id: "proposal", serviceType: "engagements-couples", projectName: "Surprise proposal" },
      { id: "engagement", serviceType: "engagements-couples" },
    ].map((s) => (s.id === project ? { ...s, package: "Proposal + Engagement" } : s));
    const alone = tips("Proposal + Engagement", sessions);
    expect(alone.proposal, project).toContain(SURPRISE_TIP);
    expect(alone.engagement, project).toEqual(whatToWear("engagements-couples"));
    expect(tips("Proposal + Engagement", sessions, false).proposal, project).not.toContain(SURPRISE_TIP);
  }
});

test.describe("which email gets a session ready in the weeks before it", () => {
  type Session = Parameters<typeof prepEmailFor>[0];
  const partnerEmail = "sam@example.com";
  const inBooking = (packageName: string | undefined, sessions: Session[]) => {
    const booking = {
      id: "b",
      label: "Booking",
      notes: "",
      createdAt: "2027-01-01T17:00:00Z",
      ...(packageName ? { money: { packageName, payments: [] } } : {}),
    };
    return Object.fromEntries(sessions.map((s) => [s.id, prepEmailFor(s, { booking, sessions })]));
  };

  test("the session prep for a service with tips, and none for one without", () => {
    for (const { slug } of services) {
      const has = (WITH_TIPS as readonly string[]).includes(slug);
      expect(prepEmailFor({ id: "p", serviceType: slug }, null), slug).toBe(has ? "session-prep" : undefined);
    }
    expect(prepEmailFor({ id: "p" }, null)).toBeUndefined();
    // A partner is on most projects, and changes nothing but a proposal's.
    expect(prepEmailFor({ id: "p", serviceType: "family-portraits", partnerEmail }, null)).toBe("session-prep");
  });

  test("the plan for a surprise proposal, and nothing while a partner is on it", () => {
    const proposal = { id: "p", serviceType: "engagements-couples", package: "Surprise Proposal" };
    expect(prepEmailFor(proposal, null)).toBe("surprise-plan");
    expect(prepEmailFor({ ...proposal, partnerEmail: "  " }, null)).toBe("surprise-plan");
    expect(prepEmailFor({ ...proposal, partnerEmail }, null)).toBeUndefined();
    expect(prepEmailFor({ ...proposal, package: "Premium" }, null)).toBe("session-prep");
  });

  test("in a proposal's booking, the proposal gets the plan and the engagement session the ordinary one", () => {
    const BUNDLE = "Proposal + Engagement";
    const proposal: Session = { id: "proposal", serviceType: "engagements-couples", projectName: "Surprise proposal" };
    const engagement: Session = { id: "engagement", serviceType: "engagements-couples" };
    const both = { proposal: "surprise-plan", engagement: "session-prep" };
    // Whichever of them holds the bundle's name as its package.
    expect(inBooking(BUNDLE, [{ ...proposal, package: BUNDLE }, engagement])).toEqual(both);
    expect(inBooking(BUNDLE, [proposal, { ...engagement, package: BUNDLE }])).toEqual(both);
    // The booking's package not given: the names alone still say so.
    expect(inBooking(undefined, [proposal, { ...engagement, package: BUNDLE }])).toEqual(both);
    // The proposal renamed: the place the bundle gives it.
    expect(inBooking(BUNDLE, [{ ...proposal, projectName: "Rock Creek at sunset" }, engagement])).toEqual(both);
    // A partner on the engagement session alone, then on the proposal.
    expect(inBooking(BUNDLE, [proposal, { ...engagement, partnerEmail }])).toEqual(both);
    expect(inBooking(BUNDLE, [{ ...proposal, partnerEmail }, engagement])).toEqual({ ...both, proposal: undefined });
  });

  test("in any other bundle's booking, each session with tips gets the session prep", () => {
    const sessions = [
      { id: "bump", serviceType: "maternity", package: "Maternity + First Year" },
      { id: "home", serviceType: "newborn" },
      { id: "cake", serviceType: "newborn", projectName: "1-year cake smash" },
      { id: "party", serviceType: "family-celebrations" },
    ];
    expect(inBooking("Maternity + First Year", sessions)).toEqual({
      bump: "session-prep",
      home: "session-prep",
      cake: "session-prep",
      party: undefined,
    });
  });
});

const prep = EMAIL_TEMPLATES.find((t) => t.id === "session-prep")!;

test("the session prep email carries the tips and the offer to look at photos on one line, and with no tips says nothing of outfits", () => {
  for (const { slug } of services) {
    const line = outfitLine(slug);
    const email = fillTemplate(prep.body, { whatToWear: line });
    expect(email, slug).toContain("\nIf you'd rather talk it through:\n");
    if ((WITH_TIPS as readonly string[]).includes(slug)) {
      expect(line, slug).toMatch(/^What to wear: .* send me photos and I'll tell you which one I'd pick\.$/);
      expect(line, slug).toContain(whatToWear(slug).join(" "));
      expect(email, slug).toContain(`\n${line}\nWhat to bring:`);
      expect(email.match(/send me photos/g), slug).toHaveLength(1);
      continue;
    }
    expect(line, slug).toBeUndefined();
    expect(email, slug).not.toMatch(/outfit|\bwear\b|whatToWear|send me photos/i);
    expect(email, slug).toMatch(/\nWhere to meet: .*\nWhat to bring: /);
  }
});

test("a Cc takes a surprise proposal's own tips out of the email, an edited line's too, and removing it puts a whole line back", () => {
  const proposal = { packageName: "Surprise Proposal" };
  const keyed = { whatToWear: outfitLine("engagements-couples", { ...proposal, alone: true }) };
  const unkeyed = { whatToWear: outfitLine("engagements-couples", proposal) };
  const fill = (set: typeof keyed) => richFromText(fillTemplate(prep.body, linkTokens(set)), linkRegistry(set));
  const alone = fill(keyed);
  expect(alone).toContain(SURPRISE_TIP);
  const copied = swapOutfitTips(alone, true, keyed, unkeyed);
  expect(copied).toBe(fill(unkeyed));
  expect(copied).not.toContain(SURPRISE_TIP);
  expect(swapOutfitTips(copied, false, keyed, unkeyed)).toBe(alone);

  const edited = alone.replace("Wear shoes you can walk in.", "Bring a warm coat.");
  const kept = swapOutfitTips(edited, true, keyed, unkeyed);
  expect(kept).toBe(edited.replace(`${SURPRISE_TIP} `, ""));
  expect(kept).toContain("Bring a warm coat.");

  // Any other project's two sets say the same, and nothing moves.
  const same = { whatToWear: outfitLine("maternity") };
  expect(swapOutfitTips(fill(same), true, same, same)).toBe(fill(same));
  expect(swapOutfitTips("<p>Nothing to swap.</p>", true, keyed, unkeyed)).toBe("<p>Nothing to swap.</p>");
});

test("a message about clothes is one about what to wear, and an address or a time that suits isn't", () => {
  for (const text of ["What should we wear?", "Two outfits or three?", "Is a white dress ok", "Here are the CLOTHES we're thinking of", "Do shoes matter?"]) {
    expect(asksWhatToWear(text), text).toBe(true);
  }
  for (const text of ["What's the address?", "Friday suits us", "Can we move the date?", "", undefined]) {
    expect(asksWhatToWear(text), String(text)).toBe(false);
  }
});

// Words that would sell something Julian doesn't do. What stays: a headshot
// team's lighting kit and backdrop, an event's photo-booth backdrop, and
// "lifestyle" and editing styles.
const OFFERS = /\b(?:wardrobe|styling|stylists?|styled|props?|sourc(?:e|es|ing)|consult on outfits|coordinate outfits)\b/i;

test("no service on the site offers wardrobe, styling or props", () => {
  for (const s of services.filter((x) => !x.hidden)) {
    const words = [
      s.title,
      s.tagline,
      s.description,
      ...(s.intro ?? []),
      ...(s.guides ?? []).flatMap((g) => [g.question, g.line]),
      s.packagesNote,
      s.pricingNote,
      ...s.packages.flatMap((p) => [p.name, p.tagline, p.honestyNote, ...p.inclusions]),
      ...(s.addOns ?? []).flatMap((a) => [a.name, a.description]),
      ...(s.faqs ?? []).flatMap((f) => [f.question, f.answer]),
    ];
    for (const text of words) if (text) expect(text, s.slug).not.toMatch(OFFERS);
  }
});

test("the pages for people's own photos say to bring outfits, with the same tips the email gives", () => {
  for (const slug of ["maternity", "family-portraits", "portraiture"] as const) {
    const answers = services.find((s) => s.slug === slug)!.faqs!.filter((f) => /\bwear\b/.test(f.question));
    expect(answers.map((f) => f.answer), slug).toEqual([outfitAnswer(slug)]);
    expect(answers[0].answer, slug).toMatch(/^You bring your own outfits\. .*send me photos/);
    for (const tip of whatToWear(slug)) expect(answers[0].answer, slug).toContain(tip);
  }
});

test("every form asks about outfits in the same words, on every package, and none calls it part of one", () => {
  const asked: Record<string, unknown> = {};
  for (const q of Object.values(QUESTIONNAIRES)) {
    for (const f of q.sections.flatMap((s) => s.fields)) {
      expect(f.help ?? "", `${q.slug}: ${f.id}`).not.toMatch(/consult ahead|wardrobe consult|wardrobe guidance/i);
      if (f.id !== "wardrobeHelp") continue;
      expect(f.label, q.slug).toBe("Want a second opinion on your outfits?");
      expect(f.help, q.slug).toMatch(/^You bring your own outfits\. Send me photos/);
      expect(f.showIf, q.slug).toBeUndefined();
      asked[q.slug] = [f.required ?? false, f.options];
    }
  }
  const yesNo = ["Yes", "No", "Not sure yet"];
  expect(asked).toEqual({
    maternity: [true, yesNo],
    newborn: [true, yesNo],
    portraiture: [true, yesNo],
    "corporate-headshots": [true, yesNo],
    "family-portraits": [false, ["Yes please", "I've got it handled"]],
  });
});

test("the call guides ask what they'll wear and offer no styling", () => {
  const point = "Outfits are theirs to bring. If they ask, offer to look at photos of them a week before.";
  for (const [slug, id, ask] of [
    ["maternity", "wardrobe-help", "Do you have an idea of what you'll wear?"],
    ["engagements-couples", "outfits", "How many outfits are you thinking?"],
  ] as const) {
    const section = discoveryGuide(slug).sections.find((s) => s.questions?.some((q) => q.id === id));
    expect(section?.questions?.find((q) => q.id === id)?.ask, slug).toBe(ask);
    expect(section?.say, slug).toEqual([point]);
  }
  for (const s of services) expect(JSON.stringify(discoveryGuide(s.slug)), s.slug).not.toMatch(/styling help|outfits and styling/i);
});

// The fewest photos a session of each length promises.
const LEAST_PHOTOS: Record<string, number> = {
  "30 minutes": 25,
  "45 minutes": 40,
  "60 minutes": 50,
  "1 hour": 50,
  "75 minutes": 60,
  "90 minutes": 75,
  "2 hours": 100,
};

test("portrait sessions promise photos by their length", () => {
  for (const slug of ["maternity", "family-portraits", "portraiture", "engagements-couples", "graduation", "pet"]) {
    for (const p of services.find((s) => s.slug === slug)!.packages) {
      const count = Number(p.inclusions.join("\n").match(/(\d+)\+ edited photos/)?.[1]);
      const least = LEAST_PHOTOS[p.duration ?? ""];
      expect(least, `${slug}: ${p.name}, ${p.duration}`).toBeTruthy();
      expect(count, `${slug}: ${p.name}`).toBeGreaterThanOrEqual(least);
    }
  }
});
