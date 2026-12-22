import { test, expect } from "@playwright/test";
import { pickVoiceSamples, redactForStyle, samplesThatFit, voiceSection } from "../../src/lib/ai/voice-samples";

// The drafter learns Julian's voice from emails he sent other clients; these
// check that nothing identifying another client survives into the prompt. A
// sent email's text names each link by its words with its address beside
// them (textOf in src/lib/rich-text.ts), and a sample keeps the words alone.

test("redacts names, addresses, links and phone numbers", () => {
  const text = [
    "Hi Avery and Sam,",
    "",
    "Great to see you both at Meridian Hill. Call me at (703) 555-1234 or write to avery@example.com.",
    "Your gallery: https://gallery.example.com/avery-sam",
    "The venue's page is https://venue.example.com/meridian if you need it.",
    "",
    "Julian",
  ].join("\n");
  const out = redactForStyle(text, ["Avery Example", "Sam Smith"]);
  expect(out).toContain("Hi [name],");
  expect(out).not.toMatch(/Avery|Sam\b|555-1234|example\.com|https?:/);
  expect(out).toContain("[phone]");
  expect(out).toContain("[email]");
  // An address on its own in a sentence still reads "[link]".
  expect(out).toContain("The venue's page is [link] if you need it.");
  expect(out).toContain("Meridian Hill"); // places aren't names on file; the prompt forbids copying facts
});

test("a sample from a sent email's text keeps each link's words and drops its address: 'words (url)' and a line ending ': url'", () => {
  const text = [
    "Hi Avery,",
    "",
    "Here's your proposal (https://docs.example.com/proposal.pdf).",
    "Have a look at a gallery of my work (https://site.example/portfolio/weddings) before we talk.",
    "",
    "I keep everything in one place for you. Here it is:",
    "Your client portal: https://site.example/portal/projects/1",
    "",
    "And the questionnaire is here: https://site.example/questionnaire/weddings?project=1&key=abc",
    "",
    "Julian",
  ].join("\n");
  expect(redactForStyle(text, ["Avery Example"])).toBe(
    [
      "Hi [name],",
      "",
      "Here's your proposal.",
      "Have a look at a gallery of my work before we talk.",
      "",
      "I keep everything in one place for you. Here it is:",
      "Your client portal",
      "",
      "And the questionnaire is here",
      "",
      "Julian",
    ].join("\n"),
  );
});

test("keeps up to three substantial samples, trimmed", () => {
  const long = "Thanks for the call today. ".repeat(60);
  const rows = [
    { bodyText: "Too short.", names: [] },
    { bodyText: long, names: [] },
    { bodyText: long, names: [] },
    { bodyText: long, names: [] },
    { bodyText: long, names: [] },
  ];
  const samples = pickVoiceSamples(rows);
  expect(samples).toHaveLength(3);
  for (const s of samples) expect(s.length).toBeLessThanOrEqual(400);
});

test("a request over its limit goes with fewer samples, the last dropped first, and with none when even one is too many", () => {
  const samples = ["one", "two", "three"];
  // A request of 100 characters and 10 for each sample.
  const size = (kept: string[]) => 100 + kept.length * 10;
  expect(samplesThatFit(samples, size, 130)).toEqual(samples);
  expect(samplesThatFit(samples, size, 129)).toEqual(["one", "two"]);
  expect(samplesThatFit(samples, size, 110)).toEqual(["one"]);
  expect(samplesThatFit(samples, size, 99)).toEqual([]);
  expect(samplesThatFit([], size, 50)).toEqual([]);
});

test("adds no prompt section before there's any history", () => {
  expect(voiceSection([])).toEqual([]);
  expect(voiceSection(["Hi [name],\n\nThanks.\n\nJulian"]).join("\n")).toContain("<example 1>");
});
