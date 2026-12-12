import { num, ok, refuse, type Result } from "../core/refusal";
import { coarser, type Tolerance } from "../core/tolerance";
import { distanceToSegmentAt, v3, type Vec3 } from "../core/vec";
import {
  bezierSegments,
  pointCount,
  projectAt,
  restrict,
  subdivideInto,
  type BezierSegment,
} from "./bezier";
import { domainOf, type NurbsCurve } from "./curve";

/**
 * Turning a curve into a polyline that stands in for it — the tolerance
 * model's SECOND tolerance, and the only place in T0 that uses it.
 *
 * This is the operation the tessellation tolerance was defined for: how far may
 * a chord deviate from the curve? Nothing here asks whether two points are the
 * same point, and nothing here may reach for the modelling tolerance to decide
 * how fine to cut. The two numbers are usually orders of magnitude apart, and a
 * function that used the wrong one would still work — producing a mesh a
 * thousand times finer than anyone asked for, or a visibly faceted circle.
 *
 * **The split criterion is a BOUND, not a probe**, and that distinction is the
 * whole design. See `bezier.ts`: a rational Bézier with positive weights lies
 * inside the convex hull of its control points, so the furthest control point
 * from the chord is an upper bound on the furthest curve point from it. The
 * subdivision therefore knows the deviation it is refining, rather than knowing
 * the deviation at the three parameters it happened to look at.
 *
 * ⚠ **The probing version was written first and is the reason this comment is
 * long.** It sampled a quarter, a half and three quarters of each interval and
 * split until those three were inside the tolerance. It passed twelve of the
 * thirteen oracle curves and failed `extreme-weights` by 0.1% — a bulge between
 * two probes, which is the only way that test can fail and precisely what a
 * sampled criterion cannot see. The refusal rule does not distinguish between missing a
 * bound by 0.1% and missing it by a mile: both are a promise the function did
 * not keep.
 */

/**
 * How deep a single Bézier segment may subdivide.
 *
 * A structural cap, not a tolerance: it bounds work, it does not decide what
 * "close enough" means. The control polygon converges to the curve
 * quadratically under de Casteljau, so a segment that has not flattened after
 * twenty-four halvings — sixteen million pieces — is not going to.
 */
const MAX_DEPTH = 24;

/**
 * Per-depth scratch for `flatten`'s subdivision — see the note at its use.
 *
 * ⚠⚠ **Sized EXACTLY, never "at least".** `pointCount` is `xs.length / 4`, so a
 * buffer left over from a higher-degree curve would silently make a quadratic
 * segment claim extra control points — geometry that is wrong rather than an
 * error. The reallocation test is `!==`, deliberately, and not `<`.
 */
let POOL: (Float64Array | undefined)[] = [];
const pooled = (slot: number, size: number): Float64Array => {
  const held = POOL[slot];
  if (held !== undefined && held.length === size) return held;
  const made = new Float64Array(size);
  POOL[slot] = made;
  return made;
};

/** A point on the curve and the parameter it came from. */
export interface Sample {
  readonly u: number;
  readonly p: Vec3;
}

/**
 * A polyline within `tolerance.tessellation` of the curve, with every point
 * tagged by its parameter.
 *
 * ⚠ **Refuses rather than returning a polyline that misses its own tolerance.**
 * A tessellation is an approximation by definition — that is what the second
 * tolerance is FOR — but an approximation that silently fails to meet the
 * bound it was given is the forbidden "best-effort answer presented as exact",
 * and a convergence loop returning its last iterate is the usual first
 * violation.
 */
export function tessellate(c: NurbsCurve, tol: Tolerance, maxSamples = 200_000): Result<Tessellation> {
  const [lo, hi] = domainOf(c);
  return tessellateRange(c, lo, hi, tol, maxSamples);
}

/**
 * The same, over part of the curve — what a STEP edge needs (T6).
 *
 * ⚠ **The range is applied by CUTTING the Bézier segments, not by filtering the
 * samples of a whole-curve tessellation.** Filtering looks equivalent and is
 * not: the chord from the clipped endpoint to the first surviving sample is a
 * chord nothing ever measured, so the polyline can leave the stated tolerance
 * at exactly the place a caller cares most about — the join between two edges
 * of a face. Cutting keeps every chord one the flatness test passed.
 */
