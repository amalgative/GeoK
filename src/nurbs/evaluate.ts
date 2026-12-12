import { num, ok, refuse, type Result } from "../core/refusal";
import { v3, type Vec3 } from "../core/vec";
import {
  basisFuns,
  basisFunsInto,
  dersBasisFuns,
  dersBasisFunsInto,
  findSpan,
  inDomain,
  knotsOf,
} from "./basis";
import { domainOf, weightAt, type NurbsCurve } from "./curve";

/**
 * Evaluating a NURBS curve and its first two derivatives — T0.
 *
 * Why exactly two: Draft's `Curve` asks for `deriv` and
 * `deriv2`, and `curveIntersect.ts` records the reason in its own comment — a
 * curve you can differentiate twice is a curve whose CURVATURE you can ask for,
 * and an offset degenerates where curvature is tighter than the offset
 * distance. Stopping at the first derivative would hand Draft an offset that
 * self-intersects instead of refusing.
 */

/** A point and the derivatives asked for, all with respect to the curve's own `u`. */
export interface CurveJet {
  readonly point: Vec3;
  /** dC/du. **Not a unit vector** — Draft's `Curve` says so and means it. */
  readonly first: Vec3;
  /** d²C/du². */
  readonly second: Vec3;
}

/**
 * Derivatives in homogeneous space, before the projection.
 *
 * `A[k]` is the k-th derivative of the weighted numerator and `w[k]` of the
 * denominator. Keeping them together is the whole trick of rational evaluation:
 * a NURBS is a polynomial curve in 4D looked at from the origin, and everything
 * hard about the R in NURBS is the division at the end.
 */
function homogeneous(c: NurbsCurve, u: number, order: number): { A: Vec3[]; w: number[] } {
  const p = c.degree;
  const knots = knotsOf(c);
  const span = findSpan(knots, u);
  // ⚠ A2.2 when no derivative is wanted. A2.3 with order 0 returns the same
  // numbers and builds a (p+1)² triangle to do it — 86% of evaluation time.
  const ders = order === 0 ? [basisFuns(knots, span, u)] : dersBasisFuns(knots, span, u, order);

  const A: Vec3[] = [];
  const w: number[] = [];
  for (let k = 0; k <= order; k++) {
    let x = 0;
    let y = 0;
    let z = 0;
    let ww = 0;
    for (let j = 0; j <= p; j++) {
      const i = span - p + j;
      const n = ders[k][j];
      const wi = weightAt(c, i);
      const ctl = c.controls[i];
      const nw = n * wi;
      x += nw * ctl.x;
      y += nw * ctl.y;
      z += nw * ctl.z;
      ww += nw;
    }
    A.push(v3(x, y, z));
    w.push(ww);
  }
  return { A, w };
}

/**
 * The point at `u`, in the curve's OWN parameter — not a normalised one.
 *
 * See `adapters/draft.ts` for the `[0,1]` remap Draft's interface wants. Two
 * parameterisations exist in this package and are never mixed silently: the
 * knot-vector domain, which is what a DXF or STEP file states and what the
 * knots mean, and Draft's `u ∈ [0,1]`, which is a presentation of it.
 */
export function pointAt(c: NurbsCurve, u: number): Result<Vec3> {
  if (!inDomain(c, u)) return outsideDomain(c, u);
  return ok(pointAtUnchecked(c, u));
}

/** As `pointAt`, for callers that have already established `u` is in domain. */
let SCRATCH_N = new Float64Array(8);
let SCRATCH_L = new Float64Array(8);
let SCRATCH_R = new Float64Array(8);
/** ⚠ Scratch for the DERIVATIVE path — see `derivativesAtUnchecked`. Separate
 * from the point path's buffers because a caller may hold a jet while asking for
 * a point, and sharing them would let one call overwrite the other's working
 * space. Two sets of five numbers is not worth the coupling. */
let SCRATCH_D = new Float64Array(0);
let SCRATCH_NDU = new Float64Array(0);
let SCRATCH_A = new Float64Array(0);
let SCRATCH_DL = new Float64Array(0);
let SCRATCH_DR = new Float64Array(0);

export function pointAtUnchecked(c: NurbsCurve, u: number): Vec3 {
  /**
   * ⚠ Written out rather than calling `homogeneous(c, u, 0)`, and the reason is
   * allocation, not arithmetic. That path builds an `A: Vec3[]` and a
   * `w: number[]` to hold ONE element each, then a `Vec3` inside the loop and
   * another in `project` — four allocations per point, on the hottest path in
   * the package. The arithmetic below is identical, term for term.
   *
   * ⚠ It is the only duplication of that loop in this file and it is here
   * because it is measured, not because it looked slow: point evaluation is
   * what a renderer does, and `derivativesAt` — which genuinely needs the
   * general form — is not on that path.
   */
  const p = c.degree;
  const knots = knotsOf(c);
  const span = findSpan(knots, u);
  /**
   * ⚠ Module-level scratch, grown on demand. It never escapes: the loop below
   * consumes it and it is not returned, stored or passed on. See
   * `basisFunsInto` for why that is the entire safety argument.
   */
  if (SCRATCH_N.length < p + 1) {
    SCRATCH_N = new Float64Array(p + 1);
    SCRATCH_L = new Float64Array(p + 1);
    SCRATCH_R = new Float64Array(p + 1);
  }
  const N = SCRATCH_N;
  basisFunsInto(knots, span, u, N, SCRATCH_L, SCRATCH_R);
  let x = 0;
  let y = 0;
  let z = 0;
  let ww = 0;
  for (let j = 0; j <= p; j++) {
    const i = span - p + j;
    const nw = N[j] * (c.weights?.[i] ?? 1);
    const ctl = c.controls[i];
    x += nw * ctl.x;
    y += nw * ctl.y;
    z += nw * ctl.z;
    ww += nw;
  }
  return v3(x / ww, y / ww, z / ww);
}

