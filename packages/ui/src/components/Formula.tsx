/**
 * Offline LaTeX-to-MathML <Formula> component for @/ui (lazy-loads bundled
 * offline Temml once per page) supporting inline math, display math with Copy
 * TeX, and color-annotated equations with bidirectional part linking.
 */
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactElement,
} from "react";
import { useMemo, useState, useSyncExternalStore } from "react";
import type TemmlNamespace from "temml";
import {
  parseToneAttr,
  resolveFormulaParts,
  rewritePartsToTemmlData,
  stripPartWrappers,
  type FormulaPart,
  type FormulaTone,
} from "../formulaTex.ts";
import { trackSettling } from "../settling.ts";
import { CopyButton, cx } from "./shared.tsx";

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

type TemmlRenderer = Pick<typeof TemmlNamespace, "renderToString">;
interface TemmlState {
  readonly temml: TemmlRenderer | null;
  readonly loadError: string | null;
}

const INIT_TEMML: TemmlState = { temml: null, loadError: null };
let temmlState: TemmlState = INIT_TEMML;
let temmlPending: Promise<TemmlRenderer> | null = null;
const temmlListeners = new Set<() => void>();

function emitTemml(next: TemmlState): void {
  temmlState = next;
  for (const fn of temmlListeners) fn();
}

function subscribeTemml(onChange: () => void): () => void {
  temmlListeners.add(onChange);
  if (!temmlState.temml && !temmlPending) {
    temmlPending = import("temml")
      .then((mod) => {
        emitTemml({ temml: mod.default, loadError: null });
        return mod.default;
      })
      .catch((err: unknown) => {
        temmlPending = null;
        emitTemml({
          temml: null,
          loadError: err instanceof Error ? err.message : String(err),
        });
        throw err;
      });
    void trackSettling(temmlPending.catch(() => null));
  }
  return () => temmlListeners.delete(onChange);
}

interface RenderedPart {
  id: string;
  label: string;
  text: string;
  tone: FormulaTone;
  symbolHtml: string;
}
interface RenderedFormula {
  mainHtml: string;
  parts: RenderedPart[];
  error: string | null;
}

const TEMML_OPTS = {
  throwOnError: true,
  trust: (ctx: { command?: string }): boolean => ctx.command === "\\data",
};

