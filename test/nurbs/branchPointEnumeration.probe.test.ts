import { describe, expect, it } from "vitest";

import { tolerance, type Tolerance } from "../../src/core/tolerance";
import { cross, dist, length, v3 } from "../../src/core/vec";
import { nurbsSurface, surfaceDomain, surfaceJetAt, type NurbsSurface } from "../../src/nurbs/surface";
import { crossingNear } from "../../src/nurbs/intersect3";
import { branchPointNear, normalsAlignAt } from "../../src/nurbs/branchPoint";
import { traceCrossing } from "../../src/nurbs/traceCrossing";
import { pairEnds } from "../../src/nurbs/pairEnds";
import { cylinderY, cylinderZ, sphere } from "./quadrics";

/**
 * ⚠⚠ **PROBES for branch-point scoping. These are measurements, not
 * requirements.**
 *
 * The question they were written to answer is whether branch points can be
 * ENUMERATED per surface pair rather than approached from a guess — an open
 * unknown when they were written. Each test here pins a measured number, so a
 * quoted figure cannot go stale without something going red.
 *
 * ⚠ Several of them pin behaviour that is WRONG (`normalsAlignAt` accepting a
 * point whose true normals are perpendicular) or DISAPPOINTING (a branch point
 * the machinery can solve and the pairing discards). Those are labelled, and
 * each says what to do when the behaviour changes. A probe that pins a defect
 * is the only kind that tells you the day the defect is fixed.
 *
 * ⚠ Measured 2026-09-18 at kernel `9cb0016`, on this host. Every number below
 * is arithmetic on doubles with no random input, so it reproduces exactly;
 * where a count could plausibly drift the assertion is an inequality and the
 * measured value is in the comment.
 */

const W = Math.SQRT1_2;
const RING: readonly (readonly [number, number])[] = [
  [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0],
];
const RING_W = RING.map((_, i) => (i % 2 === 1 ? W : 1));
const RING_KNOTS = [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4];

