import { domainOf, type NurbsCurve } from "./curve";

/**
 * One direction of a knot structure: a degree, a control-point count and the
 * knots over them.
 *
 * ⚠ **The functions below take this rather than a curve**, and the reason is a
 * surface. A tensor-product surface runs the identical basis recursion twice,
 * once per direction, over the rows and then the columns of its control net —
 * so a signature that demands a `NurbsCurve` forces the surface evaluator to
 * fabricate one, or to cast, or to keep a second copy of the recursion. All
 * three are ways for the two to drift, and the tolerance model's warning about
 * one question answered in forty places is not only about tolerances.
 */
export interface KnotVector {
  readonly degree: number;
  /** How many control points this direction has. */
  readonly count: number;
  readonly knots: readonly number[];
}

/** The knot structure of a curve — the adapter every curve caller goes through. */
export const knotsOf = (c: NurbsCurve): KnotVector => ({
  degree: c.degree,
  count: c.controls.length,
  knots: c.knots,
});

/**
 * B-spline basis functions and their derivatives.
 *
 * **This is the whole of the gap on Draft's side.** Draft has de Boor and evaluates
 * points with it; what it does not have is `deriv` and `deriv2`, and those two
 * are the entire distance between Draft's `BSpline` and a working `Curve`
 * adapter — which is in turn what hands Draft's TRIM, EXTEND, FILLET, CHAMFER,
 * offset and Intersection snap a NURBS for free.
 *
 * **Basis-function derivatives rather than de Boor on differenced control
 * points**, and the choice is worth stating because the other route is shorter.
 * Differencing builds a derivative curve of degree p−1 over a shortened knot
 * vector, then evaluates that; it is elegant and it acquires a special case at
 * every boundary — degree 1, whose second derivative curve has degree −1, and a
 * repeated knot, whose differenced vector needs its multiplicity re-reasoned.
 * `dersBasisFuns` (The NURBS Book, algorithm A2.3) returns every order at once
 * from one triangular table, and the k > p rows fall out as zeros rather than as
 * a branch. One table, no boundaries.
 */

/**
 * The index of the knot span containing `u`.
 *
 * Binary search, clamped at both ends so that evaluating exactly at a domain
 * boundary returns the terminal span rather than running off the array. Both
 * clamps land on a span that `nurbsCurve` has already proven non-empty — see
 * its `collapsedStartSpan` and `collapsedEndSpan` refusals — which is what lets
 * `dersBasisFuns` divide without guarding.
 */
export function findSpan(k: KnotVector, u: number): number {
  const n = k.count - 1;
  const p = k.degree;
  if (u >= k.knots[n + 1]) return n;
  if (u <= k.knots[p]) return p;
  let lo = p;
  let hi = n + 1;
  let mid = (lo + hi) >> 1;
  while (u < k.knots[mid] || u >= k.knots[mid + 1]) {
    if (u < k.knots[mid]) hi = mid;
    else lo = mid;
    mid = (lo + hi) >> 1;
  }
  return mid;
}

/**
 * The non-zero basis functions on span `span` at `u`, and their derivatives to
 * order `order`.
 *
 * Returns `ders[k][j]` — the `k`-th derivative of the `j`-th non-zero basis
 * function, where `j` runs 0..degree and corresponds to control point
 * `span - degree + j`.
 *
 * ⚠ **No division guard, and that is a proof rather than an oversight** — the
 * same argument Draft wrote out in `bspline.ts` for de Boor, restated because
 * this is a different recursion. Every denominator here has the form
 * `knots[span + a + 1] - knots[span + b]` with `a >= 0` and `b <= 0`, so the
 * interval it measures CONTAINS `[knots[span], knots[span + 1]]` — the span
 * `findSpan` just returned. That span is non-empty for every `span` findSpan
 * can return: interior spans by the search condition, and the two clamped ends
 * by construction validity. A guard here could take either branch with nothing
 * noticing, which is what a branch nothing can enter always looks like.
 */
/**
 * The basis functions alone — The NURBS Book, algorithm **A2.2**.
 *
 * ⚠⚠ **`dersBasisFuns(k, span, u, 0)` returns the same numbers and was 86% of
 * evaluation time.** Measured: 5.65 ms of a 6.54 ms point-evaluation pass over
 * 43 real splines, against 0.19 ms for `knotsOf` and `findSpan` together.
 *
 * A2.3 builds the `(p+1)×(p+1)` `ndu` triangle because it needs the knot
 * differences in the lower half to produce DERIVATIVES from the upper. A caller
 * asking for order 0 wants only the upper half's last column, and pays for the
 * whole matrix and its allocation to get it. For a cubic that is sixteen slots
 * and six arrays where four numbers and three arrays would do.
 *
 * ⚠ This is not a different algorithm; it is A2.3's first loop with the
 * triangle collapsed to the single row it carries forward. `basis.test.ts`
 * asserts the two agree exactly — bit for bit, not to a tolerance — because an
 * approximation here would be a second implementation of the thing this file
 * exists to be the only copy of.
 */
