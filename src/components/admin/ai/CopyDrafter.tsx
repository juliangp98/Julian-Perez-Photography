"use client";

// Drafts website copy for review in Studio (/api/admin/draft-copy): a new
// journal post from a topic (title, excerpt, tags and body), or a service or
// portfolio page's tagline, description and intro from its live copy. Each
// part is copyable; nothing is published. A journal post's body is editable
// rich text, copied as HTML and text so a paste into Studio keeps its
// paragraphs, bold, italics, lists, quotes and links; each new draft starts
// it afresh. Changing what to draft clears the draft on screen. Either asks first
// when he has edited the one that would go.
//
// A journal post may start from a project (`start`, from the address, or picked
// from the finished ones here): the facts and words to tick stand over the box,
// which asks how it went in place of a topic (ProjectPost.tsx). The one box holds
// what he typed either way, so it's still there when the project turns out to be
// gone. Another project starts afresh, asking first when something would be lost,
// and this session or its whole booking keeps what's typed and ticked. A draft is
// shown with the choice it was made from, and kept with his edits while it isn't
// on the page (kept-drafts.ts). A refusal reads the page again, since something on
// it has changed.

import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Select from "@/components/ui/fields/Select";
import Button from "@/components/ui/Button";
import CopyButton from "@/components/ui/CopyButton";
import CopyField from "@/components/ui/CopyField";
import FormStatus from "@/components/ui/FormStatus";
import Label from "@/components/ui/Label";
import SelectField from "@/components/ui/fields/SelectField";
import RichTextField from "@/components/ui/fields/RichTextField";
import Field, { inputClass, labelClass } from "@/components/ui/fields/Field";
import { textLink } from "@/components/ui/tab-look";
import { LINES_MAX, POST_LINES, POST_REFUSAL, POST_TYPES as TYPES, type PostFlag, type PostProjectChoice, type PostStart } from "@/lib/journal-words";
import { parseRich, serializeRich, textOf, textToHtml } from "@/lib/rich-text";
import { dropDrafts, editDraft, keepDraft, useKeptDraft, type KeptDraft } from "./kept-drafts";
import ProjectPostFields, { Flags, Limits, useProjectPost } from "./ProjectPost";
import { useAiAction } from "./useAiAction";

export type CopySubject = {
  kind: "service" | "portfolio";
  slug: string;
  title: string;
};

type Mode = "tighten" | "rewrite" | "fresh";
type Copy = { tagline: string; description: string; intro: string[] };
type Post = { title: string; excerpt: string; body: string; tags: string[] };
// `flags` and `noted` come with a post from a project alone.
type Draft = { kind: "journal"; post: Post; flags: PostFlag[]; noted: boolean } | { kind: "page"; copy: Copy };

// The "What to draft" value for a new journal post; a page is "<kind>:<slug>".
const JOURNAL = "journal";

const MODES: { value: Mode; label: string }[] = [
  { value: "tighten", label: "Tighten the current copy" },
  { value: "rewrite", label: "Rewrite it fresh" },
  { value: "fresh", label: "Draft from scratch" },
];

const POST_TYPES = [{ value: "", label: "Any type" }, ...TYPES.map((value) => ({ value, label: value }))];

const LEAVE = "Start from something else? What you typed and the draft here go.";
const REPLACE = "Draft it again? Your edits to this one go.";
const CLEAR = "Draft something else? Your edits to this one go.";
// Set as a project, or none, is picked here, since the drafter it opens is a new
// one: a journal post is still what's being drafted there, and the list should
// still have the focus.
let picking = false;
const PICKER = "cd-project";

const studioLink = (
  <Link href="/studio" target="_blank" rel="noreferrer" className={textLink}>
    Studio
  </Link>
);

// What a draft is kept by: the project and how much of its booking, or nothing
// for one from a topic or a page.
const scopeOf = (start: PostStart, all: boolean) => `${start.id} ${all ? "all" : "one"}`;
const NO_PROJECT = "";

const isEdited = (kept: KeptDraft<Draft> | undefined) =>
  kept?.draft.kind === "journal" && kept.html !== undefined && kept.html !== textToHtml(kept.draft.post.body);

// The journal draft's body: the draft's text as paragraphs, editable, with a
// Copy that writes the edited body as HTML and as text.
function DraftBody({ html, onChange, onCopied, help }: { html: string; onChange: (html: string) => void; onCopied: () => void; help: ReactNode }) {
  const copy = useMemo(() => {
    const nodes = parseRich(html);
    return { text: textOf(nodes), html: serializeRich(nodes) };
  }, [html]);
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <Label id="cd-body-label">Body</Label>
        <CopyButton text={copy.text} html={copy.html} what="Body" onCopied={onCopied} />
      </div>
      <RichTextField id="cd-body" labelledBy="cd-body-label" value={html} onChange={onChange} rows={12} help={help} />
    </div>
  );
}

