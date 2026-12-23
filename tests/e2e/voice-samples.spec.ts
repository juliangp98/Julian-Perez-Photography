import { test, expect } from "@playwright/test";
import { ownWords, withoutQuotes } from "../../src/lib/ai/own-words";
import { VOICE_KINDS, voiceKindOf } from "../../src/lib/ai/voice-kinds";
import {
  exampleOf,
  fitExtras,
  pickVoiceSamples,
  readsAsEnglish,
  redactForStyle,
  shortened,
  voiceSection,
  type RequestExtras,
  type VoiceRow,
} from "../../src/lib/ai/voice-samples";
import { EMAIL_TEMPLATES, FILM_NEXT, QUESTIONNAIRE_NUDGE } from "../../src/lib/email/email-pipeline";
import { FOR_WHOLE_BOOKING, LINK_WORDS } from "../../src/lib/labels";

// The drafter learns Julian's voice from emails he sent other clients. These
// check, without a server, that nothing identifying another client survives
// into the prompt (redactForStyle), that only his own sentences count, never a
// template's or an AI draft's (ownWords), that the closest emails are picked,
// and what a request over its limit gives up first (fitExtras).

const body = (id: string) => EMAIL_TEMPLATES.find((t) => t.id === id)!.body;

// A template as it goes once its tokens and brackets are filled in.
const filled = (template: string) =>
  template
    .replace(/\{\{firstName\}\}/g, "Avery")
    .replace(/\{\{eventDate\}\}/g, "Saturday, June 14, 2098")
    .replace(/\{\{venue\}\}/g, "Example Gardens")
    .replace(/\{\{questionnaireNudge\}\}/g, `${QUESTIONNAIRE_NUDGE.keyed} your questionnaire (https://site.example/q)`)
    .replace(/\{\{filmNext\}\}/g, FILM_NEXT)
    .replace(/\{\{(making|makingProject)\}\}/g, "making")
    .replace(/\{\{deliverables\}\}/g, "photos and film")
    .replace(/\{\{\w*Url\}\}/g, "Your link: https://site.example/x")
    .replace(/\{\{\w+\}\}/g, "Alpha Beta")
    .replace(/\[[^\]]+\]/g, "Rose Garden at 4pm");

const MINE = "I walked past the garden this morning and the tulips are finally out, so bring shoes you don't mind getting muddy!";

