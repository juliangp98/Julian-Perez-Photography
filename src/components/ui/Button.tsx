import Link from "next/link";
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode, Ref } from "react";

// The site's buttons, and the only place their looks and sizes live. A caller
// always names the look, and its `className` only places the button (a margin,
// a position, a shadow).
//
//   main     the one main action: a thin bronze outline that fills under the
//            pointer
//   send     a press that sends or pays: filled
//   second   the quiet choice beside a main one: words over a fine line
//   text     a small act on a row (Edit, Remove, Cancel, Copy)
//   delete   a press that removes something for good: a red outline
//   choice   one of several to pick or switch (a toggle, a starter question),
//            and an icon on its own: filled while it's on
//   filter   one of a row of words a list is narrowed by, a toggle or a link: a
//            bronze line under the one that's on, as under an open tab
//   dark     words on the dark ground of an open photo or film: its Close, and
//            a link under a film
//
//   md       44px tall
//   sm       as tall and narrower, for a row or a small form
//   icon     a 44px circle for an icon, named by its aria-label
//   round    a 52px circle with a faint edge, for an arrow beside an open
//            photo: a `dark` button alone, named by its aria-label
//   tool     a 32px circle, for the writing toolbar alone
//   inline   no height or text size of its own: a `text` button inside a
//            sentence
//
// With `href` it's a link (an anchor in a new tab when `external`) and takes
// an anchor's props; without, a <button> that takes a button's, plus `loading`,
// which disables it and swaps in `loadingLabel`, and `pressed`, which makes a
// `choice` or a `filter` a toggle (`aria-pressed`). Left undefined, a button is no toggle and
// carries no `aria-pressed`. `ground` puts the page's color behind an outline
// that floats over the page, and `ground="half"` half of it, for the menu's own
// over Home's photo.

export type ButtonVariant = "main" | "send" | "second" | "text" | "delete" | "choice" | "filter" | "dark";
export type ButtonSize = "md" | "sm" | "icon" | "round" | "tool" | "inline";

// Paper can't be pressed, so a printed page of the portal or the hub leaves them
// out (`area-print` in globals.css).
const SHARED = "transition duration-250 disabled:pointer-events-none disabled:opacity-50 area-print:hidden";

// A pill takes the width its words need and never more than its row, so a long
// name inside wraps, and a short word beside a long name isn't squeezed.
const PILL = `inline-flex shrink-0 max-w-full items-center justify-center gap-2 rounded-full font-normal tracking-[0.01em] wrap-anywhere ${SHARED}`;

const SIZES: Record<ButtonSize, string> = {
  md: "min-h-11 px-6 enlarged:px-3 py-2 text-[0.9375rem]",
  sm: "min-h-11 px-4.5 enlarged:px-3 py-2 text-[0.9375rem]",
  icon: "size-11 text-[0.9375rem]",
  round: "size-13 border border-background/45 hover:bg-background/12",
  tool: "size-8 text-sm",
  inline: "",
};

// Words with no edge, so a side padding would only push them out of line.
const WORDS = `inline-flex min-h-11 shrink-0 max-w-full items-center gap-1 text-left text-[0.9375rem] wrap-anywhere ${SHARED}`;
const INLINE = `inline text-left ${SHARED}`;

// What's on is read from the attribute a screen reader hears, so the two can't
// disagree. `data-on` is the toolbar's Link, which looks on without being a
// toggle.
const ON =
  "aria-pressed:border-send aria-pressed:bg-send aria-pressed:text-background aria-[current=page]:border-send aria-[current=page]:bg-send aria-[current=page]:text-background data-[on=true]:border-send";

// The same for a `filter`, a toggle or a link.
const NARROWED =
  "aria-pressed:border-accent aria-pressed:font-medium aria-pressed:text-foreground aria-[current=page]:border-accent aria-[current=page]:font-medium aria-[current=page]:text-foreground";

// With forced colors every line shows, a clear one too, so a `filter` that's off
// has its in the page's own color.
const LOOKS: Record<ButtonVariant, string> = {
  main: "border border-accent text-center text-foreground hover:bg-accent hover:text-white",
  send: "border border-send bg-send text-center text-background hover:border-accent hover:bg-accent hover:text-white",
  second:
    "text-foreground underline decoration-rule decoration-1 underline-offset-[0.4375rem] hover:text-accent-text hover:decoration-accent",
  text: "text-muted underline decoration-rule underline-offset-4 hover:text-foreground",
  delete: "border border-danger text-center text-danger hover:bg-danger hover:text-white",
  choice: `border border-rule text-left text-foreground hover:border-accent ${ON}`,
  filter: `border-b-2 border-transparent text-muted hover:text-foreground ${NARROWED} forced-colors:not-aria-pressed:not-aria-[current=page]:border-[Canvas]`,
  dark: "min-w-11 justify-center font-medium text-background hover:text-rule",
};

const GROUND = "bg-background";
// Gone while it's pointed at, when it would win over the fill.
const HALF_GROUND = "not-hover:bg-background/50";

// The look alone, for a link that isn't a plain one (ComposeLink, the message
// filters).
export function buttonClass(variant: ButtonVariant, size: ButtonSize = "md") {
  const words = variant === "second" || variant === "text" || variant === "filter" || (variant === "dark" && size !== "round");
  const shape = words ? (size === "inline" ? INLINE : WORDS) : `${PILL} ${SIZES[size]}`;
  return `${shape} ${LOOKS[variant]}`;
}

// The browser's own button inside a file box, drawn as `main`.
export const FILE_BUTTON =
  "block w-full text-sm text-muted file:mr-4 file:min-h-11 file:cursor-pointer file:rounded-full file:border file:border-accent file:bg-transparent file:px-4.5 file:text-[0.9375rem] file:text-foreground hover:file:bg-accent hover:file:text-white disabled:file:opacity-50";

type Common = {
  variant: ButtonVariant;
  size?: ButtonSize;
  ground?: boolean | "half";
  className?: string;
  children: ReactNode;
};
type AsLink = Common &
  Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "className" | "children" | "href" | "target" | "rel"> & {
    href: string;
    external?: boolean;
  };
type AsButton = Common &
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "children" | "aria-pressed"> & {
    href?: undefined;
    ref?: Ref<HTMLButtonElement>;
    loading?: boolean;
    loadingLabel?: string;
    pressed?: boolean;
  };

export default function Button({
  variant,
  size = "md",
  ground = false,
  className = "",
  children,
  ...props
}: AsLink | AsButton) {
  const behind = ground === "half" ? HALF_GROUND : ground && GROUND;
  const cls = [buttonClass(variant, size), behind, className].filter(Boolean).join(" ");

  if (props.href !== undefined) {
    const { external, ...rest } = props;
    return external ? (
      <a {...rest} target="_blank" rel="noreferrer" className={cls}>
        {children}
      </a>
    ) : (
      <Link {...rest} className={cls}>
        {children}
      </Link>
    );
  }

  const { loading = false, loadingLabel = "Working…", pressed, type = "button", disabled, ...rest } = props;
  return (
    <button
      {...rest}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      aria-pressed={pressed}
      className={cls}
    >
      {loading ? loadingLabel : children}
    </button>
  );
}