/**
 * The point and both derivatives at `u`.
 *
 * The quotient rule, applied twice. With `C = A/w`:
 *
 *   C'  = (A' − w'·C) / w
 *   C'' = (A'' − 2w'·C' − w''·C) / w
 *
 * ⚠ **`C''` is written in terms of `C'` rather than expanded**, which is the
 * form that stays right when `w` is not constant. The expanded version is
 * algebraically identical and invites the mistake of dropping the `2` on the
 * cross term — the classic symptom being a first derivative that matches an
 * oracle exactly and a second that is out by a factor of two on rational curves
 * and correct on polynomial ones, so half the test suite passes.
 *
 * **No guard on `w`.** `nurbsCurve` refuses non-positive weights, the basis
 * functions on a span are non-negative and sum to one, so `w(u)` is a convex
 * combination of strictly positive numbers and cannot be zero anywhere on the
 * domain. This is why that refusal is not a matter of taste (see `curve.ts`).
 */
export function derivativesAt(c: NurbsCurve, u: number): Result<CurveJet> {
  if (!inDomain(c, u)) return outsideDomain(c, u);
  return ok(derivativesAtUnchecked(c, u));
}

/** As `derivativesAt`, for callers that have already established `u` is in domain. */
export function derivativesAtUnchecked(c: NurbsCurve, u: number): CurveJet {
  /**
   * ⚠⚠ **Scratch buffers, because A2.3 is 92% of this call.** Profiled at 20,000
   * evaluations of a degree-3 curve before anything was changed:
   *
   *     findSpan                              0.29 ms    1%
   *     basisFuns (order 0)                   2.65 ms    8%
   *     ⚠⚠ dersBasisFuns (order 2)           29.80 ms   92%
   *     accumulate + project + every Vec3     2.64 ms    8%
   *
   * ⚠ **The `Vec3` allocations were the obvious suspect and are a twelfth of
   * it.** `dersBasisFuns` allocates about fourteen arrays per call — `ndu` as
   * `p+1` rows, `ders` as `order+1`, `a` as two, plus `left` and `right` — and
   * 20,000 evaluations allocate a quarter of a million of them.
   *
   * ⚠⚠ Same treatment and same danger as `pointAtUnchecked` above: these buffers
   * are consumed inside this call and never returned, stored or passed on.
   * **Single-threadedness is why there is no race and NOT why this is safe** —
   * re-entrancy would be enough to break it.
   */
  const p = c.degree;
  const knots = knotsOf(c);
  const span = findSpan(knots, u);
  const wide = p + 1;
  if (SCRATCH_D.length < 3 * wide) {
    SCRATCH_D = new Float64Array(3 * wide);
    SCRATCH_NDU = new Float64Array(wide * wide);
    SCRATCH_A = new Float64Array(2 * wide);
    SCRATCH_DL = new Float64Array(wide);
    SCRATCH_DR = new Float64Array(wide);
  }
  const ders = SCRATCH_D;
  dersBasisFunsInto(knots, span, u, 2, ders, SCRATCH_NDU, SCRATCH_A, SCRATCH_DL, SCRATCH_DR);

  const A: Vec3[] = [];
  const w: number[] = [];
  for (let k = 0; k <= 2; k++) {
    let x = 0;
    let y = 0;
    let z = 0;
    let ww = 0;
    for (let j = 0; j <= p; j++) {
      const i = span - p + j;
      const nw = ders[k * wide + j] * (c.weights?.[i] ?? 1);
      const ctl = c.controls[i];
      x += nw * ctl.x;
      y += nw * ctl.y;
      z += nw * ctl.z;
      ww += nw;
    }
    A.push(v3(x, y, z));
    w.push(ww);
  }

  const point = project(A[0], w[0]);
  const first = quotientFirst(A[1], w[1], w[0], point);
  const second = v3(
    (A[2].x - 2 * w[1] * first.x - w[2] * point.x) / w[0],
    (A[2].y - 2 * w[1] * first.y - w[2] * point.y) / w[0],
    (A[2].z - 2 * w[1] * first.z - w[2] * point.z) / w[0],
  );
  return { point, first, second };
}

/**
 * The tangent alone, for the quadrature that integrates its magnitude.
 *
 * A separate entry rather than `derivativesAtUnchecked(...).first` because arc
 * length asks for this and nothing else, ten times per Gauss panel per span per
 * doubling — and the second-derivative row of the basis triangle is roughly a
 * third of the work of the whole evaluation. Same maths, one row shorter.
 */
export function tangentAtUnchecked(c: NurbsCurve, u: number): Vec3 {
  const { A, w } = homogeneous(c, u, 1);
  return quotientFirst(A[1], w[1], w[0], project(A[0], w[0]));
}

const quotientFirst = (A1: Vec3, w1: number, w0: number, point: Vec3): Vec3 =>
  v3((A1.x - w1 * point.x) / w0, (A1.y - w1 * point.y) / w0, (A1.z - w1 * point.z) / w0);

const project = (a: Vec3, w: number): Vec3 => v3(a.x / w, a.y / w, a.z / w);

function outsideDomain<T>(c: NurbsCurve, u: number): Result<T> {
  const [lo, hi] = domainOf(c);
  return refuse("geometry.refuse.parameterOutsideDomain", {
    value: String(u),
    lo: num(lo),
    hi: num(hi),
  });
}
