import { v3, type Vec3 } from "../core/vec";
import { findSpan, knotsOf } from "./basis";
import { domainOf, weightAt, type NurbsCurve } from "./curve";

/**
 * Bézier extraction — turning a NURBS into the pieces it is made of.
 *
 * **Why this exists at all.** A tessellator that decides where to split by
 * PROBING the curve is guessing: it can only report the deviation at the
 * parameters it happened to try, and a bulge between two probes is invisible to
 * it. The first version of `tessellate.ts` probed three points per interval and
 * was caught by its own test on `extreme-weights`, overshooting a 7e-4 bound by
 * 0.1% — a small miss, and exactly the kind a refusal exists for, because the
 * function had promised a bound and delivered a sample.
 *
 * A rational Bézier with positive weights lies inside the CONVEX HULL of its
 * control points: every point on it is `Σ (B_i·w_i / Σ B_j·w_j) · P_i`, whose
 * coefficients are non-negative and sum to one. Distance to a segment is a
 * convex function, so its maximum over a convex hull is attained at a vertex —
 * which makes "the furthest control point from the chord" a genuine upper bound
 * on "the furthest curve point from the chord", not an estimate of it. That is
 * the whole reason this file is here.
 *
 * **Blossoming rather than knot insertion.** The textbook route to Bézier
 * segments is `DecomposeCurve` (The NURBS Book A5.6), which is knot insertion
 * run to full multiplicity and which assumes a CLAMPED knot vector — so an
 * unclamped curve, which this kernel accepts and which `unclamped-uniform-cubic`
 * in the oracle suite is, needs a clamping pass first, and clamping is itself
 * knot insertion plus a trim. Two algorithms and a boundary case.
 *
 * The blossom gets there in one: de Boor's algorithm with a DIFFERENT argument
 * at each stage evaluates the polar form, and the i-th Bézier control point of
 * the segment on `[a, b]` is the blossom at `a` repeated `p − i` times and `b`
 * repeated `i` times. Same recursion, same knot intervals, same proof that none
 * of them is zero-width — see `basis.ts`. No clamping, no special case.
 */

/** A control point in homogeneous coordinates — `(x·w, y·w, z·w, w)`. */
export interface Vec4 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
}

/** One polynomial piece of the curve, and the parameter interval it covers. */
export interface BezierSegment {
  readonly u0: number;
  readonly u1: number;
  /** `degree + 1` homogeneous control points, in Bernstein form over `[u0, u1]`. */
  /**
   * `4 × (degree + 1)` doubles — `x, y, z, w` per point, in Bernstein form.
   *
   * ⚠⚠ **Flat, not `Vec4[]`, and the reason is measured.** These segments are
   * cached per curve, and a real drawing holds thousands of curves at once:
   *
   *     34.6 controls/curve -> 31.3 segments, 125 points
   *     190 bytes per cached point, against 32 bytes of actual numbers
   *     24 KB per curve; 159 MB across one 6,740-spline drawing
   *
   * Six times the data in V8 object headers. One `Float64Array` per segment
   * holds the same numbers in 32 bytes each.
   *
   * ⚠ Read with `pointAt4` and `projectAt`. Indexing `xs` by hand is how the
   * stride gets wrong somewhere that still produces plausible geometry.
   */
  readonly xs: Float64Array;
}

export const project = (p: Vec4): Vec3 => v3(p.x / p.w, p.y / p.w, p.z / p.w);

/** How many control points a segment carries. */
export const pointCount = (s: BezierSegment): number => s.xs.length / 4;

/** Control point `i` as a `Vec4`. ⚠ Allocates — for callers that need the object. */
export const pointAt4 = (s: BezierSegment, i: number): Vec4 =>
  ({ x: s.xs[i * 4], y: s.xs[i * 4 + 1], z: s.xs[i * 4 + 2], w: s.xs[i * 4 + 3] });

/**
 * Control point `i`, projected out of homogeneous coordinates.
 *
 * ⚠ One allocation instead of two — the whole point of the flat form is that
 * the intermediate `Vec4` never has to exist.
 */
export const projectAt = (s: BezierSegment, i: number): Vec3 => {
  const o = i * 4;
  const w = s.xs[o + 3];
  return v3(s.xs[o] / w, s.xs[o + 1] / w, s.xs[o + 2] / w);
};

const lerp4 = (a: Vec4, b: Vec4, t: number): Vec4 => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
  z: a.z + (b.z - a.z) * t,
  w: a.w + (b.w - a.w) * t,
});

