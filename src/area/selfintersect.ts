/**
 * Does a loop cross itself?
 *
 * ⚠⚠ **This is not a validity nicety. A self-intersecting loop has no single
 * area** — it has one area under the even-odd rule and a different one under the
 * signed-winding rule, and nothing in the loop says which the author meant.
 * A hatch is filled by even-odd and so never needs a simple boundary; the
 * shoelace sum this kernel measures with is signed. Measured on the two real
 * hatch boundaries in a real architectural drawing:
 *
 *     crossings   loopArea (signed)    what a hatch fills
 *         1              +259.3748      a strictly larger figure
 *         4              -249.2801      ⚠ the SIGN is not even meaningful
 *
 * Both were accepted by `areaBoolean` before this check existed. A negative area
 * returned for a region the user can see filled on screen is the clearest
 * possible statement that the number answers a different question than the one
 * asked.
 *
 * The check is arc-aware because a straight-segment detector is not sufficient
 * here, and the reason is not intuitive: two arcs sharing a vertex lie on two
 * circles that meet TWICE, so a triangle with bulged sides can cross itself
 * where a straight triangle provably cannot. Any low-element-count shortcut
 * reasoned from straight lines is wrong for arcs.
 */
import { edgeEnd, edgeStart, type Loop } from "./area";
import { intersectEdges } from "./intersect";
import type { Tolerance } from "../core/tolerance";
import type { Vec2 } from "../core/vec";

const near = (a: Vec2, b: Vec2, tol: number): boolean =>
  Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol;

/**
 * The distinct points at which a loop meets itself.
 *
 * ⚠ Distinct POINTS, not edge-pair hits. Where three vertices sit at one
 * location six edges pass through it, and every pair reports a hit — so an
 * edge-pair count says 16 for a loop that crosses itself 5 times. The pair count
 * is a fact about how the polyline was encoded; splitting a vertex changes it
 * without changing the drawing. Only the point count is about the geometry.
 */