test.describe("what an example gives away", () => {
  test("names, places, dates, prices, addresses, links and phone numbers all go", () => {
    const text = [
      "Hi Avery and Sam,",
      "",
      "Great to see you both at Example Hill on Saturday, June 14 at 4:30pm. The Signature is $3,400.",
      "Call me at (703) 555-1234 or write to avery@example.com.",
      "Your gallery: https://gallery.example.com/avery-sam",
      "The venue's page is https://venue.example.com/hill, and theirs is somevideo.com if you need it.",
      "",
      "Thanks,",
      "Julian Example",
    ].join("\n");
    const out = redactForStyle(text, ["Avery Example", "Sam Smith"]);
    expect(out).toContain("Hi [name],");
    expect(out).toContain("Great to see you both at [name] on [detail].");
    expect(out).not.toMatch(/Avery|Sam\b|Example|Signature|June|3,400|4:30|555-1234|\.com|https?:/);
    expect(out).toContain("[phone]");
    expect(out).toContain("[email]");
    expect(out).toContain("The venue's page is [link]");
    // His own surname is his sign-off, not a client's name.
    expect(out.endsWith("Thanks,\nJulian")).toBe(true);
    // Nothing is left for a second pass to change.
    expect(redactForStyle(out, ["Avery Example", "Sam Smith"])).toBe(out);
  });

  test("common openers stay where a sentence begins, and a client named like one goes where it names them", () => {
    const names = ["Hope Example", "Will Example"];
    expect(redactForStyle("Hope you've been well! Will you be there? I'm glad.", names)).toBe(
      "Hope you've been well! Will you be there? I'm glad.",
    );
    expect(redactForStyle("I spoke with Hope and Will today.", names)).toBe("I spoke with [name] and [name] today.");
    expect(redactForStyle("• Do you have a planner?\n• Are you both free?")).toBe("• Do you have a planner?\n• Are you both free?");
    // A name nobody has on file still goes, first in a sentence too.
    expect(redactForStyle("Rowan said yes. Thanks to Rowan's mom.")).toBe("[name] said yes. Thanks to [name]'s mom.");
  });

  test("an email that mentions a password or a code teaches nothing, however it's put", () => {
    for (const text of [
      "The password is sunflower, all lower case.",
      "Passwords:\ngallery is sunflower\nfilm is marigold",
      "Password:\n\nsunflower,",
      "Here is the password for the gallery.\nsunflower patch",
      "Use sunflower when it asks. That's the password.",
      "It needs the pin code that I set, which is sunflower2098.",
      "PIN sunflower",
      "pass: sunflower",
      "keyword: sunflower",
      "The gallery code is sunflower.",
      "Your access key is sunflower.",
      "Your log in is averysam",
      "Your login is sunflower.",
      "La contraseña es sunflower.",
    ]) {
      const sent = `Hi Avery,\n\n${MINE}\n\n${text}\n\nThanks,\nJulian`;
      expect(exampleOf({ text: sent, names: [] }), text).toBeNull();
      expect(ownWords(sent, {}), text).toEqual({ ownText: "" });
      // With the line that says so an AI draft's, and only the password his.
      const draft = `Hi Avery,\n\n${text.replace(/sunflower|marigold|averysam/g, "[password]")}\n\nThanks,\nJulian`;
      expect(ownWords(sent, { drafts: [draft], aiDrafted: true }).ownText, text).toBe("");
    }
    // One the client quoted back isn't his email's.
    const quoting = `${MINE}\n\nOn Tue, Jun 10, 2098 at 9:00 AM Avery Example <avery@example.com> wrote:\n> What's the password?`;
    expect(ownWords(quoting, {}).ownText).toBe(MINE);
    const kept = `${MINE} The dress code is up to you, I'll pin the flowers on, and you can log in to your portal any time.`;
    expect(exampleOf({ text: kept, names: [] })).toBe(kept);
  });

  test("a name on file or in the greeting goes in lower case too", () => {
    const text = "hey avery\n\nThanks so much for sending that over, avery. Tell sam I said hi.";
    expect(redactForStyle(text, ["Avery Example", "Sam Smith"])).toBe(
      "hey [name]\n\nThanks so much for sending that over, [name]. [name] I said hi.",
    );
    // A pasted email has nobody on file but whoever it greets.
    expect(redactForStyle("Hi avery and sam, so good to meet you. i think sam had it right.")).toBe(
      "Hi [name], so good to meet you. i think [name] had it right.",
    );
    expect(redactForStyle("Hi Avery and sam \u2014 so good to see you.")).toMatch(/^Hi \[name\] \u2014 so good/);
    for (const nobody of ["Hi both,\n\nHi there, everyone.", "Hi you two,\n\nThe two of you were great.", "Hi sorry for the delay,\n\nThe delay was mine."]) {
      expect(redactForStyle(nobody)).toBe(nobody);
    }
  });

  test("a name on file goes with an accent, an ending or a hyphen, or run together with another", () => {
    const names = ["Anne-Marie Nakamura", "José Smith"];
    for (const [text, out] of [
      ["i met anne-marie there.", "i met [name] there."],
      ["jose picked it, and jose\u0301 agreed.", "[name] picked it, and [name] agreed."],
      ["the nakamuras loved it.", "the [name] loved it."],
      ["i think nakamura'll be early.", "i think [name]'ll be early."],
      ["it's under joseandnakamura on the list.", "it's under [name] on the list."],
      ["You can tag me with #josemeetsanne if you post.", "You can tag me with [name] if you post."],
    ]) {
      expect(redactForStyle(text, names), text).toBe(out);
    }
  });

  test("words in capitals for emphasis and common openers aren't names", () => {
    const text = "I'm SO excited, THANK YOU for this! He said yes. Everyone was there. Should we start at noon?\n\nP.S. She loved it.";
    expect(redactForStyle(text)).toBe(text);
  });

  test("a long paste of line breaks and brackets is read quickly", () => {
    const start = performance.now();
    redactForStyle(`${"\n(".repeat(4000)}${"Word and more ".repeat(150)}`);
    ownWords(`${"\n(".repeat(4000)}${"Word and more ".repeat(150)}`, {});
    expect(performance.now() - start).toBeLessThan(1000);
  });

  test("a client named like a common word goes where a sentence opens with the name", () => {
    const names = ["Hope Long", "Will Best"];
    expect(redactForStyle("Best said yes.", names)).toBe("[name] said yes.");
    const out = redactForStyle("Will mentioned you wanted more family photos. Hope said the same. Will you two be there? i hope so.", names);
    expect(out).toBe("[name] mentioned you wanted more family photos. [name] said the same. Will you two be there? i hope so.");
  });

  test("handles, any web address, what a bracket holds, and dates in lower case go", () => {
    expect(redactForStyle("I tagged you both, it's @averyandsam_2098 right?")).toBe("I tagged you both, it's [name] right?");
    for (const site of ["averyandsam.wedding", "smith.co.uk/us", "averysam.zola.wedding/registry", "bit.ly/3xYz"]) {
      expect(redactForStyle(`I found your site at ${site} and it's lovely.`), site).toBe("I found your site at [link] and it's lovely.");
    }
    expect(redactForStyle("Quick note [Avery Smith, call her June 14] before we start.")).not.toMatch(/Avery|Smith|June|14/);
    expect(redactForStyle("Let's do friday, or the last week of september.")).not.toMatch(/friday|september/);
    // Words that are dates only with a capital.
    expect(redactForStyle("It may rain, but the sun will be out by then.")).toBe("It may rain, but the sun will be out by then.");
  });

  test("each link keeps its words and drops its address: 'words (url)' and a line ending ': url'", () => {
    const text = [
      "Hi Avery,",
      "",
      "Here's your proposal (https://docs.example.com/proposal.pdf).",
      "",
      "I keep everything in one place for you. Here it is:",
      "Your client portal: https://site.example/portal/projects/1",
      "",
      "Julian",
    ].join("\n");
    expect(redactForStyle(text, ["Avery Example"])).toBe(
      ["Hi [name],", "", "Here's your proposal.", "", "I keep everything in one place for you. Here it is:", "Your client portal", "", "Julian"].join("\n"),
    );
  });
});

