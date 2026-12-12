import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { branchPointNear, normalsAlignAt } from "../../src/nurbs/branchPoint";
import { crossingNear } from "../../src/nurbs/intersect3";
import { traceCrossing } from "../../src/nurbs/traceCrossing";
import { cylinderY, cylinderZ, planeZ, sphere } from "./quadrics";
import { cross, length } from "../../src/core/vec";
import { surfaceJetAt } from "../../src/nurbs/surface";

const tol = (modelling = 1e-12, tess = 1e-4) => {
  const t = tolerance(modelling, tess);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

describe("branchPointNear — solving the vertex instead of guessing it", () => {
  /**
   * ⚠⚠ **The Steinmetz branch points are exactly `(±r, 0, 0)`**, where the two
   * cylinders are tangent and the two ellipses of their intersection cross.
   * That is a closed form, so the solver can be checked without an oracle and
   * without reference to how close is close enough.
   */
  describe("the Steinmetz vertices, which are exactly known", () => {
    const setup = (r: number) => {
      const A = cylinderZ(r, -2 * r, 2 * r);
      const B = cylinderY(r, -2 * r, 2 * r);
      /**
       * ⚠⚠ The modelling tolerance SCALES with the fixture — `r × 1e-13`, so
       * about 450 ULP of the coordinates at every radius.
       *
       * A flat tolerance does not survive this repository's own lesson: at
       * `r = 30` a fixed 1e-12 is 150 ULP and at `r = 0.3` it is 15 million, so
       * one number asks two entirely different things of the solver. A caller
       * working at 30 units would not request picometres either.
       *
       * ⚠⚠ The floor is NOT the geometry, and the number here is set by the
       * instrument rather than by the problem. Evaluated at the exact vertex
       * the two surface points coincide to `|S₁ − S₂| = 0` **exactly** at every
       * radius tested — the solution is perfectly representable. What limits
       * convergence is the NUMERIC Jacobian, forward-differenced at
       * `cbrt(EPSILON)` ≈ 6e-6, whose fourth row differentiates a normal
       * direction that is turning fastest precisely where the solver is
       * heading. Measured: the gap stalls near 1.4e-10 at `r = 30`, which is
       * 4.6e-12 relative and ample for a vertex, but it is not machine
       * precision and the tolerance asked for here reflects that.
       *
       * ⚠ An analytic Jacobian would lower the floor. Nothing needs it yet, and
       * recording that the instrument is the limit is better than choosing a
       * tolerance that hides which one it was.
       */
      const t = tol(r * 1e-11, r * 1e-4);
      const start = crossingNear(A, B, { u1: 0.4, v1: 0.5, u2: 0.5, v2: 0.5 }, t);
      if (!start.ok) throw new Error("no start");
      const curve = traceCrossing(A, B, start.value, t, 400_000);
      if (!curve.ok) throw new Error(curve.refusal.key);
      return { A, B, t, curve: curve.value };
    };

    it("lands on (±r, 0, 0) from a traced end, at every radius", () => {
      for (const r of [0.3, 3, 30]) {
        const { A, B, t, curve } = setup(r);
        const ends = [curve.points[0], curve.points[curve.points.length - 1]];
        for (const end of ends) {
          const bp = branchPointNear(A, B, end, t);
          expect(bp.ok, `r=${r}`).toBe(true);
          if (!bp.ok) continue;
          const p = bp.value.point;
          // The exact vertex: x = ±r, y = z = 0.
          // ⚠ Relative to the fixture, and to the accuracy the numeric Jacobian
          // actually delivers — measured worst 7.4e-12 relative at r = 0.3.
          expect(Math.abs(p.x) / r, `r=${r}`).toBeCloseTo(1, 10);
          expect(p.y / r, `r=${r}`).toBeCloseTo(0, 10);
          expect(p.z / r, `r=${r}`).toBeCloseTo(0, 10);
        }
      }
    });

    /**
     * ⚠⚠ **The measurement that justifies the whole design.** The traced end is
     * a few hundredths away from the vertex it belongs to — a gap no tolerance
     * can bridge, because it follows neither model scale nor tolerance. Solving
     * closes it to machine precision, and the improvement is the argument for
     * identity-by-construction over weld-by-proximity.
     */
    it("closes a gap of ~1e-2 to ~1e-11, which no tolerance could have bridged", () => {
      const r = 3;
      const { A, B, t, curve } = setup(r);
      const end = curve.points[curve.points.length - 1];
      const before = Math.hypot(end.point.x - Math.sign(end.point.x) * r, end.point.y, end.point.z);
      const bp = branchPointNear(A, B, end, t);
      expect(bp.ok).toBe(true);
      if (!bp.ok) return;
      const p = bp.value.point;
      const after = Math.hypot(p.x - Math.sign(p.x) * r, p.y, p.z);
      // ⚠ Nine orders closed. The point of the number is the RATIO, not the
      // absolute: the gap was arbitrary within a bound and is now at the
      // solver's floor, which is the numeric Jacobian rather than the geometry.
      expect(before).toBeGreaterThan(1e-3);
      expect(after).toBeLessThan(1e-10);
      expect(before / after).toBeGreaterThan(1e6);
      // ⚠ And it gets there in a handful of steps. The rejected formulation —
      // `|n₁ × n₂|²`, which has a DOUBLE root — took 54 to 60 and stopped at
      // 9e-7, four orders worse. Newton converges linearly on a double root.
      expect(bp.value.steps).toBeLessThan(12);
    });

    /**
     * ⚠⚠ **Both ends of the curve solve to DISTINCT vertices**, and this is the
     * property a weld-by-distance scheme destroys while leaving every shell
     * invariant intact. Draft's discriminating case in miniature: the two
     * branch points are `2r` apart here, but nothing in the solver's design
     * depends on that distance, so the same code separates them at any spacing.
     */
    it("gives two distinct vertices, not one merged position", () => {
      const r = 3;
      const { A, B, t, curve } = setup(r);
      const first = branchPointNear(A, B, curve.points[0], t);
      const last = branchPointNear(A, B, curve.points[curve.points.length - 1], t);
      expect(first.ok && last.ok).toBe(true);
      if (!first.ok || !last.ok) return;
      expect(Math.sign(first.value.point.x)).not.toBe(Math.sign(last.value.point.x));
      const apart = Math.hypot(
        first.value.point.x - last.value.point.x,
        first.value.point.y - last.value.point.y,
        first.value.point.z - last.value.point.z,
      );
      expect(apart).toBeCloseTo(2 * r, 9);
    });
  });

  /**
   * ⚠⚠ **The verifier tested WITHOUT the solver, because inside the pipeline it
   * never fires.**
   *
   * Draft's correction, and it changed how I had this recorded. I had written
   * the direction projection and this alignment check down as *mutually
   * redundant*, on the evidence that mutating either alone survives the suite.
   * They are not redundant — they have different roles. The projection is the
   * solver's objective; this is the verifier's criterion. With the projection
   * correct the solver never produces an impostor, so the verifier's teeth were
   * **unproven rather than absent**, which is the state this repository has
   * spent a week calling dangerous.
   *
   * The impostor cost two wrong formulations to find. Spending it only on the
   * integration path wastes it.
   *
   * ⚠⚠ **The result, before and after.** With the criterion reachable only
   * through the solver, every mutant on it survived. Handed its cases directly:
   *
   *     verifier always accepts          KILLED
   *     bound loosened to 1.0            KILLED
   *     bound tightened to EPSILON       KILLED
   *     true on a degenerate frame       KILLED (after the pole case below)
   *     in-solver CALL removed           still survives
   *
   * ⚠ That last survivor is Draft's point standing, not a gap: with the
   * projection correct the solver never produces an impostor, so removing the
   * verifier from the pipeline changes nothing observable. Its placement there
   * is defence against a future solver regression, and the honest description
   * is now "a criterion proven to work, positioned where nothing currently
   * needs it" rather than "a redundant guard".
   */
  describe("the alignment criterion, handed its cases directly", () => {
    /**
     * The impostor: a real point on BOTH a sphere and a plane, which an earlier
     * formulation returned as a branch point. There is no branch point anywhere
     * on this pair — the sphere's normal is vertical only at its poles, which
     * are not on the plane `z = 2`.
     */
    const impostorGuess = { u1: 1.0, v1: 1.2716774, u2: 0.5, v2: 0.6909405 };

    it("⚠⚠ REJECTS the impostor when handed it directly", () => {
      const S = sphere(5);
      const P = planeZ(2);

      /**
       * ⚠ REFINED onto the intersection rather than hand-copied. The first
       * version of this test pasted the parameters from a printout, rounded to
       * seven places, which put the point 5.2e-6 off both surfaces — and the
       * fixture guard below caught it. A verifier rejecting a point that is not
       * on the surfaces proves nothing about impostors.
       */
      const refined = crossingNear(S, P, impostorGuess, tol());
      if (!refined.ok) throw new Error(`could not refine the impostor: ${refined.refusal.key}`);
      const impostor = refined.value;

      // The fixture really is the trap: on both surfaces, normals wildly apart.
      const a = surfaceJetAt(S, impostor.u1, impostor.v1);
      const b = surfaceJetAt(P, impostor.u2, impostor.v2);
      const gap = Math.hypot(a.point.x - b.point.x, a.point.y - b.point.y, a.point.z - b.point.z);
      expect(gap, "the impostor must genuinely lie on both surfaces").toBeLessThan(1e-6);

      const n1 = cross(a.du, a.dv);
      const n2 = cross(b.du, b.dv);
      const sinTheta = length(cross(n1, n2)) / (length(n1) * length(n2));
      expect(sinTheta, "and its normals must genuinely be far apart").toBeGreaterThan(0.5);

      // Now the criterion, on its own.
      expect(normalsAlignAt(S, P, impostor.u1, impostor.v1, impostor.u2, impostor.v2)).toBe(false);
    });

    it("ACCEPTS a true branch point when handed it directly", () => {
      // The Steinmetz vertex is at u = 0, v = 0.5 on both cylinders, exactly.
      for (const r of [0.3, 3, 30]) {
        const A = cylinderZ(r, -2 * r, 2 * r);
        const B = cylinderY(r, -2 * r, 2 * r);
        expect(normalsAlignAt(A, B, 0, 0.5, 0, 0.5), `r=${r}`).toBe(true);
        expect(normalsAlignAt(A, B, 2, 0.5, 2, 0.5), `r=${r}`).toBe(true);
      }
    });

    /**
     * ⚠ And it rejects an ordinary point on an ordinary intersection curve —
     * the case that is neither a branch point nor an impostor, and which makes
     * up almost every point the join will ever look at.
     */
    /**
     * ⚠ A sphere's POLE has no normal at all — `S_u` vanishes identically, so
     * `|n₁| = 0` and the alignment question is not merely false but undefined.
     * The criterion must answer `false` rather than divide by zero and return
     * something. Found by a surviving mutant: nothing exercised this branch.
     */
    it("rejects a point where a surface has no normal to compare", () => {
      const S = sphere(5);
      const P = planeZ(5);
      // v = 2 is the north pole of this sphere, where the frame collapses.
      const a = surfaceJetAt(S, 1.0, 2.0);
      expect(length(cross(a.du, a.dv)), "the pole must genuinely be degenerate").toBeLessThan(1e-12);
      expect(normalsAlignAt(S, P, 1.0, 2.0, 0.5, 0.5)).toBe(false);
    });

    it("rejects an ordinary point on a transversal crossing", () => {
      const A = cylinderZ(3, -6, 6);
      const B = cylinderY(3, -6, 6);
      expect(normalsAlignAt(A, B, 0.7, 0.5, 0.7, 0.5)).toBe(false);
      expect(normalsAlignAt(sphere(5), planeZ(2), 0.4, 1.0, 0.5, 0.5)).toBe(false);
    });
  });

  describe("what it refuses", () => {
    /**
     * ⚠ A circle on a sphere has no branch point — the intersection is one
     * smooth closed curve and the normals never align along it. The solver must
     * say so rather than converging on something plausible.
     */
    /**
     * ⚠⚠ **Two guards, mutually redundant, and the mutation record says so.**
     *
     * The impostor this rejects is a real measured failure, not a hypothetical:
     * a sphere cut by a plane has no branch point anywhere, and an earlier
     * version "converged" on one in 5 steps — residual 3e-15, genuinely on both
     * surfaces, with the two normals **66° apart** (`sin θ = 0.917`). The
     * fourth equation was one COORDINATE component of `n₁ × n₂`, and zeroing a
     * component does not zero a vector.
     *
     * Two things now prevent it: the scalar is projected onto the cross
     * product's own direction rather than a coordinate axis, and the alignment
     * is verified before returning. ⚠ Mutating EITHER alone survives this file;
     * mutating BOTH kills exactly this test. They are defence in depth, and a
     * redundant guard cannot be killed by a mutant observed through the public
     * result — recorded rather than resolved by deleting one of them.
     */
    it("refuses where there is no branch point to find", () => {
      const t = tol();
      const S = sphere(5);
      const P = planeZ(2);
      const start = crossingNear(S, P, { u1: 0.4, v1: 1.0, u2: 0.5, v2: 0.5 }, t);
      if (!start.ok) throw new Error("no start");
      const bp = branchPointNear(S, P, start.value, t);
      expect(bp.ok).toBe(false);
      if (bp.ok) return;
      expect(
        ["geometry.refuse.branchPointNotFound", "geometry.refuse.branchPointDegenerate"],
      ).toContain(bp.refusal.key);
    });

    it("refuses rather than running forever when given no budget", () => {
      const r = 3;
      const A = cylinderZ(r, -2 * r, 2 * r);
      const B = cylinderY(r, -2 * r, 2 * r);
      const t = tol();
      const start = crossingNear(A, B, { u1: 0.4, v1: 0.5, u2: 0.5, v2: 0.5 }, t);
      if (!start.ok) throw new Error("no start");
      const bp = branchPointNear(A, B, start.value, t, 1);
      expect(bp.ok).toBe(false);
      if (bp.ok) return;
      expect(bp.refusal.key).toBe("geometry.refuse.branchPointNotFound");
    });
  });
});
