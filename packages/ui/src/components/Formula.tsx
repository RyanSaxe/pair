/**
 * Offline LaTeX-to-MathML <Formula> component for @/ui supporting inline math,
 * display math with optional Copy TeX, and color-annotated equations whose
 * pieces link bidirectionally with their explanation rows via CSS :has().
 */
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactElement,
} from "react";
import { useMemo, useState } from "react";
import {
  resolveFormulaParts,
  rewritePartsToTemmlData,
  stripPartWrappers,
  type FormulaPart,
  type FormulaTone,
  type ResolvedFormulaPart,
} from "../formulaTex.ts";
import { useCopyFeedback } from "../hooks/useCopyFeedback.ts";
import {
  parseToneAttr,
  useTemml,
  type TemmlRenderer,
} from "../hooks/useTemml.ts";
import { cx } from "./classNames.ts";

export type { FormulaPart, FormulaTone };

export interface FormulaProps {
  id?: string;
  tex: string;
  inline?: boolean;
  caption?: string;
  copy?: boolean;
  parts?: FormulaPart[];
  className?: string;
  style?: CSSProperties;
}

interface RenderedPartItem {
  id: string;
  label: string;
  text: string;
  tone: FormulaTone;
  symbolHtml: string;
}

interface RenderedFormula {
  mainHtml: string;
  parts: RenderedPartItem[];
  error: string | null;
}

const TEMML_TRUST_DATA = (ctx: { command?: string }): boolean =>
  ctx.command === "\\data";

