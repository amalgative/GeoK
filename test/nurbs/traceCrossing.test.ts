import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { crossingNear, type SurfaceCrossing } from "../../src/nurbs/intersect3";
import { surfaceJetAt } from "../../src/nurbs/surface";
import { cross, length } from "../../src/core/vec";
import { traceCrossing } from "../../src/nurbs/traceCrossing";
import type { NurbsSurface } from "../../src/nurbs/surface";
import { cone45, cylinderY, cylinderZ, plane, planeZ, sphere } from "./quadrics";

/**
 * ⚠ A COARSER tolerance than the intersection tests use. Marching is a
 * tessellation: `tessellation` is the sagitta the tracer is allowed to leave
 * between a chord and the curve, and asking for 1e-9 of it would produce
 * millions of points to prove something 1e-4 already proves.
 */
const t = () => {
  const r = tolerance(1e-9, 1e-4);
  if (!r.ok) throw new Error("tolerance");
  return r.value;
};

/** Trace from a crossing near `guess`, failing loudly rather than skipping. */
const trace = (
  s1: NurbsSurface,
  s2: NurbsSurface,
  guess: { u1: number; v1: number; u2: number; v2: number },
) => {
  const start = crossingNear(s1, s2, guess, t());
  if (!start.ok) throw new Error(`no start: ${start.refusal.key}`);
  const curve = traceCrossing(s1, s2, start.value, t());
  if (!curve.ok) throw new Error(`no curve: ${curve.refusal.key}`);
  return curve.value;
};

/** The polyline's own length, closing the loop when the curve is closed. */
const polylineLength = (pts: readonly SurfaceCrossing[], closed: boolean): number => {
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1].point;
    const b = pts[i].point;
    total += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
  }
  if (closed && pts.length > 1) {
    const a = pts[pts.length - 1].point;
    const b = pts[0].point;
    total += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
  }
  return total;
};

/** The largest |f(P)| over the whole curve, for an analytic `f` that is 0 on it. */
const worstResidual = (
  pts: readonly SurfaceCrossing[],
  f: (p: { x: number; y: number; z: number }) => number,
): number => {
  let worst = 0;
  for (const c of pts) worst = Math.max(worst, Math.abs(f(c.point)));
  return worst;
};