/**
 * The blossom of the curve on `span`, at `args` — `degree` arguments.
 *
 * De Boor's algorithm, with `args[r - 1]` where the evaluation form has `u`.
 * Passing the same value for every argument gives back ordinary evaluation,
 * which is the sense in which this is a generalisation rather than a different
 * algorithm. The blossom is symmetric in its arguments, so their order does not
 * matter and the caller need not sort the `a`s before the `b`s.
 */
function blossom(c: NurbsCurve, span: number, args: readonly number[]): Vec4 {
  const p = c.degree;
  const d: Vec4[] = [];
  for (let j = 0; j <= p; j++) {
    const i = j + span - p;
    const w = weightAt(c, i);
    const ctl = c.controls[i];
    d.push({ x: ctl.x * w, y: ctl.y * w, z: ctl.z * w, w });
  }

  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const i = j + span - p;
      const lo = c.knots[i];
      const hi = c.knots[i + p - r + 1];
      d[j] = lerp4(d[j - 1], d[j], (args[r - 1] - lo) / (hi - lo));
    }
  }
  return d[p];
}

/**
 * The curve as a list of Bézier segments, one per non-empty knot span inside
 * the domain, in increasing parameter order.
 *
 * Repeated knots produce no segment rather than an empty one: a knot at
 * multiplicity `degree` is a corner between two segments, not a segment of its
 * own, and a zero-width piece would divide by zero in the blossom's first
 * interval.
 */
/**
 * ⚠⚠ **Bézier extraction is 45% of tessellation and depends only on the
 * curve**, so it is computed once per curve and kept.
 *
 * Measured over 43 real splines: `tessellate` 2.23 ms, of which
 * `bezierSegments` 1.01 ms — recomputed on every call, including every call
 * at a different tolerance or over a different range, none of which changes
 * the answer. Draft's sampler does the whole job in 1.17 ms.
 *
 * ⚠ A `WeakMap` keyed on the curve, not a field on it: `NurbsCurve` is a plain
 * readonly structure that callers construct and compare, and hanging a cache
 * on it would make two structurally identical curves distinguishable. The
 * WeakMap holds no curve alive that the caller has dropped.
 *
 * ⚠ Safe ONLY because `NurbsCurve` is immutable — `nurbsCurve` copies its
 * inputs and every field is `readonly`. If that ever stops being true this
 * cache silently serves stale geometry, which is the failure mode with no
 * symptom. Stated here rather than assumed to be obvious.
 *
 * ⚠⚠ The segments are handed out BY REFERENCE and callers mutate nothing —
 * `tessellateRange` filters and `restrict`s into new objects. A caller that
 * modified a returned segment would corrupt every later tessellation of that
 * curve, and nothing would report it.
 */
const SEGMENTS = new WeakMap<NurbsCurve, BezierSegment[]>();

export function bezierSegments(c: NurbsCurve): BezierSegment[] {
  const cached = SEGMENTS.get(c);
  if (cached !== undefined) return cached;
  const built = bezierSegmentsUncached(c);
  SEGMENTS.set(c, built);
  return built;
}

function bezierSegmentsUncached(c: NurbsCurve): BezierSegment[] {
  const [lo, hi] = domainOf(c);
  const p = c.degree;

  const breaks: number[] = [lo];
  for (const k of c.knots) {
    if (k > breaks[breaks.length - 1] && k < hi) breaks.push(k);
  }
  breaks.push(hi);

  const out: BezierSegment[] = [];
  for (let i = 0; i + 1 < breaks.length; i++) {
    const a = breaks[i];
    const b = breaks[i + 1];
    // The span containing the interior of `[a, b]`, asked for at its midpoint
    // so that a knot at either end cannot send the search to a neighbour.
    const span = findSpan(knotsOf(c), (a + b) / 2);
    const xs = new Float64Array(4 * (p + 1));
    for (let k = 0; k <= p; k++) {
      const args = [...new Array<number>(p - k).fill(a), ...new Array<number>(k).fill(b)];
      const q = blossom(c, span, args);
      xs[k * 4] = q.x; xs[k * 4 + 1] = q.y; xs[k * 4 + 2] = q.z; xs[k * 4 + 3] = q.w;
    }
    out.push({ u0: a, u1: b, xs });
  }
  return out;
}

/**
 * A Bézier segment split by de Casteljau at local parameter `t`.
 *
 * In HOMOGENEOUS coordinates, which is what makes the two halves exact for a
 * rational curve as well as a polynomial one: subdividing the projected points
 * would be subdividing a curve that is not the one being split.
 *
 * `t` defaults to the midpoint because that is what the tessellator wants —
 * halving is what makes the control polygon converge quadratically. An explicit
 * `t` is what `restrict` needs, and the two share this function rather than
 * having a bisection and a general split that could disagree.
 */
