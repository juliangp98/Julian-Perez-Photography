import { test, expect } from "@playwright/test";
import {
  CC_MAX,
  isCouple,
  isStudioAddress,
  PEOPLE_REFUSALS,
  peopleRefusal,
  personFor,
  pgTextArray,
  projectPeople,
  rankOwned,
  threadRecipients,
  type PeopleRecord,
} from "../../src/lib/project-people";
import { addressed } from "../../src/lib/email/addressing";
import { plainAddress, withoutSignInTokens } from "../../src/lib/email/inbound";
import { recipientLabels } from "../../src/lib/message-visibility";
import { withoutFormKey } from "../../src/lib/project-links";
import { clientProjectLabel } from "../../src/lib/project-name";
import { missingFunction } from "../../src/lib/missing-column";

// The pure tables behind the people on a project (the partner and the Cc
// list): who an address is, why one can't be saved, whether it's the
// studio's own, who an email to the couple goes to, how a send is addressed,
// how each row's To and Cc line reads, and the helpers that keep addresses,
// form keys and sign-in tokens where they belong. No browser, no server, no
// store.

const CLIENT = "avery@example.com";
const PARTNER = "jordan@example.com";
const PLANNER = "planner@plans.example.test";
const PHOTOGRAPHER = "sam@shooters.example.test";
const STUDIO = {
  addresses: ["julian@studio.example.test", "noreply@studio.example.test", "julian@personal.example.test"],
  domains: ["studio.example.test", "in.example.test"],
};
const PROJECT: PeopleRecord = {
  email: CLIENT,
  clientName: "Avery Example",
  partnerEmail: PARTNER,
  partnerName: "Jordan Lane",
  ccEmails: [PLANNER],
  collaborators: [{ email: PHOTOGRAPHER, name: "Sam Lee" }],
  collaboratorEmails: [PHOTOGRAPHER],
};

const saved: Record<string, string | undefined> = {};
test.beforeAll(() => {
  saved.RESEND_INBOUND_DOMAIN = process.env.RESEND_INBOUND_DOMAIN;
  process.env.RESEND_INBOUND_DOMAIN = "in.example.test";
});
test.afterAll(() => {
  if (saved.RESEND_INBOUND_DOMAIN === undefined) delete process.env.RESEND_INBOUND_DOMAIN;
  else process.env.RESEND_INBOUND_DOMAIN = saved.RESEND_INBOUND_DOMAIN;
});

test.describe("the people on a project", () => {
  test("read from the record: the partner only with an address, the Cc list bare and once each", () => {
    expect(projectPeople(PROJECT)).toEqual({
      client: { email: CLIENT, name: "Avery Example" },
      partner: { email: PARTNER, name: "Jordan Lane" },
      cc: [PLANNER],
      photographers: [{ email: PHOTOGRAPHER, name: "Sam Lee" }],
    });
    expect(projectPeople({ email: CLIENT, partnerName: "Jordan Lane", ccEmails: [" Planner@Plans.example.test ", PLANNER, ""] })).toEqual({
      client: { email: CLIENT },
      cc: [PLANNER],
      photographers: [],
    });
    // A read from before the people columns: the client and photographers alone.
    expect(projectPeople({ email: CLIENT, collaborators: [{ email: PHOTOGRAPHER }] })).toEqual({
      client: { email: CLIENT },
      cc: [],
      photographers: [{ email: PHOTOGRAPHER }],
    });
  });

  test("who an address is: client, partner, second photographer, Cc, in that order", () => {
    const people = projectPeople(PROJECT);
    expect(personFor(CLIENT, people)).toBe("client");
    expect(personFor(`Jordan <${PARTNER.toUpperCase()}>`, people)).toBe("partner");
    expect(personFor(` ${PHOTOGRAPHER} `, people)).toBe("photographer");
    expect(personFor(PLANNER, people)).toBe("cc");
    expect(personFor("events@venue.test", people)).toBeUndefined();
    expect(personFor("", people)).toBeUndefined();
    expect(personFor(undefined, people)).toBeUndefined();
    // An older row that gives one address two roles reads it by the order.
    const overlapping = projectPeople({
      email: CLIENT,
      partnerEmail: CLIENT,
      ccEmails: [PARTNER, PHOTOGRAPHER],
      collaborators: [{ email: PARTNER }, { email: PHOTOGRAPHER }],
    });
    expect(personFor(CLIENT, overlapping)).toBe("client");
    expect(personFor(PHOTOGRAPHER, overlapping)).toBe("photographer");
    expect(personFor(PARTNER, { ...projectPeople(PROJECT), photographers: [{ email: PARTNER }] })).toBe("partner");
    expect(isCouple(PARTNER, people)).toBe(true);
    expect(isCouple(PLANNER, people)).toBe(false);
    // A project with no client email: a blank address is nobody.
    expect(personFor("", projectPeople({}))).toBeUndefined();
  });
});

