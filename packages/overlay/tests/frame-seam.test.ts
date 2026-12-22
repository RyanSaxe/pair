import assert from "node:assert/strict";
import test from "node:test";
import {
  computeFrameSeamCoord,
  FRAME_SEAM_ATTACH_GAP_PX,
  FRAME_SEAM_DETACH_GAP_PX,
  isPointerNearFrameSeam,
  resolveFrameSeamAttached,
} from "../src/hooks/useFrameSeam.ts";
import { ZERO_INSETS } from "../src/hooks/useDockPosition.ts";
import {
  applyServerOverlayPrefs,
  clearDesktopDockOverride,
  isDesktopDockExplicit,
  readActiveDockSlot,
  setBarPlacementSlot,
} from "../src/state/overlayPrefs.ts";

void test("resolveFrameSeamAttached enforces attach/detach hysteresis so boundary drags never flicker", () => {
  const railWidth = 44;
  // 1280px viewport with 1160px centered frame -> 60px rightSpace >= 44 + 12 = 56px
  assert.equal(
    resolveFrameSeamAttached({
      wasAttached: false,
      snapshot: { right: 1220, width: 1160, rightSpace: 60 },
      railWidth,
    }),
    true,
  );
  // Just below attach threshold (55px) does not attach from detached state
  assert.equal(
    resolveFrameSeamAttached({
      wasAttached: false,
      snapshot: {
        right: 1225,
        width: 1170,
        rightSpace: railWidth + FRAME_SEAM_ATTACH_GAP_PX - 1,
      },
      railWidth,
    }),
    false,
  );
  // Inside hysteresis band (50px) stays attached once already attached
  assert.equal(
    resolveFrameSeamAttached({
      wasAttached: true,
      snapshot: {
        right: 1230,
        width: 1180,
        rightSpace: railWidth + FRAME_SEAM_DETACH_GAP_PX + 2,
      },
      railWidth,
    }),
    true,
  );
  // Below detach threshold detaches cleanly to fallback slot
  assert.equal(
    resolveFrameSeamAttached({
      wasAttached: true,
      snapshot: {
        right: 1233,
        width: 1186,
        rightSpace: railWidth + FRAME_SEAM_DETACH_GAP_PX - 1,
      },
      railWidth,
    }),
    false,
  );
  assert.equal(
    resolveFrameSeamAttached({
      wasAttached: true,
      snapshot: null,
      railWidth,
    }),
    false,
  );
});

void test("computeFrameSeamCoord kisses frameRight - 1 and isPointerNearFrameSeam yields to far-right wall", () => {
  const pos = computeFrameSeamCoord({
    frameRight: 1300,
    size: { w: 43, h: 360 },
    viewport: { w: 1440, h: 900 },
    safe: ZERO_INSETS,
  });
  assert.equal(pos.x, 1299);
  assert.equal(pos.y, 270);

  // Near frame seam center (1300 + 22 = 1322) hits seam
  assert.equal(
    isPointerNearFrameSeam({
      pointerX: 1320,
      pointerY: 450,
      frameRight: 1300,
      viewport: { w: 1440, h: 900 },
      railWidth: 44,
    }),
    true,
  );
  // Near far right wall (1430) yields to rm wall slot
  assert.equal(
    isPointerNearFrameSeam({
      pointerX: 1430,
      pointerY: 450,
      frameRight: 1300,
      viewport: { w: 1440, h: 900 },
      railWidth: 44,
    }),
    false,
  );
});

void test("overlayPrefs defaults desktop dock to bc, preserves auto mode when moving statusSlot, and clears manual dock override", () => {
  applyServerOverlayPrefs({ desktop: { statusSlot: "bl" } });
  assert.equal(readActiveDockSlot(1280, 800), "bc");
  assert.equal(isDesktopDockExplicit(), false);

  // Moving status bar alone does not lock in an explicit desktop dock slot
  setBarPlacementSlot({ bucket: "desktop", target: "status", slot: "tc" });
  assert.equal(isDesktopDockExplicit(), false);

  // Explicit dock move locks in manual preference
  setBarPlacementSlot({ bucket: "desktop", target: "dock", slot: "lm" });
  assert.equal(readActiveDockSlot(1280, 800), "lm");
  assert.equal(isDesktopDockExplicit(), true);

  // Clearing manual override returns to auto mode (bc fallback / frame seam when available)
  clearDesktopDockOverride();
  assert.equal(isDesktopDockExplicit(), false);
  assert.equal(readActiveDockSlot(1280, 800), "bc");
});
