import { describe, expect, it } from "vitest";

import { tolerance, type Tolerance } from "../../src/core/tolerance";
import { dist, v3 } from "../../src/core/vec";
import { nurbsSurface, type NurbsSurface } from "../../src/nurbs/surface";
import { crossingNear } from "../../src/nurbs/intersect3";
import {
  branchPointNear,
  degeneracyAt,
  frameOutranksAlignment,
  nearlyTangent,
  normalsAlignAt,
} from "../../src/nurbs/branchPoint";
import { traceCrossing, type CrossingCurve } from "../../src/nurbs/traceCrossing";
import { pairEnds } from "../../src/nurbs/pairEnds";
import { cone45, cylinderY, cylinderZ, plane, sphere } from "./quadrics";

/**
 * ⚠⚠ **The two predicates that replaced two guards, and the refutation of the
 * recommendation that produced them.**
 *
 * A scoping study recommended one instrument for both jobs: compare
 * `frameCollapse = min(|S_u|,|S_v|)/max(…)` against
 * `normalAlignment = |n₁×n₂|/(|n₁||n₂|)` and let the smaller name the case.
 * **Half of that is right and half is measurably
 * wrong**, and the wrong half is the half the pairing needed. `frameCollapse`
 * is not invariant under reparameterisation: a long thin patch reads a small
 * value at a perfectly good frame, and the fixture that shows it is already in
 * `pairEnds.test.ts`.
 *
 * ⚠ Measured 2026-09-18 in this worktree, at the commit this file lands in —
 * the numbers below are pinned here rather than only stated in prose, so they
 * cannot go stale silently.
 */