test.describe("why an address can't be saved", () => {
  const refusal = (
    address: string,
    role: "partner" | "cc",
    project: PeopleRecord = PROJECT,
    opts: { count?: boolean; photographer?: boolean } = {},
  ) => peopleRefusal(address, role, project, STUDIO, opts);

  test("not one plain address", () => {
    for (const address of ['"Sam" <sam@x.test>', "Sam <sam@x.test>", "a,b@x.test", "a b@x.test", "sam", "sam@x", "", "a;b@x.test", "x(y)@x.test"]) {
      expect(refusal(address, "partner"), address).toBe(PEOPLE_REFUSALS.notPlain);
      expect(refusal(address, "cc"), address).toBe(PEOPLE_REFUSALS.notPlain);
    }
    expect(PEOPLE_REFUSALS.notPlain).toBe("Enter one email address, like name@example.com.");
  });

  test("no client email yet", () => {
    expect(refusal("new@x.test", "partner", { ...PROJECT, email: "" })).toBe("Add the client's email first.");
    expect(refusal("new@x.test", "cc", { ...PROJECT, email: undefined })).toBe("Add the client's email first.");
  });

  test("the client's own, the partner's, the Cc list's and a second photographer's, in any case or spacing", () => {
    for (const variant of [CLIENT, ` ${CLIENT.toUpperCase()} `, "Avery@Example.com"]) {
      expect(refusal(variant, "partner"), variant).toBe("That's the client's own address.");
      expect(refusal(variant, "cc"), variant).toBe("That's the client's own address.");
    }
    for (const variant of [PARTNER, ` ${PARTNER.toUpperCase()}`]) {
      expect(refusal(variant, "cc"), variant).toBe("That's the partner's address. Take it off there first.");
      // The partner saved again: no refusal; saving it changes nothing.
      expect(refusal(variant, "partner"), variant).toBeNull();
    }
    for (const variant of [PLANNER, ` ${PLANNER.toUpperCase()} `]) {
      expect(refusal(variant, "partner"), variant).toBe("That address is on the Cc list. Take it off there first.");
      expect(refusal(variant, "cc"), variant).toBeNull();
    }
    for (const variant of [PHOTOGRAPHER, PHOTOGRAPHER.toUpperCase()]) {
      expect(refusal(variant, "partner"), variant).toBe("They have access as a second photographer. Take them off there first.");
      expect(refusal(variant, "cc"), variant).toBe("They have access as a second photographer. Take them off there first.");
    }
    // Compose's own Cc may copy a photographer once.
    expect(refusal(PHOTOGRAPHER, "cc", PROJECT, { photographer: false })).toBeNull();
  });

  test("the studio's own addresses, its domains and the inbound domain", () => {
    for (const address of [
      "julian@studio.example.test",
      "NOREPLY@studio.example.test",
      "julian@personal.example.test",
      "someone@studio.example.test",
      "reply+abc123@in.example.test",
    ]) {
      expect(refusal(address, "partner"), address).toBe("That's one of the studio's own addresses.");
      expect(refusal(address, "cc"), address).toBe("That's one of the studio's own addresses.");
    }
    // Another address at the personal address's domain is no one's.
    expect(refusal("friend@personal.example.test", "cc")).toBeNull();
  });

  test("whether an address is the studio's own: its addresses and its whole domains, in any case", () => {
    // One of its addresses, in any case or spacing, bare or with a name.
    for (const address of ["julian@studio.example.test", " JULIAN@Personal.Example.test ", "Julian Perez <NoReply@Studio.example.test>"]) {
      expect(isStudioAddress(address, STUDIO), address).toBe(true);
    }
    // Any address on a studio domain or the inbound domain.
    for (const address of ["someone@studio.example.test", "Someone@STUDIO.Example.Test", "reply+abc123@in.example.test"]) {
      expect(isStudioAddress(address, STUDIO), address).toBe(true);
    }
    // A domain saved in capitals still matches.
    expect(isStudioAddress("someone@studio.example.test", { addresses: [], domains: ["Studio.Example.TEST"] })).toBe(true);
    // A subdomain that isn't the studio's, a domain that only ends like one,
    // the personal address's domain, an outside address, and no address.
    for (const address of [
      "someone@mail.studio.example.test",
      "someone@notstudio.example.test",
      "friend@personal.example.test",
      "events@venue.test",
      "studio.example.test",
      "",
    ]) {
      expect(isStudioAddress(address, STUDIO), address).toBe(false);
    }
    expect(isStudioAddress(undefined, STUDIO)).toBe(false);
    expect(isStudioAddress(null, STUDIO)).toBe(false);
  });

  test("a sixth on the Cc list", () => {
    const full = { ...PROJECT, ccEmails: [1, 2, 3, 4, 5].map((i) => `cc${i}@plans.example.test`) };
    expect(CC_MAX).toBe(5);
    expect(refusal("cc6@plans.example.test", "cc", full)).toBe("The Cc list holds up to 5 addresses.");
    // One already on a full list, the partner, or the send's own Cc (which the body caps).
    expect(refusal("cc3@plans.example.test", "cc", full)).toBeNull();
    expect(refusal("new@x.test", "partner", full)).toBeNull();
    expect(refusal("cc6@plans.example.test", "cc", full, { count: false })).toBeNull();
  });

  test("an address that is no one's can be saved", () => {
    expect(refusal("new.person@example.org", "partner")).toBeNull();
    expect(refusal(" New.Person@Example.org ", "cc")).toBeNull();
  });
});

