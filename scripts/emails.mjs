#!/usr/bin/env node
// Every email the site sends and both planning PDFs, with made-up people, as
// another commit draws them and as this copy does, side by side on one page.
// It sends nothing: tests/e2e/support/send-every-email.ts runs the site's own
// code against stand-ins, with no settings and no network.
//
//   npm run emails                  GitHub's main, as last fetched, beside this copy,
//                                   in .pictures/emails/index.html
//   npm run emails -- <commit>      another commit beside this copy
//   npm run emails -- words <commit>
//       writes the words every email says there, which the spec holds each
//       email to (tests/e2e/support/email-words.json). For when an email's
//       words are meant to change: commit them, then run it with HEAD.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { keptWords } from "../tests/e2e/support/mail-words.ts";

const root = join(import.meta.dirname, "..");
const out = join(root, ".pictures", "emails");
const support = join("tests", "e2e", "support");
const words = join(root, support, "email-words.json");

const PLANS = { weddings: "Wedding Day Plan", "wedding-films": "Wedding Films Plan" };

// Runs one of the suite's drawing scripts in a copy of the site, whose last
// line is what it made.
function run(copy, script, ...args) {
  const printed = execFileSync(process.execPath, ["--import", "tsx", join(support, script), ...args], {
    cwd: copy,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
  });
  return JSON.parse(printed.trim().split("\n").at(-1));
}

// The site's code as a commit has it, for as long as `work` takes, with this
// copy's made-up people, so both sides are drawn from the same details.
function at(commit, work) {
  const copy = join(root, ".pictures", "at-commit");
  rmSync(copy, { recursive: true, force: true });
  mkdirSync(copy, { recursive: true });
  try {
    const files = execFileSync("git", ["archive", commit, "src", "public/fonts", "tsconfig.json", "package.json"], {
      cwd: root,
      maxBuffer: 512 * 1024 * 1024,
    });
    execFileSync("tar", ["-xf", "-", "-C", copy], { input: files });
    cpSync(join(root, support), join(copy, support), { recursive: true });
    return work(copy);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

const drawn = (copy) => ({
  emails: run(copy, "send-every-email.ts"),
  plans: Object.fromEntries(Object.keys(PLANS).map((plan) => [plan, run(copy, "render-plan.tsx", plan, "made-up", "pdf")])),
});

const escape = (text) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

function page(commit, before, after) {
  for (const [set, { plans }] of Object.entries({ before, after })) {
    mkdirSync(join(out, set), { recursive: true });
    for (const [plan, { pdf }] of Object.entries(plans)) writeFileSync(join(out, set, `${plan}.pdf`), Buffer.from(pdf, "base64"));
  }
  const titles = { before: `Before (${escape(commit)})`, after: "After (this copy)" };
  const key = (email) => `${email.name}/${email.to}`;
  const were = new Map(before.emails.map((email) => [key(email), email]));
  let changed = 0;
  const email = (now) => {
    const was = were.get(key(now));
    const same = was && JSON.stringify(keptWords(was)) === JSON.stringify(keptWords(now));
    if (!same) changed++;
    const frame = (set, one) =>
      one
        ? `<figure><figcaption>${titles[set]}</figcaption><iframe title="${escape(`${set}: ${now.name}`)}" srcdoc="${escape(one.html ?? `<pre>${escape(one.text)}</pre>`)}"></iframe></figure>`
        : `<figure><figcaption>${titles[set]}</figcaption><p>Not sent there.</p></figure>`;
    return `<section><h3>${escape(now.name)}</h3><p>To ${now.to === "julian" ? "Julian" : "the client"}: ${escape(now.subject)}. ${same ? "Same words." : "<b>The words differ.</b>"}</p><div class="pair">${frame("before", was)}${frame("after", now)}</div></section>`;
  };
  const plan = ([slug, title]) =>
    `<section><h3>${title}</h3><p>${before.plans[slug].pages.length} pages before, ${after.plans[slug].pages.length} after.</p><div class="pair">${["before", "after"]
      .map((set) => `<figure><figcaption>${titles[set]}</figcaption><embed type="application/pdf" src="${set}/${slug}.pdf"><a href="${set}/${slug}.pdf">Open it alone</a></figure>`)
      .join("")}</div></section>`;
  const written = after.emails.filter((one) => one.template);
  const own = after.emails.filter((one) => !one.template);
  writeFileSync(
    join(out, "index.html"),
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Emails and plans, before and after</title>
<style>
body { font: 16px/1.5 system-ui, sans-serif; margin: 24px; background: #f2f2f2; color: #111; }
.bar { position: sticky; top: 0; z-index: 1; display: flex; flex-wrap: wrap; gap: 8px 24px; padding: 12px 0; background: #f2f2f2; }
.pair { display: flex; flex-wrap: wrap; gap: 16px; align-items: flex-start; }
section { margin-bottom: 48px; }
h2 { scroll-margin-top: 64px; }
h3 { margin: 0; }
section p { margin: 0 0 12px; }
figure { margin: 0; }
iframe, embed { display: block; border: 1px solid #ccc; background: #fff; }
iframe { width: 680px; max-width: 92vw; }
embed { width: 680px; max-width: 92vw; height: 880px; }
.phone iframe { width: 375px; }
/* Roughly what Gmail's app on an iPhone does to an email in dark mode. */
.dark iframe { filter: invert(1) hue-rotate(180deg); }
</style>
</head>
<body>
<h1>Emails and plans, before and after</h1>
<div class="bar"><a href="#plans">Plans</a><a href="#own">The site's emails</a><a href="#written">Written in Compose</a>
<label><input type="checkbox" onchange="look('phone', this.checked)"> At a phone's width</label>
<label><input type="checkbox" onchange="look('dark', this.checked)"> Darkened by the mail app</label></div>
<p>${changed ? `The words differ in ${changed} of them.` : "Every email says the same words."}</p>
<h2 id="plans">Plans</h2>
${Object.entries(PLANS).map(plan).join("\n")}
<h2 id="own">The site's emails</h2>
${own.map(email).join("\n")}
<h2 id="written">Written in Compose, from each template</h2>
${written.map(email).join("\n")}
<script>
const frames = [...document.querySelectorAll("iframe")];
const fit = (frame) => { frame.style.height = "0"; frame.style.height = frame.contentDocument.documentElement.scrollHeight + 2 + "px"; };
for (const frame of frames) { frame.addEventListener("load", () => fit(frame)); if (frame.contentDocument?.readyState === "complete") fit(frame); }
function look(how, on) { document.body.classList.toggle(how, on); frames.forEach(fit); }
</script>
</body>
</html>
`,
  );
  console.log(`${after.emails.length} emails and ${Object.keys(PLANS).length} plans: ${join(out, "index.html")}`);
  if (changed) console.log(`The words differ in ${changed} of them.`);
}

const [what = "origin/main", commit] = process.argv.slice(2);
if (what === "words") {
  if (!commit) {
    console.error("Usage: npm run emails -- words <commit>");
    process.exit(2);
  }
  // Compose's templates are worded in their own file, and theirs to change.
  const kept = at(commit, (copy) => run(copy, "send-every-email.ts")).filter((email) => !email.template);
  writeFileSync(words, `${JSON.stringify(kept.map(keptWords), null, 1)}\n`);
  console.log(`The words of ${kept.length} emails: ${words}`);
} else {
  page(what, at(what, drawn), drawn(root));
}