const tol = (modelling: number, tess: number): Tolerance => {
  const t = tolerance(modelling, tess);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

const W = Math.SQRT1_2;
const RING: readonly (readonly [number, number])[] = [
  [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0],
];
const RING_KNOTS = [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4];

/** A cylinder of radius `r` about `axis`, running from `−L` to `+L`. */
const longCylinder = (r: number, L: number, axis: "z" | "y", t: Tolerance): NurbsSurface => {
  const s = nurbsSurface(
    {
      degreeU: 2,
      degreeV: 1,
      controls: RING.map(([a, b]) =>
        axis === "z"
          ? [v3(a * r, b * r, -L), v3(a * r, b * r, L)]
          : [v3(a * r, -L, b * r), v3(a * r, L, b * r)],
      ),
      weights: RING.map((_, i) => [i % 2 === 1 ? W : 1, i % 2 === 1 ? W : 1]),
      knotsU: RING_KNOTS,
      knotsV: [0, 0, 1, 1],
    },
    t,
  );
  if (!s.ok) throw new Error(s.refusal.key);
  return s.value;
};

/** A cylinder about z of radius `r`, centred at `cx` on the x axis. */
const cylZAt = (r: number, cx: number, z0: number, z1: number, t: Tolerance): NurbsSurface => {
  const s = nurbsSurface(
    {
      degreeU: 2,
      degreeV: 1,
      controls: RING.map(([a, b]) => [v3(a * r + cx, b * r, z0), v3(a * r + cx, b * r, z1)]),
      weights: RING.map((_, i) => [i % 2 === 1 ? W : 1, i % 2 === 1 ? W : 1]),
      knotsU: RING_KNOTS,
      knotsV: [0, 0, 1, 1],
    },
    t,
  );
  if (!s.ok) throw new Error(s.refusal.key);
  return s.value;
};

/** Every end of every curve traced from these starts, with what it measures. */
interface EndReading {
  label: string;
  why: string;
  alignment: number;
  frameCollapse: number;
  solved: boolean;
  atTrueVertex: boolean;
}

function readEnds(
  A: NurbsSurface,
  B: NurbsSurface,
  t: Tolerance,
  starts: readonly number[],
  isTrueVertex: (p: { x: number; y: number; z: number }) => boolean,
): { readings: EndReading[]; curves: CrossingCurve[] } {
  const readings: EndReading[] = [];
  const curves: CrossingCurve[] = [];
  for (const u of starts) {
    const start = crossingNear(A, B, { u1: u, v1: 0.5, u2: 0.5, v2: 0.5 }, t);
    if (!start.ok) continue;
    const curve = traceCrossing(A, B, start.value, t, 400_000);
    if (!curve.ok) continue;
    curves.push(curve.value);
    if (curve.value.closed) continue;
    const pts = curve.value.points;
    for (const [which, end, why] of [
      ["first", pts[0], curve.value.stoppedBecause.first],
      ["last", pts[pts.length - 1], curve.value.stoppedBecause.last],
    ] as const) {
      const d = degeneracyAt(A, B, end.u1, end.v1, end.u2, end.v2);
      const bp = branchPointNear(A, B, end, t);
      readings.push({
        label: `u=${u} ${which}`,
        why: String(why),
        alignment: d.normalAlignment,
        frameCollapse: d.frameCollapse,
        solved: bp.ok,
        atTrueVertex: bp.ok && isTrueVertex(bp.value.point),
      });
    }
  }
  return { readings, curves };
}

const STEINMETZ_STARTS = [0.2, 0.4, 0.7, 1.3, 2.2, 2.6, 3.1, 3.7];
const atPlusMinusR = (r: number) => (p: { x: number; y: number; z: number }) =>
  Math.abs(Math.abs(p.x) - r) < 1e-6 && Math.hypot(p.y, p.z) < 1e-6;

describe("the branch-point classifier, and where its recommended form fails", () => {
  /**
   * ⚠⚠⚠ **THE VALLEY `SEPARATION = 10` SITS IN, both sides measured, and the
   * quantity compared is a SINE rather than a ratio of two derivative lengths.**
   *
   * The question `pairEnds` asks at a stopped end is *may I seed the solver
   * here* — and the only thing that can answer it without a unit, a model scale
   * or a tolerance is how far the two normals are from PERPENDICULAR, which is
   * `normalAlignment` against its own maximum of 1.
   *
   * Measured over every end two fixtures produce — the Steinmetz edge, where
   * every end is at a branch point, and a cone cut by a plane parallel to a
   * generator, where **no branch point exists anywhere**:
   *
   *     widest alignment at an end that lands on a TRUE vertex   2.62e-2
   *     narrowest at an end of the parabola (no vertex exists)   6.29e-1
   *
   * A factor of **24**. `SEPARATION = 10` puts the cut at `0.1`: 3.8× above one
   * side and 6.3× below the other.
   */
  it("⚠⚠ separates every solvable end from every unsolvable one, with both margins", () => {
    const r = 3;
    const t = tol(r * 1e-11, r * 1e-4);
    const steinmetz = readEnds(
      cylinderZ(r, -2 * r, 2 * r, t),
      cylinderY(r, -2 * r, 2 * r, t),
      t,
      STEINMETZ_STARTS,
      atPlusMinusR(r),
    );
    const tp = tol(1e-11, 1e-4);
    const parabola = readEnds(
      cone45(9, tp),
      plane([0, 0, 4], [1, 0, 1], [0, 1, 0], 12, tp),
      tp,
      [0.4, 0.8, 1.6, 2.4],
      () => false,
    );

    // ⚠ Vacuity: neither side may be empty, and the parabola must produce ends.
    const mustSolve = steinmetz.readings.filter((e) => e.atTrueVertex);
    const mustNot = parabola.readings;
    expect(mustSolve.length, "the Steinmetz fixture must reach true vertices").toBeGreaterThan(5);
    expect(mustNot.length, "the parabola must produce ends at all").toBeGreaterThan(3);
    expect(parabola.readings.some((e) => e.solved), "no end of a parabola is a branch point").toBe(false);

    const widestKept = Math.max(...mustSolve.map((e) => e.alignment));
    const narrowestRejected = Math.min(...mustNot.map((e) => e.alignment));
    // Measured 2.62e-2 and 6.29e-1.
    expect(widestKept).toBeLessThan(3e-2);
    expect(narrowestRejected).toBeGreaterThan(6e-1);
    expect(narrowestRejected / widestKept, "the valley is at least an order wide").toBeGreaterThan(10);

    /**
     * ⚠⚠ **A SIGNED invariant, not a magnitude.** The decision is the sign of
     * `1 − SEPARATION·alignment`, and asserting the sign per case is what a
     * comparison of two magnitudes cannot be fooled about: every end that must
     * be solved is on one side and every end that must not is on the other,
     * and swapping the comparison flips every one of them.
     */
    for (const e of mustSolve) {
      expect(nearlyTangent({ normalAlignment: e.alignment, frameCollapse: e.frameCollapse }), e.label).toBe(true);
      expect(Math.sign(1 - 10 * e.alignment), e.label).toBe(1);
    }
    for (const e of mustNot) {
      expect(nearlyTangent({ normalAlignment: e.alignment, frameCollapse: e.frameCollapse }), e.label).toBe(false);
      expect(Math.sign(1 - 10 * e.alignment), e.label).toBe(-1);
    }
  });

  /**
   * ⚠⚠⚠ **THE REFUTATION: `frameCollapse` measures the ASPECT of the parameter
   * frame as well as its collapse, so it cannot gate the pairing.**
   *
   * The geometry at the Steinmetz vertex `(−r, 0, 0)` is identical whether the
   * cylinders are 12 long or 20,000 long. `frameCollapse` is not:
   *
   *     r = 3, L = 6        frameCollapse  3.54e-1
   *     r = 3, L = 10,000   frameCollapse  2.12e-4        ⚠ 1,670× smaller
   *
   * Nothing is degenerate in the second case — the patch is simply a thousand
   * times longer than it is round, which is what a pipe in a long run IS. A
   * gate comparing `frameCollapse` against `normalAlignment` therefore rejects
   * a real vertex whose alignment reads 4.66e-4, and `pairEnds.test.ts`'s
   * "keeps branch points distinct when the model dwarfs their separation"
   * measures exactly that body.
   *
   * ⚠ The comparison was first tabulated on fixtures whose two parameter directions happen to be
   * comparable — a sphere, a cone, a short cylinder — so it could not be seen.
   * **One instance is not a dimension**, and the dimension that was not varied
   * is the patch's aspect ratio.
   */
  it("⚠⚠⚠ frameCollapse reads 2.1e-4 at a perfectly good frame on a long cylinder", () => {
    const r = 3;
    const t = tol(r * 1e-11, r * 1e-4);

    const short = readEnds(
      cylinderZ(r, -2 * r, 2 * r, t),
      cylinderY(r, -2 * r, 2 * r, t),
      t,
      STEINMETZ_STARTS,
      atPlusMinusR(r),
    ).readings.filter((e) => e.atTrueVertex);
    const long = readEnds(
      longCylinder(r, 10_000, "z", t),
      longCylinder(r, 10_000, "y", t),
      t,
      STEINMETZ_STARTS,
      atPlusMinusR(r),
    ).readings.filter((e) => e.atTrueVertex);

    expect(short.length, "vacuity: the short fixture must reach vertices").toBeGreaterThan(3);
    expect(long.length, "vacuity: the long fixture must reach vertices").toBeGreaterThan(1);

    const shortWorst = Math.min(...short.map((e) => e.frameCollapse));
    const longWorst = Math.min(...long.map((e) => e.frameCollapse));
    expect(shortWorst).toBeGreaterThan(3e-1); // 3.54e-1
    expect(longWorst).toBeLessThan(3e-4); // 2.12e-4
    expect(shortWorst / longWorst, "the same geometry, three orders apart").toBeGreaterThan(1e3);

    /**
     * ⚠⚠ And the consequence, stated as the predicate rather than as prose:
     * at least one end of the long fixture lands on a TRUE vertex while
     * `frameOutranksAlignment` — the recommended gate — says no. That end is
     * the one `pairEnds` would lose.
     */
    const recovered = long.filter((e) => {
      const d = { normalAlignment: e.alignment, frameCollapse: e.frameCollapse };
      return !frameOutranksAlignment(d) && nearlyTangent(d);
    });
    expect(
      recovered.length,
      "an end at a real vertex that the recommended gate rejects and this one keeps",
    ).toBeGreaterThan(0);

    /**
     * ⚠⚠ **And NOT every end that reaches a true vertex may be kept, which is
     * the half that makes this a gate rather than a pass-through.** One end of
     * this fixture sits at `(2.31, 1.92, 1.92)` with its normals 54° apart —
     * `normalAlignment` 8.07e-1 — and Newton nevertheless converges from it
     * onto a real branch point **2.80 away, 36 march-steps**. That is the
     * basin-of-attraction failure in the shipping path: the answer is a
     * basin of attraction rather than a topological fact, and `nearlyTangent`
     * is what stops `pairEnds` asking the question there.
     */
    const wanderers = long.filter((e) => !nearlyTangent({ normalAlignment: e.alignment, frameCollapse: e.frameCollapse }));
    expect(wanderers.length, "a far-crossing end exists on this fixture").toBeGreaterThan(0);
    expect(Math.min(...wanderers.map((e) => e.alignment)), "and it is nowhere near tangent").toBeGreaterThan(0.5);

    // ⚠ The behaviour all of that is for: both vertices are still found.
    const curves = readEnds(
      longCylinder(r, 10_000, "z", t),
      longCylinder(r, 10_000, "y", t),
      t,
      STEINMETZ_STARTS,
      atPlusMinusR(r),
    ).curves;
    const paired = pairEnds(longCylinder(r, 10_000, "z", t), longCylinder(r, 10_000, "y", t), curves, t);
    expect(paired.ok).toBe(true);
    if (!paired.ok) return;
    expect(paired.value.vertices).toHaveLength(2);
    expect(paired.value.vertices.map((v) => Math.sign(v.point.x)).reduce((a, b) => a + b, 0)).toBe(0);
  });

  /**
   * ⚠⚠ **Both sides of the OTHER predicate, which is the one that IS right.**
   *
   * At a converged point `normalAlignment` is at the arithmetic floor, so the
   * comparison against `frameCollapse` has twelve orders of headroom and the
   * anisotropy above cannot reach it. The impostor is the collapsed-frame
   * case: a sphere's south pole against a cylinder
   * through its centre, where the true angle between the normals is 90° and
   * the collapsed frame reports 3.4e-12.
   */
  it("⚠⚠ frameOutranksAlignment rejects the pole impostor and keeps a real branch point", () => {
    const t = tol(1e-11, 1e-4);
    const S = sphere(5, 0, t);
    const C = cylZAt(2.5, 2.5, -6, 6, t);
    const impostor = degeneracyAt(S, C, 1.0000000000024174, 0, 2, (-5 + 6) / 12);
    expect(impostor.normalAlignment).toBeLessThan(Math.sqrt(Number.EPSILON));
    expect(impostor.frameCollapse).toBeLessThan(1e-15);
    expect(frameOutranksAlignment(impostor), "the FRAME is the degenerate thing").toBe(false);
    expect(normalsAlignAt(S, C, 1.0000000000024174, 0, 2, (-5 + 6) / 12)).toBe(false);

    // The other side: a genuine branch point, solved, still accepted.
    const r = 3;
    const t2 = tol(r * 1e-11, r * 1e-4);
    const A = cylinderZ(r, -2 * r, 2 * r, t2);
    const B = cylinderY(r, -2 * r, 2 * r, t2);
    const start = crossingNear(A, B, { u1: 0.4, v1: 0.5, u2: 0.5, v2: 0.5 }, t2);
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    const bp = branchPointNear(A, B, start.value, t2);
    expect(bp.ok, "vacuity: the solver must reach the vertex at all").toBe(true);
    if (!bp.ok) return;
    const real = degeneracyAt(A, B, bp.value.u1, bp.value.v1, bp.value.u2, bp.value.v2);
    expect(real.normalAlignment).toBeLessThan(1e-10);
    expect(real.frameCollapse).toBeGreaterThan(1e-1);
    expect(frameOutranksAlignment(real), "the ALIGNMENT is the degenerate thing").toBe(true);
    expect(normalsAlignAt(A, B, bp.value.u1, bp.value.v1, bp.value.u2, bp.value.v2)).toBe(true);

    // ⚠ Signed: the decision is the sign of `frameCollapse − 10·alignment`.
    expect(Math.sign(impostor.frameCollapse - 10 * impostor.normalAlignment)).toBe(-1);
    expect(Math.sign(real.frameCollapse - 10 * real.normalAlignment)).toBe(1);
  });

  /**
   * ⚠⚠⚠ **What the stopped-end fix is worth, counted: NINE ends placed where FIVE were,
   * and all four recovered ends are at a true branch point.**
   *
   * Four ends of the Steinmetz traces are not labelled `degeneracy` — three say
   * `patchBoundary` because the vertex at `(+r, 0, 0)` sits on the parameter
   * seam of both cylinders, and one says `crossingLost` because the refiner
   * gave up before the tangent-flip test ran. All four solve, and all four land
   * on `(±r, 0, 0)`.
   */
  it("⚠⚠⚠ the four ends the stop-cause switch discarded are all at a true vertex", () => {
    const r = 3;
    const t = tol(r * 1e-11, r * 1e-4);
    const A = cylinderZ(r, -2 * r, 2 * r, t);
    const B = cylinderY(r, -2 * r, 2 * r, t);
    const { readings, curves } = readEnds(A, B, t, STEINMETZ_STARTS, atPlusMinusR(r));

    const otherCause = readings.filter((e) => e.why !== "degeneracy" && e.solved);
    expect(otherCause.length, "vacuity: the fixture must produce such ends").toBe(4);
    for (const e of otherCause) {
      expect(e.atTrueVertex, `${e.label} (${e.why}) is at a true branch point`).toBe(true);
    }
    expect(new Set(otherCause.map((e) => e.why)), "and not all of one cause").toEqual(
      new Set(["patchBoundary", "crossingLost"]),
    );

    const paired = pairEnds(A, B, curves, t);
    expect(paired.ok).toBe(true);
    if (!paired.ok) return;
    const placed = paired.value.vertices.reduce((n, v) => n + v.ends.length, 0);
    expect(paired.value.vertices).toHaveLength(2);
    expect(placed, "nine ends placed — it was five").toBe(9);

    // ⚠ SIGNED: one vertex on each side of the origin, not two of the same sign.
    const xs = paired.value.vertices.map((v) => Math.sign(v.point.x));
    expect(xs.reduce((a, b) => a + b, 0), "one at +r and one at −r").toBe(0);
    for (const v of paired.value.vertices) {
      expect(Math.abs(v.point.x)).toBeCloseTo(r, 9);
      expect(dist(v.point, { x: Math.sign(v.point.x) * r, y: 0, z: 0 })).toBeLessThan(1e-9);
    }
  });

  /**
   * ⚠⚠ **And the end that must STAY loose keeps the march's own cause.** A cone
   * cut by a plane parallel to a generator is a parabola running off the patch
   * at both ends; there is no branch point anywhere on that pair, and nothing
   * about the new gate may turn `patchBoundary` into a vertex or relabel it.
   */
  it("⚠⚠ a parabola's ends stay loose, named by the march", () => {
    const t = tol(1e-11, 1e-4);
    const C = cone45(9, t);
    const P = plane([0, 0, 4], [1, 0, 1], [0, 1, 0], 12, t);
    const start = crossingNear(C, P, { u1: 0.4, v1: 1.6, u2: 0.5, v2: 0.5 }, t);
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    const curve = traceCrossing(C, P, start.value, t, 400_000);
    expect(curve.ok).toBe(true);
    if (!curve.ok) return;
    expect(curve.value.closed, "vacuity: the fixture must be an OPEN curve").toBe(false);

    const paired = pairEnds(C, P, [curve.value], t);
    expect(paired.ok).toBe(true);
    if (!paired.ok) return;
    expect(paired.value.vertices).toHaveLength(0);
    expect(paired.value.loose.map((l) => l.why)).toEqual(["patchBoundary", "patchBoundary"]);

    // And the reading that decided it, so the margin is visible here too.
    const ends = [curve.value.points[0], curve.value.points[curve.value.points.length - 1]];
    for (const e of ends) {
      const d = degeneracyAt(C, P, e.u1, e.v1, e.u2, e.v2);
      expect(d.normalAlignment).toBeGreaterThan(6e-1);
      expect(nearlyTangent(d)).toBe(false);
    }
  });

  /**
   * ⚠ A control run in the place the instrument actually operates: the two
   * predicates must DISAGREE somewhere, or one of them is redundant and the
   * split above is decoration.
   */
  it("⚠ the two predicates are not the same predicate", () => {
    const r = 3;
    const t = tol(r * 1e-11, r * 1e-4);
    const long = readEnds(
      longCylinder(r, 10_000, "z", t),
      longCylinder(r, 10_000, "y", t),
      t,
      STEINMETZ_STARTS,
      atPlusMinusR(r),
    ).readings;
    expect(long.length, "vacuity").toBeGreaterThan(3);
    const disagree = long.filter((e) => {
      const d = { normalAlignment: e.alignment, frameCollapse: e.frameCollapse };
      return nearlyTangent(d) !== frameOutranksAlignment(d);
    });
    expect(disagree.length, "they disagree on real ends of a real fixture").toBeGreaterThan(0);
  });
});