function renderFormulaMarkup(
  temml: TemmlRenderer,
  input: { tex: string; inline: boolean; parts?: readonly FormulaPart[] },
): RenderedFormula {
  try {
    const hasParts = !input.inline && Boolean(input.parts?.length);
    const resolved = hasParts ? resolveFormulaParts(input.parts ?? []) : [];
    const mainTex = hasParts
      ? rewritePartsToTemmlData(input.tex, resolved)
      : input.tex;
    const mainHtml = temml.renderToString(mainTex, {
      ...TEMML_OPTS,
      displayMode: !input.inline,
    });
    const parts: RenderedPart[] = resolved.map((p) => ({
      id: p.id,
      label: p.label,
      text: p.text,
      tone: p.tone,
      symbolHtml: p.symbol.trim()
        ? temml.renderToString(p.symbol, { ...TEMML_OPTS, displayMode: false })
        : "",
    }));
    return { mainHtml, parts, error: null };
  } catch (err: unknown) {
    return {
      mainHtml: "",
      parts: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function FormulaStage(props: {
  readonly rendered: RenderedFormula | null;
  readonly cleanTex: string;
  readonly annotated: boolean;
  readonly onHover: (tone: FormulaTone | null) => void;
  readonly onToggle: (tone: FormulaTone) => void;
}): ReactElement {
  if (!props.rendered) {
    return (
      <div className="pk-formula-stage">
        <code>{props.cleanTex}</code>
      </div>
    );
  }
  if (!props.annotated) {
    return (
      <div
        className="pk-formula-stage"
        dangerouslySetInnerHTML={{ __html: props.rendered.mainHtml }}
      />
    );
  }
  const inspect = (e: { target: EventTarget | null }): void =>
    props.onHover(parseToneAttr(e.target));
  const leave = (): void => props.onHover(null);
  const activate = (target: EventTarget | null, stop: () => void): void => {
    const tone = parseToneAttr(target);
    if (!tone) return;
    stop();
    props.onToggle(tone);
  };
  return (
    <div
      className="pk-formula-stage"
      role="presentation"
      onMouseOver={inspect}
      onFocus={inspect}
      onMouseLeave={leave}
      onBlur={leave}
      onClick={(e: ReactMouseEvent<HTMLDivElement>) =>
        activate(e.target, () => e.stopPropagation())
      }
      onKeyDown={(e: ReactKeyboardEvent<HTMLDivElement>) => {
        if (e.key === "Enter" || e.key === " ") {
          activate(e.target, () => {
            e.preventDefault();
            e.stopPropagation();
          });
        }
      }}
      dangerouslySetInnerHTML={{ __html: props.rendered.mainHtml }}
    />
  );
}

function FormulaFoot(p: {
  caption?: string;
  copy?: boolean;
  tex: string;
}): ReactElement | null {
  if (!p.caption && !p.copy) return null;
  return (
    <div className="pk-formula-foot">
      {p.caption && (
        <figcaption className="pk-formula-cap">{p.caption}</figcaption>
      )}
      {p.copy && <CopyButton text={p.tex} variant="formula" resetMs={1400} />}
    </div>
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
  const [hovered, setHovered] = useState<FormulaTone | null>(null);
  const [pinned, setPinned] = useState<FormulaTone | null>(null);
  const parts = props.rendered?.parts ?? [];
  const annotated = parts.length > 0 || props.hasPartsProp;
  const activeTone = hovered ?? pinned;
  const cleanTex = stripPartWrappers(props.tex);
  const leave = (): void => setHovered(null);
  const toggleTone = (tone: FormulaTone): void => {
    setPinned(pinned === tone ? null : tone);
    if (pinned === tone) setHovered(null);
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
        onHover={setHovered}
        onToggle={toggleTone}
      />
      {parts.length > 0 && (
        <ul className="pk-formula-parts">
          {parts.map((part) => (
            <li key={part.id} className="pk-formula-part-item">
              <button
                type="button"
                className="pk-formula-part"
                data-tone={part.tone}
                data-active={activeTone === part.tone ? "" : undefined}
                aria-pressed={pinned === part.tone}
                onMouseEnter={() => setHovered(part.tone)}
                onMouseLeave={leave}
                onFocus={() => setHovered(part.tone)}
                onBlur={leave}
                onClick={() => toggleTone(part.tone)}
              >
                {part.symbolHtml && (
                  <span
                    className="pk-formula-key"
                    dangerouslySetInnerHTML={{ __html: part.symbolHtml }}
                  />
                )}
                <span className="pk-formula-desc">
                  {part.label && <b>{part.label}</b>}
                  {part.text}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <FormulaFoot caption={props.caption} copy={props.copy} tex={cleanTex} />
    </figure>
  );
}

function renderFormulaError(
  message: string,
  tex: string,
  inline: boolean,
): ReactElement {
  return inline ? (
    <span className="pk-math" data-formula-error="true" title={message}>
      <code>{tex}</code>
    </span>
  ) : (
    <div className="pk-callout" data-tone="danger">
      <div className="pk-callout-title">Formula render error</div>
      <div>{message}</div>
      <pre className="pk-error-pre">{tex}</pre>
    </div>
  );
}

export function Formula(props: FormulaProps): ReactElement {
  const { tex, inline = false, caption, copy, parts } = props;
  const safeTex = typeof tex === "string" ? tex : "";
  const { temml, loadError } = useSyncExternalStore(
    subscribeTemml,
    () => temmlState,
    () => INIT_TEMML,
  );
  const rendered = useMemo<RenderedFormula | null>(
    () =>
      temml
        ? renderFormulaMarkup(temml, { tex: safeTex, inline, parts })
        : null,
    [temml, safeTex, inline, parts],
  );
  const errorMessage = loadError ?? rendered?.error ?? null;
  if (errorMessage) return renderFormulaError(errorMessage, safeTex, inline);
  if (inline) {
    const cleanTex = stripPartWrappers(safeTex);
    const attrs = {
      id: props.id,
      className: cx("pk-math", props.className),
      "data-formula-tex": cleanTex,
      style: props.style,
    };
    return rendered ? (
      <span
        {...attrs}
        dangerouslySetInnerHTML={{ __html: rendered.mainHtml }}
      />
    ) : (
      <span {...attrs}>{cleanTex}</span>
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
