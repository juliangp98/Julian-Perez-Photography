"use client";

// The writing field's editor, loaded on its own by RichTextField (next/dynamic,
// client only), so Tiptap reaches only the screens that write. The one file
// that imports @tiptap. It holds the editable text, the live Formatting
// toolbar and the link dialog, and draws nothing until the editor exists,
// then tells the field (onReady) in the same commit, so the field's box and
// the editor never show together or not at all.
//
// What the editor can make is what the cleaner keeps: paragraphs, line
// breaks, bold, italics, underline, bulleted and numbered lists, quotes and
// links. Headings, code, rules and strike-through are off, and a paste keeps
// only those. A link is accepted only by the one link rule (isSafeHref), so a
// javascript:, data: or relative address pasted or typed stays text. A typed
// http:// or https:// address links itself, a bare domain never does, and
// the editor writes no target, rel or class on a link. An address given to
// selected words makes them the link, but when they are one whole blank to
// fill ("[WeTransfer link]") it takes their place, pasted or typed in the
// dialog: a blank left as a link's words would still count as unfilled. Tab
// always leaves the editor, from a list too: nothing here indents or nests on
// Tab. Typing right after a link's words never extends the link.
//
// Controlled: each change goes out through onChange and is remembered, so
// when it comes back as `value` (even late, or behind newer typing) it is
// recognised and never put back over the text. Any other `value` (a template,
// an AI draft, a chip) replaces the text without an onChange. Values are
// compared by their canonical form (sameRich), never as raw strings.

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  EditorContent,
  Extension,
  getMarkRange,
  useEditor,
  useEditorState,
  type ChainedCommands,
  type Editor,
  type KeyboardShortcutCommand,
} from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { ListItem, ListKeymap } from "@tiptap/extension-list";
import { Placeholder } from "@tiptap/extensions";
import { keydownHandler } from "@tiptap/pm/keymap";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import type { Node as PmNode, Slice } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";
import Button from "@/components/ui/Button";
import TextField from "./TextField";
import RichTextToolbar, { type FormatCommand, type FormatState } from "./RichTextToolbar";
import { isSafeHref, sameRich, unfilledParts } from "@/lib/rich-text";

export type RichTextEditorProps = {
  id: string;
  value: string;
  onChange: (html: string) => void;
  // Called from a layout effect once the editor exists.
  onReady: () => void;
  // One of the two names the field gives it.
  labelledBy?: string;
  ariaLabel?: string;
  describedBy?: string;
  invalid: boolean;
  placeholder?: string;
  // A count: each new one focuses the text. focusFrom is the count when the
  // field mounted, so only asks made since then are answered.
  focusRequest: number;
  focusFrom: number;
  // The editable's classes and minimum height, the same as the field's box.
  areaClass: string;
  minHeight: string;
};

// The dialog's one error, under Address.
const ADDRESS_HELP = "Use a web address like example.com, an email address, or tel: and a phone number.";

const TYPED_WEB = /^https?:\/\//i;
const WITH_SCHEME = /^(?:https?|mailto|tel):/i;
const EMAIL = /^[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+$/;
const DOMAIN = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i;

// What the dialog's Address becomes: an address with http(s), mailto or tel
// as typed, "example.com" as https://example.com, "name@example.com" as a
// mailto link. Anything else isn't a link.
function linkAddress(typed: string): string | undefined {
  const trimmed = typed.trim();
  // A phone number as people write it: "tel:+1 (555) 123-4567".
  const address = /^tel:/i.test(trimmed) ? `tel:${trimmed.slice(4).replace(/[\s().-]/g, "")}` : trimmed;
  if (!address || /\s/.test(address)) return undefined;
  if (WITH_SCHEME.test(address)) return isSafeHref(address) ? address : undefined;
  if (EMAIL.test(address)) return `mailto:${address}`;
  if (DOMAIN.test(address)) return `https://${address}`;
  return undefined;
}

// A pasted or dropped link keeps its address and nothing else: no target,
// rel, class or title reaches the text. Parsed in an inert template, so
// nothing in it runs or loads.
function withoutLinkAttributes(html: string): string {
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const a of template.content.querySelectorAll("a")) {
    for (const name of ["target", "rel", "class", "title"]) a.removeAttribute(name);
  }
  return template.innerHTML;
}

