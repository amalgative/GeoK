import { describe, expect, it } from "vitest";

import { v3, type Vec3 } from "../../src/core/vec";
import type { Placement } from "../../src/step/geometry";
import {
  distanceToSurface,
  surfaceAt,
  surfaceIsPlanar,
  surfaceScaleAt,
  type StepSurface,
} from "../../src/step/surface";

/**
 * `distanceToSurface`, `surfaceScaleAt` and `surfaceIsPlanar` — the three
 * exports that had **no direct test at all** until this file.
 *
 * ⚠⚠ **Found by Draft asking a question I could not answer from memory:** which
 * of the seventeen surface exports are checked, and to what standard? Counting
 * put these three at zero. They are not dead — `surfaceScaleAt` has nine
 * internal call sites, `distanceToSurface` three, `surfaceIsPlanar` one — so
 * they are **exercised indirectly and never asserted directly**, which means a
 * defect they contain is only visible if it happens to disturb `refineFace`'s
 * output enough to trip one of ITS bounds.
 *
 * ⚠ That distinction is the whole reason this file exists, and it arrived
 * because a consumer was about to build a drafter-facing feature on them.
 *
 * ## ⚠⚠ Every case here is checked against arithmetic, not against this kernel
 *
 * A point placed a known distance off a surface must come back at that
 * distance; a cylinder's `|∂S/∂u|` is its radius because `u` IS the angle. Both
 * are facts about the geometry, and neither reads the implementation.
 */

/** An axis-aligned frame at `origin`, so every expected value is hand-checkable. */
const frame = (origin: Vec3): Placement => ({
  origin,
  x: v3(1, 0, 0),
  y: v3(0, 1, 0),
  z: v3(0, 0, 1),
});

/** A frame whose axes are a deliberate rotation, to catch a formula that assumes world axes. */
const tilted = (origin: Vec3): Placement => {
  const s = Math.SQRT1_2;
  return { origin, x: v3(s, s, 0), y: v3(-s, s, 0), z: v3(0, 0, 1) };
};

const PLANE = (p: Placement): StepSurface => ({ kind: "plane", id: 1, placement: p });
const CYL = (p: Placement, radius: number): StepSurface =>
  ({ kind: "cylinder", id: 2, placement: p, radius });
const SPHERE = (p: Placement, radius: number): StepSurface =>
  ({ kind: "sphere", id: 3, placement: p, radius });
const CONE = (p: Placement, radius: number, semiAngle: number): StepSurface =>
  ({ kind: "cone", id: 4, placement: p, radius, semiAngle });
const TORUS = (p: Placement, major: number, minor: number): StepSurface =>
  ({ kind: "torus", id: 5, placement: p, major, minor });

describe("⚠⚠ distanceToSurface — the three exports nothing asserted directly", () => {
  describe("a point a KNOWN distance off the surface comes back at that distance", () => {
    it("plane: the offset along its normal, both signs", () => {
      const s = PLANE(frame(v3(3, -2, 7)));
      expect(distanceToSurface(s, v3(3, -2, 7 + 4))).toBeCloseTo(4, 12);
      expect(distanceToSurface(s, v3(90, 55, 7 - 4))).toBeCloseTo(4, 12);
      // ⚠ ON the surface is zero, however far from the placement's origin.
      expect(distanceToSurface(s, v3(1e6, -1e6, 7))).toBeCloseTo(0, 9);
    });

    it("cylinder: outside and INSIDE both give a positive distance", () => {
      const s = CYL(frame(v3(0, 0, 0)), 5);
      expect(distanceToSurface(s, v3(9, 0, 12))).toBeCloseTo(4, 12);
      // ⚠ Inside the tube. `Math.abs` is doing real work here: a signed version
      // would return −3 and any caller comparing against a tolerance would pass.
      expect(distanceToSurface(s, v3(2, 0, -3))).toBeCloseTo(3, 12);
      expect(distanceToSurface(s, v3(0, 5, 100))).toBeCloseTo(0, 12);
    });

    it("sphere: radially out and radially in", () => {
      const s = SPHERE(frame(v3(1, 2, 3)), 10);
      expect(distanceToSurface(s, v3(1, 2, 3 + 14))).toBeCloseTo(4, 12);
      expect(distanceToSurface(s, v3(1, 2 + 6, 3))).toBeCloseTo(4, 12);
      expect(distanceToSurface(s, v3(1 + 10 / Math.SQRT2, 2, 3 + 10 / Math.SQRT2))).toBeCloseTo(0, 12);
    });

    it("torus: the tube's own radius is what the distance is measured from", () => {
      const s = TORUS(frame(v3(0, 0, 0)), 20, 3);
      // On the outer equator: 23 from the axis, in the z = 0 plane.
      expect(distanceToSurface(s, v3(23, 0, 0))).toBeCloseTo(0, 12);
      expect(distanceToSurface(s, v3(25, 0, 0))).toBeCloseTo(2, 12);
      // Directly above the tube centre — 3 out along z from (20, 0, 0).
      expect(distanceToSurface(s, v3(20, 0, 3))).toBeCloseTo(0, 12);
      expect(distanceToSurface(s, v3(20, 0, 8))).toBeCloseTo(5, 12);
    });

    /**
     * ⚠⚠ A 45° cone, where the surface is the line `radial = radius + axial`
     * in the half-plane, so a perpendicular offset is `d/√2` in each of radial
     * and axial. **A formula that forgot to normalise by the slope would report
     * `d·√2` here** — right at 0° and wrong everywhere else.
     */
    it("⚠ cone: the distance is perpendicular to the RULING, not radial", () => {
      const s = CONE(frame(v3(0, 0, 0)), 10, Math.PI / 4);
      expect(distanceToSurface(s, v3(10, 0, 0))).toBeCloseTo(0, 12);
      expect(distanceToSurface(s, v3(15, 0, 5))).toBeCloseTo(0, 12);
      const d = 4;
      expect(distanceToSurface(s, v3(15 + d / Math.SQRT2, 0, 5 - d / Math.SQRT2))).toBeCloseTo(d, 12);
    });

    it("⚠ a tilted placement gives the same answers as an axis-aligned one", () => {
      const s = CYL(tilted(v3(0, 0, 0)), 5);
      const c = Math.SQRT1_2;
      // 9 along the frame's own x, which is (√½, √½, 0) in the world.
      expect(distanceToSurface(s, v3(9 * c, 9 * c, 12))).toBeCloseTo(4, 12);
    });
  });

  /**
   * ⚠ `null` is a ROUTE, not a failure: it sends the caller to the
   * parameter-space measure. A caller that reads it as "distance unknown, treat
   * as zero" would accept any point on a swept surface.
   */
  it("⚠ swept and freeform surfaces return null rather than a wrong number", () => {
    const p = frame(v3(0, 0, 0));
    for (const kind of ["nurbs", "extrusion", "revolution"] as const) {
      const s = { kind, id: 9, placement: p } as unknown as StepSurface;
      expect(distanceToSurface(s, v3(1, 2, 3)), kind).toBeNull();
    }
  });
});