test.describe("which words are his", () => {
  // What the site writes into any template, as measure-sent.ts passes it.
  const site = { lines: [...Object.values(QUESTIONNAIRE_NUDGE), FOR_WHOLE_BOOKING, FILM_NEXT, "Pay by Zelle."], linkWords: Object.values(LINK_WORDS) };
  const templates = EMAIL_TEMPLATES.map((t) => t.body);

  test("the contract email teaches nothing with its links as long as Square's are, and nor does the payment reminder", () => {
    const square = `https://app.squareup.example/pay-invoice/${"a1b2c3d4".repeat(8)}`;
    for (const id of ["contract-deposit", "payment-reminder"]) {
      for (const retainer of ["30% retainer", `retainer of $500 ${FOR_WHOLE_BOOKING}`, `retainer ${FOR_WHOLE_BOOKING}`]) {
        const sent = filled(
          body(id)
            .replace("{{contractUrl}}", `the agreement (${square})`)
            .replace("{{invoiceUrl}}", `your invoice (${square})`)
            .replace("{{retainer}}", retainer)
            .replace("{{paymentInstructions}}", "Pay by Zelle.")
            .replace("{{paymentSchedule}}", "- Balance: $1,200, due June 14, 2098"),
        );
        // From Compose, copied into Gmail, and with Gmail's wraps before each link.
        expect(ownWords(sent, { template: body(id), ...site }).ownText, `${id} ${retainer}`).toBe("");
        expect(ownWords(sent, { templates, ...site }).ownText, `${id} ${retainer}`).toBe("");
        expect(ownWords(sent.replaceAll(" (https", "\n(https"), { templates, ...site }).ownText, `${id} ${retainer}`).toBe("");
      }
    }
  });

  test("a template's optional sentence is still the template's once only its brackets are gone", () => {
    for (const id of ["not-available", "sneak-peek"]) {
      const sent = body(id)
        .replace(/\{\{firstName\}\}/g, "Avery")
        .replace(/\{\{\w+\}\}/g, "Your link: https://site.example/x")
        .replace(/\[(?:Optional: )?([^\]]+)\]/g, "$1");
      expect(ownWords(sent, { template: body(id), ...site }).ownText, id).toBe("");
      expect(ownWords(sent.replace("\n\n", `\n\n${MINE}\n\n`), { template: body(id), ...site }).ownText, id).toBe(MINE);
    }
  });

  test("a word or two changed in a template's sentence doesn't make it his", () => {
    const t = body("gallery-delivery");
    const lightly = filled(t).replace(/\bkeep\b/i, "save").replace(/\bjust\b/i, "please");
    expect(lightly).not.toBe(filled(t));
    expect(ownWords(lightly, { template: t, ...site }).ownText).toBe("");
    // A place typed over the one the template filled in is a detail too.
    const place = "The {{venue}} is lovely at that time of day, so let's meet by the front gate.";
    expect(ownWords("The Old Mill is lovely at that time of day, so let's meet by the front gate.", { template: place }).ownText).toBe("");
  });

  test("an email of his own counts whole with a link in it", () => {
    const own = `Hi Avery,\n\n${MINE}\n\nHere's the map (https://maps.example.com/${"x".repeat(80)})\nand the lot fills up early.\n\nThanks,\nJulian`;
    expect(ownWords(own, { templates, ...site }).ownText).toBe(own);
  });

  test("a template sent with only its blanks filled in teaches nothing, and one he added to teaches his sentence alone", () => {
    const { lines } = site;
    for (const t of EMAIL_TEMPLATES) {
      expect(ownWords(filled(t.body), { template: t.body, lines }), t.id).toEqual({ ownText: "" });
      const added = filled(t.body).replace("\n\n", `\n\n${MINE}\n\n`);
      expect(ownWords(added, { template: t.body, lines }).ownText, t.id).toBe(MINE);
      // Copied into Gmail, nothing says which template it was.
      expect(ownWords(filled(t.body), { templates, lines }).ownText, t.id).toBe("");
    }
  });

  test("a film's email teaches nothing with its films and the WeTransfer link filled in, however many films it lists", () => {
    const films = [
      "https://films.example.com/watch?v=abc123",
      "Ceremony: https://films.example.com/ceremony\nWhole day: https://films.example.com/day",
    ];
    for (const id of ["highlight-film", "film-delivery"]) {
      for (const film of films) {
        for (const verb of ["making", "photographing"]) {
          const sent = filled(
            body(id)
              .replace(/\{\{(highlightFilmUrl|filmUrl)\}\}/g, film)
              .replace(/\{\{making\}\}/g, verb)
              .replace("[last day of the WeTransfer link]", "July 14")
              .replace("[WeTransfer link]", "https://we.tl/t-example123"),
          );
          expect(ownWords(sent, { template: body(id), ...site }).ownText, `${id} ${verb}`).toBe("");
          expect(ownWords(sent, { templates, ...site }).ownText, `${id} ${verb}`).toBe("");
          const added = sent.replace("\n\n", `\n\n${MINE}\n\n`);
          expect(ownWords(added, { templates, ...site }).ownText, `${id} ${verb}`).toBe(MINE);
        }
      }
    }
  });

  test("an email he wrote himself counts whole, without what it quotes", () => {
    const own = `Hi Avery,\n\n${MINE}\n\nThanks,\nJulian`;
    const quoted = `${own}\n\nOn Tue, Jun 10, 2098 at 9:00 AM Avery Example <avery@example.com> wrote:\n> What should we wear?`;
    expect(ownWords(own, { templates })).toEqual({ ownText: own });
    expect(ownWords(quoted, { templates })).toEqual({ ownText: own });
    // An answer between the client's lines.
    expect(withoutQuotes("> What should we wear?\nSomething light and layered.\n> And shoes?\nFlat ones.")).toBe(
      "Something light and layered.\nFlat ones.",
    );
  });

  test("an AI draft: untouched it teaches nothing and reads 100% kept, rewritten it teaches his words, cleared it reads 0%", () => {
    const draft = [
      "Hi Avery,",
      "The gallery is ready and I had a great time putting it together for the two of you.",
      "Take your time with it, and tell me which photos you'd like in the album.",
      "Thanks,\nJulian",
    ].join("\n\n");
    const starts = { drafts: ["An older draft about the timeline and the parking.", draft], aiDrafted: true };
    expect(ownWords(draft, starts)).toEqual({ ownText: "", keptShare: 100 });

    const rewritten = ownWords(draft.replace(/Take your time.*album\./, MINE), starts);
    expect(rewritten.ownText).toBe(MINE);
    expect(rewritten.keptShare).toBeGreaterThan(40);
    expect(rewritten.keptShare).toBeLessThan(80);

    expect(ownWords(MINE, starts)).toEqual({ ownText: MINE, keptShare: 0 });
    // The same draft copied into Gmail: found by how much of it is there.
    expect(ownWords(draft, { drafts: [draft] })).toEqual({ ownText: "", keptShare: 100 });
    expect(ownWords(MINE, { drafts: [draft] })).toEqual({ ownText: MINE });
    // Marked as an AI draft with none kept: nothing says which words are his.
    expect(ownWords(MINE, { aiDrafted: true })).toEqual({ ownText: "" });
  });

  test("Gmail's line wraps don't turn a template's sentences into his", () => {
    const wrap = (text: string) => text.replace(/(.{60,76}) (?=\S)/g, "$1\n");
    for (const id of ["inquiry-reply", "week-of", "contract-deposit"]) {
      const sent = wrap(filled(body(id)).replace("\n\n", `\n\n${MINE}\n\n`));
      expect(ownWords(sent, { templates, lines: Object.values(QUESTIONNAIRE_NUDGE) }).ownText, id).toBe(MINE);
    }
  });

  test("a template copied into Gmail, which writes a link as 'words <url>', teaches nothing", () => {
    const wrap = (text: string) => text.replace(/(.{60,76}) (?=\S)/g, "$1\n");
    for (const t of EMAIL_TEMPLATES) {
      for (const long of ["", "x".repeat(120)]) {
        const gmail = filled(t.body)
          .replace(/ \((https?:\/\/[^)\s]+)\)/g, ` <$1${long}>`)
          .replace(/: (https?:\/\/\S+)/g, ` <$1${long}>`);
        for (const sent of [gmail, wrap(gmail)]) {
          expect(ownWords(sent, { templates, ...site }).ownText, `${t.id} ${long.length}`).toBe("");
        }
      }
    }
  });

  test("lines he wrote stay on their own lines", () => {
    const list = "What I'd wear if I were you:\nSomething light that moves in the wind.\nShoes you can walk across a field in.";
    expect(ownWords(filled(body("inquiry-reply")).replace("\n\n", `\n\n${list}\n\n`), { template: body("inquiry-reply"), ...site }).ownText).toBe(list);
  });
});