export default function CopyDrafter({
  subjects,
  projects = [],
  start,
  note,
}: {
  subjects: CopySubject[];
  // The finished projects a journal post can start from.
  projects?: PostProjectChoice[];
  // The project a journal post starts from, when the address names one.
  start?: PostStart;
  // Why it isn't here, when it names one that can't be shown.
  note?: string;
}) {
  const router = useRouter();
  // The project being opened, until its page comes.
  const [opening, startOpening] = useTransition();
  const [next, setNext] = useState<string>();
  const [selected, setSelected] = useState(start || picking ? JOURNAL : "");
  // A draft from a topic or a page is this drafter's alone, so one that comes once
  // it has gone is dropped.
  const here = useRef(true);
  useEffect(() => {
    if (picking) document.getElementById(PICKER)?.focus();
    picking = false;
    here.current = true;
    return () => {
      here.current = false;
      dropDrafts(NO_PROJECT);
    };
  }, []);
  const [mode, setMode] = useState<Mode>("tighten");
  const [angle, setAngle] = useState("");
  const [topic, setTopic] = useState("");
  const [postType, setPostType] = useState("");
  const journal = selected === JOURNAL;
  const project = journal ? start : undefined;
  const fromProject = useProjectPost(start, topic);
  const { run, status, line, reset } = useAiAction<Draft>(
    "/api/admin/draft-copy",
    (json) =>
      !json.drafted
        ? null
        : json.post
          ? {
            kind: "journal",
            post: json.post as Post,
            flags: Array.isArray(json.flags) ? (json.flags as PostFlag[]) : [],
            noted: json.noted !== false,
          }
          : { kind: "page", copy: json.copy as Copy },
    {
      typed: !!(journal ? topic : angle).trim(),
      // Gone, or changed since the page was read: show it as it is now.
      onFailed: (status) => {
        if (project && (status === 404 || status === 409)) router.refresh();
      },
    },
  );

  const whole = !!start?.booking?.all;
  const scope = project ? scopeOf(project, whole) : NO_PROJECT;
  const kept = useKeptDraft<Draft>(scope);
  const beside = useKeptDraft<Draft>(start ? scopeOf(start, !whole) : NO_PROJECT);
  const draft = kept?.draft;

  const services = subjects.filter((s) => s.kind === "service");
  const portfolios = subjects.filter((s) => s.kind === "portfolio");
  const ready = project ? fromProject.ready : journal ? !!topic.trim() : !!selected;

  function choose(value: string) {
    // One from a project is kept for when he comes back to it.
    if (!project && isEdited(kept) && !window.confirm(CLEAR)) return;
    setSelected(value);
    dropDrafts(NO_PROJECT);
    reset();
  }

  const address = (id: string, all = false) =>
    `/admin/content?tab=copy${id ? `&project=${id}` : ""}${all ? "&sessions=all" : ""}`;
  function pick(id: string) {
    if (id === (start?.id ?? "")) return;
    if ((topic.trim() || fromProject.typed || kept || (start && beside)) && !window.confirm(LEAVE)) return;
    reset();
    if (start) dropDrafts(scopeOf(start, true), scopeOf(start, false));
    setNext(id);
    picking = true;
    startOpening(() => router.push(address(id), { scroll: false }));
  }
  // The open project is listed whether or not it's finished.
  const choices = start && !projects.some((p) => p.id === start.id) ? [{ id: start.id, name: start.name }, ...projects] : projects;

  async function submit() {
    if (!ready || status === "loading") return;
    if (isEdited(kept) && !window.confirm(REPLACE)) return;
    const [kind, ...rest] = selected.split(":");
    const made = await run(
      project
        ? fromProject.post(postType)
        : journal
          ? { kind: "journal", topic, postType: postType || undefined }
          : { kind, slug: rest.join(":"), mode, angle: angle.trim() || undefined },
    );
    // One that brings nothing leaves the draft on screen as it is.
    if (made && (project || here.current)) keepDraft(scope, made);
  }

  return (
    <div className="space-y-5">
      {note && <p role="status">{note}</p>}
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label htmlFor="cd-subject" className={labelClass}>
            What to draft
          </label>
          <Select id="cd-subject" value={selected} onChange={(e) => choose(e.target.value)}>
            <option value="">Choose…</option>
            <optgroup label="Journal">
              <option value={JOURNAL}>A new journal post</option>
            </optgroup>
            <optgroup label="Services">
              {services.map((s) => (
                <option key={`service:${s.slug}`} value={`service:${s.slug}`}>
                  {s.title}
                </option>
              ))}
            </optgroup>
            <optgroup label="Portfolios">
              {portfolios.map((s) => (
                <option key={`portfolio:${s.slug}`} value={`portfolio:${s.slug}`}>
                  {s.title}
                </option>
              ))}
            </optgroup>
          </Select>
        </div>
        {journal ? (
          <SelectField
            id="cd-type"
            label={
              <>
                Post type <span className="text-muted font-normal">(optional)</span>
              </>
            }
            value={postType}
            onChange={setPostType}
            options={POST_TYPES}
          />
        ) : (
          <SelectField
            id="cd-mode"
            label="What to do"
            value={mode}
            onChange={(v) => setMode(v as Mode)}
            options={MODES}
          />
        )}
      </div>
      {journal && choices.length > 0 && (
        <SelectField
          id={PICKER}
          label={
            <>
              Start from a project <span className="text-muted font-normal">(optional)</span>
            </>
          }
          value={(opening ? next : undefined) ?? start?.id ?? ""}
          onChange={pick}
          placeholder="None, from a topic"
          clearable
          help={opening ? "Reading the project…" : "Only finished projects show here."}
          options={choices.map((p) => ({ value: p.id, label: p.name }))}
        />
      )}
      {project && (
        <ProjectPostFields
          start={project}
          post={fromProject}
          busy={opening || status === "loading"}
          otherDraft={!!beside}
          onScope={(all) => startOpening(() => router.push(address(project.id, all), { scroll: false }))}
        />
      )}
      {project ? (
        // What he typed stays in the box while a draft is off.
        (project.ready || topic.trim()) && (
          <Field
            id="cd-lines"
            label="How did it go?"
            help={project.booking?.all ? POST_LINES.howEach : POST_LINES.how}
          >
            <textarea
              id="cd-lines"
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              rows={5}
              maxLength={LINES_MAX}
              aria-describedby="cd-lines-help"
              className={inputClass}
            />
          </Field>
        )
      ) : journal ? (
        <div>
          <label htmlFor="cd-topic" className={labelClass}>
            Topic or brief
          </label>
          <textarea
            id="cd-topic"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            rows={4}
            placeholder="e.g. Why I shoot weddings documentary-style, and what that means for a couple's day. Or: 5 tips for a relaxed engagement session in the DMV."
            className={inputClass}
          />
        </div>
      ) : (
        <div>
          <label htmlFor="cd-angle" className={labelClass}>
            Angle / emphasis <span className="text-muted font-normal">(optional)</span>
          </label>
          <input
            id="cd-angle"
            value={angle}
            onChange={(e) => setAngle(e.target.value)}
            placeholder="e.g. lean into the documentary style, or emphasize DMV venues"
            className={inputClass}
          />
        </div>
      )}
      {(!project || project.ready) && (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="main"
            onClick={submit}
            loading={status === "loading"}
            loadingLabel="Drafting…"
            disabled={!ready}
          >
            {journal ? "Draft post" : "Polish copy"}
          </Button>
          {/* A draft that came shows below, so only one that didn't says so. */}
          <FormStatus state={status === "done" ? "idle" : line.state} error={line.error} />
        </div>
      )}

      {kept && draft?.kind === "journal" && (!project || project.ready) && (
        <div className="space-y-4 border-t border-border pt-5">
          <Flags flags={draft.flags} />
          {!draft.noted && <p role="status">{POST_REFUSAL.notNoted}</p>}
          <CopyField label="Title" value={draft.post.title} />
          {draft.post.excerpt && <CopyField label="Excerpt" value={draft.post.excerpt} />}
          {draft.post.tags.length > 0 && <CopyField label="Tags" value={draft.post.tags.join(", ")} />}
          <DraftBody
            key={kept.n}
            html={kept.html ?? textToHtml(draft.post.body)}
            onChange={(html) => editDraft(scope, { html })}
            onCopied={() => editDraft(scope, { copied: kept.html })}
            help={
              <>
                AI draft. Review and edit it, then create a new post in {studioLink} and add a cover image and publish
                date there. Copy the body from here to keep its formatting and links. Nothing is published until you
                do.
              </>
            }
          />
          {project && (
            <>
              <p>Add a cover photo in Studio.</p>
              <Limits lines={project.limits} title="Limits to keep to" />
            </>
          )}
        </div>
      )}
      {draft?.kind === "page" && (
        <div className="space-y-4 border-t border-border pt-5">
          {draft.copy.tagline && <CopyField label="Tagline" value={draft.copy.tagline} />}
          {draft.copy.description && <CopyField label="Description" value={draft.copy.description} />}
          {draft.copy.intro.length > 0 && <CopyField label="Intro" value={draft.copy.intro.join("\n\n")} />}
          <p className="text-[0.9375rem] text-muted">
            AI draft. Review it, then update the page in {studioLink}. Nothing changes on the site until you save it
            there.
          </p>
        </div>
      )}
    </div>
  );
}
