import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import { refineFace } from "../../src/step/refineFace";
import { meshFace } from "../../src/step/face";
import { parseStepFile } from "../../src/step/parse";
import { readContext } from "../../src/step/context";
import { instancesOf } from "../../src/step/model";
import { surfaceAt, type StepSurface } from "../../src/step/surface";
import { tolerance } from "../../src/core/tolerance";
import { v2, v3 } from "../../src/core/vec";

/**
 * `refineFace` passed through unchanged, with every call's `oneChart` recorded,
 * so a test can ask what `meshFace` actually handed it.
 */
const charts = vi.hoisted((): boolean[] => []);
vi.mock("../../src/step/refineFace", async (original) => {
  const actual = await original<typeof import("../../src/step/refineFace")>();
  return {
    ...actual,
    refineFace: (...args: Parameters<typeof actual.refineFace>) => {
      charts.push(args[7] === true);
      return actual.refineFace(...args);
    },
  };
});

const tol = () => {
  const t = tolerance(1e-7, 0.05);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/**
 * ⚠⚠⚠ **A face exactly half a period wide, refined.**
 *
 * `refineFace` splits an edge at the parameter halfway along it, and `halfway`
 * goes the SHORTER way round a periodic parameter, because the apex cap stores
 * its closed rim wrapped. For an interior edge that spans half a period, "the
 * shorter way" is `Math.round(0.5)`, which rounds UP, and the midpoint went to
 * the far side of the surface.
 *
 * Found 2026-09-23 on `Schenkel.stp`: two quarter spheres, radius 9,
 * exactly π wide. Their deviation stalled at 0.089 while triangles grew 14×,
 * and the body was delivered with `metRequestedTolerance` false. With one chart
 * they meet 5e-2 and 5e-3, and nothing else in 22 fixture files or 31 corpus
 * files moves.
 *
 * ⚠ This reproduces the shape rather than the file: a quad on a sphere from
 * `u = 0` to `u = π`, split by a diagonal that spans exactly π in `u`.
 */
describe("⚠⚠⚠ refining a face half a period wide", () => {
  const sphere: StepSurface = {
    kind: "sphere",
    id: 1,
    placement: { origin: v3(0, 0, 0), x: v3(1, 0, 0), y: v3(0, 1, 0), z: v3(0, 0, 1) },
    radius: 9,
  };
  const corners = [v2(0, 0), v2(Math.PI, 0), v2(Math.PI, 1.3), v2(0, 1.3)];
  const refine = (oneChart: boolean) =>
    refineFace(
      corners.map((q) => surfaceAt(sphere, q.x, q.y)),
      [...corners],
      [
        [0, 1, 2],
        [0, 2, 3],
      ],
      new Set(["0,1", "1,2", "2,3", "0,3"]),
      sphere,
      tol(),
      100_000,
      oneChart,
    );

  it("⚠⚠⚠ on one chart, no vertex leaves the face's own range of u", () => {
    const refined = refine(true);
    expect(refined.mesh.positions.length).toBeGreaterThan(4);
    for (const p of refined.mesh.positions) {
      // The face is the half of the ball with y ≥ 0; a vertex from the far
      // side has y < 0. Allowance for rounding only.
      expect(p.y).toBeGreaterThan(-1e-9);
    }
  });

  it("⚠⚠ and without it, the far side is reached: the defect, pinned so its absence is news", () => {
    const refined = refine(false);
    expect(refined.mesh.positions.some((p) => p.y < -1)).toBe(true);
  });
});

/**
 * ⚠⚠ **The wiring, which the two cases above cannot see.** They call
 * `refineFace` directly, so deleting the `true` from `meshRings` passes both.
 * And no fixture here has a face half a period wide, so no fixture's output
 * moves either. This asks what `meshFace` actually hands `refineFace` for a
 * face that goes through `meshRings`.
 */
describe("⚠⚠ meshRings refines on one chart", () => {
  it("⚠⚠ a plane face of the box reaches refineFace with oneChart set", () => {
    const file = parseStepFile(
      readFileSync(new URL("./fixtures/a.step", import.meta.url), "utf8"),
    );
    if (!file.ok) throw new Error(file.refusal.key);
    const ctx = readContext(file.value, tol());
    if (!ctx.ok) throw new Error(ctx.refusal.key);
    charts.length = 0;
    const [face] = instancesOf(file.value, "ADVANCED_FACE");
    if (!face) throw new Error("a.step has no ADVANCED_FACE");
    const meshed = meshFace(file.value, face.id, ctx.value);
    expect(meshed.ok).toBe(true);
    expect(charts.length).toBeGreaterThan(0);
    expect(charts.every((c) => c)).toBe(true);
  });
});

/**
 * ⚠⚠⚠ **A face that is one triangle, all of whose edges are boundary.**
 *
 * Refinement never splits a boundary edge, so such a triangle could never
 * improve. Four SMD files in the corpus have eight sphere octants each, meshed
 * as one triangle apiece: radius 0.15, the centre r(1 − 1/√3) = 0.0634 off the
 * sphere, stopped as boundary-limited at every tolerance. A point at the
 * centre touches no boundary, and its three edges are splittable next round.
 */
describe("⚠⚠⚠ refining a face that is a single all-boundary triangle", () => {
  it("⚠⚠ an octant of a small sphere meets the tolerance instead of stopping", () => {
    // ⚠ At 5e-2, as in the corpus: the 90° boundary chords themselves sag
    // r(1 − cos 45°) = 0.0439, which no interior point can reduce, so only a
    // tolerance above that can be met. The centre, at 0.0634, is what stopped.
    const sphere: StepSurface = {
      kind: "sphere",
      id: 2,
      placement: { origin: v3(0, 0, 0), x: v3(1, 0, 0), y: v3(0, 1, 0), z: v3(0, 0, 1) },
      radius: 0.15,
    };
    const corners = [v2(0, 0), v2(Math.PI / 2, 0), v2(Math.PI / 4, Math.PI / 2 - 1e-9)];
    const refined = refineFace(
      corners.map((q) => surfaceAt(sphere, q.x, q.y)),
      [...corners],
      [[0, 1, 2]],
      new Set(["0,1", "1,2", "0,2"]),
      sphere,
      (() => {
        const t = tolerance(1e-7, 0.05);
        if (!t.ok) throw new Error("tolerance");
        return t.value;
      })(),
      100_000,
      true,
    );
    expect(refined.mesh.triangles.length).toBeGreaterThan(1);
    expect(refined.worstDeviation).toBeLessThanOrEqual(0.05);
  });
});
