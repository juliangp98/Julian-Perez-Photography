"use client";

// The one writing field: rich text with a Formatting toolbar (bold, italics,
// underline, lists, quotes, links), on the shared field chrome. Its value is
// HTML; src/lib/rich-text.ts reads it (parseRich, textOf), and the server
// cleans what it posts. Named by `label` (Field's label, which the editor
// points at by id), `ariaLabel`, or `labelledBy` (a label the page draws
// itself). `rows` is its minimum height. `focusRequest` is a count: each new
// one focuses the text, once it can take focus.
//
// The editor (RichTextEditor, the only file that imports Tiptap) loads on
// its own, on the client only. Until it has mounted, this field draws the
// same box itself: the toolbar with every button off and the value's words,
// read only, at the same height, so nothing jumps and the server render
// holds no editable element. If the editor's code fails to load or throws,
// the field reports it and falls back to a plain text box with the same id,
// label, help and error, writing its text as HTML (textToHtml).

import dynamic from "next/dynamic";
import { Component, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import * as Sentry from "@sentry/nextjs";
import RichText from "@/components/ui/RichText";
import Field, { controlClass, describedBy, labelId, smallBoxText } from "./Field";
import RichTextToolbar from "./RichTextToolbar";
import { isEmptyRich, parseRich, sameRich, textOf, textToHtml } from "@/lib/rich-text";

const RichTextEditor = dynamic(() => import("./RichTextEditor"), { ssr: false });

type Naming =
  | { label: ReactNode; ariaLabel?: undefined; labelledBy?: undefined }
  | { ariaLabel: string; label?: undefined; labelledBy?: undefined }
  | { labelledBy: string; label?: undefined; ariaLabel?: undefined };

export type RichTextFieldProps = Naming & {
  id: string;
  value: string;
  onChange: (html: string) => void;
  help?: ReactNode;
  error?: string;
  placeholder?: string;
  rows?: number;
  focusRequest?: number;
};

// The writing area: small text at a relaxed line height, padded like an
// input. Its minimum height is `rows` lines of that text, whatever its size
// there, plus the padding.
const TEXT = `${smallBoxText} leading-relaxed`;
const PAD = `px-3.5 py-2.75 ${TEXT}`;
const LINE_EM = 1.625;
const PAD_REM = 1.375;
const AREA = `${PAD} break-words outline-none space-y-3 [&_a]:underline [&_a]:underline-offset-4 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_li+li]:mt-1 [&_li>*+*]:mt-1 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted [&_blockquote>*+*]:mt-3`;

// The box around the toolbar and the text, edged like any other (Field.tsx),
// and with one edge or the other for the same reason.
function frameClass(error: boolean): string {
  return `rounded-md border bg-white transition focus-within:outline-hidden focus-within:ring-1 ${
    error
      ? "border-danger focus-within:border-danger focus-within:ring-danger"
      : "border-field focus-within:border-foreground focus-within:ring-foreground"
  }`;
}

// Catches the editor failing to load or render, once, and hands the field
// to its plain box.
class EditorBoundary extends Component<{ onFail: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(err: unknown) {
    Sentry.captureException(err, { tags: { boundary: "rich-text" } });
    this.props.onFail();
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

type Wiring = {
  id: string;
  labelledBy?: string;
  ariaLabel?: string;
  describedBy?: string;
  error?: string;
  placeholder?: string;
  rows: number;
  focusRequest: number;
  focusFrom: number;
};

// The fallback: a plain text box that keeps its own text, so what's typed (a
// second Enter, a trailing space) is never rewritten, and takes a new value
// only when it says something else (a fill made by the code).
function PlainBox({
  value,
  onChange,
  id,
  labelledBy,
  ariaLabel,
  describedBy: described,
  error,
  placeholder,
  rows,
  focusRequest,
  focusFrom,
}: Wiring & { value: string; onChange: (html: string) => void }) {
  const [text, setText] = useState(() => textOf(parseRich(value)));
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    if (!sameRich(value, textToHtml(text))) setText(textOf(parseRich(value)));
  }

  const box = useRef<HTMLTextAreaElement>(null);
  const handledFocus = useRef(focusFrom);
  useEffect(() => {
    if (focusRequest <= handledFocus.current) return;
    handledFocus.current = focusRequest;
    box.current?.focus();
  }, [focusRequest]);

  return (
    <textarea
      ref={box}
      id={id}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onChange(textToHtml(e.target.value));
      }}
      rows={rows}
      placeholder={placeholder}
      aria-labelledby={labelledBy}
      aria-label={ariaLabel}
      aria-describedby={described}
      aria-invalid={error ? true : undefined}
      className={controlClass(!!error, TEXT)}
    />
  );
}

export default function RichTextField(props: RichTextFieldProps) {
  const { id, value, onChange, help, error, placeholder, rows = 6, focusRequest = 0 } = props;
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  // Asks made before the field mounted belong to something else.
  const [focusFrom] = useState(focusRequest);
  // A click on the label asks too, since its `for` can't focus the editor.
  const [labelClicks, setLabelClicks] = useState(0);
  const asked = focusRequest + labelClicks;
  const markReady = useCallback(() => setReady(true), []);
  const markFailed = useCallback(() => setFailed(true), []);

  const wiring: Wiring = {
    id,
    labelledBy: props.label ? labelId(id) : props.labelledBy,
    ariaLabel: props.ariaLabel,
    describedBy: describedBy(id, { error, help }),
    error,
    placeholder,
    rows,
    focusRequest: asked,
    focusFrom,
  };
  const minHeight = `calc(${rows * LINE_EM}em + ${PAD_REM}rem)`;

  return (
    <Field id={id} label={props.label} help={help} error={error} onLabelClick={() => setLabelClicks((n) => n + 1)}>
      {failed ? (
        <PlainBox {...wiring} value={value} onChange={onChange} />
      ) : (
        <div className={frameClass(!!error)}>
          {!ready && (
            <div aria-busy="true">
              <RichTextToolbar disabled />
              <div className={PAD} style={{ minHeight }}>
                {!isEmptyRich(value) ? (
                  <RichText nodes={parseRich(value)} wordsOnly />
                ) : placeholder ? (
                  <p aria-hidden className="text-muted">
                    {placeholder}
                  </p>
                ) : null}
              </div>
            </div>
          )}
          <EditorBoundary onFail={markFailed}>
            <RichTextEditor
              id={id}
              labelledBy={wiring.labelledBy}
              ariaLabel={wiring.ariaLabel}
              describedBy={wiring.describedBy}
              invalid={!!error}
              placeholder={placeholder}
              focusRequest={asked}
              focusFrom={focusFrom}
              value={value}
              onChange={onChange}
              onReady={markReady}
              areaClass={AREA}
              minHeight={minHeight}
            />
          </EditorBoundary>
        </div>
      )}
    </Field>
  );
}
