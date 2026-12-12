import { describe, expect, it } from "vitest";

import { uvAlongSurface, worstRoundTrip } from "../../src/step/invert";
import { distanceToSurface, surfaceAt, type StepSurface } from "../../src/step/surface";
import { tolerance } from "../../src/core/tolerance";
import { v3, type Vec3 } from "../../src/core/vec";
import { paramAtPoint, type StepCurve } from "../../src/step/geometry";

const tol = () => {
  const t = tolerance(1e-7, 0.05);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

const frame = { origin: v3(0, 0, 0), x: v3(1, 0, 0), y: v3(0, 1, 0), z: v3(0, 0, 1) };
const cylinder: StepSurface = { kind: "cylinder", id: 1, placement: frame, radius: 10 };
const sphere: StepSurface = { kind: "sphere", id: 2, placement: frame, radius: 10 };
const torus: StepSurface = { kind: "torus", id: 3, placement: frame, major: 10, minor: 3 };
const plane: StepSurface = { kind: "plane", id: 4, placement: frame };

/** Walk a parameter path and take the 3D points it passes through. */
const walk = (s: StepSurface, path: readonly (readonly [number, number])[]): Vec3[] =>
  path.map(([u, v]) => surfaceAt(s, u, v));

/**
 * ⚠⚠ **The inverse is checked by ROUND TRIP, never against its own arithmetic.**
 *
 * Asserting that `uvAlongSurface` returns the parameters a test author expected
 * checks the author. Putting them back through `surfaceAt` and comparing to the
 * points that went in checks the definition — and it is the only form that
 * catches a branch error, because a wrong branch gives parameters that look
 * plausible and land somewhere else in space.
 */
describe("⚠⚠ recovering parameters by inverting the surface", () => {
  it("a plane is exact and has no branch to get wrong", () => {
    const path = [[0, 0], [3, 0], [3, 2], [0, 2]] as const;
    const points = walk(plane, path);
    const uv = uvAlongSurface(plane, points, tol());
    expect(uv.ok).toBe(true);
    if (!uv.ok) return;
    expect(worstRoundTrip(plane, points, uv.value)).toBe(0);
  });

  /**
   * ⚠⚠ **The seam, which is the whole reason this takes a sequence.** A full
   * turn on a cylinder passes `u = π` and comes back to the same 3D point it
   * started from. `atan2` alone returns to 0; the walk must reach 2π, or the
   * face's rectangle in parameter space collapses to nothing.
   */
  it("⚠⚠ a full turn accumulates 2π rather than returning to 0", () => {
    const path = Array.from({ length: 25 }, (_, i) => [(i / 24) * 2 * Math.PI, 5] as const);
    const points = walk(cylinder, path);
    const uv = uvAlongSurface(cylinder, points, tol());
    expect(uv.ok).toBe(true);
    if (!uv.ok) return;
    expect(uv.value[0].x).toBeCloseTo(0, 12);
    // ⚠ 2π, not 0. This is the assertion the whole file exists for.
    expect(uv.value[24].x).toBeCloseTo(2 * Math.PI, 9);
    expect(worstRoundTrip(cylinder, points, uv.value)).toBeLessThan(1e-12);
  });

  it("⚠ and the same walk backwards accumulates −2π", () => {
    const path = Array.from({ length: 25 }, (_, i) => [-(i / 24) * 2 * Math.PI, 5] as const);
    const points = walk(cylinder, path);
    const uv = uvAlongSurface(cylinder, points, tol());
    if (!uv.ok) throw new Error(uv.refusal.key);
    expect(uv.value[24].x).toBeCloseTo(-2 * Math.PI, 9);
  });

  /**
   * ⚠⚠ **A torus wraps in BOTH directions**, and `v` is the one a naive
   * inversion folds: `atan2(c, ring − major)` is negative on the inner half of
   * the tube, and taking `ring` alone would map the inner half onto the outer.
   */
  it("⚠⚠ a torus accumulates a full turn in v, over the inner half of the tube", () => {
    const path = Array.from({ length: 25 }, (_, i) => [0.4, (i / 24) * 2 * Math.PI] as const);
    const points = walk(torus, path);
    const uv = uvAlongSurface(torus, points, tol());
    if (!uv.ok) throw new Error(uv.refusal.key);
    expect(uv.value[24].y).toBeCloseTo(2 * Math.PI, 9);
    expect(worstRoundTrip(torus, points, uv.value)).toBeLessThan(1e-12);
  });

  /**
   * ⚠⚠ **At a pole `u` has no answer**, so it is inherited rather than invented.
   * The round trip is what makes that safe: every `u` gives the same point
   * there, so any inherited value is exactly right in space.
   */
  it("⚠⚠ a path over a sphere's pole inherits u and still round-trips exactly", () => {
    const path = [
      [1.0, Math.PI / 2 - 0.2],
      [1.0, Math.PI / 2 - 0.1],
      [1.0, Math.PI / 2],
      [1.0 + Math.PI, Math.PI / 2 - 0.1],
    ] as const;
    const points = walk(sphere, path);
    const uv = uvAlongSurface(sphere, points, tol());
    if (!uv.ok) throw new Error(uv.refusal.key);
    expect(worstRoundTrip(sphere, points, uv.value)).toBeLessThan(1e-12);
  });

  it("⚠ a pole at the START of a path takes its u from the sample after it", () => {
    const points = walk(sphere, [[0, Math.PI / 2], [2.0, 1.0], [2.0, 0.5]]);
    const uv = uvAlongSurface(sphere, points, tol());
    if (!uv.ok) throw new Error(uv.refusal.key);
    expect(uv.value[0].x).toBeCloseTo(uv.value[1].x, 12);
    expect(worstRoundTrip(sphere, points, uv.value)).toBeLessThan(1e-12);
  });

  /**
   * ⚠⚠ **A NURBS surface used to be refused here and is now SOLVED**, and on
   * 2026-09-23 so is a SWEPT surface — `SURFACE_OF_REVOLUTION` and
   * `SURFACE_OF_LINEAR_EXTRUSION` — which this test used to show refusing. The
   * claim narrowed twice: from *"a B-spline is hard"* to *"a swept surface is
   * not attempted"*, and now to one degenerate case, below.
   */
  const meridian = {
    origin: v3(10, 0, 0),
    x: v3(1, 0, 0),
    y: v3(0, 0, 1),
    z: v3(0, -1, 0),
  };
  const turned: StepSurface = {
    kind: "revolution",
    id: 9,
    curve: { kind: "circle", id: 90, placement: meridian, radius: 3 },
    origin: v3(0, 0, 0),
    axis: v3(0, 0, 1),
  };

  it("⚠⚠ a REVOLUTION of a circle, walked round the axis and round the profile", () => {
    const path: [number, number][] = [];
    for (let i = 0; i < 24; i++) path.push([(i / 24) * 2 * Math.PI, (i / 24) * 2 * Math.PI]);
    const points = walk(turned, path);
    const uv = uvAlongSurface(turned, points, tol());
    expect(uv.ok, uv.ok ? "" : uv.refusal.key).toBe(true);
    if (!uv.ok) return;
    expect(worstRoundTrip(turned, points, uv.value)).toBeLessThan(1e-9);
  });

  it("⚠⚠ a REVOLUTION of a line through the axis: the centre inherits its angle", () => {
    // A disc: the profile crosses the axis, so one sample is on it, where the
    // angle is undefined exactly as at a sphere's pole.
    const disc: StepSurface = {
      kind: "revolution",
      id: 10,
      curve: { kind: "line", id: 100, origin: v3(-5, 0, 2), direction: v3(1, 0, 0) },
      origin: v3(0, 0, 0),
      axis: v3(0, 0, 1),
    };
    const points = walk(disc, [[0.5, 2], [0.5, 5], [0.5, 8]]);
    const uv = uvAlongSurface(disc, points, tol());
    expect(uv.ok, uv.ok ? "" : uv.refusal.key).toBe(true);
    if (!uv.ok) return;
    expect(worstRoundTrip(disc, points, uv.value)).toBeLessThan(1e-9);
    expect(uv.value[1].x).toBe(uv.value[0].x);
  });

  it("⚠⚠ an EXTRUSION along a vector that is not unit: v is a multiplier, not a length", () => {
    const pushed: StepSurface = {
      kind: "extrusion",
      id: 11,
      curve: { kind: "circle", id: 110, placement: frame, radius: 4 },
      direction: v3(0, 0, 2.5),
    };
    const points = walk(pushed, [[0, 0], [1, 0.4], [2, 1.2], [3, 0.8]]);
    const uv = uvAlongSurface(pushed, points, tol());
    expect(uv.ok, uv.ok ? "" : uv.refusal.key).toBe(true);
    if (!uv.ok) return;
    expect(worstRoundTrip(pushed, points, uv.value)).toBeLessThan(1e-9);
    expect(uv.value[2].y).toBeCloseTo(1.2, 12);
  });

  it("⚠ still refuses the one swept surface that is not a surface: a line pushed along itself", () => {
    const degenerate: StepSurface = {
      kind: "extrusion",
      id: 12,
      curve: { kind: "line", id: 120, origin: v3(0, 0, 0), direction: v3(1, 0, 0) },
      direction: v3(3, 0, 0),
    };
    const r = uvAlongSurface(degenerate, [v3(1, 0, 0)], tol());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.key).toBe("geometry.refuse.stepNoParameterCurve");
  });
  /**
   * ⚠⚠ **The non-vacuity control.** Every assertion above would also pass if
   * `worstRoundTrip` were broken and always returned 0. This proves it can be
   * non-zero, by handing it parameters that are wrong on purpose.
   */
  it("⚠⚠ worstRoundTrip reports a real distance when the parameters are wrong", () => {
    const points = walk(cylinder, [[0, 0], [1, 0]]);
    const wrong = [
      { x: 0, y: 0 },
      { x: 1 + Math.PI, y: 0 },
    ];
    // Half a turn away on a radius of 10 is the diameter.
    expect(worstRoundTrip(cylinder, points, wrong)).toBeCloseTo(20, 9);
  });
});