/**
 * The basis functions written INTO a caller-owned buffer — no allocation.
 *
 * ⚠⚠ **`out` must not escape the caller, and this is the whole safety
 * argument.** Measured: reusing buffers removes **75%** of the basis step,
 * which is nearly all of point evaluation. That is worth having and it is
 * bought with mutable state, so the rule is that the buffer is consumed
 * immediately by whoever owns it and never returned, stored or handed on.
 *
 * ⚠ `basisFuns` below allocates and is the PUBLIC one for exactly that reason:
 * a caller who keeps the array cannot be hurt by the next call. This variant is
 * module-internal, and the single caller — `pointAtUnchecked` — reads it inside
 * one loop and lets it go.
 *
 * ⚠ JavaScript being single-threaded is why there is no race; it is NOT why
 * this is safe. Re-entrancy would be enough to break it: if anything called
 * back into evaluation while holding `out`, the numbers would change underneath
 * it. Nothing here does, and that is a property to preserve rather than assume.
 */
export function basisFunsInto(k: KnotVector, span: number, u: number, out: Float64Array, left: Float64Array, right: Float64Array): void {
  const p = k.degree;
  const U = k.knots;
  out[0] = 1;
  for (let j = 1; j <= p; j++) {
    left[j] = u - U[span + 1 - j];
    right[j] = U[span + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const temp = out[r] / (right[r + 1] + left[j - r]);
      out[r] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    out[j] = saved;
  }
}

/**
 * A2.3 into caller-owned buffers — the same numbers as `dersBasisFuns` with no
 * allocation.
 *
 * ⚠⚠ **Measured before it was written**, which is what `basisFunsInto`'s round
 * got wrong once and recorded: profiling `derivativesAtUnchecked` at 20,000
 * evaluations of a degree-3 curve put **92% of the whole call in
 * `dersBasisFuns`** — `findSpan` 1%, and the accumulation, projection and every
 * `Vec3` allocation together 8%. **The `Vec3` churn was the obvious suspect and
 * it is a twelfth of the cost.**
 *
 * ⚠ `dersBasisFuns` allocates about fourteen arrays per call — `ndu` as `p+1`
 * rows, `ders` as `order+1`, `a` as two, plus `left` and `right` — so 20,000
 * evaluations allocate a quarter of a million of them. That is the same shape
 * the order-0 path had before `basisFunsInto`, where scratch buffers removed 75%
 * of the step.
 *
 * ## ⚠⚠ The buffers must never escape
 *
 * `ndu`, `a`, `left`, `right` and `out` are consumed inside one call and are not
 * returned, stored or passed on. **JavaScript being single-threaded is why there
 * is no race; it is NOT why this is safe**, and re-entrancy would be enough to
 * break it — the same warning `basisFunsInto` carries, for the same reason.
 * `dersBasisFuns` still allocates and stays public for exactly that.
 *
 * ⚠ Flat-indexed: `ndu[i][j]` is `ndu[i * (p+1) + j]` and `out[k][j]` is
 * `out[k * (p+1) + j]`. A `Float64Array` of arrays would reintroduce the
 * allocation this exists to remove.
 */
export function dersBasisFunsInto(
  k: KnotVector,
  span: number,
  u: number,
  order: number,
  out: Float64Array,
  ndu: Float64Array,
  a: Float64Array,
  left: Float64Array,
  right: Float64Array,
): void {
  const p = k.degree;
  const U = k.knots;
  const w = p + 1;

  ndu[0] = 1;
  for (let j = 1; j <= p; j++) {
    left[j] = u - U[span + 1 - j];
    right[j] = U[span + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      ndu[j * w + r] = right[r + 1] + left[j - r];
      const temp = ndu[r * w + (j - 1)] / ndu[j * w + r];
      ndu[r * w + j] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    ndu[j * w + j] = saved;
  }

  out.fill(0, 0, (order + 1) * w);
  for (let j = 0; j <= p; j++) out[j] = ndu[j * w + p];

  const top = Math.min(order, p);
  for (let r = 0; r <= p; r++) {
    let s1 = 0;
    let s2 = 1;
    a[0] = 1;
    for (let kk = 1; kk <= top; kk++) {
      let d = 0;
      const rk = r - kk;
      const pk = p - kk;
      if (r >= kk) {
        a[s2 * w + 0] = a[s1 * w + 0] / ndu[(pk + 1) * w + rk];
        d = a[s2 * w + 0] * ndu[rk * w + pk];
      }
      const j1 = rk >= -1 ? 1 : -rk;
      const j2 = r - 1 <= pk ? kk - 1 : p - r;
      for (let j = j1; j <= j2; j++) {
        a[s2 * w + j] = (a[s1 * w + j] - a[s1 * w + (j - 1)]) / ndu[(pk + 1) * w + (rk + j)];
        d += a[s2 * w + j] * ndu[(rk + j) * w + pk];
      }
      if (r <= pk) {
        a[s2 * w + kk] = -a[s1 * w + (kk - 1)] / ndu[(pk + 1) * w + r];
        d += a[s2 * w + kk] * ndu[r * w + pk];
      }
      out[kk * w + r] = d;
      const t = s1;
      s1 = s2;
      s2 = t;
    }
  }

  let f = p;
  for (let kk = 1; kk <= top; kk++) {
    for (let j = 0; j <= p; j++) out[kk * w + j] *= f;
    f *= p - kk;
  }
}

export function basisFuns(k: KnotVector, span: number, u: number): number[] {
  const p = k.degree;
  const U = k.knots;
  const N = new Array<number>(p + 1).fill(0);
  const left = new Array<number>(p + 1).fill(0);
  const right = new Array<number>(p + 1).fill(0);
  N[0] = 1;
  for (let j = 1; j <= p; j++) {
    left[j] = u - U[span + 1 - j];
    right[j] = U[span + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const temp = N[r] / (right[r + 1] + left[j - r]);
      N[r] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    N[j] = saved;
  }
  return N;
}

export function dersBasisFuns(
  k: KnotVector,
  span: number,
  u: number,
  order: number,
): number[][] {
  const p = k.degree;
  const U = k.knots;

  // `ndu` carries the basis functions in its upper triangle and the knot
  // differences that produced them in its lower — the reuse that makes A2.3 one
  // pass rather than two.
  const ndu: number[][] = Array.from({ length: p + 1 }, () => new Array<number>(p + 1).fill(0));
  const left = new Array<number>(p + 1).fill(0);
  const right = new Array<number>(p + 1).fill(0);
  ndu[0][0] = 1;

  for (let j = 1; j <= p; j++) {
    left[j] = u - U[span + 1 - j];
    right[j] = U[span + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      ndu[j][r] = right[r + 1] + left[j - r];
      const temp = ndu[r][j - 1] / ndu[j][r];
      ndu[r][j] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    ndu[j][j] = saved;
  }

  const ders: number[][] = Array.from({ length: order + 1 }, () =>
    new Array<number>(p + 1).fill(0),
  );
  for (let j = 0; j <= p; j++) ders[0][j] = ndu[j][p];

  // Orders above the degree are identically zero — a degree-1 curve has no
  // second derivative to find, and the array is already filled with the answer.
  const top = Math.min(order, p);

  const a: number[][] = [new Array<number>(p + 1).fill(0), new Array<number>(p + 1).fill(0)];
  for (let r = 0; r <= p; r++) {
    let s1 = 0;
    let s2 = 1;
    a[0][0] = 1;
    for (let k = 1; k <= top; k++) {
      let d = 0;
      const rk = r - k;
      const pk = p - k;
      if (r >= k) {
        a[s2][0] = a[s1][0] / ndu[pk + 1][rk];
        d = a[s2][0] * ndu[rk][pk];
      }
      const j1 = rk >= -1 ? 1 : -rk;
      const j2 = r - 1 <= pk ? k - 1 : p - r;
      for (let j = j1; j <= j2; j++) {
        a[s2][j] = (a[s1][j] - a[s1][j - 1]) / ndu[pk + 1][rk + j];
        d += a[s2][j] * ndu[rk + j][pk];
      }
      if (r <= pk) {
        a[s2][k] = -a[s1][k - 1] / ndu[pk + 1][r];
        d += a[s2][k] * ndu[r][pk];
      }
      ders[k][r] = d;
      const t = s1;
      s1 = s2;
      s2 = t;
    }
  }

  // A2.3 accumulates the derivatives without the falling factorial p!/(p−k)!
  // that the recursion actually calls for; applying it once at the end is
  // cheaper than carrying it through, and forgetting it is the classic way to
  // get a first derivative that is right and a second that is out by a factor
  // of two.
  let factor = p;
  for (let k = 1; k <= top; k++) {
    for (let j = 0; j <= p; j++) ders[k][j] *= factor;
    factor *= p - k;
  }

  return ders;
}

/**
 * Is `u` inside the curve's domain, allowing for a caller who computed it?
 *
 * The bound is exact rather than tolerant. A parameter is not a position, so
 * "nearly in the domain" has no geometric meaning to trade against; callers
 * that arrive from a length inversion or a `[0,1]` remap clamp at their own
 * seam, where they know which end they overshot and by how much.
 */
export function inDomain(c: NurbsCurve, u: number): boolean {
  const [lo, hi] = domainOf(c);
  return Number.isFinite(u) && u >= lo && u <= hi;
}