test.describe("who an email to the couple goes to", () => {
  const people = projectPeople(PROJECT);

  test("To the client, then the partner; Cc the saved list", () => {
    expect(threadRecipients(projectPeople({ email: CLIENT }))).toEqual({ to: [CLIENT], cc: [] });
    expect(threadRecipients(people)).toEqual({ to: [CLIENT, PARTNER], cc: [PLANNER] });
    // A partner saved with the client's own address is one To.
    expect(threadRecipients(projectPeople({ email: CLIENT, partnerEmail: "AVERY@example.com" }))).toEqual({ to: [CLIENT], cc: [] });
  });

  test("the Cc list deduped, less To and anyone it reached, at most five", () => {
    const many = projectPeople({
      email: CLIENT,
      partnerEmail: PARTNER,
      ccEmails: [PLANNER, "Mom@Family.test", "mom@family.test", PARTNER, "a@x.test", "b@x.test", "c@x.test", "d@x.test"],
    });
    expect(threadRecipients(many)).toEqual({
      to: [CLIENT, PARTNER],
      cc: [PLANNER, "mom@family.test", "a@x.test", "b@x.test", "c@x.test"],
    });
    expect(threadRecipients(many, { reached: [PARTNER, PLANNER.toUpperCase()] })).toEqual({
      to: [CLIENT],
      cc: ["mom@family.test", "a@x.test", "b@x.test", "c@x.test", "d@x.test"],
    });
  });

  test("a send's own Cc list in place of the saved one", () => {
    expect(threadRecipients(people, { cc: ["Venue@Venue.test", CLIENT] })).toEqual({ to: [CLIENT, PARTNER], cc: ["venue@venue.test"] });
    expect(threadRecipients(people, { cc: [] })).toEqual({ to: [CLIENT, PARTNER], cc: [] });
  });

  test("with To empty, nobody gets it", () => {
    expect(threadRecipients(people, { reached: [CLIENT, PARTNER] })).toEqual({ to: [], cc: [] });
    expect(threadRecipients(projectPeople({ ccEmails: [PLANNER] }))).toEqual({ to: [], cc: [] });
  });
});