describe("⚠⚠ surfaceScaleAt — parameter space has no metric of its own", () => {
  /**
   * On a cylinder `u` is an ANGLE and `v` is a LENGTH, so `|∂S/∂u| = radius`
   * and `|∂S/∂v| = 1` exactly. That is the whole point of the function: without
   * it a triangulator compares radians against millimetres.
   */
  it("a cylinder's u-scale IS its radius, and its v-scale is 1", () => {
    for (const radius of [1, 5, 250]) {
      const s = surfaceScaleAt(CYL(frame(v3(0, 0, 0)), radius), 0.7, 13);
      expect(s.u, `radius ${radius}`).toBeCloseTo(radius, 4);
      expect(s.v, `radius ${radius}`).toBeCloseTo(1, 6);
    }
  });

  it("⚠ a plane is 1 in both, so scaling it changes nothing", () => {
    const s = surfaceScaleAt(PLANE(frame(v3(4, 4, 4))), 3, -8);
    expect(s.u).toBeCloseTo(1, 6);
    expect(s.v).toBeCloseTo(1, 6);
  });

  /**
   * ⚠⚠ A sphere's `u`-scale collapses at the poles, and the contract says a
   * zero becomes 1 — "the same as not knowing" — rather than a zero that would
   * collapse the space it is meant to measure. **A caller dividing by this
   * would produce Infinity**, which is why the fallback exists at all.
   */
  it("⚠⚠ never returns zero, even where the parametrisation degenerates", () => {
    const s = SPHERE(frame(v3(0, 0, 0)), 10);
    for (const v of [-Math.PI / 2, Math.PI / 2, 0]) {
      const got = surfaceScaleAt(s, 0, v);
      expect(got.u, `v=${v}`).toBeGreaterThan(0);
      expect(got.v, `v=${v}`).toBeGreaterThan(0);
      expect(Number.isFinite(got.u) && Number.isFinite(got.v)).toBe(true);
    }
  });

  /**
   * ⚠ The scale is what a step in parameter actually MOVES, so it must predict
   * the distance between two nearby evaluations. Checked against `surfaceAt`,
   * which is a different function — the same relationship measured two ways.
   */
  it("⚠ predicts the distance a small parameter step actually travels", () => {
    const s = CYL(frame(v3(2, -1, 0)), 7);
    const step = 1e-4;
    const moved = surfaceAt(s, 0.4 + step, 5);
    const from = surfaceAt(s, 0.4, 5);
    const travelled = Math.hypot(moved.x - from.x, moved.y - from.y, moved.z - from.z);
    expect(surfaceScaleAt(s, 0.4, 5).u * step).toBeCloseTo(travelled, 8);
  });
});

describe("⚠ surfaceIsPlanar", () => {
  it("is true for a plane and false for every curved kind", () => {
    const p = frame(v3(0, 0, 0));
    expect(surfaceIsPlanar(PLANE(p))).toBe(true);
    expect(surfaceIsPlanar(CYL(p, 3))).toBe(false);
    expect(surfaceIsPlanar(SPHERE(p, 3))).toBe(false);
    expect(surfaceIsPlanar(CONE(p, 3, 0.4))).toBe(false);
    expect(surfaceIsPlanar(TORUS(p, 9, 2))).toBe(false);
  });

  /**
   * ⚠⚠ **A cone of zero semi-angle is a CYLINDER and still not planar**, and a
   * torus whose minor equals its major is degenerate but not flat. Neither is
   * a plane, and a predicate that reasoned about curvature rather than kind
   * could get either wrong.
   */
  it("⚠ stays false for the degenerate curved cases", () => {
    const p = frame(v3(0, 0, 0));
    expect(surfaceIsPlanar(CONE(p, 5, 0))).toBe(false);
    expect(surfaceIsPlanar(TORUS(p, 4, 4))).toBe(false);
  });
});
