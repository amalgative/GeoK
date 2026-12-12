import { describe, expect, it } from "vitest";

import { dist } from "../../src/core/vec";
import { crossingNear, type SurfaceCrossing } from "../../src/nurbs/intersect3";
import { traceCrossing, type CrossingCurve } from "../../src/nurbs/traceCrossing";
import type { NurbsSurface } from "../../src/nurbs/surface";
import { cone45, cylinderZ, plane, planeZ, sphere, tol } from "./quadrics";

/**
 * ⚠⚠⚠ **A near-tangency used to come back as a two-point polyline, and the
 * tolerance made it worse.**
 *
 * A scoping study measured four cases where the intersection machinery
 * returned a WRONG ANSWER rather than a refusal, on geometry an ordinary part
 * produces. This file is the regression for what was done about them.
 *
 * ⚠ Every fixture here is an exact quadric from `quadrics.ts` with a closed
 * form, so nothing is checked against a previous run of this package.
 */

/** Trace from a seed, returning the curve or the refusal key. */
function traceFrom(
  s1: NurbsSurface,
  s2: NurbsSurface,
  seed: { u1: number; v1: number; u2: number; v2: number },
  t: ReturnType<typeof tol>,
): { curve: CrossingCurve | null; key: string } {
  const s = crossingNear(s1, s2, seed, t);
  if (!s.ok) return { curve: null, key: s.refusal.key };
  const r = traceCrossing(s1, s2, s.value, t);
  return r.ok ? { curve: r.value, key: "ok" } : { curve: null, key: r.refusal.key };
}

const polyLength = (pts: readonly SurfaceCrossing[], closed: boolean): number => {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += dist(pts[i - 1].point, pts[i].point);
  if (closed && pts.length > 1) s += dist(pts[pts.length - 1].point, pts[0].point);
  return s;
};

/**
 * ⚠⚠ SIGNED — `∮ (x dy − y dx)/2` about the z axis, which REVERSES when the
 * loop does where `|u × v|/2` would report the same number twice. This
 * repository shipped a winding bug once because every area measure it owned was
 * orientation-blind, so a traced circle is checked for its SENSE as well as its
 * size.
 */
const signedAreaXY = (pts: readonly SurfaceCrossing[]): number => {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i].point;
    const q = pts[(i + 1) % pts.length].point;
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
};

/** The plane δ below a sphere's pole cuts a circle of radius `√(2Rδ − δ²)`. */
const poleCircleRadius = (r: number, delta: number): number => Math.sqrt(2 * r * delta - delta * delta);

