import assert from "node:assert/strict";
import test from "node:test";
import { resolveDragRelease } from "../src/hooks/useSurfaceInteraction.ts";

void test("resolveDragRelease handles 2-detent (fit/expanded) + tall tray dismiss without micro-jitter collapse", () => {
  const detentHeights = { fit: 420, expanded: 640 };
  const release = (opts: {
    detent: "fit" | "expanded";
    finalHeight: number;
    collapseTravel: number;
    collapseVelocity: number;
    tall?: boolean;
  }): string => resolveDragRelease({ ...opts, detentHeights });
  assert.equal(
    release({
      detent: "fit",
      finalHeight: 150,
      collapseTravel: -30,
      collapseVelocity: -0.4,
    }),
    "fit",
  );
  assert.equal(
    release({
      detent: "fit",
      finalHeight: 135,
      collapseTravel: 25,
      collapseVelocity: 0.2,
    }),
    "collapse",
  );
  assert.equal(
    release({
      detent: "fit",
      finalHeight: 210,
      collapseTravel: 10,
      collapseVelocity: 1.2,
    }),
    "fit",
  );
  assert.equal(
    release({
      detent: "fit",
      finalHeight: 190,
      collapseTravel: 30,
      collapseVelocity: 1.2,
    }),
    "collapse",
  );
  assert.equal(
    release({
      detent: "expanded",
      finalHeight: 590,
      collapseTravel: 40,
      collapseVelocity: 0.9,
    }),
    "fit",
  );
  assert.equal(
    release({
      detent: "expanded",
      finalHeight: 580,
      collapseTravel: 40,
      collapseVelocity: 0.2,
      tall: true,
    }),
    "expanded",
  );
  assert.equal(
    release({
      detent: "expanded",
      finalHeight: 500,
      collapseTravel: 120,
      collapseVelocity: 0.3,
      tall: true,
    }),
    "collapse",
  );
});