test.describe("lookups", () => {
  test("a person's projects rank own and open, partner and open, own and lost, partner and lost", () => {
    const rows = [
      { id: "1", matchedBy: "partner" as const, status: "lost" },
      { id: "2", matchedBy: "client" as const, status: "lost" },
      { id: "3", matchedBy: "partner" as const, status: "booked" },
      { id: "4", matchedBy: "client" as const, status: "inquiry" },
      { id: "5", matchedBy: "partner" as const, status: null },
      { id: "6", matchedBy: "client" as const },
    ];
    expect(rankOwned(rows).map((r) => r.id)).toEqual(["4", "6", "3", "5", "2", "1"]);
    expect(rankOwned([])).toEqual([]);
  });

  test("an address list as a quoted Postgres array", () => {
    expect(pgTextArray([])).toBe("{}");
    expect(pgTextArray(["a@x.com", "b@y.com"])).toBe('{"a@x.com","b@y.com"}');
    expect(pgTextArray(["a,b}@evil.test"])).toBe('{"a,b}@evil.test"}');
  });

  test("a plain address", () => {
    for (const ok of [CLIENT, " Avery@Example.com ", "e2e-partner-1765000000000@example.com", "first.last+tag@sub.example.co.uk"]) {
      expect(plainAddress(ok), ok).toBe(true);
    }
    for (const bad of [
      '"x),id.not.is.null,email.eq.(y"@evil.test',
      '"a,b}"@evil.test',
      "a,b}@evil.test",
      "Avery <avery@example.com>",
      "avery@example.com>",
      "a b@example.com",
      "a@example",
      "a@@example.com",
      "a\\b@example.com",
      "a[1]@example.com",
      "a:b@example.com",
      "",
      `${"a".repeat(250)}@example.com`,
    ]) {
      expect(plainAddress(bad), bad).toBe(false);
    }
  });

  test("a function missing from the store", () => {
    expect(
      missingFunction(
        { code: "PGRST202", message: "Could not find the function public.note_delivery(p_note, p_resend_id, p_status) in the schema cache" },
        /\bnote_delivery\b/,
      ),
    ).toBe(true);
    expect(missingFunction({ code: "42883", message: "function note_delivery(text, text, text) does not exist" }, /\bnote_delivery\b/)).toBe(true);
    expect(missingFunction({ code: "PGRST202", message: "Could not find the function public.add_cc(p_email, p_id)" }, /\bnote_delivery\b/)).toBe(false);
    expect(missingFunction({ code: "PGRST202", message: "Could not find the function public.add_cc(p_email, p_id)" }, /\b(add_cc|remove_cc)\b/)).toBe(true);
    expect(missingFunction({ code: "42703", message: "column note_delivery does not exist" }, /\bnote_delivery\b/)).toBe(false);
    expect(missingFunction({ code: "PGRST204", message: "Could not find the 'note_delivery' column" }, /\bnote_delivery\b/)).toBe(false);
    expect(missingFunction(null, /\bnote_delivery\b/)).toBe(false);
    expect(missingFunction(undefined, /\bnote_delivery\b/)).toBe(false);
  });
});

