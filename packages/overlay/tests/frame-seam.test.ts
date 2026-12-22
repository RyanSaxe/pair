import assert from "node:assert/strict";
import test from "node:test";
import {
  computeFrameSeamCoord,
  computeFrameSeamCoordForEdge,
  findNearestFrameSeamEdge,
  FRAME_SEAM_ATTACH_GAP_PX,
  FRAME_SEAM_DETACH_GAP_PX,
  isPointerNearFrameSeam,
  resolveFrameSeamAttached,
  type FrameSeamSnapshot,
} from "../src/hooks/useFrameSeam.ts";
import { ZERO_INSETS } from "../src/hooks/useDockPosition.ts";
import {
  applyServerOverlayPrefs,
  clearDesktopDockOverride,
  isDesktopDockExplicit,
  readActiveDockSlot,
  readOverlayPrefs,
  setAttachToFrame,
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

void test("4-edge frame-seam coords, pointer snap, and attachToFrame toggle work across left/right/top/bottom", () => {
  const snap: FrameSeamSnapshot = {
    left: 200,
    right: 1240,
    top: 100,
    bottom: 800,
    width: 1040,
    height: 700,
    leftSpace: 200,
    rightSpace: 200,
    topSpace: 100,
    bottomSpace: 100,
    surfaceBg: "rgb(30, 30, 46)",
  };
  const vp = { w: 1440, h: 900 };
  assert.equal(
    computeFrameSeamCoordForEdge({
      edge: "right",
      snapshot: snap,
      size: { w: 43, h: 360 },
      viewport: vp,
      safe: ZERO_INSETS,
    }).x,
    1239,
  );
  assert.equal(
    computeFrameSeamCoordForEdge({
      edge: "left",
      snapshot: snap,
      size: { w: 43, h: 360 },
      viewport: vp,
      safe: ZERO_INSETS,
    }).x,
    158,
  );
  assert.equal(
    computeFrameSeamCoordForEdge({
      edge: "top",
      snapshot: snap,
      size: { w: 410, h: 42 },
      viewport: vp,
      safe: ZERO_INSETS,
    }).y,
    59,
  );
  assert.equal(
    computeFrameSeamCoordForEdge({
      edge: "bottom",
      snapshot: snap,
      size: { w: 410, h: 42 },
      viewport: vp,
      safe: ZERO_INSETS,
    }).y,
    799,
  );
  assert.equal(
    findNearestFrameSeamEdge({
      pointerX: 180,
      pointerY: 450,
      snapshot: snap,
      availableEdges: ["right", "left", "top", "bottom"],
      viewport: vp,
      railWidth: 44,
      barHeight: 42,
    }),
    "left",
  );
  assert.equal(
    findNearestFrameSeamEdge({
      pointerX: 720,
      pointerY: 820,
      snapshot: snap,
      availableEdges: ["right", "left", "top", "bottom"],
      viewport: vp,
      railWidth: 44,
      barHeight: 42,
    }),
    "bottom",
  );

  // attachToFrame defaults to true and toggles cleanly
  assert.equal(readOverlayPrefs().desktop.attachToFrame, true);
  setAttachToFrame(false);
  assert.equal(readOverlayPrefs().desktop.attachToFrame, false);
  setAttachToFrame(true);
  assert.equal(readOverlayPrefs().desktop.attachToFrame, true);
});

void test("tall scrolling frames center fused dock and accept seam drag inside visible viewport slice", () => {
  const tallSnap: FrameSeamSnapshot = {
    left: 60,
    right: 1220,
    top: -900,
    bottom: 3900,
    width: 1160,
    height: 4800,
    leftSpace: 60,
    rightSpace: 60,
    topSpace: 0,
    bottomSpace: 0,
    surfaceBg: "rgb(30, 30, 46)",
  };
  const vp = { w: 1280, h: 800 };
  const coord = computeFrameSeamCoordForEdge({
    edge: "right",
    snapshot: tallSnap,
    size: { w: 43, h: 360 },
    viewport: vp,
    safe: ZERO_INSETS,
  });
  assert.equal(coord.x, 1219);
  assert.equal(coord.y, 220);

  assert.equal(
    findNearestFrameSeamEdge({
      pointerX: 1242,
      pointerY: 400,
      snapshot: tallSnap,
      availableEdges: ["right", "left"],
      viewport: vp,
      railWidth: 44,
      barHeight: 42,
    }),
    "right",
  );
});