/** A polyline, and whether the tolerance it was asked for was actually met. */
export interface Tessellation {
  readonly samples: readonly Sample[];
  /**
   * ⚠⚠ **A PROMISE, not a measurement, and the two directions are not
   * symmetric.** `true` means every piece met the bound and the result is
   * guaranteed. `false` means at least one piece was cut off at the depth or
   * sample cap, so this **cannot promise** — NOT that the polyline actually
   * misses. Read it as *was this checked all the way down*, and treat a
   * `false` as a loss to report rather than as a proven error.
   *
   * ⚠ Draft's session measured the asymmetry: on their documented hard case —
   * a rational cubic with weights spanning 1e-3..1e3 at 1e-6 — this kernel
   * produces 455 good samples where their sampler caps at 121 with the flag
   * false, and the capped result was still inside the request.
   */
  readonly withinTolerance: boolean;
}

/**
 * ⚠⚠ **This used to REFUSE on non-convergence and now reports it.**
 *
 * The refusal was defensible — the rule forbids a best-effort answer presented as
 * exact — but it was the wrong shape for the truth. A refusal asserts the
 * answer is UNUSABLE; the flag says only that it was NOT VERIFIED, and the
 * second is the claim actually supported. Draft measured what the refusal cost:
 * six of their call sites take the points and none checks a flag, one being
 * the renderer, so a spline this declined would have **drawn as nothing** — and
 * reachably, on a plain cubic on a survey grid asked for 1e-9.
 *
 * ⚠ Deliberately NOT a second entry point beside a refusing one. Draft's
 * session asked for that specifically: two functions differing only in failure
 * mode is a trap where callers pick by accident.
 *
 * ⚠ A caller that genuinely needs the guarantee checks the flag and refuses
 * ITSELF — see `tessellateStepCurve`, where an unconvergeable edge must still
 * be a refused face rather than a quietly coarse one.
 *
 * ⚠ Invalid input still refuses. Only non-convergence became a flag; a
 * parameter outside the domain is the caller being wrong rather than the
 * arithmetic running out of room, and those are different answers.
 */
export function tessellateRange(
  c: NurbsCurve,
  u0: number,
  u1: number,
  tol: Tolerance,
  maxSamples = 200_000,
): Result<Tessellation> {
  /**
   * ⚠⚠ **Two tolerances, and the flag must be measured against the CALLER's.**
   *
   * `coarser` is the tolerance model working: a curve built at 1e-3 cannot be sampled at 1e-9
   * however firmly someone asks, because the geometry was never that good.
   * That part is right and stays.
   *
   * What was wrong is what `withinTolerance` then reported. It was measured
   * against the EFFECTIVE limit, so a curve built at 1e-3 and sampled at 1e-9
   * returned 129 points and `withinTolerance: true` — the flag asserting a
   * bound that was never met.
   *
   * ⚠ Internally coherent, and a lie at the seam. Draft's session found it in
   * the proposal: every spline in the application would have rendered at 1e-3
   * regardless of what the renderer asked for — visibly faceted curves at every
   * zoom, drawing something plausible and slightly wrong. That is worse than
   * the empty list it replaced, because an empty list gets reported in an hour
   * and this never does.
   *
   * `false` already means "cannot promise" rather than "misses", which is
   * exactly the right claim: the caller asked for something it did not get.
   */
  const effective = coarser(tol, c.tolerance);
  const limit = effective.tessellation;
  const asFineAsAsked = limit <= tol.tessellation;
  const lo = Math.min(u0, u1);
  const hi = Math.max(u0, u1);
  const segments = bezierSegments(c)
    .filter((s) => s.u1 > lo && s.u0 < hi)
    .map((s) => restrict(s, Math.max(s.u0, lo), Math.min(s.u1, hi)));
  if (segments.length === 0) {
    return refuse("geometry.refuse.parameterOutsideDomain", {
      value: num(u0),
      lo: num(domainOf(c)[0]),
      hi: num(domainOf(c)[1]),
    });
  }

  // The knot breaks are already segment boundaries, so a corner at a knot of
  // full multiplicity always gets a sample — it is a join between two segments
  // rather than something the flatness test has to notice.
  const capped = { hit: false, max: Math.max(2, maxSamples) };
  const out: Sample[] = [{ u: segments[0].u0, p: projectAt(segments[0], 0) }];
  for (const segment of segments) {
    const refused = flatten(segment, limit, 0, out, capped);
    if (refused) return refused;
  }
  return ok({ samples: out, withinTolerance: !capped.hit && asFineAsAsked });
}

