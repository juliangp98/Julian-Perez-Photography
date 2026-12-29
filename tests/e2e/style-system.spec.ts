import { readFileSync, readdirSync, statSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, join, relative } from "node:path";
import { test, expect } from "@playwright/test";
import ts from "typescript";

// Keeps the UI kit the only source of its pieces, and other things written
// once. A file scan, no browser: one dropdown control, buttons and chips drawn
// only by the kit, no text under 14px, capitals only where they're listed, one look
// for a page's title, a box's edge and a photo under the pointer, colors only
// from the theme tokens, the retired patterns, routes and columns stay gone,
// the site's address and its reply-time promise live in one place, a stored
// file is linked only through the file route, what the AI is told carries no em
// dashes, bookings are read and written in one module, controls post through
// the one helper that words a failure, what the browser runs reaches neither
// the server's own code nor, off the hub, every service's prices or every form's
// questions, the viewers, the calendar and the editor load only when they're
// wanted, and writing goes through the one rich-text field, with Tiptap, the
// HTML libraries and the server's mail code each kept where they belong.

const ROOT = join(__dirname, "..", "..");
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : /\.tsx?$/.test(name) ? [path] : [];
  });
const files = walk(join(ROOT, "src")).map((f) => ({
  path: relative(ROOT, f),
  // Comments don't count.
  code: readFileSync(f, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, ""),
}));

function offenders(pattern: RegExp, allowed: string[] = []) {
  return files
    .filter((f) => !allowed.includes(f.path) && pattern.test(f.code))
    .map((f) => f.path);
}

// How many times each file does something, for a rule that allows a named few.
// Held to its whole list, so one more fails, and so does a file that has
// stopped and is still named.
const tally = (count: (file: (typeof files)[number]) => number) =>
  Object.fromEntries(files.map((f) => [f.path, count(f)] as const).filter(([, n]) => n));

// A file's syntax tree, parsed once. Comments aren't in it.
const trees = new Map<string, ts.SourceFile>();
function treeOf(path: string) {
  const known = trees.get(path);
  if (known) return known;
  const tree = ts.createSourceFile(path, readFileSync(join(ROOT, path), "utf8"), ts.ScriptTarget.Latest, true);
  trees.set(path, tree);
  return tree;
}

// One file's scanned code, failing when the file isn't there, so a rule about
// it can't pass because it moved.
function fileAt(path: string) {
  const file = files.find((f) => f.path === path);
  expect(file, `${path} is where the rule expects it`).toBeDefined();
  return file!;
}

test("the site's address is written once, as SITE_URL", () => {
  // Text without the scheme (the footer's label, signatures, addresses) is
  // fine. Requests are checked against the address they reached, never a list.
  expect(
    offenders(/https?:\/\/(www\.)?julianperezphotography\.com/, ["src/lib/site-settings-data.ts"]),
  ).toEqual([]);
});

test("a reply time is promised in one place, as REPLY_WITHIN", () => {
  expect(
    offenders(/(reply|get back to you|reach out|follow up|be in touch)[^.]{0,40}within \d+ ?h/i, ["src/lib/site-settings-data.ts"]),
  ).toEqual([]);
  // Sign-in links expire; nothing records a use, so none claims to work once.
  expect(offenders(/only be used once/i)).toEqual([]);
});