test.describe("which emails a draft sees", () => {
  const text = (tag: string) => `${tag} for the call today, it was good to hear what you two have planned. `.repeat(3).trim();
  const row = (id: string, over: Partial<VoiceRow> = {}): VoiceRow => ({ id, source: "sent", text: text("thanks"), names: [], ...over });

  test("every template has a kind, and a reply is its own", () => {
    for (const t of EMAIL_TEMPLATES) expect(voiceKindOf(t.id), t.id).toBeTruthy();
    expect(voiceKindOf(undefined)).toBe("reply");
    expect(voiceKindOf("no-such-template")).toBeUndefined();
    const stages = VOICE_KINDS.flatMap((k) => [...k.stages] as string[]);
    expect(new Set(stages).size).toBe(stages.length);
  });

  test("the same template first, then the same kind, then the newest, three at most", () => {
    const rows = [
      row("a", { template: "week-of", text: text("newest") }),
      row("b", { text: text("reply") }),
      row("c", { source: "added", kind: voiceKindOf("inquiry-reply"), text: text("kind") }),
      row("d", { template: "inquiry-reply", text: text("template") }),
    ];
    const first = (picked: string[]) => picked.map((s) => s.split(" ")[0]);
    expect(first(pickVoiceSamples(rows, "inquiry-reply"))).toEqual(["template", "kind", "newest"]);
    expect(first(pickVoiceSamples(rows))).toEqual(["reply", "newest", "kind"]);
  });

  test("one too short, or not in English, is left out", () => {
    const spanish = "Muchas gracias por la reunión de hoy, me encantó conocer los planes que tienen para la boda y las fotos con la familia. ";
    expect(readsAsEnglish(spanish)).toBe(false);
    // One with too little left once its details are out takes no place.
    const listed = "Avery, Sam, Example Hill, June 14, 4:30pm. ".repeat(6);
    expect(exampleOf({ text: listed, names: ["Avery Example", "Sam Smith"] })).toBeNull();
    expect(pickVoiceSamples([row("a", { text: "Too short." }), row("b", { text: spanish.repeat(2) }), row("c", { text: listed })])).toEqual([]);
  });

  test("a long one keeps its opening and its close, cut where sentences end", () => {
    const long = `Hi [name],\n\n${"Thanks for the call today, it was a good one. ".repeat(40)}\n\nTell me what you think of the plan.\n\nThanks,\nJulian`;
    const out = shortened(long);
    expect(out.length).toBeLessThanOrEqual(400);
    expect(out.startsWith("Hi [name],\n\nThanks for the call today")).toBe(true);
    expect(out).toContain("a good one. …\n");
    expect(out.endsWith("Tell me what you think of the plan.\n\nThanks,\nJulian")).toBe(true);
    expect(shortened("Short enough.")).toBe("Short enough.");
  });

  test("adds no prompt section before there's any history", () => {
    expect(voiceSection([])).toEqual([]);
    expect(voiceSection(["Hi [name],\n\nThanks.\n\nJulian"]).join("\n")).toContain("<example 1>");
  });
});

