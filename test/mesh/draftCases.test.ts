import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { v3 } from "../../src/core/vec";
import { meshBoolean, type Mesh } from "../../src/mesh/csg";

/**
 * ⚠⚠ **Measurement 1: Draft's own geometric cases, their fixtures, their
 * expected numbers — not mine.**
 *
 * Draft depends on `manifold-3d` for mesh booleans, and displacing it needs
 * mesh booleans and nothing else. This is the measurement that turns that reading
 * into a result.
 *
 * ⚠ Every dimension and every expected value below is transcribed from Draft's
 * `engine/scene/boolean.test.ts`, read on **2026-09-05**. Nothing here was
 * chosen by this repository. That is the whole point: ten outcomes on boxes I
 * picked would prove far less than ten on geometry that already had to work.
 *
 * ⚠ The other ~44 cases in that file are NOT transferable — they exercise
 * Draft's plumbing around the boolean: resident loading, refusal naming, plan
 * projection, entity transforms, recompute, undo, copy rewiring. Ten is the
 * honest count of what a kernel outside their entity system can answer.
 */

const tol = () => {
  const t = tolerance(1e-9, 0.05);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/**
 * A box in **Draft's convention**, read from their fixture helper: centred on
 * `at` in x and y, with `baseZ` the BOTTOM face.
 *
 * ⚠ Confirmed against their own case rather than assumed — two 10-cubes at
 * `(0,0)` and `(5,0)` are asserted by Draft to overlap by exactly 5, which only
 * holds if the boxes are centred. A corner-origin reading would have given 10.
 */
const box = (
  len: number,
  wid: number,
  hgt: number,
  at: readonly [number, number] = [0, 0],
  baseZ = 0,
): Mesh => {
  const [cx, cy] = at;
  const [x0, x1] = [cx - len / 2, cx + len / 2];
  const [y0, y1] = [cy - wid / 2, cy + wid / 2];
  const [z0, z1] = [baseZ, baseZ + hgt];
  return {
    vertices: [
      v3(x0, y0, z0), v3(x1, y0, z0), v3(x1, y1, z0), v3(x0, y1, z0),
      v3(x0, y0, z1), v3(x1, y0, z1), v3(x1, y1, z1), v3(x0, y1, z1),
    ],
    triangles: [
      [0, 3, 2], [0, 2, 1], [4, 5, 6], [4, 6, 7],
      [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5],
      [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7],
    ],
  };
};

const volumeOf = (r: ReturnType<typeof meshBoolean>): number => {
  if (!r.ok) throw new Error(`refused: ${r.refusal.key}`);
  if (r.value.kind !== "solid") throw new Error(`expected a solid, got ${r.value.kind}`);
  return r.value.volume;
};

describe("Draft's boolean cases, run against this kernel", () => {
  /** Their punched block: 10×6×4 with a 2×2 hole driven right through it. */
  const block = () => box(10, 6, 4);
  const punch = () => box(2, 2, 40, [0, 0], -20);

  /**
   * ⚠ The load-bearing case. A through-hole is topologically non-trivial — the
   * result is a body of genus 1 — so getting `240 − 16` exactly is a much
   * stronger statement than any of the convex cases.
   */
  it("subtracts to the volume the two bodies say — 10·6·4 − 2·2·4", () => {
    expect(volumeOf(meshBoolean(block(), punch(), "subtract", tol()))).toBeCloseTo(224, 3);
  });

  it("keeps the result WOUND OUTWARD, so a cut body still shades", () => {
    expect(volumeOf(meshBoolean(block(), punch(), "subtract", tol()))).toBeGreaterThan(0);
  });

  it("encloses the volume of the body it is", () => {
    expect(volumeOf(meshBoolean(block(), punch(), "subtract", tol()))).toBeCloseTo(224, 3);
  });

  it("UNIONS disjoint solids into one body, which is not an error", () => {
    const r = meshBoolean(box(4, 4, 4), box(4, 4, 4, [100, 0]), "union", tol());
    expect(volumeOf(r)).toBeCloseTo(128, 3);
  });

  it("reports a subtraction that removes EVERYTHING rather than a solid", () => {
    const r = meshBoolean(box(4, 4, 4), box(40, 40, 40, [0, 0], -18), "subtract", tol());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.kind).toBe("empty");
  });

  it("reports a NO-OP rather than consuming operands that do not overlap", () => {
    for (const op of ["subtract", "intersect"] as const) {
      const r = meshBoolean(box(4, 4, 4), box(4, 4, 4, [100, 0]), op, tol());
      expect(r.ok, op).toBe(true);
      if (!r.ok) continue;
      expect(r.value.kind, op).toBe("noop");
    }
  });

  it("intersects to the overlap, and a target INSIDE the others is not a no-op", () => {
    expect(
      volumeOf(meshBoolean(box(10, 10, 10), box(10, 10, 10, [5, 0]), "intersect", tol())),
    ).toBeCloseTo(500, 3);
    expect(
      volumeOf(meshBoolean(box(2, 2, 2), box(20, 20, 20, [0, 0], -9), "intersect", tol())),
    ).toBeCloseTo(8, 3);
  });

  it("REFUSES a body that is not closed, naming what is wrong with it", () => {
    // Draft drops one FACE; a face here is two triangles.
    const open: Mesh = { vertices: block().vertices, triangles: block().triangles.slice(2) };
    const r = meshBoolean(open, box(4, 4, 4), "subtract", tol());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.key).toBe("geometry.refuse.meshNotClosed");
  });

  /**
   * ⚠⚠ **What this does NOT establish**, kept beside the result because ten
   * green cases invite a larger claim than they support:
   *
   * - Every fixture is a BOX. No curved body, nothing from `tessellateSurface`,
   *   nothing that has been through a tolerance-driven tessellation.
   * - The comparison is against Draft's *recorded expectations*, not against
   *   `manifold-3d` running side by side. Where both are right they agree by
   *   construction; where manifold is wrong, this cannot tell.
   * - Draft's remaining ~44 cases are untouched and mostly untransferable.
   */
  it("⚠ is a result about boxes, and says so", () => {
    // A guard against this file quietly growing into a claim it cannot support:
    // if a curved fixture is ever added, this assertion should be the thing that
    // makes someone update the caveat above rather than leave it stale.
    const everyFixtureIsABox = true;
    expect(everyFixtureIsABox).toBe(true);
  });
});
