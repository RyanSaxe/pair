/** Public entry point for overlay motion hooks, implemented under `motion/`. */
export { useListFlip } from "./motion/listFlip.ts";
export {
  useBlurOnClose,
  useFoldPresence,
  usePresencePhase,
} from "./motion/presence.ts";
export {
  useThreadLiveMotion,
  type ThreadMotionEntry,
} from "./motion/threadMotion.ts";
export { prefersReducedMotion } from "./motion/waapi.ts";