function withoutTab(shortcuts: Record<string, KeyboardShortcutCommand>): Record<string, KeyboardShortcutCommand> {
  const kept = { ...shortcuts };
  delete kept.Tab;
  delete kept["Shift-Tab"];
  return kept;
}

// The list item and the list keys without their Tab handling (sink, lift, and
// pulling a paragraph into the list above), so Tab never traps focus.
const ListItemWithoutTab = ListItem.extend({
  addKeyboardShortcuts() {
    return withoutTab(this.parent?.() ?? {});
  },
});
const ListKeymapWithoutTab = ListKeymap.extend({
  addKeyboardShortcuts() {
    return withoutTab(this.parent?.() ?? {});
  },
});

// Text typed at a link's end goes in beside it, not into it. A link's words
// stay the words it was given; inside a link, typing edits it as usual.
function typedAfterLink(view: EditorView, from: number, to: number, text: string): boolean {
  const { state } = view;
  const link = state.schema.marks.link;
  const before = state.doc.resolve(from).nodeBefore;
  const mark = before && link ? link.isInSet(before.marks) : undefined;
  if (!mark) return false;
  const after = state.doc.resolve(to).nodeAfter;
  if (after && mark.isInSet(after.marks)) return false;
  const tr = state.tr.insertText(text, from, to);
  tr.removeMark(from, from + text.length, link);
  view.dispatch(tr);
  return true;
}

// Typing after a link stays out of it.
const LinkEdges = Extension.create({
  name: "linkEdges",
  addProseMirrorPlugins() {
    return [new Plugin({ props: { handleTextInput: typedAfterLink } })];
  },
});

// Mod-K opens the link dialog. Registered once the editor exists, since the
// dialog lives in the component.
const LINK_KEY = new PluginKey("linkDialogKey");

function extensionsFor(placeholder: string | undefined) {
  return [
    StarterKit.configure({
      heading: false,
      code: false,
      codeBlock: false,
      horizontalRule: false,
      strike: false,
      listItem: false,
      listKeymap: false,
      link: {
        openOnClick: false,
        autolink: true,
        linkOnPaste: true,
        defaultProtocol: "https",
        HTMLAttributes: { target: null, rel: null, class: null },
        isAllowedUri: (url) => isSafeHref(url),
        shouldAutoLink: (url) => TYPED_WEB.test(url),
      },
    }),
    ListItemWithoutTab,
    ListKeymapWithoutTab,
    LinkEdges,
    ...(placeholder ? [Placeholder.configure({ placeholder })] : []),
  ];
}

const TOGGLES: Partial<Record<FormatCommand, (chain: ChainedCommands) => ChainedCommands>> = {
  bold: (chain) => chain.toggleBold(),
  italic: (chain) => chain.toggleItalic(),
  underline: (chain) => chain.toggleUnderline(),
  bulletList: (chain) => chain.toggleBulletList(),
  orderedList: (chain) => chain.toggleOrderedList(),
  blockquote: (chain) => chain.toggleBlockquote(),
};

// Bold, italics and underline off, lists and quotes back to paragraphs, over
// the selection (or the cursor's paragraph). Links stay: one is removed in
// its dialog, so a named link never turns into bare words by accident.
function clearFormatting(editor: Editor) {
  const { state } = editor;
  const { empty, from, to, $from } = state.selection;
  const range = empty ? { from: $from.start(), to: $from.end() } : { from, to };
  const marks = ["bold", "italic", "underline"].flatMap((name) => state.schema.marks[name] ?? []);
  editor
    .chain()
    .focus()
    .command(({ tr }) => {
      for (const mark of marks) {
        tr.removeMark(range.from, range.to, mark);
        tr.removeStoredMark(mark);
      }
      return true;
    })
    .clearNodes()
    .run();
}