describe("a tangency the march cannot place, and a near-tangency it can", () => {
  /**
   * ⚠⚠⚠ **The case that returned a two-point "curve": now the real circle.**
   *
   * A plane δ below the pole of a sphere of radius 5. At δ = 1e-8 and below the
   * march used to return TWO points spanning 0.1218 of the true circumference,
   * unrefused, and at δ = 1e-10 it called them CLOSED. Measured before:
   * 0.121825, 0.121813, 0.243791.
   *
   * ⚠ Two defects, and each of the two fixes is needed for a different δ. The
   * sagitta witness collapsed onto the step's own far endpoint, reporting
   * 1.297e-11 where the true sagitta of that 45° arc is 2.406e-5; and the
   * tangent-flip test was read BEFORE the sagitta certified the step, so a first
   * step of `extent/1000` — half this whole circle — produced a reversal that
   * was called a branch point. See `traceCrossing.ts` at both sites.
   */
  it("⚠⚠⚠ traces the true circle δ below a sphere's pole, where it returned a chord", () => {
    const t = tol(1e-11, 1e-5);
    const sph = sphere(5, 0, t);
    let measured = 0;
    for (const delta of [1e-8, 1e-9, 1e-10]) {
      const exact = 2 * Math.PI * poleCircleRadius(5, delta);
      const r = traceFrom(sph, planeZ(5 - delta, t), { u1: 0.5, v1: 1.99, u2: 0.5, v2: 0.5 }, t);
      expect(r.key, `δ=${delta}`).toBe("ok");
      if (!r.curve) throw new Error("unreachable");
      expect(r.curve.closed, `δ=${delta} must close — this is a circle`).toBe(true);
      // ⚠ Two points cannot be a circle. The old answer had exactly two.
      expect(r.curve.points.length, `δ=${delta} point count`).toBeGreaterThan(4);
      const frac = polyLength(r.curve.points, true) / exact;
      // ⚠ 0.95 rather than 0.999: a circle sampled at the tessellation
      // tolerance is inscribed, so its polyline is SHORT by a known amount and
      // the shortfall grows as the circle shrinks against a fixed τ. The old
      // answers were 0.1218, 0.1218 and 0.2438 — this separates by 4×.
      expect(frac, `δ=${delta} fraction of the true circle`).toBeGreaterThan(0.95);
      expect(frac, `δ=${delta} an inscribed polygon cannot be LONGER`).toBeLessThan(1 + 1e-9);
      /**
       * ⚠⚠ SIGNED, and the sign is the point: `n₁ × n₂` with the sphere first
       * and the plane second runs the circle one way round, and a march that
       * came back the other way would give the same length and the same
       * |area|. Measured +πr² for all three δ.
       */
      const area = signedAreaXY(r.curve.points);
      expect(Math.sign(area), `δ=${delta} traversal sense`).toBe(-1);
      // ⚠ An inscribed polygon encloses LESS than its circle, and by more as
      // the circle shrinks against a fixed τ. Measured −0.9745, −0.9333,
      // −0.8566 of πr² at δ = 1e-8, 1e-9, 1e-10.
      const enclosed = Math.abs(area) / (Math.PI * poleCircleRadius(5, delta) ** 2);
      expect(enclosed, `δ=${delta} enclosed area`).toBeGreaterThan(0.8);
      expect(enclosed, `δ=${delta} cannot enclose MORE than the circle`).toBeLessThan(1);
      measured++;
    }
    expect(measured, "vacuity: all three separations must have been traced").toBe(3);
  });

  /**
   * ⚠⚠⚠ **And the direction the tessellation tolerance moves the outcome in.**
   *
   * `crossingTraceStalled`'s window is `extent <= tol.tessellation`, so
   * TIGHTENING the tolerance shrank the window in which it fired and a refusal
   * became a wrong answer. Measured before, at τ = 1e-7: δ = 1e-8, 1e-10 and
   * 1e-12 all returned two-point curves at 0.1218, 0.2438 and 0.6586 of the
   * truth, where τ = 1e-3 had refused all three.
   *
   * ⚠ Now every cell of the same sweep is either a curve that is nearly all of
   * the truth or a refusal, and the refusal that is ABOUT accuracy only ever
   * moves a cell towards refusing as accuracy is asked for. **That is the only
   * safe direction**, and it is asserted as a property of the whole table.
   *
   * ⚠⚠ The two refusals in the table are not interchangeable and the property
   * is stated about only one of them. `crossingTraceStalled` compares the traced
   * EXTENT to τ, so a circle smaller than the tessellation tolerance is refused
   * at a COARSE τ and traced at a fine one — which is right, and is why a naive
   * "refusals are monotone in τ" claim is false here and was written down and
   * refuted before this comment was. `crossingNotPlaceable` compares two
   * tolerances to a measured sine, and that one IS monotone.
   */
  it("⚠⚠⚠ a finer tessellation tolerance never turns a refusal into a wrong answer", () => {
    let answers = 0;
    let stalled = 0;
    let unplaceable = 0;
    /** The outcome key of every cell, so the monotonicity can be checked. */
    const cell = new Map<string, string>();
    const taus = [1e-3, 1e-5, 1e-7];
    const deltas = [1e-4, 1e-6, 1e-8, 1e-10, 1e-12];
    for (const tau of taus) {
      const t = tol(1e-11, tau);
      const sph = sphere(5, 0, t);
      for (const delta of deltas) {
        const exact = 2 * Math.PI * poleCircleRadius(5, delta);
        const r = traceFrom(sph, planeZ(5 - delta, t), { u1: 0.5, v1: 1.99, u2: 0.5, v2: 0.5 }, t);
        cell.set(`${tau}|${delta}`, r.key);
        if (r.key === "geometry.refuse.crossingTraceStalled") stalled++;
        if (r.key === "geometry.refuse.crossingNotPlaceable") unplaceable++;
        if (r.curve === null) continue;
        answers++;
        const frac = polyLength(r.curve.points, r.curve.closed) / exact;
        // ⚠⚠ The whole assertion of this file in one line: an answer is nearly
        // all of the curve, or it is not an answer. Every cell that used to be
        // wrong returned 0.1218, 0.2438 or 0.6586.
        expect(frac, `τ=${tau} δ=${delta} returned a fraction of the truth`).toBeGreaterThan(0.95);
      }
    }
    // ⚠ Vacuity, three ways: the table must contain answers AND both refusals,
    // or the property above is being asserted about an empty set.
    expect(answers, "vacuity: some cells must answer").toBeGreaterThan(5);
    expect(stalled, "vacuity: crossingTraceStalled must appear").toBeGreaterThan(2);
    expect(unplaceable, "vacuity: crossingNotPlaceable must appear").toBeGreaterThan(1);
    // ⚠⚠ The monotone half: once the placement refusal fires at some τ, no
    // FINER τ may return a curve. A guard permanently shut would satisfy this
    // and is excluded by `answers` above.
    for (const delta of deltas) {
      let seen = false;
      for (const tau of taus) {
        const key = cell.get(`${tau}|${delta}`);
        if (seen) {
          expect(key, `δ=${delta} answered at τ=${tau} after refusing as unplaceable`).not.toBe("ok");
        }
        if (key === "geometry.refuse.crossingNotPlaceable") seen = true;
      }
    }
  });

  /**
   * ⚠⚠⚠ **`gap` is not an accuracy, `band` is the order of magnitude it refuses
   * to give, and this is measured against the analytic curve.**
   *
   * At a tangency the returned points sit 3.5e-6 off the true line while
   * reporting gaps of 3.3e-12 — a factor of 1e6, invisible to any length- or
   * area-shaped check because the traced length is 10.000000.
   */
  it("⚠⚠⚠ band tracks the distance to the true curve across six orders; gap does not", () => {
    const t = tol(1e-11, 1e-5);
    const rows: { name: string; gap: number; band: number; err: number }[] = [];
    const add = (
      name: string,
      s1: NurbsSurface,
      s2: NurbsSurface,
      seed: { u1: number; v1: number; u2: number; v2: number },
      err: (p: { x: number; y: number; z: number }) => number,
      tt = t,
    ): void => {
      const r = traceFrom(s1, s2, seed, tt);
      if (!r.curve) throw new Error(`${name}: ${r.key}`);
      let gap = 0;
      /**
       * ⚠⚠ The SMALLEST band on the curve, against the LARGEST true error —
       * which is the strong direction, and is the quantity `traceCrossing`'s
       * placement check reads. It says: even where these two surfaces meet
       * least nearly edge-on, the width the refiner would have accepted still
       * covers the worst error anywhere on the curve.
       *
       * ⚠ The largest band is not used because it is dominated by whichever
       * single point happened to sit nearest the tangency: on the tangent
       * cylinder it reaches 1.54e-3 against a true error of 3.5e-6, which is a
       * true statement about that point and tells a reader nothing.
       */
      let band = Number.POSITIVE_INFINITY;
      let e = 0;
      for (const p of r.curve.points) {
        gap = Math.max(gap, p.gap);
        band = Math.min(band, p.band);
        e = Math.max(e, err(p.point));
      }
      rows.push({ name, gap, band, err: e });
    };

    const t3 = tol(1e-11, 1e-3);
    // Transversal: a plane drilled by a cylinder. sin θ = 1, so band IS the
    // modelling tolerance and gap is already an accuracy.
    add(
      "drilled hole",
      plane([0, 0, 0], [1, 0, 0], [0, 1, 0], 12, t3),
      cylinderZ(2, -5, 5, t3),
      { u1: 0.6, v1: 0.5, u2: 0.5, v2: 0.5 },
      (p) => Math.abs(Math.hypot(p.x, p.y) - 2),
      t3,
    );
    // Near-tangent: a plane 1e-8 below a sphere's pole.
    add(
      "near tangency",
      sphere(5, 0, t),
      planeZ(5 - 1e-8, t),
      { u1: 0.5, v1: 1.99, u2: 0.5, v2: 0.5 },
      (p) => Math.abs(Math.hypot(p.x, p.y) - poleCircleRadius(5, 1e-8)),
    );
    // Tangent along a whole line: a cylinder resting on a plane.
    add(
      "line tangency",
      cylinderZ(2, -5, 5, t),
      plane([2, 0, 0], [0, 1, 0], [0, 0, 1], 12, t),
      { u1: 0.02, v1: 0.5, u2: 0.5, v2: 0.5 },
      (p) => Math.abs(p.y),
    );

    expect(rows.length, "vacuity: all three fixtures must have traced").toBe(3);
    // ⚠ The true error spans six orders across these three rows…
    const errs = rows.map((r) => r.err);
    expect(Math.max(...errs) / Math.min(...errs), "the fixtures must span a real range")
      .toBeGreaterThan(1e5);
    for (const r of rows) {
      // …and `band` follows it, measured at 1.38×, 2.25× and 1.64× over that
      // range. ⚠ Neither bound is a theorem: `band` is FIRST ORDER, so at a
      // pure tangency — where the separation grows as `y²/2R` while `sin θ`
      // grows as `y/R` — it can read low, measured 3% low on the tightest seed
      // of the tangent cylinder. The window here is wide enough to say "same
      // order of magnitude" and no wider.
      expect(r.band / r.err, `${r.name}: band against the true error`).toBeGreaterThan(0.9);
      expect(r.band / r.err, `${r.name}: band against the true error`).toBeLessThan(3);
    }
    /**
     * ⚠⚠ While `gap` says the SAME THING about all three — every one of them is
     * inside the modelling tolerance, and they differ from each other by a
     * factor of 2.4 while the true error differs by 500,000. It is the
     * constancy that makes `gap` useless as an accuracy, not its size.
     */
    const gaps = rows.map((r) => r.gap);
    for (const g of gaps) expect(g, "every gap is inside tol.modelling").toBeLessThan(1e-11);
    expect(Math.max(...gaps) / Math.min(...gaps), "gap barely moves across the range")
      .toBeLessThan(10);
    const tangency = rows.find((r) => r.name === "line tangency");
    if (!tangency) throw new Error("unreachable");
    expect(tangency.err / tangency.gap, "gap understates the tangency by ~10⁶")
      .toBeGreaterThan(1e5);
    expect(tangency.err / tangency.band, "band does not").toBeLessThan(2);
  });

  /**
   * ⚠⚠ **The refusal is a comparison of the caller's own two tolerances**, and
   * the same fixture is delivered when it is asked for less. That pairing is the
   * test: a guard that refused at every tolerance would pass the first half
   * alone and be a permanently shut gate.
   */
  it("⚠⚠ refuses a tangency it cannot place, and traces the same one when asked for less", () => {
    const cyl = (t: ReturnType<typeof tol>): NurbsSurface => cylinderZ(2, -5, 5, t);
    const pl = (t: ReturnType<typeof tol>): NurbsSurface =>
      plane([2, 0, 0], [0, 1, 0], [0, 0, 1], 12, t);
    const seed = { u1: 0.02, v1: 0.5, u2: 0.5, v2: 0.5 };

    const fine = tol(1e-11, 1e-7);
    const strict = traceFrom(cyl(fine), pl(fine), seed, fine);
    expect(strict.key).toBe("geometry.refuse.crossingNotPlaceable");

    const coarse = tol(1e-11, 1e-4);
    const loose = traceFrom(cyl(coarse), pl(coarse), seed, coarse);
    expect(loose.key).toBe("ok");
    if (!loose.curve) throw new Error("unreachable");
    // ⚠ And what it delivers is honest at that tolerance: the true contact is
    // the line x=2, y=0, z ∈ [−5, 5], and every point is inside 1e-4 of it.
    let err = 0;
    for (const p of loose.curve.points) err = Math.max(err, Math.abs(p.point.y));
    expect(err, "vacuity: the loose trace must have points off the line at all").toBeGreaterThan(0);
    expect(err, "what it returns is inside the tolerance it was asked for").toBeLessThan(1e-4);
    expect(polyLength(loose.curve.points, false), "the whole contact line").toBeCloseTo(10, 6);
  });

  /**
   * ⚠⚠⚠ **A cut through a VERTEX no longer wears a tangency's name.**
   *
   * `crossingHasNoDirection` covered four situations needing four different
   * treatments. One of them — a plane through a cone's apex, which is four rays
   * meeting at a point and contributes four edges and a vertex — is separable
   * on an observation the loop can actually make: surface 1 has no normal there
   * at all, because `S_u` vanishes identically along the collapsed row.
   *
   * ⚠ The pairing is the test. The same refusal path, two geometries, two keys.
   */
  it("⚠⚠⚠ tells a cut through an apex from two surfaces lying tangent", () => {
    const t = tol(1e-11, 1e-5);
    // A plane through the apex of x² + y² = z². Every seed spread over the
    // patch converges INTO the apex, which is the point the marcher cannot use.
    const apex = traceFrom(
      cone45(5, t),
      plane([0, 0, 0], [0, 1, 0], [0, 0, 1], 12, t),
      { u1: 0.3, v1: 0.9, u2: 0.5, v2: 0.5 },
      t,
    );
    expect(apex.key).toBe("geometry.refuse.crossingSurfaceHasNoNormal");

    // A cylinder resting on a plane along a whole line, seeded ON the line:
    // both surfaces have a normal, and the two are parallel.
    const tangent = traceFrom(
      cylinderZ(2, -5, 5, t),
      plane([2, 0, 0], [0, 1, 0], [0, 0, 1], 12, t),
      { u1: 0, v1: 0.5, u2: 0.5, v2: 0.5 },
      t,
    );
    expect(tangent.key).toBe("geometry.refuse.crossingHasNoDirection");
  });
});