describe("traceCrossing — marching the intersection curve", () => {
  /**
   * ⚠⚠ **Checked against the analytic curve directly, never by a convergence
   * rate in the sample count.** Draft raised this and it is slice 1's own
   * finding pointed back at the tier that produced it: a quadrature over a
   * curved boundary oscillates inside a shrinking envelope rather than
   * descending monotonically, and a marched curve has the same character for
   * the same reason. A rate test would have been flaky in a way that looked
   * like a defect in the tracer.
   *
   * So every check below is a statement about the WHOLE curve — the residual of
   * an exact equation at every point of it, its length against the exact
   * length, whether it closes — and none of them mentions how many points it
   * took to get there.
   */
  describe("sphere ∩ plane, an exactly known circle", () => {
    it("puts every marched point on the analytic circle", () => {
      for (const h of [0, 2, 4]) {
        const c = trace(sphere(5), planeZ(h), { u1: 0.4, v1: 1.0, u2: 0.5, v2: 0.5 });
        const r = Math.sqrt(25 - h * h);
        expect(worstResidual(c.points, (p) => Math.hypot(p.x, p.y) - r)).toBeLessThan(1e-9);
        expect(worstResidual(c.points, (p) => p.z - h)).toBeLessThan(1e-9);
      }
    });

    it("closes, because a circle does", () => {
      for (const h of [0, 2, 4]) {
        const c = trace(sphere(5), planeZ(h), { u1: 0.4, v1: 1.0, u2: 0.5, v2: 0.5 });
        expect(c.closed).toBe(true);
        expect(c.points.length).toBeGreaterThan(16);
        expect(c.stoppedBecause).toEqual({ first: "closed", last: "closed" });
      }
    });

    /**
     * ⚠ The polyline is a chord approximation, so it must come in **under**
     * `2πr` and by an amount the sagitta accounts for. Both directions matter:
     * over-long would mean the march wandered, and far-short would mean it cut
     * the corner. Nothing here is a convergence rate.
     */
    it("has the length of the circle it is approximating", () => {
      for (const h of [0, 2, 4]) {
        const c = trace(sphere(5), planeZ(h), { u1: 0.4, v1: 1.0, u2: 0.5, v2: 0.5 });
        const exact = 2 * Math.PI * Math.sqrt(25 - h * h);
        const measured = polylineLength(c.points, c.closed);
        expect(measured).toBeLessThanOrEqual(exact);
        expect(exact - measured).toBeLessThan(1e-3);
      }
    });

    it("keeps the sagitta inside the tessellation tolerance it was given", () => {
      const c = trace(sphere(5), planeZ(2), { u1: 0.4, v1: 1.0, u2: 0.5, v2: 0.5 });
      expect(c.deviation).toBeLessThanOrEqual(t().tessellation);
      expect(c.deviation).toBeGreaterThan(0);
    });
  });

  /**
   * The same four conics as `intersect3.test.ts`, but now the equation has to
   * hold along the entire marched curve rather than at scattered points — which
   * is the whole reason to trace before building topology. A curve that drifted
   * off the cone after fifty steps passes a point test and fails this.
   */
  describe("cone ∩ plane, along the whole curve", () => {
    const cone = cone45(9);
    const from = { u1: 0.4, v1: 1.6, u2: 0.5, v2: 0.5 };

    it("stays on the circle of a horizontal cut", () => {
      const c = trace(cone, planeZ(3), from);
      expect(c.closed).toBe(true);
      expect(worstResidual(c.points, (p) => Math.hypot(p.x, p.y) - 3)).toBeLessThan(1e-9);
    });

    it("stays on the ellipse of a shallow cut", () => {
      const [m, d] = [0.5, 5];
      const c = trace(cone, plane([0, 0, d], [1, 0, m], [0, 1, 0]), from);
      expect(
        worstResidual(
          c.points,
          (p) => (1 - m * m) * p.x * p.x - 2 * m * d * p.x + p.y * p.y - d * d,
        ),
      ).toBeLessThan(1e-6);
    });

    it("stays on the parabola of a cut parallel to a generator", () => {
      const d = 4;
      const c = trace(cone, plane([0, 0, d], [1, 0, 1], [0, 1, 0]), from);
      expect(worstResidual(c.points, (p) => p.y * p.y - 2 * d * p.x - d * d)).toBeLessThan(1e-6);
    });

    it("stays on the hyperbola of a vertical cut", () => {
      const a = 3;
      const c = trace(cone, plane([a, 0, 4.5], [0, 1, 0], [0, 0, 1], 9), from);
      expect(worstResidual(c.points, (p) => p.z * p.z - p.y * p.y - a * a)).toBeLessThan(1e-6);
      // ⚠ One branch per march. The curve is connected; the hyperbola is not.
      const signs = new Set(c.points.map((p) => Math.sign(p.point.z)));
      expect(signs.size).toBe(1);
    });
  });

  /**
   * ⚠⚠ **A closed curve that never touches a seam** — and the only fixture in
   * the tier that closes for the reason the closure check was written for.
   *
   * Every circle traced above wraps around the surface's axis, so it crosses the
   * parametric seam, the march stops there, and closure is settled by comparing
   * the two ENDS. Instrumented across all of them: the chord test fired **0
   * times** and the end comparison 5. Cutting the sphere with the plane `y = c`
   * instead puts the circle around the +y axis — a quarter turn from the seam —
   * so it stays inside `u ∈ [0.272, 1.728]` of a `[0, 4]` domain and the march
   * genuinely walks back to its own start.
   *
   * Two clauses, two fixtures: without this one, replacing the chord test with
   * the endpoint test it was written to fix survived the whole file.
   */
  describe("a closed curve interior to both domains", () => {
    /** The plane y = c, whose circle on the sphere avoids the u seam. */
    const py = (c: number) => plane([0, c, 0], [1, 0, 0], [0, 0, 1]);

    it("closes by returning to its own start, not by meeting at a seam", () => {
      const c = trace(sphere(5), py(2), { u1: 0.0, v1: 0.6, u2: 0.5, v2: 0.5 });
      expect(c.closed).toBe(true);
      const us = c.points.map((p) => p.u1);
      expect(Math.min(...us)).toBeGreaterThan(0.01);
      expect(Math.max(...us)).toBeLessThan(3.99);
      expect(worstResidual(c.points, (p) => Math.hypot(p.x, p.z) - Math.sqrt(21))).toBeLessThan(1e-9);
      expect(worstResidual(c.points, (p) => p.y - 2)).toBeLessThan(1e-9);
    });

    it("has the circle's length", () => {
      const c = trace(sphere(5), py(2), { u1: 0.0, v1: 0.6, u2: 0.5, v2: 0.5 });
      const exact = 2 * Math.PI * Math.sqrt(21);
      const measured = polylineLength(c.points, c.closed);
      expect(measured).toBeLessThanOrEqual(exact);
      expect(exact - measured).toBeLessThan(1e-3);
    });
  });

  /**
   * ⚠⚠ **Every parameter a trace reports must be inside the domain it indexes.**
   *
   * `crossingNear` clamped the parameters it produced each iteration but not the
   * guess handed to it, and its convergence test sits at the top of the loop —
   * so a guess that already satisfied it was returned exactly as given.
   * `traceCrossing` does hand in out-of-domain guesses, because it extrapolates
   * the next parameters along the tangent and a step can overshoot the edge.
   *
   * Measured before the fix: a traced sphere–sphere circle reported
   * `u1 = −0.002609` and `u1 = 4.003139` on a domain of `[0, 4]`. Those points
   * had been evaluated outside the domain — extrapolation, not the surface — and
   * were why that curve's ends missed each other by 2.7e-2 and it came back
   * flagged open. Same argument as `trimOutsideDomain`: the value still
   * evaluates to something, so nothing downstream fails.
   */
  describe("no traced point escapes its own domain", () => {
    it("keeps every parameter inside both surfaces' domains", () => {
      const pairs = [
        trace(sphere(5), sphere(4, 6), { u1: 0.4, v1: 1.5, u2: 1.0, v2: 0.4 }),
        trace(sphere(5), planeZ(2), { u1: 0.4, v1: 1.0, u2: 0.5, v2: 0.5 }),
        trace(cylinderZ(3, -6, 6), cylinderY(3, -6, 6), { u1: 0.4, v1: 0.5, u2: 0.5, v2: 0.5 }),
      ];
      for (const c of pairs) {
        for (const p of c.points) {
          expect(p.u1).toBeGreaterThanOrEqual(0);
          expect(p.v1).toBeGreaterThanOrEqual(0);
          expect(p.u2).toBeGreaterThanOrEqual(0);
          expect(p.v2).toBeGreaterThanOrEqual(0);
          expect(p.u1).toBeLessThanOrEqual(4);
          expect(p.u2).toBeLessThanOrEqual(4);
        }
      }
    });
  });

  describe("cylinder ∩ plane", () => {
    it("closes on the circle of a perpendicular cut", () => {
      const c = trace(cylinderZ(3, -6, 6), planeZ(1.5), { u1: 0.4, v1: 0.5, u2: 0.5, v2: 0.5 });
      expect(c.closed).toBe(true);
      expect(worstResidual(c.points, (p) => Math.hypot(p.x, p.y) - 3)).toBeLessThan(1e-9);
      expect(2 * Math.PI * 3 - polylineLength(c.points, c.closed)).toBeLessThan(1e-3);
    });
  });

  /**
   * ⚠⚠ **The Steinmetz case is where marching earns its keep, and the right
   * answer is a curve that STOPS.** The two cylinders meet in two ellipses,
   * `z = +y` and `z = −y`, and those ellipses cross each other at `(±3, 0, 0)`.
   * At exactly those two points the cylinders' normals align — both are
   * `(±1, 0, 0)` — so there is no unique direction to continue in.
   *
   * Measured: the march traces one half-ellipse, from one crossing point to the
   * other, 2,072 points, **every one on the `z = +y` branch and not one sign
   * change along the way**. It stops rather than picking a branch. That is the
   * behaviour wanted — a tracer that guessed here would silently weld two
   * different curves into one and nothing downstream could tell.
   */
  describe("cylinder ⊥ cylinder — the Steinmetz solid's edge", () => {
    const c = () => trace(cylinderZ(3, -6, 6), cylinderY(3, -6, 6), { u1: 0.4, v1: 0.5, u2: 0.5, v2: 0.5 });

    it("stays on both cylinders and on one plane z = ±y", () => {
      const curve = c();
      expect(worstResidual(curve.points, (p) => Math.hypot(p.x, p.y) - 3)).toBeLessThan(1e-6);
      expect(worstResidual(curve.points, (p) => Math.hypot(p.x, p.z) - 3)).toBeLessThan(1e-6);
      expect(worstResidual(curve.points, (p) => Math.abs(p.y) - Math.abs(p.z))).toBeLessThan(1e-6);
    });

    it("never switches branch at the point where the two ellipses cross", () => {
      const curve = c();
      const on = curve.points.filter((p) => Math.abs(p.point.y) > 1e-9);
      const signs = new Set(on.map((p) => Math.sign(p.point.y * p.point.z)));
      expect(signs.size).toBe(1);
    });

    /**
     * ⚠⚠ **Both ends stop one step SHORT of the branch point, and that is the
     * corrected behaviour.** Measured:
     *
     *     first  u1 = 0.005524  →  ( 2.999908,  0.023474,  0.023474)
     *     last   u1 = 2.006160  →  (−2.999886, −0.026179, −0.026179)
     *
     * The step that would land exactly on a branch point is the one with no
     * direction to take, so the march necessarily halts before it, at both ends
     * alike.
     *
     * ⚠ An earlier version of this test asserted something else: that ONE end
     * landed on the branch point exactly, at `u1 = 0`. That was true, and it was
     * a **bug** — `crossingNear` did not clamp its incoming guess, so a step
     * that overshot the domain came back carrying an out-of-domain parameter
     * that happened to sit on the seam. The test had been written to describe
     * the artefact, including a paragraph explaining why the asymmetry was
     * legitimate. Clamping the guess made both ends behave the same way.
     *
     * ⚠⚠ **This is a real constraint on the topology slice.** A B-rep wants its
     * edges to meet at a shared vertex, and both of these ends are ~0.025 away
     * from the vertex they belong to. Whoever builds faces and edges has to
     * close that gap deliberately, and the number to beat is written down here.
     */
    /**
     * ⚠⚠ **The march must stop at the branch point, and the proof is that the
     * answer does not depend on the point budget.**
     *
     * Without the tangent-reversal check the march reached (−3, 0, 0) after
     * ~1,000 points and then oscillated across it for the next 100,000: 80,574
     * direction reversals, 652 distinct points out of 108,840, a traced length
     * of 4,034 against a true half-ellipse of 11.46.
     *
     * ⚠ It looked correct for exactly as long as the budget hid it. Truncated
     * at 2,000 points, the march happened to stop near the branch point, and
     * that was written up as "traces one half-ellipse and stops there" — in a
     * test and in a commit message. **Refusing truncation instead of returning
     * it is what exposed the stall**, which is the argument for refusing
     * partial answers stated as plainly as it can be.
     *
     * Budget independence is therefore the assertion: a march that stops for a
     * geometric reason gives the same curve whatever budget it is given, and a
     * march that stalls does not.
     */
    it("gives the same curve at any point budget, because it stops for a reason", () => {
      const A = cylinderZ(3, -6, 6);
      const B = cylinderY(3, -6, 6);
      const s = crossingNear(A, B, { u1: 0.4, v1: 0.5, u2: 0.5, v2: 0.5 }, t());
      if (!s.ok) throw new Error("no start");
      const counts = [2_000, 20_000, 200_000].map((budget) => {
        const r = traceCrossing(A, B, s.value, t(), budget);
        if (!r.ok) throw new Error(`budget ${budget}: ${r.refusal.key}`);
        return r.value.points.length;
      });
      expect(new Set(counts).size).toBe(1);
      expect(counts[0]).toBeLessThan(1000);
      // ⚠ The two ends report DIFFERENT causes — one end saw the tangent flip,
      // the other lost the crossing first. Both are branch points; the reported
      // cause is what each end actually observed, not a shared diagnosis.
      const r = traceCrossing(A, B, s.value, t(), 200_000);
      if (!r.ok) throw new Error(r.refusal.key);
      expect(r.value.stoppedBecause.last).toBe("degeneracy");
      expect(r.value.stoppedBecause.first).toBe("crossingLost");
    });

    /**
     * ⚠ The half-ellipse's length, which is a closed form: the two cylinders
     * meet in `z = ±y` with `x² + y² = 9`, so each ellipse has semi-axes 3 and
     * 3√2, and the march covers half of one. The deficit against the exact
     * value is the two ends stopping a step short of the branch points.
     */
    it("has the length of half an ellipse", () => {
      const curve = c();
      // Perimeter of the ellipse (3cos θ, 3sin θ, 3sin θ), halved.
      let perimeter = 0;
      const N = 200_000;
      for (let i = 0; i < N; i++) {
        const a = (2 * Math.PI * i) / N;
        const b = (2 * Math.PI * (i + 1)) / N;
        perimeter += Math.hypot(
          3 * Math.cos(b) - 3 * Math.cos(a),
          3 * Math.sin(b) - 3 * Math.sin(a),
          3 * Math.sin(b) - 3 * Math.sin(a),
        );
      }
      const exactHalf = perimeter / 2;
      const measured = polylineLength(curve.points, curve.closed);
      expect(measured).toBeLessThan(exactHalf);
      expect(exactHalf - measured).toBeLessThan(0.1);
    });

    it("stops a step short of both crossing points, at each end alike", () => {
      const curve = c();
      expect(curve.closed).toBe(false);
      const ends = [curve.points[0], curve.points[curve.points.length - 1]];
      for (const end of ends) {
        expect(Math.abs(Math.abs(end.point.x) - 3)).toBeLessThan(0.05);
        // Short of the branch point, but by a step rather than by nothing —
        // both bounds asserted so either kind of change shows up here.
        expect(Math.abs(end.point.y)).toBeLessThan(0.05);
        expect(Math.abs(end.point.y)).toBeGreaterThan(1e-3);
      }
    });
  });

  /**
   * ⚠⚠ **A truncated curve is refused, not returned.**
   *
   * The march carries a point budget. Running out of it does not mean the curve
   * ended — it means the march stopped — and the two are indistinguishable in
   * the result. Measured before this refusal existed: the same circle at
   * `τ = 1e-6` came back as 2,520 points flagged `closed: false`, with a length
   * deficit of **15.0 against a circumference of 28.8**. Half a circle,
   * presented as an ordinary open curve.
   *
   * ⚠ Same argument the area booleans already make about open loops: returning
   * the part that worked is a watertight-looking answer missing a wall.
   */
  describe("the point budget", () => {
    it("refuses a curve it could not finish", () => {
      const fine = tolerance(1e-9, 1e-6);
      if (!fine.ok) throw new Error("tolerance");
      const start = crossingNear(sphere(5), planeZ(2), { u1: 0.4, v1: 1.0, u2: 0.5, v2: 0.5 }, fine.value);
      if (!start.ok) throw new Error("no start");
      const r = traceCrossing(sphere(5), planeZ(2), start.value, fine.value);
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.crossingTraceTruncated");
    });

    it("finishes the same curve when the budget is raised", () => {
      const fine = tolerance(1e-9, 1e-6);
      if (!fine.ok) throw new Error("tolerance");
      const start = crossingNear(sphere(5), planeZ(2), { u1: 0.4, v1: 1.0, u2: 0.5, v2: 0.5 }, fine.value);
      if (!start.ok) throw new Error("no start");
      const r = traceCrossing(sphere(5), planeZ(2), start.value, fine.value, 200_000);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.closed).toBe(true);
      const exact = 2 * Math.PI * Math.sqrt(21);
      expect(exact - polylineLength(r.value.points, true)).toBeLessThan(1e-5);
    });
  });

  /**
   * ⚠ The tessellation tolerance is a promise about the SAGITTA, and this is
   * what holds it to that. A finer tolerance must produce a curve that hugs the
   * circle more closely — checked against the exact length, not against a
   * convergence rate in the point count.
   */
  describe("the tessellation tolerance it was given", () => {
    it("keeps the sagitta under τ, and a finer τ hugs the circle more closely", () => {
      const exact = 2 * Math.PI * Math.sqrt(21);
      const deficits: number[] = [];
      for (const tess of [1e-3, 1e-4]) {
        const tt = tolerance(1e-9, tess);
        if (!tt.ok) throw new Error("tolerance");
        const start = crossingNear(sphere(5), planeZ(2), { u1: 0.4, v1: 1.0, u2: 0.5, v2: 0.5 }, tt.value);
        if (!start.ok) throw new Error("no start");
        const r = traceCrossing(sphere(5), planeZ(2), start.value, tt.value);
        if (!r.ok) throw new Error(r.refusal.key);
        expect(r.value.closed).toBe(true);
        expect(r.value.deviation).toBeLessThanOrEqual(tess);
        deficits.push(exact - polylineLength(r.value.points, true));
      }
      expect(deficits[1]).toBeLessThan(deficits[0]);
    });
  });

  /**
   * ⚠⚠ **What `closed` establishes, and what it does not.**
   *
   * It compares the two ends in MODEL space. On a closed surface the seam is
   * exactly where distinct `(u,v)` map to one `(x,y,z)`, and so is a pole — so
   * the flag says *the ends coincide in space*, not *the curve is closed*.
   *
   * The plane `y = 0` contains the sphere's axis, so it cuts a great circle
   * through both poles: geometrically one closed curve of circumference 31.42.
   * The poles are genuine degeneracies — `S_u` vanishes identically there — so
   * the march stops at them, and the curve comes back as ONE MERIDIAN, open.
   *
   * ⚠ That is honest rather than wrong: on this patch the curve really does end
   * at the pole. But it means a closed curve can be reported open, and no
   * consumer should read "closed" as a claim about the geometry's topology.
   *
   * ⚠⚠⚠ **RE-MEASURED 2026-09-18, and the numbers here moved because the
   * behaviour did.** The march used to stop SHORT of each pole — 459 points,
   * length 15.6776 against a half circle of 15.7080, a deficit of 3.04e-2 — and
   * `trimLoops.ts` then refused the curve as not dividing the domain, which is
   * what made a closed surface uncuttable. `traceCrossing` now terminates ON the
   * collapsed iso-line, structurally: **461 points, length 15.707932 against
   * 15.707963, a deficit of 3.09e-5** that is chord error and nothing else.
   */
  describe("a great circle through both poles", () => {
    const meridianPlane = () => plane([0, 0, 0], [1, 0, 0], [0, 0, 1]);

    it("comes back as one meridian, stopped at each pole, and flagged open", () => {
      const c = trace(sphere(5), meridianPlane(), { u1: 2.2, v1: 0.7, u2: 0.5, v2: 0.5 });
      expect(c.closed).toBe(false);
      expect(worstResidual(c.points, (p) => Math.hypot(p.x, p.y, p.z) - 5)).toBeLessThan(1e-8);
      expect(worstResidual(c.points, (p) => p.y)).toBeLessThan(1e-8);
      /**
       * ⚠⚠ Half the great circle, and now **inscribed in it to chord error**.
       * An inscribed polyline of a circular arc can only be shorter than the
       * arc, so `< half` is one-sided and not a rounding; what moved is the
       * margin, from 3.04e-2 down to 3.09e-5. ⚠ The bound is 1e-4 rather than
       * the measured 3.09e-5 because the number that must not regress is the
       * ORDER — a return to stopping short would read 3e-2 and be caught by
       * three orders of margin.
       */
      const half = Math.PI * 5;
      const measured = polylineLength(c.points, c.closed);
      expect(measured).toBeLessThan(half);
      expect(half - measured).toBeLessThan(1e-4);
      /**
       * ⚠⚠⚠ **Both ends sit ON a pole, EXACTLY, and they are different poles.**
       *
       * `toBe(-5)` rather than "within 0.02 of 5", because the end is now the
       * domain bound itself rather than the last parameter the refiner could
       * land — and the whole point of terminating structurally is that the
       * result is a number a caller may compare with `===`. `trimLoops.ts`
       * requires precisely that, by exact equality, and refuses otherwise.
       */
      expect(c.points[0].point.z).toBe(-5);
      expect(c.points[c.points.length - 1].point.z).toBe(5);
      expect(c.points[0].v1).toBe(0);
      expect(c.points[c.points.length - 1].v1).toBe(2);
      /**
       * ⚠⚠ Reported as `degenerateBound`, and it used to be `crossingLost`.
       *
       * The old comment here defended `crossingLost` as the honest report: what
       * the march observed was that the refiner could not land the next
       * crossing, and "it is a pole" was an inference on top of it. That was
       * right about the march as it stood, and the fix was not to relabel the
       * inference — it was to stop inferring. The pole is read off the control
       * net by `degenerateBounds` before any marching happens, so by the time
       * this end is reported the surface has STATED that the line collapses.
       * The name is now an observation about the data, not a guess about a
       * failure.
       */
      expect(c.stoppedBecause.first).toBe("degenerateBound");
      expect(c.stoppedBecause.last).toBe("degenerateBound");
      // ⚠ And reach is zero because the end is exact — the one stop other than
      // `closed` for which zero is a fact rather than a default.
      expect(c.reach).toEqual({ first: 0, last: 0 });
    });

    /**
     * ⚠⚠ **The fragment, and why `stoppedBecause` exists.**
     *
     * Starting beside the seam returns 4 points and a length of 0.028 against a
     * true 31.42 — 0.09% of the intersection — because the march runs into the
     * domain edge almost immediately in both directions. It is defensible: on
     * this patch the curve really does end there.
     *
     * ⚠ What was NOT defensible is that it came back shaped exactly like the
     * 459-point meridian below, with nothing to tell them apart. Draft's
     * reading: that is the `crossingStepUnbounded` lesson pointed the other
     * way — there a refusal named a cause the loop could not observe, here a
     * cause the loop *does* observe was going unreported. Same asymmetry,
     * opposite sign. And it needed no decision about seam conventions, because
     * "why did the march stop" is answered at the moment it stops.
     */
    it("returns a fragment when started beside the seam, and says that it did", () => {
      const c = trace(sphere(5), meridianPlane(), { u1: 0.3, v1: 1.0, u2: 0.5, v2: 0.5 });
      expect(c.closed).toBe(false);
      expect(polylineLength(c.points, false)).toBeLessThan(0.1);
      expect(c.points.every((p) => Math.abs(Math.hypot(p.point.x, p.point.y, p.point.z) - 5) < 1e-8)).toBe(true);
      // Ran out of SURFACE, not out of curve — which is the whole distinction.
      expect(c.stoppedBecause.first).toBe("patchBoundary");
      expect(c.stoppedBecause.last).toBe("patchBoundary");
    });

    /**
     * ⚠⚠ **The assertion Draft's suggestion turns on**: the sliver and the real
     * curve are the same shape, and must be distinguishable without measuring
     * them against an answer the caller does not have.
     */
    it("distinguishes the fragment from the real curve by why each stopped", () => {
      const sliver = trace(sphere(5), meridianPlane(), { u1: 0.3, v1: 1.0, u2: 0.5, v2: 0.5 });
      const real = trace(sphere(5), meridianPlane(), { u1: 2.2, v1: 0.7, u2: 0.5, v2: 0.5 });
      expect(polylineLength(real.points, false) / polylineLength(sliver.points, false)).toBeGreaterThan(100);
      expect(sliver.stoppedBecause.first).toBe("patchBoundary");
      expect(real.stoppedBecause.first).not.toBe("patchBoundary");
      expect(real.stoppedBecause.last).not.toBe("patchBoundary");
    });
  });

  /**
   * ⚠⚠ **The stop causes are ORDER-DEPENDENT, and this pins the geometry that
   * is not.**
   *
   * Draft raised it and this tier's own fixtures are the evidence: the
   * Steinmetz edge is symmetric, both ends are branch points, and they report
   * different causes because at one end the refiner failed before the flip test
   * ran. The great circle stops at two poles and reports `crossingLost` at
   * both. So `crossingLost` spans a real geometric end — edge complete, loop
   * closes — and an instrument failure — a crossing that exists was lost, and
   * the edge is a hole that must NOT be closed over. A B-rep must treat those
   * oppositely and the cause cannot tell them apart.
   *
   * ⚠ What can is the geometry at the stopped end, which does not care which
   * check tripped. This test is here so that the numbers quoted in
   * `traceCrossing.ts` have a producer rather than an author — the same
   * asymmetry that let a fabricated bundle figure through this week, applied to
   * a table that topology is about to depend on.
   */
  describe("what the geometry says at a stopped end", () => {
    /** How close to collapsing the surface's own derivative frame is. */
    const frameCollapse = (s: NurbsSurface, u: number, v: number): number => {
      const j = surfaceJetAt(s, u, v);
      const a = length(j.du);
      const b = length(j.dv);
      return Math.min(a, b) / Math.max(Math.max(a, b), Number.MIN_VALUE);
    };
    /** How nearly the two surfaces' normals align — `sin θ` between them. */
    const normalAlignment = (s1: NurbsSurface, s2: NurbsSurface, c: SurfaceCrossing): number => {
      const a = surfaceJetAt(s1, c.u1, c.v1);
      const b = surfaceJetAt(s2, c.u2, c.v2);
      const n1 = cross(a.du, a.dv);
      const n2 = cross(b.du, b.dv);
      return length(cross(n1, n2)) / Math.max(length(n1) * length(n2), Number.MIN_VALUE);
    };

    /**
     * ⚠⚠⚠ **The last point the MARCH produced, which is no longer the last
     * point of the curve.**
     *
     * These two ratios are an instrument for reading a stopped end, and the
     * comment they were written under is explicit about where they operate:
     * *"the values are read where the march STOPPED, which is a step short of
     * the degeneracy it was approaching"*. That is still the operating point.
     * What changed is that a march heading into a collapsed iso-line now appends
     * the exact end, so the curve's last point is the degeneracy ITSELF — where
     * every measure reads zero and none of them distinguishes anything. **A
     * control run somewhere the instrument will never operate validates
     * nothing**, and this file already says so about the other direction.
     *
     * ⚠ So the marched end is the point before a structural terminus, and the
     * terminus is asserted separately below for what it is: exact.
     */
    const marchedEnd = (c: {
      points: readonly SurfaceCrossing[];
      stoppedBecause: { last: string };
    }): SurfaceCrossing =>
      c.stoppedBecause.last === "degenerateBound"
        ? c.points[c.points.length - 2]
        : c.points[c.points.length - 1];

    /**
     * ⚠⚠⚠ **At the exact pole every measure reads zero, and that is why the
     * measure is no longer what identifies it.**
     *
     * Before the structural termination, a pole end had to be told from a branch
     * point by comparing two ratios read a step short of it — an analysis this
     * describe block exists for, and one that only ever worked to about two
     * orders. The end is now the pole, and BOTH ratios collapse to exactly 0
     * there, so the comparison that separated them no longer can. What separates
     * them instead is `stoppedBecause`, which is derived from the control net
     * rather than measured, and that is a strictly better answer to the same
     * question.
     *
     * ⚠ The ratios are NOT redundant. They are still the only instrument for a
     * `crossingLost` or `degeneracy` end, which is every end this closure does
     * not reach — the Steinmetz branch points among them.
     */
    it("reads zero for both ratios at a structural pole terminus, and names it", () => {
      const meridian = plane([0, 0, 0], [1, 0, 0], [0, 0, 1]);
      const pole = trace(sphere(5), meridian, { u1: 2.2, v1: 0.7, u2: 0.5, v2: 0.5 });
      expect(pole.stoppedBecause.last).toBe("degenerateBound");
      const terminus = pole.points[pole.points.length - 1];
      expect(frameCollapse(sphere(5), terminus.u1, terminus.v1)).toBe(0);
      expect(normalAlignment(sphere(5), meridian, terminus)).toBe(0);
      // ⚠ Vacuity: the point BEFORE it is a healthy reading, so the zeros above
      // are the degeneracy and not a broken fixture that measures nothing.
      const before = marchedEnd(pole);
      expect(before.v1).not.toBe(terminus.v1);
      expect(normalAlignment(sphere(5), meridian, before)).toBeGreaterThan(0.5);
    });

    it("separates a pole from a branch point from a plain patch edge", () => {
      const meridian = plane([0, 0, 0], [1, 0, 0], [0, 0, 1]);
      const pole = trace(sphere(5), meridian, { u1: 2.2, v1: 0.7, u2: 0.5, v2: 0.5 });
      const seam = trace(sphere(5), meridian, { u1: 0.3, v1: 1.0, u2: 0.5, v2: 0.5 });
      const branch = trace(cylinderZ(3, -6, 6), cylinderY(3, -6, 6), {
        u1: 0.4, v1: 0.5, u2: 0.5, v2: 0.5,
      });

      // ⚠ The MARCHED end — see `marchedEnd`. For the branch point and the
      // patch edge that is the curve's last point; for the pole it is the point
      // before the structural terminus, which is where this instrument reads.
      const end = (c: typeof pole) => marchedEnd(c);

      // A pole: the surface's own frame is collapsing, the normals are not aligned.
      const atPole = end(pole);
      expect(frameCollapse(sphere(5), atPole.u1, atPole.v1)).toBeLessThan(0.01);
      expect(normalAlignment(sphere(5), meridian, atPole)).toBeGreaterThan(0.5);

      // A branch point: the frames are healthy, the normals have nearly aligned.
      const atBranch = end(branch);
      expect(frameCollapse(cylinderZ(3, -6, 6), atBranch.u1, atBranch.v1)).toBeGreaterThan(0.1);
      expect(normalAlignment(cylinderZ(3, -6, 6), cylinderY(3, -6, 6), atBranch)).toBeLessThan(0.05);

      // A plain patch edge: neither. Nothing about the geometry ended here.
      const atSeam = end(seam);
      expect(frameCollapse(sphere(5), atSeam.u1, atSeam.v1)).toBeGreaterThan(0.1);
      expect(normalAlignment(sphere(5), meridian, atSeam)).toBeGreaterThan(0.5);
    });

    /**
     * ⚠⚠ **The identification needs no chosen number, because each case is
     * named by WHICH ratio is smaller rather than by either crossing a bound.**
     *
     * Draft read this out of the table and marked the untested half of it:
     * whether the ordering survives as the step shrinks, since the values are
     * read a step short of the degeneracy and could invert near the limit. It
     * does not invert. Measured across four orders of tessellation tolerance,
     * and the separation **strengthens** as the step shrinks, which is the
     * behaviour wanted — the reading is converging on the true degeneracy:
     *
     * |              | τ=1e-3 | τ=1e-4 | τ=1e-5 | τ=1e-6 | τ=1e-7 |
     * |--------------|--------|--------|--------|--------|--------|
     * | pole         | F 91   | F 350  | F 1200 | F 1300 | F 12000 |
     * | branch point | N 45   | N 53   | N 1300 | N 1200 | N 2000 |
     * | patch edge   | 1.0    | 1.0    | 1.0    | 1.0    | 1.0    |
     *
     * ⚠ A comparison between two quantities read at the same point is what has
     * this property; an absolute threshold does not. Shrink the step and a cut
     * point at 0.1 moves, while "which of these two is smaller" does not.
     *
     * ⚠ One bound remains — telling "one is orders below the other" from "they
     * are comparable" — and it is far less delicate than a cut sitting between
     * 3e-3 and 0.35: the patch edges sit at 1.0–1.4 at every τ while the
     * degenerate cases start at 45. That margin is asserted here rather than
     * described.
     */
    /**
     * ⚠⚠ **A positive control for the MEASURE, run where the measure operates.**
     *
     * Draft's rule, and it is the method I had said did not exist: *before a new
     * measure decides anything, run it on a case whose answer you already know.
     * If it does not report the known answer, the measure is wrong — not the
     * geometry.* A sphere's pole is a known degeneracy; nothing needs to be
     * probed to establish that. `|S_u×S_v|/(|S_u||S_v|)` reported "not
     * degenerate" there, which is a failed control and a fact about the measure
     * however round the number happened to be.
     *
     * ⚠⚠ **But the control has to be run at the OPERATING POINT, and that is
     * not where it is tempting to run it.** Measured at the exact pole, the
     * broken measure reports 0.0 and **passes** — because at an exact
     * degeneracy `S_u` is exactly zero and every measure agrees. Its blindness
     * only shows up a step away, which is the only place this measure is ever
     * evaluated, because the march stops short of the degeneracy it approaches:
     *
     * | distance from pole | `min\|S\|/max\|S\|` | `\|S_u×S_v\|/(\|S_u\|\|S_v\|)` |
     * |---|---|---|
     * | at the pole | 0.0 | 0.0 — passes |
     * | 1e-2 | 1.4e-2 | **1.0** |
     * | 1e-3 | 1.4e-3 | **1.0** |
     * | 1e-4 | 1.4e-4 | **1.0** |
     *
     * A control run somewhere the instrument will never operate validates
     * nothing, and the exactly-degenerate case is exactly that place.
     */
    it("reports a known degeneracy as one, approaching it and at it", () => {
      const s = sphere(5);
      // At the pole itself: the frame has collapsed outright.
      expect(frameCollapse(s, 1.0, 2.0)).toBe(0);
      expect(frameCollapse(s, 1.0, 0.0)).toBe(0);
      expect(frameCollapse(cone45(9), 1.0, 1.0)).toBe(0);

      // Approaching it — where the measure is actually read — it must TRACK the
      // approach rather than sit at a constant.
      const near = [1e-1, 1e-2, 1e-3, 1e-4].map((eps) => frameCollapse(s, 1.0, 2 - eps));
      for (let i = 1; i < near.length; i++) expect(near[i]).toBeLessThan(near[i - 1]);
      expect(near[near.length - 1]).toBeLessThan(1e-3);

      // And known-regular points must not be reported as degenerate.
      expect(frameCollapse(s, 1.0, 1.0)).toBeGreaterThan(0.5);
      expect(frameCollapse(cylinderZ(3, -6, 6), 1.0, 0.5)).toBeGreaterThan(0.1);
      expect(frameCollapse(planeZ(0), 0.5, 0.5)).toBeGreaterThan(0.5);
    });

    /**
     * ⚠ The failed control, kept as a test so the reason survives the story.
     * This is the measure that was nearly adopted, demonstrated blind at every
     * distance from a pole while being correct at the pole itself.
     */
    it("shows why the angle ratio was the wrong measure", () => {
      const s = sphere(5);
      const angle = (u: number, v: number) => {
        const j = surfaceJetAt(s, u, v);
        return length(cross(j.du, j.dv)) / Math.max(length(j.du) * length(j.dv), Number.MIN_VALUE);
      };
      // Correct at the exact degeneracy — which is why a control there passes it.
      expect(angle(1.0, 2.0)).toBe(0);
      // And blind at every distance from it, because it divides out |S_u|.
      for (const eps of [1e-1, 1e-2, 1e-3, 1e-4]) {
        expect(angle(1.0, 2 - eps)).toBeCloseTo(1, 6);
      }
    });

    it("identifies each case by which ratio is smaller, at every step size", () => {
      const meridian = plane([0, 0, 0], [1, 0, 0], [0, 0, 1]);
      const cases = [
        { name: "pole", s1: sphere(5), s2: meridian, probe: sphere(5), smaller: "frame",
          guess: { u1: 2.2, v1: 0.7, u2: 0.5, v2: 0.5 } },
        { name: "branch", s1: cylinderZ(3, -6, 6), s2: cylinderY(3, -6, 6),
          probe: cylinderZ(3, -6, 6), smaller: "normal",
          guess: { u1: 0.4, v1: 0.5, u2: 0.5, v2: 0.5 } },
        { name: "edge", s1: sphere(5), s2: meridian, probe: sphere(5), smaller: "neither",
          guess: { u1: 0.3, v1: 1.0, u2: 0.5, v2: 0.5 } },
      ] as const;

      for (const tess of [1e-3, 1e-4, 1e-5]) {
        const tt = tolerance(1e-12, tess);
        if (!tt.ok) throw new Error("tolerance");
        for (const c of cases) {
          const start = crossingNear(c.s1, c.s2, c.guess, tt.value);
          if (!start.ok) throw new Error(`${c.name}: no start`);
          const r = traceCrossing(c.s1, c.s2, start.value, tt.value, 4_000_000);
          if (!r.ok) throw new Error(`${c.name} at ${tess}: ${r.refusal.key}`);
          const e = marchedEnd(r.value);
          const f = frameCollapse(c.probe, e.u1, e.v1);
          const n = normalAlignment(c.s1, c.s2, e);
          const spread = Math.max(f, n) / Math.min(f, n);
          if (c.smaller === "frame") {
            expect(f, `${c.name} at τ=${tess}`).toBeLessThan(n);
            expect(spread, `${c.name} at τ=${tess}`).toBeGreaterThan(10);
          } else if (c.smaller === "normal") {
            expect(n, `${c.name} at τ=${tess}`).toBeLessThan(f);
            expect(spread, `${c.name} at τ=${tess}`).toBeGreaterThan(10);
          } else {
            // Comparable: neither ratio is small, which is what a plain patch
            // edge looks like. Invariant to τ, unlike the two above.
            expect(spread, `${c.name} at τ=${tess}`).toBeLessThan(10);
          }
        }
      }
    });
  });

  /**
   * ⚠⚠ **`reach` — the bound a caller needs to join edges into a shell, and the
   * reason it is a bound rather than a number.**
   *
   * A march stops one step before the feature it approaches, and Draft asked
   * the decisive question about the resulting shortfall: what is it measured
   * in? Measured over 30 ends, varying radius 0.3 → 300 and tessellation
   * 1e-2 → 1e-5, the answer is **none of the available candidates**:
   *
   * - not model scale — `gap / radius` drifts from 1.5e-2 to 2.7e-4
   * - not the tolerance — 3.3e-2 at τ=1e-4 but 8.0e-4 at τ=1e-5, non-monotonic
   * - not parametric — it is a distance in model units
   *
   * It is simply *wherever the last accepted step happened to land*, spread
   * roughly uniformly across `[0, one step]`: 0.000, 0.093, 0.250, 0.897,
   * 0.546, 0.086, 0.948 …
   *
   * ⚠ So no formula predicts it and no constant is right for every model. What
   * IS well defined is the length of that last step, which the march knows
   * exactly when it stops — and that is what `reach` carries. A tolerance that
   * travels with the measurement can be defended; one in a header is the thing
   * this repository has spent a week removing.
   */
  describe("reach — how far a curve may extend past its own end", () => {
    /**
     * ⚠⚠ **Structural for a degeneracy end, and swept rather than assumed.**
     *
     * Draft asked whether an earlier "worst 0.948 over 30 ends" was a proof or
     * a maximum. It was a maximum. Sweeping 912 ends found it **violated** —
     * and the anatomy of the violation found two separate defects: `reach` was
     * recording the last ACCEPTED step where `h` doubles after acceptance, so
     * the failing step could be twice as long; and a backward march that closed
     * the loop was being silently discarded, producing an open curve whose
     * first end reported `stoppedBecause: "closed"` with a non-zero reach.
     *
     * With `reach` recording the chord that SPANS the branch point, the bound
     * is structural: the tangent reversed between those two points, so the
     * branch point lies between them. Over 538 degeneracy ends across nine
     * radii and nine tolerances it is never exceeded, and is attained with
     * **equality** in eight of them to within 5e-14 relative — the rejected
     * step had landed exactly on the branch point.
     */
    it("bounds a degeneracy end structurally, across radii and tolerances", () => {
      let worstRatio = 0;
      let ends = 0;
      let ties = 0;
      // ⚠ Trimmed from the 538-end exploratory sweep to keep this a unit test.
      // The full grid (nine radii × nine tolerances × six starts) is in the
      // commit that introduced this; what is kept is enough to hit the ties.
      for (const r of [0.1, 3, 300]) {
        for (const tess of [1e-2, 1e-3, 1e-4]) {
          for (const u of [0.2, 2.2]) {
            const tt = tolerance(1e-9, tess);
            if (!tt.ok) throw new Error("tolerance");
            const A = cylinderZ(r, -2 * r, 2 * r);
            const B = cylinderY(r, -2 * r, 2 * r);
            const st = crossingNear(A, B, { u1: u, v1: 0.5, u2: 0.5, v2: 0.5 }, tt.value);
            if (!st.ok) continue;
            const c = traceCrossing(A, B, st.value, tt.value, 400_000);
            if (!c.ok) continue;
            const pts = c.value.points;
            const at = [
              { p: pts[0].point, reach: c.value.reach.first, why: c.value.stoppedBecause.first },
              {
                p: pts[pts.length - 1].point,
                reach: c.value.reach.last,
                why: c.value.stoppedBecause.last,
              },
            ];
            for (const { p, reach, why } of at) {
              // ⚠ Only a degeneracy end is approaching a branch point. Measuring
              // a patchBoundary end's distance to (±r, 0, 0) measures nothing.
              if (why !== "degeneracy") continue;
              const shortfall = Math.hypot(p.x - Math.sign(p.x) * r, p.y, p.z);
              // ⚠ Relative, because the bound is ATTAINED and a strict `<=` on
              // doubles fails on the ties by 5e-14.
              expect(shortfall, `r=${r}, τ=${tess}, u=${u}`).toBeLessThanOrEqual(reach * (1 + 1e-12));
              if (shortfall > reach * (1 - 1e-9)) ties++;
              worstRatio = Math.max(worstRatio, shortfall / reach);
              ends++;
            }
          }
        }
      }
      expect(ends, "the sweep must actually have measured something").toBeGreaterThan(20);
      // ⚠ And the bound must be TIGHT — a reach of Infinity satisfies the
      // assertion above while telling a caller nothing at all.
      expect(worstRatio, "the bound is not vacuous").toBeGreaterThan(0.5);
      expect(ties, "the bound should be attained, not merely respected").toBeGreaterThan(0);
    });

    /**
     * ⚠⚠ **The regression for a bug that had no test until a mutant said so.**
     *
     * `backward.closed` was silently discarded — only `forward.closed` was
     * handled — so a curve the BACKWARD march closed came back as an OPEN
     * curve whose first end reported `stoppedBecause: "closed"` alongside a
     * non-zero `reach`. A contradiction the type permitted and nothing checked.
     *
     * ⚠ It was found by anatomising a single apparently-violating end rather
     * than trusting the sweep it appeared in, and then fixed — and a mutant
     * restoring the bug SURVIVED the whole file, because no fixture reached the
     * branch. This is that fixture, taken from the sweep that exposed it.
     */
    it("closes a curve the BACKWARD march closed, without a lying end", () => {
      const tt = tolerance(1e-9, 1e-5);
      if (!tt.ok) throw new Error("tolerance");
      const A = cylinderZ(0.3, -0.6, 0.6);
      const B = cylinderY(0.3, -0.6, 0.6);
      const st = crossingNear(A, B, { u1: 0.7, v1: 0.5, u2: 0.5, v2: 0.5 }, tt.value);
      if (!st.ok) throw new Error("no start");
      const c = traceCrossing(A, B, st.value, tt.value, 400_000);
      if (!c.ok) throw new Error(c.refusal.key);

      // ⚠ The invariant that was violated: `closed` and `stoppedBecause` must
      // agree. An end cannot be "closed" on a curve that is open.
      for (const why of [c.value.stoppedBecause.first, c.value.stoppedBecause.last]) {
        expect(why === "closed", `a ${why} end on a closed=${c.value.closed} curve`).toBe(
          c.value.closed,
        );
      }
      // And a closed curve reports no reach, because it has no ends.
      if (c.value.closed) expect(c.value.reach).toEqual({ first: 0, last: 0 });
    });

    /**
     * ⚠ The same invariant across every fixture in this file, since the bug
     * above was reachable from one configuration out of 912 and a single
     * fixture is thin evidence that the pairing holds in general.
     */
    it("never reports a `closed` end on an open curve, anywhere", () => {
      const meridian = plane([0, 0, 0], [1, 0, 0], [0, 0, 1]);
      const cases = [
        () => trace(sphere(5), planeZ(2), { u1: 0.4, v1: 1.0, u2: 0.5, v2: 0.5 }),
        () => trace(sphere(5), meridian, { u1: 2.2, v1: 0.7, u2: 0.5, v2: 0.5 }),
        () => trace(sphere(5), meridian, { u1: 0.3, v1: 1.0, u2: 0.5, v2: 0.5 }),
        () => trace(cylinderZ(3, -6, 6), cylinderY(3, -6, 6), { u1: 0.4, v1: 0.5, u2: 0.5, v2: 0.5 }),
        () => trace(cone45(9), planeZ(3), { u1: 0.4, v1: 1.6, u2: 0.5, v2: 0.5 }),
        () => trace(sphere(5), plane([0, 2, 0], [1, 0, 0], [0, 0, 1]), { u1: 0, v1: 0.6, u2: 0.5, v2: 0.5 }),
      ];
      for (const make of cases) {
        const c = make();
        const closedEnds = [c.stoppedBecause.first, c.stoppedBecause.last].filter(
          (w) => w === "closed",
        ).length;
        expect(closedEnds === 2 || closedEnds === 0).toBe(true);
        expect(closedEnds === 2).toBe(c.closed);
        if (!c.closed) {
          /**
           * ⚠⚠ **A reach of zero means "nothing beyond this end", so it is
           * allowed exactly where that is TRUE — and the set of such ends grew.**
           *
           * It used to be reserved for a closed curve, which has no ends at all.
           * A `degenerateBound` end has the same property for a different
           * reason: it sits on a domain bound whose whole iso-line is one point,
           * read off the control net, so there is no shortfall to bound. ⚠ The
           * invariant a caller depends on is not "open implies positive" — it is
           * **zero implies the end is exact**, and that is what is asserted.
           */
          const ends = [
            { reach: c.reach.first, why: c.stoppedBecause.first },
            { reach: c.reach.last, why: c.stoppedBecause.last },
          ];
          for (const e of ends) {
            if (e.why === "degenerateBound") expect(e.reach).toBe(0);
            else expect(e.reach, `a ${e.why} end`).toBeGreaterThan(0);
          }
        }
      }
    });

    it("reports zero reach for a closed curve, which has no ends", () => {
      const c = trace(sphere(5), planeZ(2), { u1: 0.4, v1: 1.0, u2: 0.5, v2: 0.5 });
      expect(c.closed).toBe(true);
      expect(c.reach).toEqual({ first: 0, last: 0 });
    });
  });

  /**
   * ⚠⚠ **The defect this file was written to catch.** `crossingNear` finds a
   * tangential contact happily — the point is real. But the contact it converges
   * to is a hair off the exact pole, so the two normals are a hair apart, and
   * `sin θ` comes out at 1.4e-5 rather than zero: large enough that a relative
   * direction test passes and the march sets off along a direction that is
   * numerical noise.
   *
   * It got 2 points spanning 7.3e-5 of model space, and the end-to-end
   * comparison labelled that a **closed curve**. A closed curve of two points is
   * an emptiness that type-checks as an answer. What refuses it now is not a
   * tighter threshold on `sin θ` — that would be a number chosen to make one
   * fixture behave — but a check on whether a curve of any extent came out.
   */
  describe("tangential contact, where a point exists but no curve does", () => {
    const cases: readonly [string, string, () => ReturnType<typeof traceCrossing>][] = [
      [
        "a plane resting on a sphere's pole",
        // ⚠ ALMOST tangent, not exactly: sin θ = 1.4e-5, so the direction test
        // passes and the march has to be caught by having gone nowhere.
        "geometry.refuse.crossingTraceStalled",
        () => {
          const s = crossingNear(sphere(5), planeZ(5), { u1: 1, v1: 1, u2: 0.5, v2: 0.5 }, t());
          if (!s.ok) throw new Error("expected the contact point to be found");
          return traceCrossing(sphere(5), planeZ(5), s.value, t());
        },
      ],
      [
        "two externally tangent spheres",
        "geometry.refuse.crossingTraceStalled", // sin θ = 2.7e-5, same story
        () => {
          const s = crossingNear(sphere(5), sphere(3, 8), { u1: 1, v1: 1.5, u2: 1, v2: 0.5 }, t());
          if (!s.ok) throw new Error("expected the contact point to be found");
          return traceCrossing(sphere(5), sphere(3, 8), s.value, t());
        },
      ],
      [
        "a cylinder touching a plane along a line",
        // ⚠ EXACTLY tangent — the contact is a whole line and the start lands on
        // it, so the normals align to the digit and the direction test catches
        // it before a single step is taken. Two clauses, two fixtures.
        "geometry.refuse.crossingHasNoDirection",
        () => {
          const p = plane([3, 0, 0], [0, 1, 0], [0, 0, 1], 6);
          const s = crossingNear(cylinderZ(3, -6, 6), p, { u1: 0, v1: 0.5, u2: 0.5, v2: 0.5 }, t());
          if (!s.ok) throw new Error("expected the contact point to be found");
          return traceCrossing(cylinderZ(3, -6, 6), p, s.value, t());
        },
      ],
    ];

    for (const [name, key, run] of cases) {
      it(`refuses to invent a curve through ${name}`, () => {
        const r = run();
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.refusal.key).toBe(key);
      });
    }
  });
});
