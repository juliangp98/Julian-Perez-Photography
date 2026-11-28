import { test, expect } from "@playwright/test";
import { capReached, inquiryProblem, INQUIRY_CAP, type InquiryCandidate } from "../../src/lib/email/inquiry-filter";

// Whether an email to julian@ from someone on no project starts a new
// inquiry (src/lib/email/inquiry-filter.ts): strict, since a miss only leaves
// it in Gmail. Pure.

const JULIAN = "julian@julianperezphotography.com";
const base: InquiryCandidate = {
  verified: true,
  subject: "Photography",
  recipients: [JULIAN],
  studio: [JULIAN],
  text: "Hi Julian, are you available for our wedding next June?",
};
const problem = (over: Partial<InquiryCandidate>) => inquiryProblem({ ...base, ...over });

test("a real inquiry passes, in English or Spanish, and whatever words sit inside others", () => {
  expect(problem({})).toBeNull();
  expect(problem({ text: "I saw your website and would love to book a family session this spring." })).toBeNull();
  expect(problem({ text: "Deseo información para una sesión de fotos" })).toBeNull();
  expect(problem({ text: "Fotos de nuestra boda en el museo, por favor." })).toBeNull();
  expect(problem({ text: "Sesion de fotos en el paseo, ¿qué precio tiene?" })).toBeNull();
  expect(problem({ text: "We're planning a trip to Seoul and want photos first." })).toBeNull();
});

test("each problem, in order", () => {
  expect(problem({ verified: false })).toBe("unverified");
  expect(problem({ inReplyTo: "<a@b>" })).toBe("reply");
  expect(problem({ references: "<a@b>" })).toBe("reply");
  expect(problem({ subject: "Re: your wedding photos" })).toBe("reply");
  expect(problem({ subject: "AW: Fotos" })).toBe("reply");
  expect(problem({ recipients: ["someone@else.com"] })).toBe("not-addressed");
  expect(problem({ recipients: [JULIAN, "a@x.com", "b@x.com", "c@x.com", "d@x.com", "e@x.com"] })).toBe("not-addressed");
  expect(problem({ text: "Wedding?" })).toBe("no-text");
  expect(problem({ text: `Wedding photos: ${Array.from({ length: 6 }, (_, i) => `https://x.test/${i}`).join(" ")}` })).toBe("links");
  expect(problem({ text: "We offer SEO services to wedding photographers." })).toBe("pitch");
  expect(problem({ text: "Our photo editing services and clipping path work for photographers." })).toBe("pitch");
  expect(problem({ subject: "Hello", text: "Quick question for you about something unrelated here." })).toBe(
    "not-photography",
  );
});

test("the day's cap", () => {
  expect(INQUIRY_CAP).toBe(5);
  expect(capReached(4)).toBe(false);
  expect(capReached(5)).toBe(true);
});
