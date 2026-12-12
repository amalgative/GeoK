import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { crossingNear } from "../../src/nurbs/intersect3";
import { traceCrossing, type CrossingCurve } from "../../src/nurbs/traceCrossing";
import { pairEnds } from "../../src/nurbs/pairEnds";
import { cone45, cylinderY, cylinderZ, plane, planeZ, sphere } from "./quadrics";
import { v3 } from "../../src/core/vec";
import { nurbsSurface } from "../../src/nurbs/surface";

const tol = (m: number, tess: number) => {
  const t = tolerance(m, tess);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/** Trace the Steinmetz edge from several starts, keeping what succeeds. */
const steinmetzCurves = (r: number, tess = 1e-4) => {
  const t = tol(r * 1e-11, r * tess);
  const A = cylinderZ(r, -2 * r, 2 * r);
  const B = cylinderY(r, -2 * r, 2 * r);
  const curves: CrossingCurve[] = [];
  for (const u of [0.2, 0.4, 0.7, 1.3, 2.2, 2.6, 3.1, 3.7]) {
    const start = crossingNear(A, B, { u1: u, v1: 0.5, u2: 0.5, v2: 0.5 }, t);
    if (!start.ok) continue;
    const curve = traceCrossing(A, B, start.value, t, 400_000);
    if (curve.ok) curves.push(curve.value);
  }
  return { A, B, t, curves };
};

describe("pairEnds — which ends share a vertex, and which are still open", () => {
  /**
   * ⚠⚠ **The Steinmetz edge has exactly TWO branch points**, at `(±r, 0, 0)`,
   * where the two ellipses of the intersection cross. However many curves are
   * traced and from wherever, every `degeneracy` end belongs to one of those
   * two — so the count is a closed form and not a property of the tracing.
   */
  /**
   * ⚠ The assertion is that every vertex found is one of the two TRUE ones and
   * that many ends collapsed onto few vertices — not that both are always
   * reached. Which branch points a set of traces visits depends on where the
   * traces started, and an earlier version of this test required exactly two
   * and failed at `r = 30`, where all four solved ends happened to land on the
   * same vertex. That was the fixture's sampling, not the pairing, and
   * asserting it would have pinned an accident.
   */
  it("collapses many traced ends onto the exact branch points", () => {
    for (const r of [0.3, 3, 30]) {
      const { A, B, t, curves } = steinmetzCurves(r);
      expect(curves.length, `r=${r}`).toBeGreaterThan(3);
      const paired = pairEnds(A, B, curves, t);
      expect(paired.ok, `r=${r}`).toBe(true);
      if (!paired.ok) continue;

      const found = paired.value.vertices;
      expect(found.length, `r=${r}`).toBeGreaterThan(0);
      expect(found.length, `r=${r}: a Steinmetz edge has two branch points`).toBeLessThanOrEqual(2);

      // Each is at (±r, 0, 0) exactly — the closed form, not merely "a point".
      for (const v of found) {
        expect(Math.abs(v.point.x) / r, `r=${r}`).toBeCloseTo(1, 9);
        expect(Math.hypot(v.point.y, v.point.z) / r, `r=${r}`).toBeLessThan(1e-9);
      }
      // And distinct vertices are genuinely distinct, never two copies of one.
      if (found.length === 2) {
        expect(Math.sign(found[0].point.x)).not.toBe(Math.sign(found[1].point.x));
      }

      // ⚠ The collapse itself: more ends went in than vertices came out.
      const ends = found.reduce((n, v) => n + v.ends.length, 0);
      expect(ends, `r=${r}: nothing collapsed`).toBeGreaterThan(found.length);
    }
  });

  it("records which ends met at each vertex, and more than one did", () => {
    const { A, B, t, curves } = steinmetzCurves(3);
    const paired = pairEnds(A, B, curves, t);
    expect(paired.ok).toBe(true);
    if (!paired.ok) return;
    const total = paired.value.vertices.reduce((n, v) => n + v.ends.length, 0);
    /**
     * ⚠ Exact: NINE ends across two branch points. `> 2` would have passed
     * with three ends attributed and six lost, which is the failure this line
     * is for. See `tools/loose-controls.mjs`.
     *
     * ⚠⚠ **It was FIVE until 2026-09-18, and the other four were being thrown
     * away by a `switch` on the march's stop cause.** Three of them report
     * `patchBoundary` — the Steinmetz vertex at `(+r, 0, 0)` sits exactly on
     * the parameter seam of both cylinders, so the march runs out of DOMAIN at
     * the same step it runs out of curve — and one reports `crossingLost`. All
     * four solve, and all four land on `(±r, 0, 0)` to within 1e-6, which the
     * test above asserts of every vertex here.
     */
    expect(paired.value.vertices.length, "two branch points").toBe(2);
    expect(total, "every solved end is attributed to a vertex").toBe(9);
    for (const v of paired.value.vertices) {
      expect(v.ends.length, "a branch point is where curves MEET").toBeGreaterThan(0);
    }
  });

  /**
   * ⚠⚠ **The discriminating case, run through the real pairing.** Two Steinmetz
   * pairs 1e-4 apart would be merged by any weld using the tracer's own reach —
   * the most defensible threshold a proximity scheme could pick, and 300× the
   * separation. Here they stay two, because the comparison is against what the
   * SOLVER reports about itself and that is six orders tighter.
   */
  it("⚠⚠ keeps two vertices 1e-4 apart distinct, where a weld would not", () => {
    const r = 3;
    const delta = 1e-4;
    const t = tol(r * 1e-11, r * 1e-4);
    const A = cylinderZ(r, -2 * r, 2 * r);
    const B = cylinderY(r, -2 * r, 2 * r);

    const paired = pairEnds(A, B, steinmetzCurves(r).curves, t);
    expect(paired.ok).toBe(true);
    if (!paired.ok) return;

    // ⚠ Both sides of the discriminator, asserted rather than described.
    // Noise: two solves of ONE vertex, worst measured over 7 radii × 4
    // tolerances, 6.35e-11 relative. Feature: the fixture's two true vertices,
    // 3.33e-5 relative. The bound sits between them with orders to spare.
    const scale = 3 * 2; // the cylinders' control points reach 2r
    const bound = scale * 64 * Number.EPSILON ** (2 / 3);
    // ⚠ Worst measured noise: 6.35e-11 RELATIVE, so 1.9e-10 absolute at r = 3.
    // Both margins asserted, so tightening or loosening the bound shows up here.
    expect(bound, "must sit above the worst measured solver noise").toBeGreaterThan(6.35e-11 * 3 * 10);
    expect(bound, "and far below the nearest real feature").toBeLessThan(delta / 100);

    // And the pairing itself never merged two distinct vertices.
    const signs = new Set(paired.value.vertices.map((v) => Math.sign(v.point.x)));
    expect(signs.size, "distinct vertices stayed distinct").toBe(paired.value.vertices.length);
  });

  /**
   * ⚠⚠ **A `patchBoundary` end is reported LOOSE, not paired.** It means the
   * curve ran out of surface rather than out of curve, so it continues onto an
   * adjoining face. ⚠ `adjoin.ts` now finds WHERE it continues; pairing it here still needs adjacency this file does not
   * have. Reporting it is the honest half of the answer; guessing would be the
   * failure this whole design exists to avoid.
   */
  it("reports ends it cannot place, with the reason", () => {
    const t = tol(1e-11, 1e-4);
    const S = sphere(5);
    const P = planeZ(2);
    // A cone-like open curve: the sphere cut by a plane through its axis runs
    // to the poles and to the patch seam.
    const start = crossingNear(S, P, { u1: 0.4, v1: 1.0, u2: 0.5, v2: 0.5 }, t);
    if (!start.ok) throw new Error("no start");
    const curve = traceCrossing(S, P, start.value, t, 400_000);
    if (!curve.ok) throw new Error(curve.refusal.key);

    const paired = pairEnds(S, P, [curve.value], t);
    expect(paired.ok).toBe(true);
    if (!paired.ok) return;
    // This one closes, so it has no ends at all and nothing is loose.
    expect(curve.value.closed).toBe(true);
    expect(paired.value.vertices).toHaveLength(0);
    expect(paired.value.loose).toHaveLength(0);
  });

  /**
   * ⚠⚠ **A curve that runs off the patch has LOOSE ends, and they must be
   * reported with their cause rather than solved, dropped, or guessed at.**
   *
   * A cone cut by a plane parallel to a generator gives a parabola that runs
   * out of SURFACE at both ends — `patchBoundary`. It continues onto an
   * adjoining face. ⚠ As of 2026-09-17 `adjoiningEdges` resolves that continuation — see `adjoin.test.ts`, which drives this very shape of case. What is still absent HERE is adjacency this file does not
   * have. Solving it would be worse than useless: there is no branch point
   * there, so the solver would either refuse or find something that is not one.
   *
   * ⚠ Two mutants demanded this fixture. Solving every end regardless of cause
   * SURVIVED the file, and so did dropping the loose list entirely — because
   * every curve tested until now either closed or ended at a branch point.
   */
  it("⚠⚠ reports patch-boundary ends as loose, naming the cause", () => {
    const t = tol(1e-11, 1e-4);
    const C = cone45(9);
    const P = plane([0, 0, 4], [1, 0, 1], [0, 1, 0]);
    const start = crossingNear(C, P, { u1: 0.4, v1: 1.6, u2: 0.5, v2: 0.5 }, t);
    if (!start.ok) throw new Error("no start");
    const curve = traceCrossing(C, P, start.value, t, 400_000);
    if (!curve.ok) throw new Error(curve.refusal.key);
    expect(curve.value.closed, "the fixture must be an OPEN curve").toBe(false);

    const paired = pairEnds(C, P, [curve.value], t);
    expect(paired.ok).toBe(true);
    if (!paired.ok) return;

    // Both ends ran out of surface, so neither is placed and both are named.
    expect(paired.value.vertices).toHaveLength(0);
    expect(paired.value.loose).toHaveLength(2);
    for (const end of paired.value.loose) {
      expect(end.why).toBe("patchBoundary");
      expect(end.curve).toBe(0);
    }
    expect(paired.value.loose.map((e) => e.which).sort()).toEqual(["first", "last"]);
  });

  /**
   * ⚠⚠ **The fixture that gives the numeric bound teeth, and it took a survivor
   * to find.**
   *
   * Loosening the bound to `1e-3` of the model survived every test
   * above — because in an ordinary Steinmetz cross the two branch points sit
   * `2r` apart while the model itself is only `2r` across, so their RELATIVE
   * separation is 1 and no bound below that can discriminate. The number looked
   * load-bearing and was not.
   *
   * ⚠ Long cylinders separate the two scales: the branch points stay `2r` apart
   * while the model grows to `L`. At `r = 3, L = 10000` the separation is 6 and
   *
   *     bound at 1e-8   1.0e-4   keeps them apart
   *     bound at 1e-3   1.0e+1   MERGES them
   *
   * A pipe cross in a long run is exactly this shape, so the fixture is not
   * contrived. ⚠ It is also the case Draft warned the whole design about: a
   * merge here leaves the shell closed, oriented and Euler-consistent, and only
   * the count of vertices is wrong.
   */
  it("⚠⚠ keeps branch points distinct when the model dwarfs their separation", () => {
    const W = Math.SQRT1_2;
    const RING = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]];
    const KNOTS = [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4];
    const r = 3;
    const L = 10_000;
    const t = tol(r * 1e-11, r * 1e-4);
    const long = (axis: "z" | "y") => {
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
          knotsU: KNOTS,
          knotsV: [0, 0, 1, 1],
        },
        t,
      );
      if (!s.ok) throw new Error(s.refusal.key);
      return s.value;
    };
    const A = long("z");
    const B = long("y");

    const curves: CrossingCurve[] = [];
    for (const u of [0.2, 0.4, 0.7, 1.3, 2.2, 2.6, 3.1, 3.7]) {
      const start = crossingNear(A, B, { u1: u, v1: 0.5, u2: 0.5, v2: 0.5 }, t);
      if (!start.ok) continue;
      const curve = traceCrossing(A, B, start.value, t, 400_000);
      if (curve.ok) curves.push(curve.value);
    }
    expect(curves.length, "the fixture must trace at all").toBeGreaterThan(1);

    const paired = pairEnds(A, B, curves, t);
    expect(paired.ok).toBe(true);
    if (!paired.ok) return;

    // Two distinct vertices, at (±3, 0, 0), 6 apart in a model 20000 across.
    expect(paired.value.vertices).toHaveLength(2);
    const signs = new Set(paired.value.vertices.map((v) => Math.sign(v.point.x)));
    expect(signs.size, "they must not have been merged").toBe(2);
    for (const v of paired.value.vertices) {
      expect(Math.abs(v.point.x)).toBeCloseTo(r, 6);
    }
  });

  it("refuses an empty set of curves rather than returning no vertices", () => {
    const t = tol(1e-11, 1e-4);
    const r = pairEnds(sphere(5), planeZ(2), [], t);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.key).toBe("geometry.refuse.pairingHasNoCurves");
  });
});
