const KEYBOARD_OPENING_DIP_MAX_PX = 28;
export const KEYBOARD_INSET_ANIM_MS = 200;

export type KeyboardPhase = "closed" | "opening" | "open" | "closing";

export interface KeyboardState {
  readonly phase: KeyboardPhase;
  readonly inset: number;
  readonly transitionMs: number;
}

export const INITIAL_KEYBOARD_STATE: KeyboardState = {
  phase: "closed",
  inset: 0,
  transitionMs: 0,
};

type KeyboardAction =
  | {
      readonly type: "sample";
      readonly keyboardOpen: boolean;
      readonly rawInset: number;
      readonly reducedMotion?: boolean;
      readonly instant?: boolean;
    }
  | { readonly type: "settle" };

function settleKeyboardState(prev: KeyboardState): KeyboardState {
  if (
    prev.phase === "opening" ||
    (prev.phase === "closing" && prev.inset > 0)
  ) {
    return { phase: "open", inset: prev.inset, transitionMs: 0 };
  }
  return prev.phase === "closing" ? INITIAL_KEYBOARD_STATE : prev;
}

function sampleAnimatedKeyboard(
  prev: KeyboardState,
  nextInset: number,
): KeyboardState {
  if (nextInset === prev.inset) {
    return nextInset === 0 && prev.phase === "open"
      ? INITIAL_KEYBOARD_STATE
      : prev;
  }
  if (nextInset === 0) {
    return prev.phase === "closed"
      ? INITIAL_KEYBOARD_STATE
      : { phase: "closing", inset: 0, transitionMs: KEYBOARD_INSET_ANIM_MS };
  }
  if (
    prev.phase === "opening" &&
    nextInset < prev.inset &&
    prev.inset - nextInset <= KEYBOARD_OPENING_DIP_MAX_PX
  ) {
    return prev;
  }
  return {
    phase: nextInset > prev.inset ? "opening" : "closing",
    inset: nextInset,
    transitionMs: KEYBOARD_INSET_ANIM_MS,
  };
}

export function reduceKeyboardState(
  prev: KeyboardState,
  action: KeyboardAction,
): KeyboardState {
  if (action.type === "settle") return settleKeyboardState(prev);
  const nextInset = action.keyboardOpen
    ? Math.max(0, Math.round(action.rawInset))
    : 0;
  if (!action.reducedMotion && !action.instant) {
    return sampleAnimatedKeyboard(prev, nextInset);
  }
  if (nextInset === 0) return INITIAL_KEYBOARD_STATE;
  return prev.phase === "open" &&
    prev.inset === nextInset &&
    prev.transitionMs === 0
    ? prev
    : { phase: "open", inset: nextInset, transitionMs: 0 };
}