// The compiler drops the space between a value or element and the text after it
// when that text holds an entity (&rsquo;) and runs onto another line, so
// "{REPLY_WITHIN} with\n what&rsquo;s open" reads "hourswith". Written as
// {" "}, the space stays.
test("no space is lost between a value and the text after it", () => {
  const lost: string[] = [];
  for (const path of files.map((f) => f.path).filter((p) => p.endsWith(".tsx"))) {
    const source = treeOf(path);
    const visit = (node: ts.Node) => {
      if (ts.isJsxText(node)) {
        const text = node.getFullText();
        if (/^[ \t]+\S/.test(text) && text.includes("\n") && /&#?\w+;/.test(text)) {
          lost.push(`${path}:${source.getLineAndCharacterOfPosition(node.getFullStart()).line + 1}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  expect(lost).toEqual([]);
});

test("a secret is compared in one place, and Authentication-Results is read in one", () => {
  // Constant-time, after hashing both to one length (secret-match.ts).
  expect(offenders(/timingSafeEqual/, ["src/lib/secret-match.ts"])).toEqual([]);
  // Who to trust in a received email's results (inbound.ts).
  expect(offenders(/authentication-results/i, ["src/lib/email/inbound.ts", "src/app/api/email/direct/route.ts"])).toEqual([]);
});

// The Blob store is private, so no browser can open a stored file's address:
// every link to one goes through the file route (fileHref in uploads.ts).
test("stored files are private, and linked only through the file route", () => {
  // A private store's host is spelled where its addresses are read.
  expect(offenders(/\.private\.blob\.vercel-storage\.com/, ["src/lib/uploads.ts"])).toEqual([]);
  // Nothing in the site uploads as public (the film script, in scripts/, uses
  // a public store of its own).
  expect(offenders(/access:\s*["']public["']/)).toEqual([]);
  // A backstop for the usual names: an entry's address straight into a link.
  // The next step's buttons and the email tokens are checked by their specs.
  expect(offenders(/href=\{\s*(doc|d|t|f|file|proposal)\.url\s*\}/)).toEqual([]);
});

test("one dropdown: <select> only inside ui/fields/Select", () => {
  expect(offenders(/<select\b/, ["src/components/ui/fields/Select.tsx"])).toEqual([]);
});

// ── Buttons, chips and small text ──
//
// The compiler refuses a look the kit doesn't have. These catch a piece drawn
// by hand beside the kit's, and a kit piece redrawn by the page that uses it.

// A <button> of its own, and why it isn't `Button`.
const RAW_BUTTONS = {
  "src/app/global-error.tsx": 1, // drawn with no stylesheet
  "src/components/area/AreaMenu.tsx": 1, // Sign out, drawn as the words beside it
  "src/components/marketing/ConciergeWidget.tsx": 1, // the chat's Minimize, as the menu's Close
  "src/components/marketing/FilmTile.tsx": 1, // a film's whole tile
  "src/components/marketing/PortfolioGallery.tsx": 1, // a photo
  "src/components/marketing/nav/FullMenu.tsx": 1, // its Close, where Menu was
  "src/components/marketing/nav/MenuButton.tsx": 1, // the phone's Menu
  "src/components/marketing/nav/menus.tsx": 1, // the arrow that opens a list
  "src/components/ui/Button.tsx": 1,
  "src/components/ui/fields/DateField.tsx": 1, // the calendar's, inside its box
  "src/components/ui/fields/EmailField.tsx": 1, // the address offered for a typo
};

test("a button is the kit's Button, and only the kit says a button is on", () => {
  expect(tally((f) => f.code.match(/<button\b/g)?.length ?? 0)).toEqual(RAW_BUTTONS);
  expect(offenders(/\baria-pressed\b/, ["src/components/ui/Button.tsx"])).toEqual([]);
});

// A fully round shape that answers the pointer, or has room at its sides for
// words, is a button or a chip. What's left (bars, dots, faces, the play mark)
// has neither.
const PILLS = {
  "src/components/ui/Button.tsx": 1, // the browser's own button in a file box
};

test("nothing outside the kit is drawn as a pill", () => {
  // Read from the strings and not the elements, so a class kept in a constant
  // counts too. Someone else's `group-hover:` isn't the shape's own.
  const pill = (words: string) => /\brounded-full\b/.test(words) && /(?:^|[\s"'`:])(?:p[xlr]?-|hover:)/.test(words);
  const count = (node: ts.Node): number => {
    if ((ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) && pill(node.getText())) return 1;
    let found = 0;
    ts.forEachChild(node, (child) => void (found += count(child)));
    return found;
  };
  expect(tally((f) => count(treeOf(f.path)))).toEqual(PILLS);
});

// What a caller's `className` may not hold: a ground, an edge, a height, a
// padding, a size or color of text, an underline. It would win or lose to the
// kit's by the order Tailwind writes the two in, not the order they're typed.
const LOOK =
  /(?:^|[\s"'`:])(?:(?:bg|border|p[xytrbl]?|h|min-h|size|text|decoration|leading|tracking|rounded)-|(?:border|rounded|underline|no-underline|uppercase)(?![\w-]))/;

test("a page places a kit piece and never redraws it", () => {
  expect(["mt-2", "-my-2.5", "fixed z-50 bottom-5 right-4 shadow-md", "wrap-break-word"].filter((c) => LOOK.test(c))).toEqual([]);
  expect(["bg-white", "mt-2 border", "sm:px-8", "hover:text-accent", "underline"].filter((c) => !LOOK.test(c))).toEqual([]);
  const pieces = ["Button", "UploadButton", "BackLink", "Label", "Badge", "SessionCard"];
  const redrawn: string[] = [];
  let placed = 0;
  for (const { path } of files.filter((f) => f.path.endsWith(".tsx"))) {
    const report = (node: ts.Node, words: string) => {
      placed++;
      if (LOOK.test(words)) redrawn.push(`${path}:${treeOf(path).getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
    };
    const visit = (node: ts.Node) => {
      if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && pieces.includes(node.tagName.getText())) {
        const given = node.attributes.properties.find((a) => ts.isJsxAttribute(a) && a.name.getText() === "className");
        const words = given?.getText().replace(/^className=/, "") ?? "";
        // A label may stand out by its weight. A button may not.
        if (given) report(given, node.tagName.getText() === "Label" ? words : words.replace(/\bfont-/g, "text-"));
      }
      // The kit's looks as class strings, for a link that isn't a kit piece.
      if (ts.isTemplateExpression(node) && node.templateSpans.some((s) => /^(?:quietLink|goldLink|textLink|tabLook|buttonClass|FILE_BUTTON)\b/.test(s.expression.getText()))) {
        report(node, [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join(" "));
      }
      ts.forEachChild(node, visit);
    };
    visit(treeOf(path));
  }
  expect(placed).toBeGreaterThan(20);
  expect(redrawn).toEqual([]);
});

test("no text is under 14px", () => {
  const small = /\btext-xs\b|\btext-\[(?:(?:\d|1[0-3])(?:\.\d+)?px|0?\.\d+em|0?\.(?:[0-7]\d*|8(?:[0-6]\d*|7(?:[0-4]\d*)?)?)rem)\]|\bfontSize:\s*["']?(?:\d|1[0-3])(?:\.\d+)?(?:px)?["']?\s*[,}]/;
  expect(["text-xs", "text-[13px]", "text-[0.8rem]", "text-[0.87rem]", "fontSize: 12,"].filter((c) => !small.test(c))).toEqual([]);
  expect(["text-[0.875rem]", "text-[0.9375rem]", "text-[1.0625rem]"].filter((c) => small.test(c))).toEqual([]);
  // Emails and PDFs have sizes of their own.
  expect(offenders(small).filter((path) => !/^src\/lib\/(?:email|pdf)\//.test(path))).toEqual([]);
});

test("a size of text is in rem, so it grows with the visitor's own", () => {
  const fixed = /\btext-\[\d*\.?\d+px\]|\bfontSize:\s*(?:\d|["']\d*\.?\d+px["'])/;
  expect(["text-[15px]", "sm:text-[42px]", "file:text-[15px]", 'fontSize: "36px",', "fontSize: 16,"].filter((c) => !fixed.test(c))).toEqual([]);
  // Emails and PDFs have sizes of their own.
  expect(offenders(fixed).filter((path) => !/^src\/lib\/(?:email|pdf)\//.test(path))).toEqual([]);
});

test("capitals are only on the gold words over a group and on Most popular", () => {
  // A small name over something is `Label`, in plain words.
  expect(tally((f) => f.code.match(/\buppercase\b/g)?.length ?? 0)).toEqual({
    "src/components/marketing/PackageCard.tsx": 1,
    "src/components/ui/GroupDivider.tsx": 1,
  });
});

// A public page's title is PageHeader's. These draw their own: Home, a form and
// the page with no stylesheet are laid out another way, and the rest take the
// title's look by name (`pageTitle`).
const OWN_TITLE = ["src/app/global-error.tsx", "src/app/page.tsx", "src/app/questionnaire/[service]/page.tsx"];
const TITLE_BY_NAME = ["src/app/journal/[slug]/page.tsx"];

test("a public page's title is PageHeader's, or takes its look by name", () => {
  // The hub and the portal have titles of their own size.
  const outside = /^src\/(?:app|components)\/(?:admin|portal|area)\//;
  const titles = tally((f) => (outside.test(f.path) ? 0 : (f.code.match(/<h1\b/g)?.length ?? 0)));
  expect(titles).toEqual(
    Object.fromEntries([...OWN_TITLE, ...TITLE_BY_NAME, "src/components/ui/PageHeader.tsx"].map((path) => [path, 1])),
  );
  for (const path of TITLE_BY_NAME) expect(fileAt(path).code, path).toMatch(/<h1 className=\{`[^`]*\$\{pageTitle\}/);
});

test("the edge of a box being typed in is written where a box is drawn", () => {
  // Two edge colors in one string go by the order Tailwind writes them in, and
  // a wrong box loses its red. The rest take `inputClass` or `controlClass`.
  expect(files.filter((f) => /\bfocus(?:-within)?:border-/.test(f.code)).map((f) => f.path).sort()).toEqual([
    "src/components/marketing/ConciergeChat.tsx",
    "src/components/ui/fields/Field.tsx",
    "src/components/ui/fields/RichTextField.tsx",
  ]);
});

test("a photo grows one way under the pointer, and words stand on one only on a film's tile", () => {
  expect(files.filter((f) => /\bscale-/.test(f.code)).map((f) => f.path)).toEqual(["src/components/ui/photo-look.ts"]);
  expect(files.filter((f) => /<ImageScrim\b/.test(f.code)).map((f) => f.path)).toEqual(["src/components/marketing/FilmTile.tsx"]);
});

test("colors come from theme tokens, not hex or rgb in components", () => {
  // Emails and PDFs render outside the site's CSS; the global error page renders
  // without the layout; the image scrim is a gradient over photos.
  const outsideTheCss = [
    "src/lib/email/email-templates.tsx",
    "src/lib/pdf/parts.tsx",
    "src/lib/pdf/wedding-day-plan.tsx",
    "src/app/global-error.tsx",
    "src/components/ui/ImageScrim.tsx",
  ];
  const tsx = /(?<!&)#[0-9a-fA-F]{3,8}\b|rgba?\(/; // "&#8599;" is an entity, not a color
  expect(
    files.filter((f) => f.path.endsWith(".tsx") && !outsideTheCss.includes(f.path) && tsx.test(f.code)).map((f) => f.path),
  ).toEqual([]);
});

test("theme colors are written as tokens (text-muted), not var() arbitrary values", () => {
  const names = [...readFileSync(join(ROOT, "src/app/globals.css"), "utf8").matchAll(/^  --color-([a-z-]+):/gm)].map((m) => m[1]);
  expect(names).toEqual(["background", "foreground", "muted", "accent", "accent-text", "border", "rule", "field", "send", "danger", "dark"]);
  expect(offenders(new RegExp(`\\b[a-z-]+-\\[var\\(--(${names.join("|")})\\)\\]`))).toEqual([]);
});

test("retired pieces stay gone", () => {
  expect(offenders(/\bAiButton\b|\bsubmitButtonClass\b|\bRailCard\b/)).toEqual([]);
  expect(offenders(/\b(text|border|bg)-red-(300|400|500|700|800)\b/, ["src/components/ui/Badge.tsx"])).toEqual([]);
  expect(offenders(/✨/)).toEqual([]);
  // The website copy drafter took over journal drafting; the meta drafter went.
  expect(offenders(/\bJournalDrafter\b|\bMetaDrafter\b|\bCopyPolisher\b|seo-pages|api\/admin\/draft-(journal|meta)\b/)).toEqual([]);
  // One upload route and one plan-PDF route; the old paths live on only as
  // next.config.ts's redirects.
  expect(offenders(/\/api\/(portal\/upload|questionnaire-upload|wedding-plan|wedding-films-plan)\b/)).toEqual([]);
  // The answer and file checks have one definition each (questionnaires.ts,
  // uploads.ts).
  expect(offenders(/\bisFieldEmpty\b|\bisUploadedFile\b/)).toEqual([]);
});

// The retired columns are named nowhere but schema.sql's drop lines, so
// nothing reads or writes them. Comments don't count; the camelCase galleryUrl
// is an email token, not the column.
test("retired columns are named only where they're dropped", () => {
  const retired = /\b(gallery_url|internal_notes|last_client_update|client_notes|client_notes_reply)\b/;
  expect(offenders(retired)).toEqual([]);
  const schema = readFileSync(join(ROOT, "supabase", "schema.sql"), "utf8")
    .split("\n")
    .filter((line) => !/^\s*--/.test(line) && retired.test(line));
  const drop = /^alter table client_records drop column if exists [a-z_]+;$/;
  expect(schema.filter((line) => !drop.test(line.trim()))).toEqual([]);
});

// A prompt written with em dashes teaches the model to use them, and the
// site's writing rules forbid them, so none appears in what a model is told:
// the AI library and the routes that prompt a model.
test("no em dashes in what the AI is told", () => {
  const prompts = files.filter((f) => /^src\/(lib\/ai\/|app\/api\/(admin|assist|concierge)\/)/.test(f.path));
  expect(prompts.map((f) => f.path)).toContain("src/lib/ai/ai-voice.ts");
  expect(prompts.filter((f) => f.code.includes("\u2014")).map((f) => f.path)).toEqual([]);
});

// A loading.tsx anywhere above a page makes router.refresh() (on Next 16.2)
// fetch the updated page after an action and, about a third of the time, never
// show it. The CHANGELOG's "Site scaffold" section has the measurements.
test("no route loading boundaries", () => {
  const boundaries = files.map((f) => f.path).filter((p) => /^src\/app\/.*loading\.tsx$/.test(p));
  expect(boundaries, "a loading.tsx breaks router.refresh() after actions").toEqual([]);
});

// ── Bookings ──
//
// The bookings table and its functions are read and written in
// bookings-store.ts alone, which imports clients.ts and messages.ts and never
// the reverse; a thread across a booking's sessions is read by
// booking-thread.ts, which messages.ts never imports either.
// Portal code reads a booking through getBooking, listBookings and
// getBookingSessionsForEmail (or its list), never bookingOf nor what it's made
// of (the owner's projection). A thread's rows are read whole, held ones too, so
// who reads them so is listed. The bundle routes and helpers that bookings
// replaced stay gone.

const BOOKINGS_STORE = "src/lib/bookings-store.ts";
const BOOKING_FUNCTIONS =
  /["'](join_booking|leave_booking|dissolve_booking|merge_bookings|rename_booking|add_booking_session|replace_booking_address|save_booking_ai_result|backfill_bookings|booking_pair|booking_holds_money|join_booking_as_client|set_booking_contract|add_booking_payment|patch_booking_payment|remove_booking_payment|set_booking_terms|set_booking_payment_method|move_to_booking|confirm_booking_sessions|start_bundle_booking)["']/;

test("a control posts through post-json.ts, the chat asks only from its store, and only cron-monitor.ts checks in with Sentry", () => {
  // An address lookup and the sun's times fill a field in, and say nothing
  // when they can't.
  const quiet = ["src/components/ui/fields/LocationField.tsx", "src/components/forms/QuestionnaireForm.tsx"];
  for (const path of quiet) expect(fileAt(path).code.match(/\bfetch\(/g), path).toHaveLength(1);
  expect(offenders(/\bfetch\(/, quiet).filter((path) => path.startsWith("src/components/"))).toEqual([]);
  expect(offenders(/\/api\/concierge\b/, ["src/components/marketing/concierge-store.ts"])).toEqual([]);
  expect(offenders(/captureCheckIn/, ["src/lib/cron-monitor.ts"])).toEqual([]);
});

test("bookings are read and written in bookings-store.ts alone, and the bundle code stays gone", () => {
  expect(offenders(/\.from\(\s*["'`]bookings["'`]\s*\)/, [BOOKINGS_STORE])).toEqual([]);
  expect(offenders(BOOKING_FUNCTIONS, [BOOKINGS_STORE])).toEqual([]);
  const store = fileAt(BOOKINGS_STORE).code;
  expect(store).toMatch(/["']bookings["']/);
  expect(store).toMatch(BOOKING_FUNCTIONS);
  expect(fileAt("src/lib/clients.ts").code).not.toMatch(/["'](?:@\/lib\/|\.\/)bookings-store["']/);
  expect(fileAt("src/lib/messages.ts").code).not.toMatch(/["'](?:@\/lib\/|\.\/)(bookings-store|booking-thread)["']/);
  const portal = files.filter((f) => /^src\/(app\/portal|components\/portal)\//.test(f.path));
  expect(portal.map((f) => f.path)).toContain("src/app/portal/bookings/[id]/page.tsx");
  expect(portal.filter((f) => /\bbooking(Of|WithSessions|ViewFrom)\b/.test(f.code)).map((f) => f.path)).toEqual([]);
  // The portal's one reader narrows them to the person (coupleRows), and a
  // forward from Julian is checked against them, shown to nobody.
  const whole = [
    ...["src/lib/messages.ts", "src/lib/booking-thread.ts", "src/lib/portal-view.ts"],
    ...["src/app/api/admin/ai/route.ts", "src/lib/email/relay.ts"],
  ];
  expect(offenders(/\blistMessagesOf\(/, whole)).toEqual([]);
  expect(
    offenders(/\bPortalBundles\b|\b(set|clear)Bundle(Admin|ForEmail)\b|\bapplyBundle\b|\/api\/(admin|portal)\/bundle\b/),
  ).toEqual([]);
});

// ── People ──

test("who an email reaches is asked in one place, so a surprise's partner is left out of all of them", () => {
  const senders = ["src/app/api/admin/send-email/route.ts", "src/lib/email/relay.ts"];
  expect(offenders(/\bthreadRecipients\(/, [...senders, "src/lib/project-people.ts", "src/lib/email/thread-mail.ts"])).toEqual([]);
  for (const path of senders) {
    const { code } = fileAt(path);
    // Every list of recipients is worked out from people mailPeople answered,
    // under a name nothing else in the file is given.
    const asked = new Set([...code.matchAll(/\b(?:const|let)\s+(\w+)\s*=\s*await mailPeople(?:Of)?\(/g)].map((m) => m[1]));
    const given = [...code.matchAll(/\bthreadRecipients\(\s*([^,)]+)/g)].map((m) => m[1].trim());
    expect(given.length, path).toBeGreaterThan(0);
    expect(given.filter((name) => !asked.has(name)), path).toEqual([]);
    for (const name of asked) {
      const made = [...code.matchAll(new RegExp(`\\b${name}\\s*=(?!=|>)\\s*(?:await\\s+)?(\\w*)`, "g"))].map((m) => m[1]);
      expect(made.filter((from) => !/^mailPeople(Of)?$/.test(from)), `${path}: ${name}`).toEqual([]);
    }
  }
  // clients.ts takes the rule from its caller; only the store answers it.
  expect(offenders(/\bisSurprise\(/, ["src/lib/bundles.ts", BOOKINGS_STORE])).toEqual([]);
});

// ── Once each ──

test("a project's first place is named by placeName, and a journal post is read only once it's out", () => {
  expect(offenders(/locations\??\.?\[0\]\?\.(label|address)/)).toEqual([]);
  expect(offenders(/["'`]Venue \/ location["'`]/, ["src/lib/place-name.ts"])).toEqual([]);
  const { code } = fileAt("src/sanity/queries.ts");
  expect(code.match(/_type == "journalPost"/g)).toHaveLength(1);
  expect(code).toMatch(/DATED_POST = `_type == "journalPost" && defined\(publishedAt\)`/);
  expect(code).toMatch(/PUBLISHED_POST = `\$\{DATED_POST\} && publishedAt < now\(\)`/);
  // Only a post's own address reads by a date alone, first the list of them all
  // and then the post, and checks the time itself. The other is the next one
  // still to come, read for its time alone.
  expect(code.match(/\bDATED_POST\b/g)).toHaveLength(5);
  expect(code).toMatch(/\$\{DATED_POST\} && publishedAt >= now\(\)\] \| order\(publishedAt asc\)\[0\]\.publishedAt/);
  expect(code).toMatch(/if \(!post \|\| Date\.parse\(post\.publishedAt\) < Date\.now\(\)\) return post;/);
});

// ── What the browser runs ──

// What a file loads once the types are gone: this repo's files, and packages
// by name, each at once or on demand (an import()).
type Loads = { files: string[]; packages: string[]; later: string[]; packagesLater: string[] };
const loads = new Map<string, Loads>();
function loadedBy(path: string): Loads {
  const known = loads.get(path);
  if (known) return known;
  const source = treeOf(path);
  const atOnce: string[] = [];
  const onDemand: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const named = clause?.namedBindings;
      const typesOnly =
        clause?.phaseModifier === ts.SyntaxKind.TypeKeyword ||
        (clause && !clause.name && named && ts.isNamedImports(named) && named.elements.length > 0 && named.elements.every((e) => e.isTypeOnly));
      if (!typesOnly) atOnce.push((node.moduleSpecifier as ts.StringLiteral).text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      if (!node.isTypeOnly) atOnce.push((node.moduleSpecifier as ts.StringLiteral).text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [name] = node.arguments;
      if (ts.isStringLiteralLike(name)) onDemand.push(name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  const ours = (names: string[]) =>
    names.flatMap((name) => {
      const base = name.startsWith("@/") ? join("src", name.slice(2)) : name.startsWith(".") ? join(dirname(path), name) : null;
      // A package, or a stylesheet, is no file of ours to follow.
      if (!base || /\.(css|json)$/.test(base)) return [];
      const file = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"].map((end) => base + end).find((f) => statSync(join(ROOT, f), { throwIfNoEntry: false })?.isFile());
      expect(file, `${path} imports ${name}, which this check can't find`).toBeDefined();
      return [file!];
    });
  const packages = (names: string[]) => names.filter((name) => !/^(@\/|\.)/.test(name));
  const found = { files: ours(atOnce), packages: packages(atOnce), later: ours(onDemand), packagesLater: packages(onDemand) };
  loads.set(path, found);
  return found;
}

// The shortest way from a file to one of these, as the files passed through:
// what's loaded at once, and on demand too unless told not to.
function wayTo(from: string, targets: readonly string[], { onDemand = true } = {}): string[] | undefined {
  const ways = [[from]];
  const seen = new Set([from]);
  for (let way = ways.shift(); way; way = ways.shift()) {
    const last = way.at(-1)!;
    if (targets.includes(last)) return way;
    const { files: next, later } = loadedBy(last);
    for (const file of onDemand ? [...next, ...later] : next) {
      if (!seen.has(file)) ways.push([...way, file]);
      seen.add(file);
    }
  }
}

// Every file the browser starts from. Next loads the last in every page, with
// no "use client" of its own.
const browserFiles = () => [
  ...files.filter((f) => /^\s*["']use client["']/.test(f.code)).map((f) => f.path),
  fileAt("src/instrumentation-client.ts").path,
];
// Only Julian downloads these: the hub and Studio.
const isHis = (path: string) => /^src\/((components|app)\/admin|app\/studio)\//.test(path);
const waysTo = (from: string[], targets: string[], options?: { onDemand?: boolean }) => {
  for (const path of targets) fileAt(path);
  return from.flatMap((path) => wayTo(path, targets, options)?.join(" > ") ?? []);
};

test("nothing the browser runs reaches the server's reads of Studio or its mail code, by any route", () => {
  // The first four bring Studio's client, Sentry's server side and Next's
  // internals into every page's scripts: a page or the layout, drawn on the
  // server, hands the browser what it needs. The last two bring a mail parser
  // and a stand-in for Node's cryptography, over 400 KB of it.
  const serverOnly = [
    "src/lib/content.ts",
    "src/lib/studio-read.ts",
    "src/sanity/client.ts",
    "src/sanity/queries.ts",
    "src/lib/email/inbound.ts",
    "src/lib/email/mail-html.ts",
  ];
  const browser = browserFiles();
  // Studio itself is in there: its page brings its own client, not the site's.
  expect(browser).toEqual(
    expect.arrayContaining([
      "src/components/marketing/Nav.tsx",
      "src/components/forms/InquiryForm.tsx",
      "src/components/admin/ComposeEmail.tsx",
      "src/app/error.tsx",
      "src/app/studio/[[...tool]]/page.tsx",
    ]),
  );
  // The imports are followed: the site's own reads and routes reach what the
  // browser can't.
  expect(wayTo("src/app/about/page.tsx", ["src/sanity/client.ts"])).toBeDefined();
  expect(wayTo("src/lib/content.ts", ["src/lib/studio-read.ts"])).toBeDefined();
  expect(wayTo("src/lib/message-visibility.ts", ["src/lib/email/inbound.ts"])).toBeDefined();
  expect(waysTo([...browser, "src/lib/rich-text.ts"], serverOnly)).toEqual([]);
  // Nor any of Node's own modules, named with "node:" or without, which the
  // browser gets a stand-in for.
  const usesNode = files
    .filter((f) => [...loadedBy(f.path).packages, ...loadedBy(f.path).packagesLater].some(isBuiltin))
    .map((f) => f.path);
  expect(usesNode).toEqual(expect.arrayContaining(["src/lib/email/inbound.ts", "src/lib/pdf/letters.ts"]));
  expect(waysTo(browser, usesNode)).toEqual([]);
});

test("the hub's emails, bookings and guides stay out of what a visitor or a client downloads", () => {
  const hubOnly = [
    "src/lib/email/email-pipeline.ts",
    "src/lib/bookings.ts",
    "src/lib/next-step.ts",
    "src/lib/discovery-guides.ts",
    "src/lib/copy-check.ts",
  ];
  // Compose fills the templates in the browser, so the hub is excused, and so
  // is Studio, which checks the wording there as it's typed.
  expect(wayTo("src/components/admin/ComposeEmail.tsx", hubOnly)).toBeDefined();
  expect(wayTo("src/app/studio/[[...tool]]/page.tsx", ["src/lib/copy-check.ts"])).toBeDefined();
  expect(waysTo(browserFiles().filter((path) => !isHis(path)), hubOnly)).toEqual([]);
});

test("nothing a visitor or a client downloads brings every service's prices or every form's questions", () => {
  // A page hands the browser the few names or the one form it needs.
  const lists = [
    "src/lib/services-data.ts",
    "src/lib/portfolios-data.ts",
    "src/lib/questionnaires.ts",
    "src/lib/retired-questions.ts",
    "src/lib/bundles.ts",
    "src/lib/price-history.ts",
  ];
  const [his, theirs] = [true, false].map((one) => browserFiles().filter((path) => isHis(path) === one));
  expect(waysTo(theirs, lists)).toEqual([]);
  // The hub is excused the bundles alone, whose sessions its booking parts
  // match. Its pages hand over the services' names and the packages', and draw
  // the answers on the server.
  const notHisEither = lists.filter((path) => path !== "src/lib/bundles.ts");
  for (const path of notHisEither.slice(0, 4)) expect(wayTo("src/app/admin/projects/[id]/page.tsx", [path]), path).toBeDefined();
  expect(waysTo(his, notHisEither)).toEqual([]);
});

// The viewers, the calendar and the editor are heavy, and most visits never
// open one. The only files that bring one in.
const HEAVY = {
  "yet-another-react-lightbox": [
    "src/components/marketing/PhotoViewer.tsx",
    "src/components/marketing/ViewerFrame.tsx",
  ],
  "react-day-picker": ["src/components/ui/fields/DateCalendar.tsx"],
  "@tiptap": ["src/components/ui/fields/RichTextEditor.tsx"],
};

// Each is loaded only when it's wanted, and by whom.
const ON_DEMAND = {
  "src/components/marketing/FilmViewer.tsx": [
    "src/components/marketing/FeaturedReel.tsx",
    "src/components/marketing/VideoGallery.tsx",
  ],
  "src/components/marketing/PhotoViewer.tsx": ["src/components/marketing/PortfolioGallery.tsx"],
  "src/components/ui/fields/DateCalendar.tsx": ["src/components/ui/fields/DateField.tsx"],
  "src/components/ui/fields/RichTextEditor.tsx": ["src/components/ui/fields/RichTextField.tsx"],
};

test("no more files load a viewer, the calendar or the editor, and none comes with the page", () => {
  for (const [name, known] of Object.entries(HEAVY)) {
    const using = files.filter((f) => {
      const { packages, packagesLater } = loadedBy(f.path);
      return [...packages, ...packagesLater].some((p) => p === name || p.startsWith(`${name}/`));
    });
    expect(using.map((f) => f.path).sort(), name).toEqual(known);
  }
  // The viewers' library comes with this one, whoever imports it.
  expect(
    files.filter((f) => loadedBy(f.path).files.includes("src/components/marketing/ViewerFrame.tsx")).map((f) => f.path).sort(),
  ).toEqual(["src/components/marketing/FilmViewer.tsx", "src/components/marketing/PhotoViewer.tsx"]);
  for (const [heavy, by] of Object.entries(ON_DEMAND)) {
    expect(files.filter((f) => loadedBy(f.path).later.includes(heavy)).map((f) => f.path).sort(), heavy).toEqual(by);
    // From every file and not the browser's alone: a page drawn on the server
    // that imported one would bring it along all the same.
    const others = files.map((f) => f.path).filter((path) => path !== heavy);
    expect(waysTo(others, [heavy], { onDemand: false }), heavy).toEqual([]);
  }
  // A viewer is opened through the one hook that darkens the page while it
  // comes and says when it can't.
  for (const [heavy, by] of Object.entries(ON_DEMAND).filter(([path]) => path.endsWith("Viewer.tsx"))) {
    for (const path of by) expect(fileAt(path).code, `${path} opens ${heavy}`).toMatch(/\buseViewer\(/);
  }
});

test("a script that moves the page asks how the visitor likes it moved", () => {
  // globals.css can't stop a scroll that's asked for as smooth.
  expect(offenders(/behavior:\s*["']smooth["']/)).toEqual([]);
  expect(offenders(/scrollBehavior\(\)/).length).toBeGreaterThan(1);
});

// ── Writing ──
//
// Writing is held as HTML, cleaned on the server and drawn through React
// elements. Tiptap loads only with the editor, raw HTML reaches a page only
// as JSON-LD, each HTML library has one home, nothing the browser runs
// imports the server's mail code (sanitize-html, node:crypto, postal-mime come
// with it), and each screen that writes uses the kit's RichTextField.

const RICH_EDITOR = "src/components/ui/fields/RichTextEditor.tsx";
const MAIL_HTML = "src/lib/email/mail-html.ts";
const RICH_TEXT = "src/lib/rich-text.ts";
const WRITING_SURFACES = [
  "src/components/admin/ComposeEmail.tsx",
  "src/components/messages/PortalMessageBox.tsx",
  "src/components/admin/AdminProjectEditForm.tsx",
  "src/components/admin/ai/CopyDrafter.tsx",
];

test("Tiptap is imported only by the rich-text editor", () => {
  expect(offenders(/["']@tiptap\//, [RICH_EDITOR])).toEqual([]);
  expect(fileAt(RICH_EDITOR).code).toMatch(/["']@tiptap\/react["']/);
});

const JSON_LD = "src/components/JsonLd.tsx";

test("raw HTML goes into a page only as JSON-LD, in one component that escapes it as it's written", () => {
  expect(offenders(/dangerouslySetInnerHTML/, [JSON_LD])).toEqual([]);
  // The escape is chained on JSON.stringify, so no text goes in without it.
  const { code } = fileAt(JSON_LD);
  expect(code.match(/dangerouslySetInnerHTML/g)).toHaveLength(1);
  expect(code).toContain('dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, "\\\\u003c") }}');
  // A plain tag, in the page's first answer. next/script would queue it for
  // the browser's scripts.
  expect(offenders(/application\/ld\+json/, [JSON_LD])).toEqual([]);
  expect(code).not.toMatch(/next\/script/);
  for (const path of ["layout.tsx", "faq/page.tsx", "services/[category]/page.tsx", "journal/[slug]/page.tsx"]) {
    expect(fileAt(`src/app/${path}`).code, path).toMatch(/<JsonLd data=\{/);
  }
});

test("every word on a PDF passes through the one place that leaves out what the fonts can't draw", () => {
  const imported = (path: string) => [...fileAt(path).code.matchAll(/import\s*\{([^}]*)\}\s*from\s*"@react-pdf\/renderer"/g)].flatMap((m) => m[1].split(",").map((name) => name.trim().split(" ")[0]));
  const own = files.filter((f) => /@react-pdf\/renderer/.test(f.code)).map((f) => f.path);
  expect(own).toEqual(expect.arrayContaining(["shoot-plan", "wedding-day-plan", "wedding-films-plan", "parts", "text"].map((name) => `src/lib/pdf/${name}.tsx`)));
  expect(own.filter((path) => imported(path).some((name) => ["Text", "Link", "Note"].includes(name)))).toEqual(["src/lib/pdf/text.tsx"]);
});

test("the plan PDFs register their fonts, and read and label an answer, in one place", () => {
  const PARTS = "src/lib/pdf/parts.tsx";
  expect(offenders(/Font\.register\(/, [PARTS])).toEqual([]);
  // render.tsx loads a document, and its fonts, only when a PDF is made.
  expect(offenders(/["'](?:@\/lib\/pdf|\.\.?\/(?:pdf\/)?)\/?parts["']/, ["shoot-plan", "wedding-day-plan", "wedding-films-plan"].map((plan) => `src/lib/pdf/${plan}.tsx`))).toEqual([]);
});

test("sanitize-html is imported only in mail-html.ts, and htmlparser2 only in rich-text.ts", () => {
  expect(offenders(/["']sanitize-html(?:\/[^"']*)?["']/, [MAIL_HTML])).toEqual([]);
  expect(offenders(/["']htmlparser2(?:\/[^"']*)?["']/, [RICH_TEXT])).toEqual([]);
  expect(fileAt(MAIL_HTML).code).toMatch(/["']sanitize-html["']/);
  expect(fileAt(RICH_TEXT).code).toMatch(/["']htmlparser2["']/);
});

test("no component imports the server's mail code itself", () => {
  // One drawn on the server reads a thread through message-visibility.ts. What
  // the browser runs may not reach it by any route (above).
  const serverMail = /["'](?:@\/lib\/email\/|(?:\.\.?\/)+(?:lib\/)?(?:email\/)?)(?:mail-html|inbound)["']/;
  const components = files.filter((f) => f.path.startsWith("src/components/"));
  expect(components.map((f) => f.path)).toContain("src/components/messages/MessageThread.tsx");
  expect(components.filter((f) => serverMail.test(f.code)).map((f) => f.path)).toEqual([]);
});

test("every screen that writes uses RichTextField: no <textarea in Compose or the project form, and no AssistedTextarea in the portal box", () => {
  for (const path of WRITING_SURFACES) {
    expect(fileAt(path).code, path).toMatch(/import RichTextField from "@\/components\/ui\/fields\/RichTextField"/);
    expect(fileAt(path).code, path).toMatch(/<RichTextField\b/);
  }
  for (const path of ["src/components/admin/ComposeEmail.tsx", "src/components/admin/AdminProjectEditForm.tsx"]) {
    expect(fileAt(path).code, path).not.toMatch(/<textarea\b/);
  }
  expect(fileAt("src/components/messages/PortalMessageBox.tsx").code).not.toMatch(/\bAssistedTextarea\b/);
});