test.describe("how a send is addressed", () => {
  test("To a string when there is one, no cc key when empty", () => {
    expect(addressed({ to: CLIENT, subject: "Hi" }, null)).toEqual({ to: CLIENT, subject: "Hi" });
    expect(addressed({ to: [CLIENT], cc: [], subject: "Hi" }, null)).toEqual({ to: CLIENT, subject: "Hi" });
    expect("cc" in addressed({ to: CLIENT, cc: [], subject: "Hi" }, null)).toBe(false);
    expect(addressed({ to: [CLIENT, PARTNER], cc: [PLANNER], bcc: "julian@studio.example.test", subject: "Hi" }, null)).toEqual({
      to: [CLIENT, PARTNER],
      cc: [PLANNER],
      bcc: "julian@studio.example.test",
      subject: "Hi",
    });
  });

  test("under the safety redirect, Cc and Bcc are dropped and the subject names who it was for", () => {
    const redirected = addressed({ to: [CLIENT, PARTNER], cc: [PLANNER], bcc: "julian@studio.example.test", subject: "Hi" }, "dev@example.test");
    expect(redirected).toEqual({ to: "dev@example.test", subject: `[preview → ${CLIENT}, ${PARTNER}; cc ${PLANNER}] Hi` });
    expect(addressed({ to: CLIENT, subject: "Hi" }, "dev@example.test")).toEqual({
      to: "dev@example.test",
      subject: `[preview → ${CLIENT}] Hi`,
    });
  });
});

test.describe("each row's To and Cc line", () => {
  const people = projectPeople(PROJECT);
  const studio = ["julian@studio.example.test", "noreply@studio.example.test"];

  test("the studio's addresses read You for the owner and Julian for the couple; thread addresses are left out", () => {
    const to = `reply+abc123@in.example.test, Julian Perez <julian@studio.example.test>`;
    expect(recipientLabels(to, undefined, people, "owner", studio)).toBe("To: You");
    expect(recipientLabels(to, undefined, people, { email: CLIENT }, studio)).toBe("To: Julian");
    // Two of the studio's addresses are one name.
    expect(recipientLabels("julian@studio.example.test, noreply@studio.example.test", undefined, people, "owner", studio)).toBe("To: You");
    // An address not in the list reads as itself, never as its display name.
    expect(recipientLabels("Julian Perez <x@evil.test>", undefined, people, "owner", studio)).toBe("To: x@evil.test");
  });

  test("the couple by first name, the viewer as You, everyone else by address", () => {
    const to = `Avery <${CLIENT}>, ${PARTNER}`;
    const cc = `Planner <${PLANNER}>`;
    expect(recipientLabels(to, cc, people, "owner", studio)).toBe(`To: Avery, Jordan · Cc: ${PLANNER}`);
    expect(recipientLabels(to, cc, people, { email: CLIENT }, studio)).toBe(`To: You, Jordan · Cc: ${PLANNER}`);
    expect(recipientLabels(to, cc, people, { email: PARTNER.toUpperCase() }, studio)).toBe(`To: Avery, You · Cc: ${PLANNER}`);
    // With no names saved, their addresses.
    const unnamed = projectPeople({ email: CLIENT, partnerEmail: PARTNER });
    expect(recipientLabels(to, undefined, unnamed, "owner", studio)).toBe(`To: ${CLIENT}, ${PARTNER}`);
    expect(recipientLabels(undefined, cc, people, "owner", studio)).toBe(`Cc: ${PLANNER}`);
  });

  test("past five names, and N more; nothing left, no line", () => {
    const seven = [1, 2, 3, 4, 5, 6, 7].map((i) => `p${i}@x.test`).join(", ");
    expect(recipientLabels(CLIENT, seven, people, "owner", studio)).toBe(
      "To: Avery · Cc: p1@x.test, p2@x.test, p3@x.test, p4@x.test, p5@x.test and 2 more",
    );
    expect(recipientLabels(undefined, undefined, people, "owner", studio)).toBeUndefined();
    expect(recipientLabels("reply+abc123@in.example.test", "", people, "owner", studio)).toBeUndefined();
  });
});