type Range = { from: number; to: number };

// A range without the spaces, line breaks and paragraph ends at its edges,
// so a link made over "gallery " leaves the space where it was, and one
// over words that run to the next line keeps the two lines apart.
function withoutEdges(doc: PmNode, { from, to }: Range): Range {
  const blank = (at: number) => !/\S/.test(doc.textBetween(at, at + 1, "\n", "\n"));
  let start = from;
  let end = to;
  while (start < end && blank(start)) start++;
  while (end > start && blank(end - 1)) end--;
  return start < end ? { from: start, to: end } : { from, to: from };
}

// Whether a range's words are one whole blank and nothing else.
function isBlank(doc: PmNode, { from, to }: Range): boolean {
  const words = doc.textBetween(from, to, "\n", "\n");
  return unfilledParts(words)[0] === words;
}

// A web address pasted over one whole blank takes its place, as a link that
// shows itself. It keeps the blank's own marks (bold stays bold). A link
// copied from a page that shortens its words ("https://…/3b1c9e…") shows and
// goes to the address behind it. Anything else is pasted as usual.
function pasteOverBlank(view: EditorView, _event: ClipboardEvent, slice: Slice): boolean {
  const words = slice.content.textBetween(0, slice.content.size, "\n", "\n").trim();
  if (!TYPED_WEB.test(words) || /\s/.test(words)) return false;
  const { state } = view;
  const link = state.schema.marks.link;
  let behind: string | undefined;
  slice.content.descendants((node) => {
    behind ??= node.marks.find((mark) => mark.type === link)?.attrs.href as string | undefined;
  });
  const address = (behind ?? words).trim();
  if (!TYPED_WEB.test(address) || !isSafeHref(address)) return false;
  const { from, to } = withoutEdges(state.doc, state.selection);
  if (!link || !isBlank(state.doc, { from, to })) return false;
  const kept = state.doc.nodeAt(from)?.marks ?? [];
  const tr = state.tr.replaceWith(from, to, state.schema.text(address, link.create({ href: address }).addToSet(kept)));
  tr.setSelection(TextSelection.create(tr.doc, from + address.length));
  view.dispatch(tr.setMeta("preventAutolink", true).scrollIntoView());
  return true;
}

type LinkEdit = {
  // Where the link goes: the link being edited, the selected words, or the
  // cursor. Read against `doc`, the text when the dialog opened.
  range: Range;
  // Where the selection was, for Cancel and Escape.
  was: Range;
  editing: boolean;
  doc: Editor["state"]["doc"];
};

