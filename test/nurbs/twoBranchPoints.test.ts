import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { v3, type Vec3 } from "../../src/core/vec";
import { nurbsSurface } from "../../src/nurbs/surface";
import { crossingNear } from "../../src/nurbs/intersect3";
import { branchPointNear } from "../../src/nurbs/branchPoint";
import { traceCrossing } from "../../src/nurbs/traceCrossing";

const W = Math.SQRT1_2;
const RING = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]];
const RING_W = RING.map((_, i) => (i % 2 === 1 ? W : 1));
const RING_KNOTS = [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4];

const build = (input: Parameters<typeof nurbsSurface>[0], t: ReturnType<typeof tol>) => {
  const s = nurbsSurface(input, t);
  if (!s.ok) throw new Error(`fixture: ${s.refusal.key}`);
  return s.value;
};
const tol = (m = 3e-11, tess = 3e-4) => {
  const t = tolerance(m, tess);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/** A cylinder about z, offset along x — so its Steinmetz vertex moves with it. */
const cylZ = (r: number, dx: number, t: ReturnType<typeof tol>) =>
  build(
    {
      degreeU: 2,
      degreeV: 1,
      controls: RING.map(([a, b]) => [
        v3(a * r + dx, b * r, -2 * r),
        v3(a * r + dx, b * r, 2 * r),
      ]),
      weights: RING.map((_, i) => [RING_W[i], RING_W[i]]),
      knotsU: RING_KNOTS,
      knotsV: [0, 0, 1, 1],
    },
    t,
  );

/** The matching cylinder about y, offset the same way. */
const cylY = (r: number, dx: number, t: ReturnType<typeof tol>) =>
  build(
    {
      degreeU: 2,
      degreeV: 1,
      controls: RING.map(([a, c]) => [
        v3(a * r + dx, -2 * r, c * r),
        v3(a * r + dx, 2 * r, c * r),
      ]),
      weights: RING.map((_, i) => [RING_W[i], RING_W[i]]),
      knotsU: RING_KNOTS,
      knotsV: [0, 0, 1, 1],
    },
    t,
  );

/** Solve the branch point of one cylinder pair, independently of any other. */
const vertexOf = (r: number, dx: number, t: ReturnType<typeof tol>): Vec3 => {
  const A = cylZ(r, dx, t);
  const B = cylY(r, dx, t);
  const start = crossingNear(A, B, { u1: 0.2, v1: 0.5, u2: 0.2, v2: 0.5 }, t);
  if (!start.ok) throw new Error(`no start: ${start.refusal.key}`);
  const bp = branchPointNear(A, B, start.value, t);
  if (!bp.ok) throw new Error(`no branch point: ${bp.refusal.key}`);
  return bp.value.point;
};

/**
 * ⚠⚠ **TWO GENUINELY DISTINCT BRANCH POINTS, CLOSER TOGETHER THAN THE TRACER'S
 * OWN GAP — the case Draft named as the one a proximity scheme cannot pass.**
 *
 * Two Steinmetz pairs, the second translated along x by `delta`. Each has a
 * branch point at `(r + dx, 0, 0)`, so the separation is exactly `delta` and
 * can be made as small as wanted. Every vertex is solved from its own pair and
 * **never compared to any other**, which is what identity-by-construction
 * means and what makes this fixture non-trivial.
 *
 * ⚠ The fixture was written BEFORE the pairing implementation, on Draft's
 * instruction, precisely because the metric that will justify that
 * implementation — shells closing, Euler characteristic, positive volume — is
 * satisfied just as well by a wrong answer. Draft's sharpening of the rule:
 * *a remedy that improves the number you were watching is the dangerous kind,
 * because that number is why you chose it.* This is the number nobody watches.
 */
describe("two branch points closer than the gap that would weld them", () => {
  it("solves each vertex exactly, at every separation", () => {
    const t = tol();
    for (const delta of [1e-1, 1e-2, 1e-3, 1e-4]) {
      const a = vertexOf(3, 0, t);
      const b = vertexOf(3, delta, t);
      // Each is at its own (3 + dx, 0, 0), to the solver's floor.
      expect(a.x, `delta=${delta}`).toBeCloseTo(3, 9);
      expect(b.x, `delta=${delta}`).toBeCloseTo(3 + delta, 9);
      expect(Math.hypot(a.y, a.z), `delta=${delta}`).toBeLessThan(1e-9);
      expect(Math.hypot(b.y, b.z), `delta=${delta}`).toBeLessThan(1e-9);
    }
  });

  /**
   * ⚠⚠ **The assertion is IDENTITY, not validity.** Draft's instruction, and
   * the reason is that a weld leaves everything else perfect: the shell still
   * closes, `V − E + F` still comes out right, the volume is still positive.
   * Distinctness is the single property a merge destroys, and it is checkable
   * without reference to any distance.
   */
  it("⚠⚠ keeps them DISTINCT at a separation far below the tracer's reach", () => {
    const t = tol();
    const delta = 1e-4;

    // How far the marched curve stops short here — the only defensible bound a
    // weld could use, and it is 300× the separation.
    const A = cylZ(3, 0, t);
    const B = cylY(3, 0, t);
    const start = crossingNear(A, B, { u1: 0.4, v1: 0.5, u2: 0.5, v2: 0.5 }, t);
    if (!start.ok) throw new Error("no start");
    const curve = traceCrossing(A, B, start.value, t, 400_000);
    if (!curve.ok) throw new Error(curve.refusal.key);
    const reach = Math.max(curve.value.reach.first, curve.value.reach.last);
    expect(reach, "the tracer's gap must exceed the separation, or this proves nothing").toBeGreaterThan(delta);

    const a = vertexOf(3, 0, t);
    const b = vertexOf(3, delta, t);
    expect(a.x).not.toBe(b.x);
    expect(Math.abs(a.x - b.x)).toBeCloseTo(delta, 9);
  });

  /**
   * ⚠⚠ **What solving the branch point did NOT do: it did not remove the
   * tolerance from pairing. It moved it seven orders, from unanswerable to
   * answerable.**
   *
   * The hope was identity by construction end to end — solve each end, and
   * ends that belong to one vertex ARE one vertex with nothing compared.
   * Measured on the Steinmetz edge, tracing from eight starts and solving every
   * `degeneracy` end: four ends approaching the SAME branch point at `x = −3`
   * converge to
   *
   *     u1 = 1.999999999996
   *     u1 = 1.999999999996
   *     u1 = 2.000000000005
   *     u1 = 2.000000000000
   *
   * — agreeing to about 1e-11 and **not identical**. Grouping by exact equality
   * gives five vertices where the geometry has two.
   *
   * ⚠ So a comparison is still needed, and a comparison is a threshold. What
   * changed is which question it answers:
   *
   *     before   bridge a gap of ~0.025, arbitrary within a bound, following
   *              neither scale nor tolerance — on a 10 mm part that is a fillet
   *     after    separate solver noise at 1e-11 from real feature separation
   *
   * The fixture above puts two genuine vertices 1e-4 apart, which is seven
   * orders above the noise. That is a threshold anyone can defend, where the
   * first was one nobody could.
   *
   * ⚠⚠ It is NOT the tolerance-free result the design aimed at, and saying so
   * matters more than the improvement. A genuinely identity-based pairing would
   * solve each branch point ONCE per surface pair and have ends reference it,
   * rather than solving per end and grouping afterwards — which needs branch
   * points ENUMERATED rather than approached, and that is not built.
   */
  it("⚠ records that solving moved the tolerance rather than removing it", () => {
    const t = tol();
    // Two vertices 1e-4 apart — seven orders above the 1e-11 the solver
    // reproduces the SAME vertex to, which is the margin the claim rests on.
    const a = vertexOf(3, 0, t);
    const b = vertexOf(3, 1e-4, t);
    expect(Math.abs(a.x - b.x)).toBeGreaterThan(1e-5);

    // And the same vertex, reached from two different starting parameters,
    // agrees far below that separation without being identical.
    const A = cylZ(3, 0, t);
    const B = cylY(3, 0, t);
    const solved: number[] = [];
    for (const u of [0.2, 0.4, 0.7]) {
      const start = crossingNear(A, B, { u1: u, v1: 0.5, u2: 0.5, v2: 0.5 }, t);
      if (!start.ok) continue;
      const curve = traceCrossing(A, B, start.value, t, 400_000);
      if (!curve.ok) continue;
      const pts = curve.value.points;
      const ends = [
        { p: pts[0], why: curve.value.stoppedBecause.first },
        { p: pts[pts.length - 1], why: curve.value.stoppedBecause.last },
      ];
      for (const { p, why } of ends) {
        if (why !== "degeneracy") continue;
        const bp = branchPointNear(A, B, p, t);
        if (bp.ok && bp.value.point.x < 0) solved.push(bp.value.u1);
      }
    }
    expect(solved.length, "the sweep must reach the same vertex more than once").toBeGreaterThan(1);
    const spread = Math.max(...solved) - Math.min(...solved);
    expect(spread, "the same vertex is not reproduced bit-for-bit").toBeGreaterThan(0);
    expect(spread, "but it is reproduced far below any real separation").toBeLessThan(1e-8);
  });

  /**
   * ⚠⚠ **The straw, kept rather than deleted.** Draft's plan was to write
   * weld-by-distance, prove the fixture kills it, then delete it — so that a
   * green-on-day-one regression guard is "measured to discriminate" rather than
   * "passes trivially".
   *
   * ⚠ Kept as a local function instead, because a kill recorded only in a
   * commit message is a claim, and this repository has spent a week learning
   * what an unrechecked claim is worth. It is twelve lines, local to this test,
   * exported nowhere, and it makes the discrimination reproducible on every run
   * rather than once.
   *
   * The threshold it is given is the tracer's own `reach` — the most defensible
   * number a weld could possibly use, not a strawman constant. It still merges
   * two vertices that are 300× closer to each other than that bound.
   */
  it("⚠⚠ and a weld-by-distance MERGES them, which is why there is no weld", () => {
    const t = tol();
    const delta = 1e-4;

    /**
     * ⚠⚠ **NOT A UTILITY. This is the thing the fixture exists to refute, kept
     * so that the refutation runs.**
     *
     * It is deliberately local, exported nowhere, and must never be lifted out
     * of this file or called by anything. Its only job is to be wrong on the
     * case below, on every run, so that "a proximity scheme cannot pass this"
     * is a reproduced fact rather than a sentence in a commit message.
     */
    const weld = (points: readonly Vec3[], within: number): Vec3[] => {
      const kept: Vec3[] = [];
      for (const p of points) {
        const near = kept.find(
          (q) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) <= within,
        );
        if (near === undefined) kept.push(p);
      }
      return kept;
    };

    const vertices = [vertexOf(3, 0, t), vertexOf(3, delta, t)];

    // Sanity: the straw is not broken — at a threshold below the separation it
    // keeps both, so what follows is about the separation and not about the
    // straw failing to run.
    expect(weld(vertices, delta / 2)).toHaveLength(2);

    // And with the only bound a weld could justify, it destroys them.
    const A = cylZ(3, 0, t);
    const B = cylY(3, 0, t);
    const start = crossingNear(A, B, { u1: 0.4, v1: 0.5, u2: 0.5, v2: 0.5 }, t);
    if (!start.ok) throw new Error("no start");
    const curve = traceCrossing(A, B, start.value, t, 400_000);
    if (!curve.ok) throw new Error(curve.refusal.key);
    const reach = Math.max(curve.value.reach.first, curve.value.reach.last);

    expect(weld(vertices, reach), "the straw merges two distinct vertices").toHaveLength(1);

    // ⚠ And solving keeps them apart at the same separation, using no threshold
    // at all. That is the difference the fixture exists to show.
    expect(vertices[0].x).not.toBe(vertices[1].x);
  });
});