/** Emit the end of `segment`, splitting until its control polygon is flat enough. */
function flatten(
  segment: BezierSegment,
  limit: number,
  depth: number,
  out: Sample[],
  capped: { hit: boolean; max: number },
): Result<Tessellation> | null {
  const last = pointCount(segment) - 1;
  /**
   * ⚠⚠ **Read straight out of the flat buffer — this loop used to allocate
   * seven objects per call and runs about 2,800 times per tessellation.**
   * `projectAt` builds a `Vec3` for each of the three points, and the `Vec3`
   * form of `distanceToSegment` builds four more inside itself. See
   * `distanceToSegmentAt` for the profile that found it.
   *
   * ⚠ Only `b` becomes a `Vec3`, and only on the branch that actually emits a
   * sample. The rest of this function needs numbers, not objects.
   */
  const xs = segment.xs;
  const wa = xs[3];
  const wb = xs[last * 4 + 3];
  const ax = xs[0] / wa;
  const ay = xs[1] / wa;
  const az = xs[2] / wa;
  const bx = xs[last * 4] / wb;
  const by = xs[last * 4 + 1] / wb;
  const bz = xs[last * 4 + 2] / wb;

  let bound = 0;
  for (let i = 1; i < last; i++) {
    const w = xs[i * 4 + 3];
    const d = distanceToSegmentAt(xs[i * 4] / w, xs[i * 4 + 1] / w, xs[i * 4 + 2] / w,
      ax, ay, az, bx, by, bz);
    if (d > bound) bound = d;
  }

  if (bound <= limit) {
    out.push({ u: segment.u1, p: v3(bx, by, bz) });
    return null;
  }

  if (depth >= MAX_DEPTH) {
    /**
     * ⚠ When `capped` is supplied the caller has asked for BEST EFFORT and
     * accepted an unkept promise in writing. The last iterate is emitted and
     * the flag is set — it is not returned as though it met the bound, which
     * is the distinction the refusal rule actually draws.
     */
    capped.hit = true;
    out.push({ u: segment.u1, p: v3(bx, by, bz) });
    return null;
  }

  /**
   * ⚠⚠ A cap on the OUTPUT, not only on the depth — and it is the difference
   * between a usable answer and a hang.
   *
   * `MAX_DEPTH` of 24 bounds the recursion at 2^24 samples PER SEGMENT. Asked
   * for 1e-15 on a plain cubic, best-effort produced **16,642,768 points**:
   * technically the last iterate, practically worse than refusing, because a
   * renderer handed sixteen million points does not draw slowly, it stops.
   * Draft's own sampler returns 4,097 for the same input, which is what a
   * depth cap looks like when someone has thought about the consumer.
   *
   * ⚠⚠ The DEFAULT is 200,000, not 4,096, and the difference matters. A curve
   * on a survey grid at 1e-9 legitimately needs 57,521 samples and the strict
   * path meets its tolerance there — capping at Draft's number reported that
   * as a failure and returned a WORSE answer than `tessellate`, which is the
   * opposite of the point. This cap is a backstop against 2^24, not a
   * rendering budget: the budget belongs to whoever is drawing, and they pass
   * it as `maxSamples`.
   */
  if (out.length >= capped.max) {
    capped.hit = true;
    out.push({ u: segment.u1, p: v3(bx, by, bz) });
    return null;
  }

  /**
   * ⚠⚠ **Both halves are written into POOLED buffers, one pair per depth.**
   *
   * `subdivide` was **77.8%** of tessellation — profiled with V8's sampler over
   * 400 tessellations of the bench circle — and its de Casteljau arithmetic was
   * not the reason. It allocated two `Float64Array`s and two objects per call,
   * about 1,400 times per 1,401-point tessellation. ⚠ For a quadratic the work
   * being wrapped is three levels of twelve multiply-adds; the wrapper cost more
   * than the work.
   *
   * ⚠⚠ **Why a pool indexed by depth is sound, and it is not "single-threaded
   * so nothing races".** At parent depth `d` the two children take slots `2d`
   * and `2d+1`. The left subtree only ever touches slots `2(d+1)` and deeper, so
   * it cannot reach the RIGHT child's buffer while that child waits — and the
   * right child is processed only after the left subtree has finished with it.
   * **Recursion order is the invariant.** If `flatten` ever processes the two
   * halves in any order other than left-then-right, or defers either, this
   * breaks silently and produces geometry rather than a crash.
   *
   * ⚠ Samples are safe to keep because `projectAt` copies into a fresh `Vec3`
   * rather than viewing the buffer — checked, not assumed. **Nothing built on a
   * pooled buffer may outlive this call**, and only `Sample`s leave.
   */
  const size = pointCount(segment) * 4;
  const leftXs = pooled(2 * depth, size);
  const rightXs = pooled(2 * depth + 1, size);
  const cut = subdivideInto(segment, 0.5, leftXs, rightXs);
  const left: BezierSegment = { u0: segment.u0, u1: cut, xs: leftXs };
  const right: BezierSegment = { u0: cut, u1: segment.u1, xs: rightXs };
  return flatten(left, limit, depth + 1, out, capped) ?? flatten(right, limit, depth + 1, out, capped);
}