/**
 * ⚠⚠⚠ **A cone and a torus reach BOTH sides of their axis.**
 *
 * The forward map multiplies by a SIGNED ring radius: `radius + v·tan(α)` for a
 * cone, `major + minor·cos(v)` for a torus. Where it is negative the point lands
 * on the far side, at `u + π`: a cone past its apex, or a SPINDLE torus
 * (`minor > major`) where the tube crosses the axis. Until 2026-09-23 the
 * inverse and `distanceToSurface` took the near side only. `screw.step`'s
 * spindle tori (major 8.25, minor 54.87) came out 3.09 off and refused; its
 * cone read 14.14 off. Diagnosed against an independent parse and another
 * kernel.
 *
 * ⚠ Each walk below crosses from one side to the other, so both branches and
 * the change between them are exercised, and every point is checked by round
 * trip and by distance.
 */
describe("⚠⚠⚠ past a cone's apex, and through a spindle torus", () => {
  const cone: StepSurface = {
    kind: "cone",
    id: 5,
    placement: frame,
    radius: 5,
    semiAngle: Math.PI / 6,
  };
  // ⚠ The shape of `screw.step`'s tori, where the bug was found.
  const spindle: StepSurface = { kind: "torus", id: 6, placement: frame, major: 8.25, minor: 54.87 };

  it("⚠⚠⚠ a cone walked along a generator, through its apex", () => {
    // The apex is at v = −radius / tan(α) ≈ −8.66; this runs from −20 to 5 at
    // u = 1, so the first half is past the apex on the far nappe.
    const path = Array.from({ length: 26 }, (_, i) => [1, -20 + i] as const).filter(
      ([, v]) => Math.abs(5 + v * Math.tan(Math.PI / 6)) > 1e-3,
    );
    const points = walk(cone, path);
    const uv = uvAlongSurface(cone, points, tol());
    expect(uv.ok, uv.ok ? "" : uv.refusal.key).toBe(true);
    if (!uv.ok) return;
    expect(worstRoundTrip(cone, points, uv.value)).toBeLessThan(1e-9);
    for (const p of points) expect(distanceToSurface(cone, p)).toBeLessThan(1e-9);
  });

  it("⚠⚠⚠ a spindle torus walked round its tube, through the part that crosses the axis", () => {
    // `cos v < −major / minor` is the far side; this walk covers all of v.
    const path = Array.from({ length: 64 }, (_, i) => [0.3, (2 * Math.PI * i) / 64] as const);
    const points = walk(spindle, path);
    const uv = uvAlongSurface(spindle, points, tol());
    expect(uv.ok, uv.ok ? "" : uv.refusal.key).toBe(true);
    if (!uv.ok) return;
    expect(worstRoundTrip(spindle, points, uv.value)).toBeLessThan(1e-9);
    for (const p of points) expect(distanceToSurface(spindle, p)).toBeLessThan(1e-9);
    // ⚠ Non-vacuity: the walk must actually visit the far side.
    expect(path.some(([, v]) => 8.25 + 54.87 * Math.cos(v) < 0)).toBe(true);
  });

  it("⚠ a RING torus is unchanged: the far tube is never strictly nearer", () => {
    // Points off the surface in every direction, including near the axis,
    // where the two tube circles are closest to tying.
    for (const [r, z] of [[0, 0], [0.5, 1], [7, 0], [13, 2.9], [10, -3.5], [2, 8]]) {
      const p = v3(r, 0, z);
      const near = Math.abs(Math.hypot(r - 10, z) - 3);
      expect(distanceToSurface(torus, p)).toBe(near);
    }
  });
});