const tol = (modelling: number, tess: number): Tolerance => {
  const t = tolerance(modelling, tess);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

const build = (input: Parameters<typeof nurbsSurface>[0], t: Tolerance): NurbsSurface => {
  const s = nurbsSurface(input, t);
  if (!s.ok) throw new Error(`fixture: ${s.refusal.key}`);
  return s.value;
};

/** A cylinder about z of radius `r`, centred at `cx` on the x axis. */
const cylZAt = (r: number, cx: number, z0: number, z1: number, t: Tolerance): NurbsSurface =>
  build(
    {
      degreeU: 2,
      degreeV: 1,
      controls: RING.map(([a, b]) => [v3(a * r + cx, b * r, z0), v3(a * r + cx, b * r, z1)]),
      weights: RING.map((_, i) => [RING_W[i], RING_W[i]]),
      knotsU: RING_KNOTS,
      knotsV: [0, 0, 1, 1],
    },
    t,
  );

/** A cylinder about y of radius `r` — the Steinmetz partner, with `r` free. */
const cylYRadius = (r: number, half: number, t: Tolerance): NurbsSurface =>
  build(
    {
      degreeU: 2,
      degreeV: 1,
      controls: RING.map(([a, c]) => [v3(a * r, -half, c * r), v3(a * r, half, c * r)]),
      weights: RING.map((_, i) => [RING_W[i], RING_W[i]]),
      knotsU: RING_KNOTS,
      knotsV: [0, 0, 1, 1],
    },
    t,
  );

/** `|n₁ × n₂| / (|n₁||n₂|)` — the sine of the angle between the two normals. */
const sinTheta = (
  s1: NurbsSurface,
  s2: NurbsSurface,
  u1: number,
  v1: number,
  u2: number,
  v2: number,
): number => {
  const a = surfaceJetAt(s1, u1, v1);
  const b = surfaceJetAt(s2, u2, v2);
  const n1 = cross(a.du, a.dv);
  const n2 = cross(b.du, b.dv);
  return length(cross(n1, n2)) / (length(n1) * length(n2));
};

const R = 3;
const T = tol(R * 1e-11, R * 1e-4);

/** Trace the Steinmetz edge from one starting parameter. */
const traceFrom = (s1: NurbsSurface, s2: NurbsSurface, u: number) => {
  const start = crossingNear(s1, s2, { u1: u, v1: 0.5, u2: 0.5, v2: 0.5 }, T);
  if (!start.ok) throw new Error(`no start at u=${u}: ${start.refusal.key}`);
  const curve = traceCrossing(s1, s2, start.value, T, 400_000);
  if (!curve.ok) throw new Error(`no curve at u=${u}: ${curve.refusal.key}`);
  return curve.value;
};

describe("PROBE — what a branch point costs to find, and what a guess misses", () => {
  /**
   * ⚠⚠⚠ **THE HEADLINE. A branch point is a CODIMENSION-1 phenomenon, and the
   * window in which floating point can see one is TWO ULP of the input.**
   *
   * Two orthogonal cylinders of equal radius `r` meet in two ellipses that cross
   * at `(±r, 0, 0)`. Give the second cylinder radius `R > r` and there is no
   * branch point anywhere: the intersection separates into two disjoint loops.
   * So "does this pair have a branch point" is not a question about a
   * neighbourhood — it is a question about an exact algebraic coincidence.
   *
   * The closed form for how fast it disappears, and it is a SQUARE ROOT:
   * along the intersection the minimum of `|n₁ × n₂|/(|n₁||n₂|)` is at `y = 0`,
   * where `n₁ = (1,0,0)` and `n₂ = (r, 0, √(R²−r²))/R`, giving
   *
   *     min sin θ = √(R² − r²)/R = √(2ε) + O(ε^(3/2)),   ε = (R−r)/r
   *
   * `branchPointNear` accepts when `sin θ ≤ √EPSILON = 1.49e-8`, so it accepts
   * exactly when `ε ≤ EPSILON/2 = 1.11e-16` — which at `r = 3` is **less than
   * one ULP of the radius**. Measured, at `R = 3 + k·ulp(3)`:
   *
   *     k = 0   ε = 0         ACCEPTED, sin θ = 1.69e-13
   *     k = 1   ε = 1.48e-16  ACCEPTED, sin θ = 3.20e-12
   *     k = 2   ε = 2.96e-16  REFUSED   branchPointNotFound
   *     k = 4 … 256           REFUSED   branchPointNotFound
   *
   * ⚠⚠ **This is what makes global enumeration a different problem from global
   * root-finding.** The system is `S₁ − S₂ = 0` (three equations) together with
   * `n₁ ∥ n₂` (two more) — **five equations in four unknowns**. A generic pair
   * has no solution, and the solutions that exist are not stable under
   * perturbation of the input. There is nothing for an interval method to
   * bracket: it can certify *absence* in a box and can never certify presence.
   */
  it("⚠⚠ a branch point survives ONE ulp of radius difference and not two", () => {
    const ulp = 4.440892098500626e-16; // ulp(3), by construction
    const outcomes: { k: number; ok: boolean }[] = [];
    for (const k of [0, 1, 2, 4, 8, 16, 64, 256]) {
      const A = cylinderZ(R, -2 * R, 2 * R, T);
      const B = cylYRadius(3 + k * ulp, 2 * R, T);
      const start = crossingNear(A, B, { u1: 0.15, v1: 0.5, u2: 0.15, v2: 0.5 }, T);
      expect(start.ok, `k=${k}: the two surfaces still meet`).toBe(true);
      if (!start.ok) continue;
      const bp = branchPointNear(A, B, start.value, T);
      outcomes.push({ k, ok: bp.ok });
    }
    expect(outcomes.map((o) => o.ok)).toEqual([true, true, false, false, false, false, false, false]);

    // And the bound is the one the derivation names, not a coincidence.
    expect(Math.sqrt(Number.EPSILON)).toBeCloseTo(1.4901161193847656e-8, 20);
  });

  /**
   * ⚠⚠ **The square-root law, measured on the NURBS rather than argued.**
   *
   * `min sin θ = √(2ε)` is what makes the ULP result above inevitable rather
   * than an artefact of one bound: a perturbation of size `ε` in the SHAPE
   * shows up as `√ε` in the quantity the solver tests, so a test at `√EPSILON`
   * in the sine is a test at `EPSILON` in the input. Halving the solver's
   * bound would not buy an order of shape tolerance — it would buy half of one.
   *
   * ⚠ The instrument is refined rather than trusted: the sweep window scales
   * with `√ε` (the tangency neighbourhood narrows at the same rate) and the
   * ratio is read at two sweep densities. A first attempt with a FIXED window
   * and step reported 25× and 0.0000× at the small end — under-resolution, not
   * a broken law. "Refine and watch", applied to the probe.
   */
  it("⚠ the normal misalignment grows like √(perturbation), over four decades", () => {
    const rows: { eps: number; ratio401: number; ratio1601: number }[] = [];
    for (const eps of [1e-8, 1e-6, 1e-4, 1e-2]) {
      const A = cylinderZ(R, -2 * R, 2 * R, T);
      const B = cylYRadius(R * (1 + eps), 2 * R, T);
      const ratios: number[] = [];
      for (const N of [401, 1601]) {
        const window = 40 * Math.sqrt(eps);
        let best = Number.POSITIVE_INFINITY;
        for (let i = -(N - 1) / 2; i <= (N - 1) / 2; i++) {
          const u = (i * 2 * window) / (N - 1);
          const st = crossingNear(A, B, { u1: u, v1: 0.5, u2: u, v2: 0.5 }, T);
          if (!st.ok || st.value.gap > 1e-10) continue;
          best = Math.min(best, sinTheta(A, B, st.value.u1, st.value.v1, st.value.u2, st.value.v2));
        }
        ratios.push(best / Math.sqrt(2 * eps));
      }
      rows.push({ eps, ratio401: ratios[0], ratio1601: ratios[1] });
    }
    for (const row of rows) {
      // Measured 0.9926 (at ε = 1e-2, where the O(ε^(3/2)) term is visible)
      // through 1.0000 at every smaller ε.
      expect(row.ratio401, `ε=${row.eps}`).toBeGreaterThan(0.99);
      expect(row.ratio401, `ε=${row.eps}`).toBeLessThan(1.001);
      // ⚠ And REFINING the sweep 4× does not move it, which is what separates
      // a measured law from a sampling artefact.
      expect(Math.abs(row.ratio1601 - row.ratio401), `ε=${row.eps}`).toBeLessThan(1e-3);
    }
  });

  /**
   * ⚠⚠ **Seeding from a guess reaches the WRONG branch point, measured.**
   *
   * The implicit claim behind `branchPointNear(s1, s2, end, tol)` — solve the
   * branch point *near* a guess — is that Newton lands on the one the guess is
   * closest to. It does not always. Over a 7⁴ midpoint grid of starting
   * parameters, refined onto the intersection first, **579 solves succeed and at
   * least one of them crosses from a start at `x = +1.63` to the branch point at
   * `x = −3`.**
   *
   * ⚠ A denser endpoint-inclusive grid (also 7⁴) makes it 38 crossings with the
   * same worst start. The count is a property of the grid; that the phenomenon
   * exists is not. The assertion is therefore an inequality.
   *
   * ⚠ What this does NOT establish is a wrong answer reaching a caller: every
   * point returned here IS a branch point, just not the nearest one. The bite
   * is that "which vertex does this end belong to" is being answered by a basin
   * of attraction, and a basin is not a topological fact.
   */
  it("⚠⚠ Newton crosses to the FAR branch point from a start well inside the other's half", () => {
    const A = cylinderZ(R, -2 * R, 2 * R, T);
    const B = cylinderY(R, -2 * R, 2 * R, T);
    const d1 = surfaceDomain(A);
    const d2 = surfaceDomain(B);
    const N = 7;
    let solves = 0;
    let crossed = 0;
    let worstStart = 0;
    for (let a = 0; a < N; a++)
      for (let b = 0; b < N; b++)
        for (let c = 0; c < N; c++)
          for (let e = 0; e < N; e++) {
            const g = {
              u1: d1.u[0] + ((d1.u[1] - d1.u[0]) * (a + 0.5)) / N,
              v1: d1.v[0] + ((d1.v[1] - d1.v[0]) * (b + 0.5)) / N,
              u2: d2.u[0] + ((d2.u[1] - d2.u[0]) * (c + 0.5)) / N,
              v2: d2.v[0] + ((d2.v[1] - d2.v[0]) * (e + 0.5)) / N,
            };
            const st = crossingNear(A, B, g, T);
            if (!st.ok) continue;
            const bp = branchPointNear(A, B, st.value, T);
            if (!bp.ok) continue;
            solves++;
            if (st.value.point.x !== 0 && Math.sign(st.value.point.x) !== Math.sign(bp.value.point.x)) {
              crossed++;
              worstStart = Math.max(worstStart, Math.abs(st.value.point.x));
            }
          }
    // Measured: 579 solves, 1 crossing, worst start |x| = 1.632201.
    expect(solves).toBeGreaterThan(400);
    expect(crossed, "a guess does NOT always reach the branch point nearest it").toBeGreaterThan(0);
    expect(worstStart, "and the start it crossed from was over halfway to the other one").toBeGreaterThan(1.5);
  });

  /**
   * ⚠⚠⚠ **A BRANCH POINT THE MACHINERY SOLVES AND THE PAIRING THROWS AWAY.**
   *
   * The Steinmetz vertex at `(+3, 0, 0)` sits exactly on the parameter SEAM of
   * both cylinders (`u = 0 ≡ 4`). The march therefore reaches it and reports
   * `patchBoundary` — a parameter hit the edge of the domain — rather than
   * `degeneracy`. `pairEnds` switches on that cause and sends the end to
   * `loose`, unsolved.
   *
   * Measured here: the end is **4.9e-7** from the true vertex, and handing that
   * very end to `branchPointNear` solves it in **2 steps** to `x = 3` at the
   * solver's floor. Nothing is wrong with the geometry, the end, or the solver.
   * The vertex is lost to a `switch`.
   *
   * ⚠ This is not a quirk of a symmetric fixture. A surface of revolution's seam
   * is placed by whoever modelled it, and a tee's tangency lies on the axis of
   * symmetry — which is exactly where a modeller puts the seam.
   *
   * ⚠⚠ **FIXED 2026-09-18, and the pin is INVERTED rather than deleted.**
   * `pairEnds` now asks `nearlyTangent` at the stopped end instead of reading
   * the stop cause. The two assertions that read `WRONG` below now assert the
   * right answer, and the paragraphs above are kept in the past tense because
   * they are why the test exists.
   */
  it("⚠⚠⚠ a branch point at a patchBoundary end is solved, not discarded", () => {
    const A = cylinderZ(R, -2 * R, 2 * R, T);
    const B = cylinderY(R, -2 * R, 2 * R, T);
    const curve = traceFrom(A, B, 0.4);

    expect(curve.stoppedBecause.first).toBe("patchBoundary");
    const end = curve.points[0];
    const toVertex = Math.hypot(end.point.x - R, end.point.y, end.point.z);
    // Measured 4.91e-7 — the march all but reaches it.
    expect(toVertex).toBeLessThan(1e-6);

    // The solver has no difficulty with it at all.
    const solved = branchPointNear(A, B, end, T);
    expect(solved.ok, "the end IS at a branch point and the solver says so").toBe(true);
    if (!solved.ok) return;
    expect(Math.abs(solved.value.point.x - R)).toBeLessThan(1e-9);
    expect(solved.value.steps).toBeLessThanOrEqual(3);

    // And the pairing discards it.
    const paired = pairEnds(A, B, [curve], T);
    expect(paired.ok).toBe(true);
    if (!paired.ok) return;
    // ⚠ WAS 1. Both ends of this curve are branch points and both are now placed.
    expect(paired.value.vertices).toHaveLength(2);
    // ⚠ WAS `["patchBoundary"]`. Nothing is loose: the seam end is a vertex.
    expect(paired.value.loose.map((l) => l.why)).toEqual([]);
    expect(paired.value.vertices.map((v) => v.point.x).sort((a, b) => a - b)[0]).toBeCloseTo(-R, 9);
    expect(paired.value.vertices.map((v) => v.point.x).sort((a, b) => a - b)[1]).toBeCloseTo(R, 9);
  });

  /**
   * ⚠⚠⚠ **WHETHER A VERTEX CAN BE SOLVED DEPENDS ON WHICH WAY THE MARCH RAN.**
   *
   * Both curves below end at the branch point `(−r, 0, 0)` and both report
   * `degeneracy` there. One solves in a handful of steps; the other is REFUSED,
   * at every radius — and at `r = 3` and `r = 30` the refused end is the one
   * **seven times CLOSER** to the vertex.
   *
   *     r      traced from u = 0.4      traced from u = 2.4
   *     0.3    4.48e-3 away, solved     5.30e-3 away, REFUSED
   *     3      2.14e-2 away, solved     2.90e-3 away, REFUSED
   *     30     2.14e-1 away, solved     2.90e-2 away, REFUSED
   *
   * ⚠ The "closer" half was written as a claim about all three radii and
   * MEASURED WRONG at `r = 0.3`, where the refused end is 1.18× further. The
   * assertion is now what the table says. The claim that survives at every
   * radius — and it is the one that matters — is that distance to the vertex
   * does not predict the outcome: the two ends are within a factor of 7 of each
   * other at every scale and one solves while the other does not.
   *
   * ⚠⚠ The refusal comes from the in-solver VERIFIER, not from the step budget:
   * `steps` is 3, far short of `maxSteps`, and raising `maxSteps` to 200 changes
   * nothing. So the square system converged — `|S₁ − S₂| ≤ tol` and the chosen
   * projection of `n₁ × n₂` below `√EPSILON` — at a point whose actual normals
   * are **2.4e-5 apart**. That is the impostor failure mode, on a real fixture.
   *
   * ⚠⚠ **This corrects a claim once made in `branchPoint.ts`'s own comment**,
   * which recorded that with the projection correct "the solver never produces
   * an impostor, so this never fires" and that removing the in-solver call
   * survives mutation. It fires here, on the tier's own
   * fixture, at all three radii. The verifier has teeth in the shipping path and
   * the record says it does not.
   *
   * ⚠ Reproduced at r = 0.3, 3 and 30, so it is not a scale accident.
   */
  it("⚠⚠⚠ the same vertex solves from one direction and is refused from the other", () => {
    for (const r of [0.3, 3, 30]) {
      const t = tol(r * 1e-11, r * 1e-4);
      const A = cylinderZ(r, -2 * r, 2 * r, t);
      const B = cylinderY(r, -2 * r, 2 * r, t);

      const near = (() => {
        const start = crossingNear(A, B, { u1: 2.4, v1: 0.5, u2: 0.5, v2: 0.5 }, t);
        if (!start.ok) throw new Error(start.refusal.key);
        const c = traceCrossing(A, B, start.value, t, 400_000);
        if (!c.ok) throw new Error(c.refusal.key);
        return c.value;
      })();
      const far = (() => {
        const start = crossingNear(A, B, { u1: 0.4, v1: 0.5, u2: 0.5, v2: 0.5 }, t);
        if (!start.ok) throw new Error(start.refusal.key);
        const c = traceCrossing(A, B, start.value, t, 400_000);
        if (!c.ok) throw new Error(c.refusal.key);
        return c.value;
      })();

      expect(near.stoppedBecause.first, `r=${r}`).toBe("degeneracy");
      expect(far.stoppedBecause.last, `r=${r}`).toBe("degeneracy");

      const nearEnd = near.points[0];
      const farEnd = far.points[far.points.length - 1];
      const dNear = Math.hypot(nearEnd.point.x + r, nearEnd.point.y, nearEnd.point.z);
      const dFar = Math.hypot(farEnd.point.x + r, farEnd.point.y, farEnd.point.z);
      // ⚠ Both ends are the same order from the vertex — that is the point.
      // Measured ratios: 1.18 (r=0.3), 0.136 (r=3), 0.136 (r=30).
      expect(dNear / dFar, `r=${r}`).toBeGreaterThan(0.1);
      expect(dNear / dFar, `r=${r}`).toBeLessThan(2);
      // And at r ≥ 3 the REFUSED end is strictly the closer of the two.
      if (r >= 3) expect(dNear, `r=${r}`).toBeLessThan(dFar);

      const solvedFar = branchPointNear(A, B, farEnd, t);
      expect(solvedFar.ok, `r=${r}: the FURTHER end solves`).toBe(true);

      // WRONG — the closer end should solve too.
      const solvedNear = branchPointNear(A, B, nearEnd, t, 200);
      expect(solvedNear.ok, `r=${r}: the CLOSER end does not`).toBe(false);
      if (solvedNear.ok) continue;
      expect(solvedNear.refusal.key).toBe("geometry.refuse.branchPointNotFound");
      // ⚠ Fewer steps than the budget ⇒ the VERIFIER rejected it, not the loop.
      // `branchPointNotFound` is returned from exactly two places and the other
      // one reports `steps === maxSteps`.
      expect(Number(solvedNear.refusal.params?.steps)).toBeLessThan(200);
      // The point it converged on has its normals measurably apart.
      expect(Number(solvedNear.refusal.params?.residual)).toBeGreaterThan(Math.sqrt(Number.EPSILON));
    }
  });

  /**
   * ⚠⚠ **An ISOLATED tangency is invisible to the whole pipeline, and the solver
   * cannot solve the one case where the branch point is the entire answer.**
   *
   * Two spheres of radius 5 at `z = 0` and `z = 10` touch at `(0, 0, 5)`. That
   * single point is the whole of their intersection, and it is a branch point by
   * every definition — the surfaces meet and their normals align.
   *
   *     crossingNear     lands on it, gap 7.4e-12
   *     branchPointNear  REFUSED, branchPointDegenerate, steps = 0
   *     traceCrossing    REFUSED, crossingTraceStalled
   *     pairEnds         never called — there is no curve to pass it
   *
   * The solver's refusal is honest and structural: its fourth equation is
   * `n₁ × n₂` projected onto the direction that cross product points in AT THE
   * GUESS, and here the guess is already the answer, so there is no direction to
   * project onto. **The system is degenerate exactly at its own solution.**
   *
   * ⚠ For enumeration this is the load-bearing half: a pairing driven by traced
   * curve ends can never see a vertex that no curve ends at, however good the
   * solver becomes.
   */
  it("⚠⚠ a point tangency is a branch point that neither the solver nor the tracer reaches", () => {
    const t = tol(1e-11, 1e-4);
    const S1 = sphere(5, 0, t);
    const S2 = sphere(5, 10, t);

    const start = crossingNear(S1, S2, { u1: 1.0, v1: 1.6, u2: 1.0, v2: 0.4 }, t);
    expect(start.ok, "the contact point IS found").toBe(true);
    if (!start.ok) return;
    expect(start.value.point.z).toBeCloseTo(5, 9);
    expect(start.value.gap).toBeLessThan(1e-10);

    // WRONG in the sense that matters: this is a branch point and it is refused.
    const bp = branchPointNear(S1, S2, start.value, t);
    expect(bp.ok).toBe(false);
    if (bp.ok) return;
    expect(bp.refusal.key).toBe("geometry.refuse.branchPointDegenerate");
    expect(bp.refusal.params?.steps).toBe("0");

    const curve = traceCrossing(S1, S2, start.value, t, 400_000);
    expect(curve.ok, "and there is no curve, so pairEnds never sees it at all").toBe(false);
    if (curve.ok) return;
    expect(curve.refusal.key).toBe("geometry.refuse.crossingTraceStalled");
  });

  /**
   * ⚠⚠⚠ **A FALSE POSITIVE IN THE VERIFIER, at a pole, one step off it.**
   *
   * `(0, 0, −5)` lies on both a sphere of radius 5 and a cylinder of radius 2.5
   * centred at `x = 2.5` — Viviani's configuration. There the sphere's normal is
   * `(0, 0, −1)` and the cylinder's is `(−1, 0, 0)`: **perpendicular**, true
   * `sin θ = 1`. It is not a branch point by any margin at all.
   *
   * `normalsAlignAt` returns `true`. The sphere's pole has `S_u ≡ 0`, so
   * `n₁ = S_u × S_v` is pure rounding noise — `|n₁| = 3.1e-15` — and the
   * reported `sin θ` is `3.4e-12`, comfortably inside `√EPSILON`. The guard's
   * `if (!(scale > 0)) return false` catches an EXACTLY zero frame and this one
   * is not exactly zero: at `u = 1` precisely, `|n₁| = 0` and the guard holds;
   * at `u = 1 + 2.4e-12` it does not.
   *
   * ⚠⚠ The same failure mode was written down earlier for a DIFFERENT
   * measure — *"a control run somewhere the instrument will never operate
   * validates nothing"*, and the exactly-degenerate point is exactly that place.
   * `branchPoint.test.ts`'s pole case is at `v = 2.0, u = 1.0` exactly, where
   * the frame is exactly zero. The same test one ULP away in `u` fails.
   *
   * ⚠⚠ Reached by a 9⁴ multistart over this pair: 21 of the accepted "branch
   * points" are this, at the two poles. Not reached by any traced curve today,
   * which is why nothing has gone wrong yet — **and every global enumeration
   * scheme would walk straight into it, because walking the whole domain is what
   * it does.**
   *
   * ⚠⚠⚠ **FIXED 2026-09-18, and the pin is INVERTED rather than deleted.**
   * `normalsAlignAt` now asks `frameOutranksAlignment` — is the FRAME or the
   * ALIGNMENT the degenerate thing here — and at this pole the frame is five
   * orders worse (`6.3e-17` against `3.4e-12`), so the reported alignment is a
   * reading of noise and the answer is no. The paragraphs above are kept in the
   * past tense because they are why the test exists.
   */
  it("⚠⚠⚠ normalsAlignAt REFUSES a point whose true normals are perpendicular", () => {
    const t = tol(1e-11, 1e-4);
    const S = sphere(5, 0, t);
    const C = cylZAt(2.5, 2.5, -6, 6, t);

    // The south pole of the sphere, and the cylinder parameters over the same
    // point. `u1` is a whisker off the knot, which is where a search lands.
    const u1 = 1.00000000000241740;
    const v1 = 0;
    const u2 = 2;
    const v2 = (-5 + 6) / 12;

    const a = surfaceJetAt(S, u1, v1);
    const b = surfaceJetAt(C, u2, v2);
    expect(dist(a.point, b.point), "the point is genuinely on both surfaces").toBeLessThan(1e-12);
    expect(a.point.z).toBeCloseTo(-5, 12);

    const n1 = cross(a.du, a.dv);
    const n2 = cross(b.du, b.dv);
    // The sphere's frame has collapsed — this is noise, not a normal.
    expect(length(n1)).toBeGreaterThan(0);
    expect(length(n1)).toBeLessThan(1e-14);
    // The cylinder's normal is real and points along −x.
    expect(length(n2)).toBeGreaterThan(1);
    expect(n2.x / length(n2)).toBeCloseTo(-1, 9);

    // The TRUE sphere normal at its south pole is (0,0,−1): perpendicular to n₂.
    // So the honest answer is `false` and the honest sin θ is 1.
    expect(normalsAlignAt(S, C, u1, v1, u2, v2)).toBe(false); // ⚠ WAS `true` — the defect

    // And at exactly `u = 1` the frame is exactly zero and the guard holds, which
    // is why the existing pole test passes and this one is needed beside it.
    expect(length(cross(surfaceJetAt(S, 1, 0).du, surfaceJetAt(S, 1, 0).dv))).toBe(0);
    expect(normalsAlignAt(S, C, 1, v1, u2, v2)).toBe(false);
  });

  /**
   * ⚠⚠⚠ **MULTISTART RECALL IS NOT MONOTONE IN THE GRID DENSITY.**
   *
   * Viviani's curve — sphere `R = 5` against a cylinder `r = 2.5` through the
   * centre — has exactly one double point, at `(5, 0, 0)`. Over an `N⁴` midpoint
   * grid of starting parameters:
   *
   *     N = 2      16 seeds     found 0 times
   *     N = 3      81 seeds     found 5
   *     N = 4     256 seeds     found 1
   *     N = 5     625 seeds     found 17
   *     N = 6   1,296 seeds     found 0        ⚠⚠
   *     N = 7   2,401 seeds     found 24
   *     N = 9   6,561 seeds     found 50
   *
   * **A four-fold refinement between N = 5 and N = 6 LOSES the only branch point
   * the pair has.** So "use a fine enough grid" is not a design: there is no N
   * at which multistart certifies that it has found everything, and refining is
   * not even monotone improvement. This is the measurement that decides the
   * tractability question against brute-force seeding.
   *
   * ⚠ The mechanism is that the grid is refined in PARAMETER space while the
   * basin is a set in the same space with no relation to the grid; N = 6 simply
   * puts no sample in it.
   */
  it("⚠⚠⚠ a 1,296-seed grid finds a branch point that a 625-seed grid found", () => {
    const t = tol(1e-11, 1e-4);
    const S = sphere(5, 0, t);
    const C = cylZAt(2.5, 2.5, -6, 6, t);
    const d1 = surfaceDomain(S);
    const d2 = surfaceDomain(C);

    const recall = (N: number): number => {
      let hit = 0;
      for (let a = 0; a < N; a++)
        for (let b = 0; b < N; b++)
          for (let c = 0; c < N; c++)
            for (let e = 0; e < N; e++) {
              const g = {
                u1: d1.u[0] + ((d1.u[1] - d1.u[0]) * (a + 0.5)) / N,
                v1: d1.v[0] + ((d1.v[1] - d1.v[0]) * (b + 0.5)) / N,
                u2: d2.u[0] + ((d2.u[1] - d2.u[0]) * (c + 0.5)) / N,
                v2: d2.v[0] + ((d2.v[1] - d2.v[0]) * (e + 0.5)) / N,
              };
              const st = crossingNear(S, C, g, t);
              if (!st.ok) continue;
              const bp = branchPointNear(S, C, st.value, t);
              if (!bp.ok) continue;
              if (Math.abs(bp.value.point.x - 5) < 1e-5 && Math.hypot(bp.value.point.y, bp.value.point.z) < 1e-5) hit++;
            }
      return hit;
    };

    const five = recall(5);
    const six = recall(6);
    expect(five, "625 seeds reach the double point").toBeGreaterThan(0);
    // ⚠⚠ 1,296 seeds do not. Refining the search LOST the answer.
    expect(six, "1,296 seeds do not — refinement is not monotone").toBe(0);
  });
});