export function selfIntersections(loop: Loop, tol: Tolerance): Vec2[] {
  const e = loop.edges;
  const n = e.length;
  const eps = tol.modelling;

  /**
   * ⚠⚠ **A FLOOR under the comparison window, in ULPs of the coordinates being
   * compared — not a scaling of the tolerance.**
   *
   * The distinction is the whole point and it is Draft's: a modelling tolerance
   * says *how close is close enough to count*, which is a judgement about the
   * drawing; a floor says *how close two doubles CAN be*, which is a property
   * of the numbers. Only the second may be derived, and only the second is
   * safe — Draft removed a full `EPSILON × scale` tolerance earlier for exactly
   * the harm it causes, merging two genuine crossings 0.002 apart at 1e7.
   *
   * ⚠ Without it, a shared corner stops being recognised as shared once one ULP
   * is wider than the flat window. Measured on this code, sweeping 40 rotations
   * × {5,7,9} sides of a convex polygon, which has no self-intersections at any
   * size:
   *
   *     1e8    0 / 120 misfire
   *     1e9   60 / 120 misfire        ⚠ false self-intersections on a convex shape
   *
   * ⚠⚠ **FOUR is measured, not chosen.** Every false crossing in that sweep sat
   * within **1.38 ULPs** of the corner it belonged to — worst case over 1,077
   * of them, flat from 1e9 to 1e12. So the intersection arithmetic is already
   * as good as doubles allow, and four gives 2.9× headroom over the worst
   * observed. Draft measured 0.99 on their own independent implementation and
   * arrived at the same four.
   *
   * At ordinary scales this changes nothing: at 1e0 four ULPs is 8.9e-16
   * against a flat window of 1e-7, so the flat term dominates until about 1e6.
   */
  const CORNER_ULPS = 4;
  /**
   * ⚠⚠ **The width comes from the LOOP's largest coordinate, not from the
   * points being compared.** Draft got this wrong first, found it, and sent the
   * correction: *the error in placing a point comes from the size of the
   * numbers the computation ran on, not the size of its answer.* A corner near
   * the origin has small coordinates however large the drawing is, so a window
   * scaled to the answer collapses to the flat term exactly where the incoming
   * error is largest.
   *
   * ⚠ I could not reproduce Draft's own case here — a vertex placed on and then
   * beside the origin at every scale to 1e12 stays clean, because this code
   * compares two STORED endpoints that are bit-identical rather than two
   * separately computed ones. The change is made on the reasoning rather than
   * on a reproduction, and it is strictly the more conservative of the two.
   */
  let loopMagnitude = 0;
  for (const edge of loop.edges) {
    const ps =
      edge.kind === "line"
        ? [edge.from, edge.to]
        : [{ x: edge.centre.x + edge.radius, y: edge.centre.y + edge.radius }];
    for (const p of ps) {
      loopMagnitude = Math.max(loopMagnitude, Math.abs(p.x), Math.abs(p.y));
    }
  }
  const CORNER_WINDOW = Math.max(eps * 100, loopMagnitude * Number.EPSILON * CORNER_ULPS);
  const window = (): number => CORNER_WINDOW;
  const found: Vec2[] = [];

  /**
   * ⚠⚠ **A broad phase, and its boxes must contain the CURVE, not its ends.**
   *
   * Every pair is O(n^2), and measured that is 3 ms at 50 edges, 136 ms at
   * 1,600 and 551 ms at 3,200 — on a check that now runs on every `areaBoolean`
   * call. Sorting by x-extent and testing only against an active set makes it
   * near-linear for the loops a drawing actually contains.
   *
   * ⚠ The trap, which Draft's session hit and reported: for an arc it is
   * tempting to use the box of its CHORD. That is not sound. A semicircle
   * bulges a full radius past the line joining its ends, so two arcs can cross
   * while their chords share no x at all — the sweep never compares them and
   * reports a clean loop. **A broad phase that skips a pair is indistinguishable
   * from a pair that does not intersect**: it fails silently, in the direction
   * that looks fine, and no fixture built from polygons can tell.
   *
   * So an arc's interval is `centre.x ± radius` — the whole circle. Loose, and
   * loose is the safe side. `test/area/selfintersect.test.ts` pins the broad
   * phase against brute force over the real corpus rather than trusting this.
   */
  const lo = new Float64Array(n);
  const hi = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const edge = e[i];
    if (edge.kind === "arc") {
      lo[i] = edge.centre.x - edge.radius;
      hi[i] = edge.centre.x + edge.radius;
    } else {
      lo[i] = Math.min(edge.from.x, edge.to.x);
      hi[i] = Math.max(edge.from.x, edge.to.x);
    }
    /**
     * ⚠⚠ A margin, and it is **deliberately not covered by a test** — recorded
     * here rather than left as a survivor nobody explained.
     *
     * `tools/mutate.mjs` removes it and nothing fails. That is not a gap in the
     * tests; it is a fact about two constants. `intersectEdges` reports contact
     * out to about `tol.modelling` and no further — measured, 1e-9 finds a
     * crossing and 1e-8 finds none — while the shared-vertex filter below uses
     * `eps * 100`, a hundred times wider. So a line pair the margin could
     * rescue has to be disjoint in x AND in contact, which puts the contact at
     * their facing endpoints, which the shared filter then discards anyway.
     * Arcs never reach the question: their interval is the whole circle.
     *
     * ⚠ It stays because the argument depends on that 100:1 ratio holding, and
     * nothing enforces it. If `intersectEdges` ever widens, or the shared window
     * narrows, this is the line that keeps the sweep sound — and the failure it
     * prevents is the silent one: **a pair the broad phase skips is
     * indistinguishable from a pair that does not intersect.**
     *
     * The mutant is expected to survive. If it is ever KILLED, the ratio has
     * changed and this comment is what needs revisiting.
     */
    // ⚠ The broad phase widens by the same floor. Widening only ever admits
    // more candidate pairs to the exact test, so it cannot create a crossing —
    // but under-widening at scale can hide one.
    const pad = CORNER_WINDOW;
    lo[i] -= pad;
    hi[i] += pad;
  }
  const order = Array.from({ length: n }, (_, i) => i).sort((p, q) => lo[p] - lo[q]);

  const pairs: [number, number][] = [];
  const active: number[] = [];
  for (const i of order) {
    // Retire everything that ends before this one begins.
    for (let a = active.length - 1; a >= 0; a--) {
      if (hi[active[a]] < lo[i]) active.splice(a, 1);
    }
    for (const j of active) pairs.push(i < j ? [i, j] : [j, i]);
    active.push(i);
  }

  for (const [i, k] of pairs) {
    {
      /**
       * ⚠ Adjacent edges are filtered by DISTANCE from the vertex they share,
       * not skipped as a pair. Skipping the pair passes every straight-line
       * test — and misses a real case: an arc with a large bulge leaves a
       * vertex, curls most of the way round, and re-crosses the neighbour it
       * just left, at a point nowhere near their shared end.
       *
       * ⚠⚠ The shared vertices are found by COMPARING ENDPOINTS, not by
       * reasoning about indices. Index arithmetic gets a two-edge loop wrong:
       * a lens is edges 0 and 1, which are adjacent at BOTH ends, and any rule
       * that names one shared vertex reports the other as a crossing. Every
       * arc-arc case in the case set is a lens, and all of them failed that
       * way before this was written by intersection instead of by position.
       */
      const ends = [edgeStart(e[i]), edgeEnd(e[i])];
      const shared: Vec2[] = [edgeStart(e[k]), edgeEnd(e[k])].filter((p) =>
        ends.some((q) => near(p, q, window())),
      );

      for (const c of intersectEdges(e[i], e[k], tol)) {
        if (shared.some((s) => near(c.point, s, window()))) continue;
        /**
         * ⚠ Non-adjacent edges that merely TOUCH are kept, not discarded. A
         * tangential contact splits the interior exactly as a transversal
         * crossing does for the even-odd rule, so it carries the same ambiguity
         * about which area was meant.
         */
        if (!found.some((p) => near(p, c.point, window()))) found.push(c.point);
      }
    }
  }
  return found;
}

/**
 * The same question for a straight-sided polygon given as points.
 *
 * ⚠ Built as line edges and passed to `selfIntersections` rather than given its
 * own loop over pairs. Two implementations of "does this cross itself" is two
 * places for the adjacency rule to be subtly different, and the adjacency rule
 * is the part that was wrong the first time.
 */
export function polygonSelfIntersects(points: readonly Vec2[], tol: Tolerance): boolean {
  if (points.length < 3) return false;
  const edges = points.map((p, i) => ({
    kind: "line" as const,
    from: p,
    to: points[(i + 1) % points.length],
  }));
  return selfIntersections({ edges }, tol).length > 0;
}