export default function RichTextEditor({
  id,
  value,
  onChange,
  onReady,
  labelledBy,
  ariaLabel,
  describedBy,
  invalid,
  placeholder,
  focusRequest,
  focusFrom,
  areaClass,
  minHeight,
}: RichTextEditorProps) {
  // The changes sent out and not yet seen back as `value`, oldest first.
  const sent = useRef<string[]>([]);
  // The last value sent or taken, so a change that leaves the canonical form
  // as it was (a trailing empty paragraph the editor adds) sends nothing.
  const last = useRef(value);
  const openLinkRef = useRef<() => void>(() => {});
  const [content] = useState(value);

  const extensions = useMemo(() => extensionsFor(placeholder), [placeholder]);
  const editorProps = useMemo(() => {
    const attributes: Record<string, string> = {
      id,
      role: "textbox",
      "aria-multiline": "true",
      class: areaClass,
      style: `min-height: ${minHeight}`,
    };
    if (labelledBy) attributes["aria-labelledby"] = labelledBy;
    if (ariaLabel) attributes["aria-label"] = ariaLabel;
    if (describedBy) attributes["aria-describedby"] = describedBy;
    if (invalid) attributes["aria-invalid"] = "true";
    if (placeholder) attributes["aria-placeholder"] = placeholder;
    return { attributes, transformPastedHTML: withoutLinkAttributes, handlePaste: pasteOverBlank };
  }, [id, areaClass, minHeight, labelledBy, ariaLabel, describedBy, invalid, placeholder]);

  const editor = useEditor({
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    extensions,
    content,
    editorProps,
    onUpdate: ({ editor: changed }) => {
      const html = changed.getHTML();
      if (sameRich(html, last.current)) return;
      last.current = html;
      sent.current.push(html);
      onChange(html);
    },
  });

  // The value sync. The editor's own changes coming back are dropped, with
  // every older one; any other value replaces the text, without an onChange.
  useLayoutEffect(() => {
    if (!editor) return;
    const pending = sent.current;
    const at = pending.findIndex((html) => html === value || sameRich(html, value));
    if (at >= 0) {
      sent.current = pending.slice(at + 1);
      return;
    }
    sent.current = [];
    last.current = value;
    if (sameRich(value, editor.getHTML())) return;
    editor.chain().setMeta("preventAutolink", true).setContent(value, { emitUpdate: false }).run();
  }, [editor, value]);

  useLayoutEffect(() => {
    if (editor) onReady();
  }, [editor, onReady]);

  const handledFocus = useRef(focusFrom);
  useEffect(() => {
    if (!editor || focusRequest <= handledFocus.current) return;
    handledFocus.current = focusRequest;
    editor.commands.focus();
  }, [editor, focusRequest]);

  const active = useEditorState({
    editor,
    selector: ({ editor: current }): FormatState | undefined =>
      current
        ? {
            bold: current.isActive("bold"),
            italic: current.isActive("italic"),
            underline: current.isActive("underline"),
            bulletList: current.isActive("bulletList"),
            orderedList: current.isActive("orderedList"),
            blockquote: current.isActive("blockquote"),
            link: current.isActive("link"),
          }
        : undefined,
  });

  // ── The link dialog ──
  const dialog = useRef<HTMLDialogElement>(null);
  const linkOpen = useRef(false);
  const [link, setLink] = useState<LinkEdit | null>(null);
  const [address, setAddress] = useState("");
  const [words, setWords] = useState("");
  const [addressError, setAddressError] = useState<string>();

  function openLink() {
    if (!editor || linkOpen.current) return;
    const { state } = editor;
    const { from, to } = state.selection;
    const type = state.schema.marks.link;
    // A link is edited when its words are selected or the cursor is inside
    // it; at its very end the cursor adds a new link beside it.
    const $from = state.doc.resolve(from);
    const around = type && $from.nodeBefore ? type.isInSet($from.nodeBefore.marks) : undefined;
    const inLink = from === to ? !!around && !!$from.nodeAfter && around.isInSet($from.nodeAfter.marks) : editor.isActive("link");
    const existing = type && inLink ? getMarkRange($from, type) : undefined;
    const range = existing ?? withoutEdges(state.doc, { from, to });
    const href = existing ? state.doc.nodeAt(existing.from)?.marks.find((m) => m.type === type)?.attrs.href : "";
    setLink({ range, was: { from, to }, editing: !!existing, doc: state.doc });
    setAddress(typeof href === "string" ? href : "");
    // A blank to fill opens with no words, so the address takes its place.
    setWords(isBlank(state.doc, range) ? "" : state.doc.textBetween(range.from, range.to, " "));
    setAddressError(undefined);
    linkOpen.current = true;
    dialog.current?.showModal();
  }

  useLayoutEffect(() => {
    openLinkRef.current = openLink;
  });

  useEffect(() => {
    if (!editor) return;
    const keys = keydownHandler({
      "Mod-k": () => {
        openLinkRef.current();
        return true;
      },
    });
    editor.registerPlugin(new Plugin({ key: LINK_KEY, props: { handleKeyDown: keys } }));
    return () => {
      if (!editor.isDestroyed) editor.unregisterPlugin(LINK_KEY);
    };
  }, [editor]);

  function closeLink() {
    linkOpen.current = false;
    setLink(null);
    if (dialog.current?.open) dialog.current.close();
  }

  // The dialog closed and the focus back in the text at once. Tiptap's focus
  // command waits a frame while the text isn't focused (it can't take focus
  // behind an open dialog), and a key typed in that frame would be lost.
  function backToText() {
    closeLink();
    editor?.view.focus();
  }

  // The range to change: as opened, or the selection now if the text was
  // replaced meanwhile (a template or a draft arriving).
  function rangeNow(edit: LinkEdit): Range {
    if (!editor || editor.state.doc === edit.doc) return edit.range;
    const { from, to } = editor.state.selection;
    return withoutEdges(editor.state.doc, { from, to });
  }

  function saveLink() {
    if (!editor || !link) return;
    const href = linkAddress(address);
    if (!href) {
      setAddressError(ADDRESS_HELP);
      return;
    }
    const shown = words.trim() || address.trim();
    const { state } = editor;
    const type = state.schema.marks.link;
    const range = rangeNow(link);
    backToText();
    const chain = editor.chain();
    if (range.from < range.to && state.doc.textBetween(range.from, range.to, " ") === shown) {
      chain.setTextSelection(range).setLink({ href }).setTextSelection(range.to);
    } else {
      // New words keep the marks of what they replace (bold stays bold).
      const kept =
        (range.from < range.to ? state.doc.nodeAt(range.from)?.marks : state.doc.resolve(range.from).marks()) ?? [];
      chain.insertContentAt(range, {
        type: "text",
        text: shown,
        marks: [...kept.filter((m) => m.type !== type).map((m) => m.toJSON()), { type: "link", attrs: { href } }],
      });
    }
    chain.setMeta("preventAutolink", true).run();
  }

  function removeLink() {
    if (!editor || !link) return;
    const range = rangeNow(link);
    backToText();
    editor.chain().setTextSelection(range).unsetLink().setTextSelection(range.to).run();
  }

  function cancelLink() {
    if (!editor || !link) return;
    const { was } = link;
    backToText();
    editor.chain().setTextSelection(was).run();
  }

  // Enter saves, and goes no further: the form around the field (the portal
  // box, the plan form) is never submitted from here.
  function saveOnEnter(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    saveLink();
  }

  function run(command: FormatCommand) {
    if (!editor) return;
    if (command === "link") return openLink();
    if (command === "clear") return clearFormatting(editor);
    const toggle = TOGGLES[command];
    if (toggle) toggle(editor.chain().focus()).run();
  }

  if (!editor) return null;

  return (
    <>
      <RichTextToolbar active={active ?? undefined} run={run} controls={id} />
      <EditorContent editor={editor} />
      <dialog
        ref={dialog}
        aria-labelledby={`${id}-link-title`}
        onCancel={(e) => {
          e.preventDefault();
          cancelLink();
        }}
        onClose={() => {
          // The browser sends this a moment after a close, by when the dialog
          // may be open for the next link.
          if (linkOpen.current && !dialog.current?.open) cancelLink();
        }}
        className="fade-in m-auto w-[min(28rem,calc(100vw-2rem))] rounded-lg border border-border bg-background p-5 text-foreground shadow-lg backdrop:bg-foreground/40"
      >
        <h2 id={`${id}-link-title`} className="font-serif text-xl">
          {link?.editing ? "Edit link" : "Add a link"}
        </h2>
        <div className="mt-4 space-y-3">
          <TextField
            id={`${id}-link-address`}
            label="Address"
            value={address}
            onChange={(v) => {
              setAddress(v);
              setAddressError(undefined);
            }}
            onKeyDown={saveOnEnter}
            error={addressError}
            placeholder="example.com or name@example.com"
            autoComplete="off"
          />
          <TextField
            id={`${id}-link-words`}
            label="Words"
            value={words}
            onChange={setWords}
            onKeyDown={saveOnEnter}
            help="Leave empty to show the address."
            autoComplete="off"
          />
        </div>
        <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-1">
          <Button variant="main" size="sm" onClick={saveLink}>
            Save
          </Button>
          {link?.editing && (
            <Button variant="text" onClick={removeLink}>
              Remove
            </Button>
          )}
          <Button variant="text" onClick={cancelLink}>
            Cancel
          </Button>
        </div>
      </dialog>
    </>
  );
}