test("a request over its limit gives up the third example, the second, the extra pages, then most of the last example, then all of it", () => {
  const samples = ["a", "b", "c"].map((tag) => `${tag} ${"some words here and there. ".repeat(14)}`.trim());
  // 1,000 characters without extras, and 300 for the pages.
  const size = (e: RequestExtras) => 1000 + e.samples.join("").length + (e.morePages ? 300 : 0);
  const each = samples[0].length;
  expect(fitExtras(samples, size, 1300 + 3 * each)).toEqual({ samples, morePages: true });
  expect(fitExtras(samples, size, 1299 + 3 * each)).toEqual({ samples: samples.slice(0, 2), morePages: true });
  expect(fitExtras(samples, size, 1299 + 2 * each)).toEqual({ samples: samples.slice(0, 1), morePages: true });
  expect(fitExtras(samples, size, 1299 + each)).toEqual({ samples: samples.slice(0, 1), morePages: false });
  const short = fitExtras(samples, size, 999 + each);
  expect(short.morePages).toBe(false);
  expect(short.samples).toHaveLength(1);
  expect(short.samples[0].length).toBeLessThanOrEqual(200);
  expect(fitExtras(samples, size, 1000)).toEqual({ samples: [], morePages: false });
  // With no examples yet, only the pages can go.
  expect(fitExtras([], size, 1300)).toEqual({ samples: [], morePages: true });
  expect(fitExtras([], size, 1299)).toEqual({ samples: [], morePages: false });
});