function renderFormulaMarkup(
  temml: TemmlRenderer,
  input: {
    tex: string;
    inline: boolean;
    parts: readonly FormulaPart[] | undefined;
  },
): RenderedFormula {
  try {
    const safeTex = typeof input.tex === "string" ? input.tex : "";
    const hasParts =
      !input.inline && Boolean(input.parts && input.parts.length > 0);
    const resolvedParts: ResolvedFormulaPart[] = hasParts
      ? resolveFormulaParts(input.parts ?? [])
      : [];
    const mainTex = hasParts
      ? rewritePartsToTemmlData(safeTex, resolvedParts)
      : safeTex;
    const mainHtml = temml.renderToString(mainTex, {
      displayMode: !input.inline,
      throwOnError: true,
      trust: TEMML_TRUST_DATA,
    });
    const renderedParts: RenderedPartItem[] = resolvedParts.map((part) => ({
      id: part.id,
      label: part.label,
      text: part.text,
      tone: part.tone,
      symbolHtml:
        part.symbol.trim().length > 0
          ? temml.renderToString(part.symbol, {
              displayMode: false,
              throwOnError: true,
              trust: TEMML_TRUST_DATA,
            })
          : "",
    }));
    return { mainHtml, parts: renderedParts, error: null };
  } catch (err: unknown) {
    return {
      mainHtml: "",
      parts: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function FormulaCopyButton(props: { tex: string }): ReactElement {
  const { copied, copy } = useCopyFeedback(1400);

  return (
    <button
      type="button"
      className="pk-formula-copy"
      data-copied={copied}
      data-pair-ignore="true"
      onClick={() => copy(stripPartWrappers(props.tex))}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect width="14" height="14" x="8" y="8" rx="2" />
        <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
      </svg>
      <span>{copied ? "Copied" : "Copy TeX"}</span>
    </button>
  );
}

function FormulaErrorView(props: {
  message: string;
  tex: string;
  inline: boolean;
}): ReactElement {
  if (props.inline) {
    return (
      <span className="pk-math" data-formula-error="true" title={props.message}>
        <code>{props.tex}</code>
      </span>
    );
  }
  return (
    <div className="pk-callout" data-tone="danger">
      <div className="pk-callout-title">Formula render error</div>
      <div>{props.message}</div>
      <pre className="pk-error-pre">{props.tex}</pre>
    </div>
  );
}

function FormulaFooter(props: {
  tex: string;
  caption?: string;
  copy?: boolean;
}): ReactElement | null {
  if (!props.caption && !props.copy) return null;
  return (
    <div className="pk-formula-foot">
      {props.caption && (
        <figcaption className="pk-formula-cap">{props.caption}</figcaption>
      )}
      {props.copy && <FormulaCopyButton tex={props.tex} />}
    </div>
  );
}

function FormulaStage(props: {
  rendered: RenderedFormula | null;
  cleanTex: string;
  annotated: boolean;
  onHoverTone: (tone: FormulaTone | null) => void;
  onToggleTone: (tone: FormulaTone) => void;
}): ReactElement {
  const { rendered, cleanTex, annotated, onHoverTone, onToggleTone } = props;
  if (!rendered) {
    return (
      <div className="pk-formula-stage">
        <code>{cleanTex}</code>
      </div>
    );
  }
  if (!annotated) {
    return (
      <div
        className="pk-formula-stage"
        // Safe: HTML comes solely from Temml with trust restricted to \data
        dangerouslySetInnerHTML={{ __html: rendered.mainHtml }}
      />
    );
  }
  const handleInspect = (event: { target: EventTarget | null }): void => {
    onHoverTone(parseToneAttr(event.target));
  };
  const handleLeave = (): void => onHoverTone(null);
  const handleClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    const tone = parseToneAttr(event.target);
    if (!tone) return;
    event.stopPropagation();
    onToggleTone(tone);
  };
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const tone = parseToneAttr(event.target);
    if (!tone) return;
    event.preventDefault();
    event.stopPropagation();
    onToggleTone(tone);
  };
  return (
    <div
      className="pk-formula-stage"
      role="presentation"
      onMouseOver={handleInspect}
      onFocus={handleInspect}
      onMouseLeave={handleLeave}
      onBlur={handleLeave}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      // Safe: HTML comes solely from Temml with trust restricted to \data
      dangerouslySetInnerHTML={{ __html: rendered.mainHtml }}
    />
  );
}

function FormulaDisplay(props: {
  id?: string;
  tex: string;
  caption?: string;
  copy?: boolean;
  rendered: RenderedFormula | null;
  hasPartsProp: boolean;
  className?: string;
  style?: CSSProperties;
}): ReactElement {
  const [hoveredTone, setHoveredTone] = useState<FormulaTone | null>(null);
  const [pinnedTone, setPinnedTone] = useState<FormulaTone | null>(null);
  const parts = props.rendered?.parts ?? [];
  const annotated = parts.length > 0 || props.hasPartsProp;
  const activeTone = hoveredTone ?? pinnedTone;
  const cleanTex = stripPartWrappers(props.tex);
  const togglePinnedTone = (tone: FormulaTone): void => {
    if (pinnedTone === tone) {
      setPinnedTone(null);
      setHoveredTone(null);
      return;
    }
    setPinnedTone(tone);
  };

  return (
    <figure
      id={props.id}
      className={cx("pk-formula", props.className)}
      data-formula-tex={cleanTex}
      data-annotated={annotated ? "" : undefined}
      data-active-tone={activeTone ?? undefined}
      style={props.style}
    >
      <FormulaStage
        rendered={props.rendered}
        cleanTex={cleanTex}
        annotated={annotated}
        onHoverTone={setHoveredTone}
        onToggleTone={togglePinnedTone}
      />
      {parts.length > 0 && (
        <ul className="pk-formula-parts">
          {parts.map((part) => (
            <li key={part.id} className="pk-formula-part-item">
              <button
                type="button"
                className="pk-formula-part"
                data-tone={part.tone}
                aria-pressed={pinnedTone === part.tone}
                onMouseEnter={() => setHoveredTone(part.tone)}
                onMouseLeave={() => setHoveredTone(null)}
                onFocus={() => setHoveredTone(part.tone)}
                onBlur={() => setHoveredTone(null)}
                onClick={() => togglePinnedTone(part.tone)}
              >
                {part.symbolHtml.length > 0 && (
                  <span
                    className="pk-formula-key"
                    dangerouslySetInnerHTML={{ __html: part.symbolHtml }}
                  />
                )}
                <span className="pk-formula-desc">
                  {part.label.length > 0 && <b>{part.label}</b>}
                  {part.text}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <FormulaFooter
        tex={props.tex}
        caption={props.caption}
        copy={props.copy}
      />
    </figure>
  );
}

export function Formula(props: FormulaProps): ReactElement {
  const { tex, inline = false, caption, copy, parts } = props;
  const safeTex = typeof tex === "string" ? tex : "";
  const { temml, loadError } = useTemml();
  const rendered = useMemo<RenderedFormula | null>(
    () =>
      temml
        ? renderFormulaMarkup(temml, { tex: safeTex, inline, parts })
        : null,
    [temml, safeTex, inline, parts],
  );

  const errorMessage = loadError ?? rendered?.error ?? null;
  if (errorMessage) {
    return (
      <FormulaErrorView message={errorMessage} tex={safeTex} inline={inline} />
    );
  }

  if (inline) {
    const cleanTex = stripPartWrappers(safeTex);
    return rendered ? (
      <span
        id={props.id}
        className={cx("pk-math", props.className)}
        data-formula-tex={cleanTex}
        style={props.style}
        // Safe: HTML comes solely from Temml with trust restricted to \data
        dangerouslySetInnerHTML={{ __html: rendered.mainHtml }}
      />
    ) : (
      <span
        id={props.id}
        className={cx("pk-math", props.className)}
        data-formula-tex={cleanTex}
        style={props.style}
      >
        {cleanTex}
      </span>
    );
  }

  return (
    <FormulaDisplay
      id={props.id}
      tex={safeTex}
      caption={caption}
      copy={copy}
      rendered={rendered}
      hasPartsProp={Boolean(parts?.length)}
      className={props.className}
      style={props.style}
    />
  );
}