/**
 * ⚠⚠ **An edge's ends, on a spline shorter than the modelling tolerance.**
 *
 * `paramAtPoint` tries a spline's two ends before projecting, because an edge
 * almost always spans the whole curve. It used to take the FIRST end within
 * tolerance, `lo`. On a spline shorter than the tolerance both vertices are
 * within it of `lo`, so the edge collapsed to `[lo, lo]`. `SOD_323.stp` edge
 * #1740 is 7.6e-7 long against a stated 2e-6, and its face refused as
 * `parameterOutsideDomain`. Diagnosed by an agent against another kernel; with
 * the nearer end it meshes at deviation 5.5e-10, and nothing else in the corpus
 * moves.
 */
describe("⚠⚠ paramAtPoint on a spline shorter than the tolerance", () => {
  const coarse = () => {
    const t = tolerance(2e-6, 0.05);
    if (!t.ok) throw new Error("tolerance");
    return t.value;
  };
  const short: StepCurve = {
    kind: "bspline",
    id: 1,
    curve: {
      degree: 1,
      controls: [v3(0, 0, 0), v3(7.6e-7, 0, 0)],
      knots: [0, 0, 1, 1],
      tolerance: coarse(),
    },
  };

  it("⚠⚠ gives the end the point is NEARER, not the first one within reach", () => {
    const start = paramAtPoint(short, v3(0, 0, 0), coarse());
    const end = paramAtPoint(short, v3(7.6e-7, 0, 0), coarse());
    expect(start.ok && end.ok).toBe(true);
    if (!start.ok || !end.ok) return;
    expect(start.value).toBe(0);
    expect(end.value).toBe(1);
  });
});