let SCRATCH = new Float64Array(32);

/**
 * De Casteljau into CALLER-OWNED buffers — the allocation-free `subdivide`.
 *
 * ⚠⚠ **`subdivide` is 77.8% of curve tessellation, and its arithmetic is not
 * the reason.** Profiled with V8's sampler over 400 tessellations of the bench
 * circle, before anything was changed:
 *
 *     subdivide          [bezier.ts]      898.8 ms   77.8%
 *     flatten            [tessellate.ts]   82.5 ms    7.1%
 *     (anon)             [vec.ts]          48.6 ms    4.2%
 *     garbage collector                    32.1 ms    2.8%
 *
 * The de Casteljau loop already runs on a module scratch buffer — that was
 * fixed once and the note above records it. What remained is **two
 * `new Float64Array` per call plus two segment objects**, and a 1,401-point
 * tessellation makes ~1,400 of those calls. ⚠ For a quadratic the arithmetic is
 * three levels of twelve multiply-adds; the allocation around it costs more
 * than the work it wraps.
 *
 * ⚠⚠ Same contract and same hazard as `dersBasisFunsInto` and the scratch inside
 * `subdivide` itself: **the buffers belong to the caller and must outlive every
 * use of the segments built on them.** `flatten` owns a pool indexed by depth
 * for exactly that reason — see the note there, which is where the argument
 * that this is safe actually lives.
 *
 * Returns the cut parameter; the two halves are `leftXs` and `rightXs`.
 */
export function subdivideInto(
  segment: BezierSegment,
  t: number,
  leftXs: Float64Array,
  rightXs: Float64Array,
): number {
  const p = pointCount(segment) - 1;
  for (let k = 0; k < 4; k++) {
    leftXs[k] = segment.xs[k];
    rightXs[p * 4 + k] = segment.xs[p * 4 + k];
  }
  if (SCRATCH.length < segment.xs.length) SCRATCH = new Float64Array(segment.xs.length);
  const level = SCRATCH;
  level.set(segment.xs);
  let width = p + 1;
  for (let r = 1; r <= p; r++) {
    for (let i = 0; i + 1 < width; i++) {
      for (let k = 0; k < 4; k++) {
        const a = level[i * 4 + k];
        const b = level[(i + 1) * 4 + k];
        level[i * 4 + k] = a + (b - a) * t;
      }
    }
    width -= 1;
    for (let k = 0; k < 4; k++) {
      leftXs[r * 4 + k] = level[k];
      rightXs[(p - r) * 4 + k] = level[(width - 1) * 4 + k];
    }
  }
  return segment.u0 + (segment.u1 - segment.u0) * t;
}

export function subdivide(segment: BezierSegment, t = 0.5): [BezierSegment, BezierSegment] {
  /**
   * ⚠ The allocating form, and it DELEGATES rather than repeating thealgorithm.
   * Two copies of de Casteljau is exactly the sibling-drift this repository has
   * paid for elsewhere: the same maths under two names, one of which gets a fix.
   * The only difference between the two is who owns the buffers.
   */
  const size = pointCount(segment) * 4;
  const left = new Float64Array(size);
  const right = new Float64Array(size);
  const cut = subdivideInto(segment, t, left, right);
  return [
    { u0: segment.u0, u1: cut, xs: left },
    { u0: cut, u1: segment.u1, xs: right },
  ];
}

/**
 * The part of a segment between two parameters, as a segment in its own right.
 *
 * ⚠ **Two splits, in this order, and the order is the whole of the care needed.**
 * Cutting at `u1` first and then at `u0` would apply the second cut to a segment
 * whose local parameterisation has already been rescaled by the first, so the
 * `u0` given by the caller would land somewhere else. Cutting the low end first
 * and then mapping `u1` into the survivor's parameterisation is what keeps both
 * ends where the caller put them.
 *
 * Returns the segment unchanged when the range covers it, which is the common
 * case — a STEP edge usually spans its whole curve.
 */
export function restrict(segment: BezierSegment, u0: number, u1: number): BezierSegment {
  const width = segment.u1 - segment.u0;
  const lower = (u0 - segment.u0) / width;
  const upper = (u1 - segment.u0) / width;

  let piece = segment;
  if (lower > 0) piece = subdivide(piece, lower)[1];
  if (upper < 1) {
    const remaining = (u1 - piece.u0) / (piece.u1 - piece.u0);
    piece = subdivide(piece, remaining)[0];
  }
  return piece;
}