test.describe("what leaves the site", () => {
  const KEY = "0123456789abcdef";

  test("the form key comes off every link of this project's, wherever it stands", () => {
    const base = "https://studio.example.test/questionnaire/weddings";
    expect(withoutFormKey(`Here it is: ${base}?project=p1&key=${KEY}`, KEY)).toBe(`Here it is: ${base}?project=p1`);
    expect(withoutFormKey(`${base}?key=${KEY}&project=p1.`, KEY)).toBe(`${base}?project=p1.`);
    expect(withoutFormKey(`${base}?project=p1&key=${KEY}&x=1`, KEY)).toBe(`${base}?project=p1&x=1`);
    expect(withoutFormKey(`${base}?key=${KEY}`, KEY)).toBe(base);
    expect(withoutFormKey(`<${base}?project=p1&key=${KEY}>\n${base}?project=p1&key=${KEY}`, KEY)).toBe(
      `<${base}?project=p1>\n${base}?project=p1`,
    );
    // Another project's key, a longer value, or no key: unchanged.
    const other = `${base}?project=p2&key=fedcba9876543210`;
    expect(withoutFormKey(other, KEY)).toBe(other);
    const longer = `${base}?project=p1&key=${KEY}00`;
    expect(withoutFormKey(longer, KEY)).toBe(longer);
    expect(withoutFormKey(`${base}?project=p1&key=${KEY}`, undefined)).toBe(`${base}?project=p1&key=${KEY}`);
    // In stored HTML, where a link's parameters stand apart with &amp;.
    expect(withoutFormKey(`<a href="${base}?project=p1&amp;key=${KEY}">q</a>`, KEY)).toBe(`<a href="${base}?project=p1">q</a>`);
    expect(withoutFormKey(`<a href="${base}?key=${KEY}&amp;project=p1">q</a>`, KEY)).toBe(`<a href="${base}?project=p1">q</a>`);
    expect(withoutFormKey(`<a href="${base}?project=p1&amp;key=${KEY}&amp;x=1">q</a>`, KEY)).toBe(
      `<a href="${base}?project=p1&amp;x=1">q</a>`,
    );
  });

  test("a sign-in link's token is removed, plain or wrapped", () => {
    const site = "https://studio.example.test";
    expect(withoutSignInTokens(`Open it: ${site}/portal/verify?token=eyJ.abc-123_x`)).toBe(`Open it: ${site}/portal/verify?token=removed`);
    expect(withoutSignInTokens(`${site}/admin/verify?token=eyJabc&next=%2Fadmin`)).toBe(`${site}/admin/verify?token=removed&next=%2Fadmin`);
    expect(withoutSignInTokens(`> Button: <${site}/portal/verify?token=eyJabc>`)).toBe(`> Button: <${site}/portal/verify?token=removed>`);
    const wrapped = `https://nam.safelinks.protection.outlook.com/?url=https%3A%2F%2Fstudio.example.test%2Fportal%2Fverify%3Ftoken%3DeyJabc.def&data=1`;
    expect(withoutSignInTokens(wrapped)).toBe(
      "https://nam.safelinks.protection.outlook.com/?url=https%3A%2F%2Fstudio.example.test%2Fportal%2Fverify%3Ftoken%3Dremoved&data=1",
    );
    for (const same of [`${site}/portal`, `${site}/portal/verify`, `${site}/portal/verify?token=`, "No link here.", ""]) {
      expect(withoutSignInTokens(same), same).toBe(same);
    }
  });

  test("how mail to the client names their project", () => {
    expect(clientProjectLabel({ projectName: " Avery & Jordan's Wedding " })).toBe("Avery & Jordan's Wedding");
    expect(clientProjectLabel({ serviceType: "weddings" })).toBe("your wedding");
    expect(clientProjectLabel({ serviceType: "family-portraits" })).toBe("your family session");
    expect(clientProjectLabel({ projectName: "  ", serviceType: "newborn" })).toBe("your newborn session");
    expect(clientProjectLabel({})).toBe("your project");
    // The client's name is never the label: the client is the one reading.
    const record = { clientName: "Avery Example", projectName: "", serviceType: undefined };
    const label = clientProjectLabel(record);
    expect(label).toBe("your project");
    expect(label).not.toContain("Avery");
  });
});
