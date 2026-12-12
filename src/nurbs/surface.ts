import { num, ok, refuse, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import { cross, isFinite3, v3, type Vec3 } from "../core/vec";
import { basisFuns, dersBasisFuns, findSpan, type KnotVector } from "./basis";
import { nurbsCurve, type NurbsCurve } from "./curve";

/**
 * NURBS surface EVALUATION.
 *
 * ⚠⚠ **This is not T4, and the distinction is worth protecting.**
 * T4 is *"NURBS surfaces, untrimmed — evaluation, isocurves, normals,
 * tessellation, constructed by extrude, revolve, sweep, loft"*, and shipping
 * it without a decision on T5 *"reads as a promise and lands as a defect"*. Nothing here constructs a surface. This file evaluates one that a
 * STEP file already contains, because T6 cannot mesh a face without asking
 * where the surface is, and T6 is INDEPENDENT of T4.
 *
 * The line to hold: a surface can be read and meshed; it cannot be made, lofted,
 * offset, trimmed by anything but the file's own loops, or handed to Draft as a
 * surface. When someone proposes T4, this file is a head start and not a claim
 * that the tier is underway.
 *
 * The maths is the curve case in two directions — a tensor product — so
 * `dersBasisFuns` does the work twice and nothing new is derived.
 */

export interface NurbsSurface {
  readonly degreeU: number;
  readonly degreeV: number;
  /** `controls[i][j]` with `i` along U — the row-major order STEP writes. */
  readonly controls: readonly (readonly Vec3[])[];
  readonly knotsU: readonly number[];
  readonly knotsV: readonly number[];
  /** `weights[i][j]`, or absent for a polynomial surface. */
  readonly weights?: readonly (readonly number[])[];
  readonly tolerance: Tolerance;
}

export interface NurbsSurfaceInput {
  readonly degreeU: number;
  readonly degreeV: number;
  readonly controls: readonly (readonly Vec3[])[];
  readonly knotsU: readonly number[];
  readonly knotsV: readonly number[];
  readonly weights?: readonly (readonly number[])[];
}

export const surfaceDomain = (
  s: NurbsSurface,
): { readonly u: readonly [number, number]; readonly v: readonly [number, number] } => ({
  u: [s.knotsU[s.degreeU], s.knotsU[s.controls.length]],
  v: [s.knotsV[s.degreeV], s.knotsV[s.controls[0].length]],
});

/**
 * Validate and build.
 *
 * The checks are the curve's, in both directions, plus the one a grid adds: a
 * control net whose rows are not all the same length is not a tensor product at
 * all, and every index in the evaluator assumes it is.
 */
export function nurbsSurface(input: NurbsSurfaceInput, tol: Tolerance): Result<NurbsSurface> {
  const { degreeU, degreeV, controls, knotsU, knotsV, weights } = input;

  for (const [name, degree] of [["u", degreeU], ["v", degreeV]] as const) {
    if (!Number.isInteger(degree)) {
      return refuse("geometry.refuse.degreeNotAnInteger", { degree: num(degree), direction: name });
    }
    if (degree < 1) {
      return refuse("geometry.refuse.degreeBelowOne", { degree: num(degree), direction: name });
    }
  }
  if (controls.length === 0 || controls[0].length === 0) {
    return refuse("geometry.refuse.tooFewControlPoints", { count: num(0), needed: num(1) });
  }
  const columns = controls[0].length;
  for (const row of controls) {
    if (row.length !== columns) {
      return refuse("geometry.refuse.controlNetNotRectangular", {
        expected: num(columns),
        found: num(row.length),
      });
    }
    for (const p of row) {
      if (!isFinite3(p)) return refuse("geometry.refuse.coordinateNotFinite", { index: num(0) });
    }
  }

  const checkDirection = (
    degree: number,
    count: number,
    knots: readonly number[],
    direction: string,
  ): Result<null> => {
    if (count <= degree) {
      return refuse("geometry.refuse.tooFewControlPoints", {
        degree: num(degree),
        count: num(count),
        needed: num(degree + 1),
        direction,
      });
    }
    const expected = count + degree + 1;
    if (knots.length !== expected) {
      return refuse("geometry.refuse.knotCountMismatch", {
        expected: num(expected),
        found: num(knots.length),
        direction,
      });
    }
    for (let i = 0; i < knots.length; i++) {
      if (!Number.isFinite(knots[i])) {
        return refuse("geometry.refuse.knotNotFinite", { index: num(i), value: String(knots[i]) });
      }
      if (i > 0 && knots[i] < knots[i - 1]) {
        return refuse("geometry.refuse.knotsNotNonDecreasing", { index: num(i), direction });
      }
    }
    if (knots[count] <= knots[degree]) {
      return refuse("geometry.refuse.emptyDomain", { direction, lo: num(knots[degree]) });
    }
    // Both collapse checks, for the same reason `basis.ts` needs them on a
    // curve: they are what make every knot interval the evaluator divides by
    // provably non-zero.
    if (knots[degree] >= knots[degree + 1]) {
      return refuse("geometry.refuse.collapsedStartSpan", { direction, lower: num(knots[degree]) });
    }
    if (knots[count - 1] >= knots[count]) {
      return refuse("geometry.refuse.collapsedEndSpan", { direction, lower: num(knots[count - 1]) });
    }
    return ok(null);
  };

  const u = checkDirection(degreeU, controls.length, knotsU, "u");
  if (!u.ok) return u;
  const v = checkDirection(degreeV, columns, knotsV, "v");
  if (!v.ok) return v;

  if (weights !== undefined) {
    if (weights.length !== controls.length) {
      return refuse("geometry.refuse.weightCountMismatch", {
        expected: num(controls.length),
        found: num(weights.length),
      });
    }
    for (const row of weights) {
      if (row.length !== columns) {
        return refuse("geometry.refuse.weightCountMismatch", {
          expected: num(columns),
          found: num(row.length),
        });
      }
      for (const w of row) {
        if (!Number.isFinite(w) || w <= 0) {
          return refuse("geometry.refuse.weightNotPositive", { index: num(0), value: String(w) });
        }
      }
    }
  }

  /**
   * ⚠⚠ **A control net with no extent is not a surface, and it is refused at
   * the door.**
   *
   * Measured before this existed: a net of four identical points built, and
   * `tessellateSurface` returned **eight zero-area triangles with
   * `withinTolerance: true` and a deviation of exactly 0.** Every one of those
   * statements is true — the surface is a point, the mesh represents it, the
   * deviation is zero — and the caller receives something that renders as
   * nothing while being told the tolerance was met. **That is "an emptiness
   * that type-checks as an answer", and it does not stop being one because each
   * individual claim is defensible.**
   *
   * ⚠ The test is on the net's **bounding extent**, not on any row, column or
   * cell — and the distinction is slice 3's, one level up: *a degeneracy in one
   * direction is not a degeneracy in the surface.* A sphere's pole row and a
   * cone's apex row are collapsed edges of perfectly good surfaces. Refusing
   * those would be the bow-tie `filletRadiusTooLarge` mistake: a true refusal
   * for the wrong reason.
   *
   * ⚠ At construction rather than in the tessellator, because otherwise every
   * consumer inherits it — normals, isocurves, trimming and T5's Newton step
   * would each need their own answer and the fifth would forget. **One guard at
   * the door beats five downstream**, which is the rule `positiveLength`,
   * `toLoop` and `filletLimit` already follow.
   *
   * ⚠ Named for the CAUSE. A caller who built a surface from collapsed input
   * needs to know that, not that a mesh came back empty.
   */
  let lo = { x: Infinity, y: Infinity, z: Infinity };
  let hi = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const row of controls) {
    for (const c of row) {
      lo = { x: Math.min(lo.x, c.x), y: Math.min(lo.y, c.y), z: Math.min(lo.z, c.z) };
      hi = { x: Math.max(hi.x, c.x), y: Math.max(hi.y, c.y), z: Math.max(hi.z, c.z) };
    }
  }
  const extent = Math.hypot(hi.x - lo.x, hi.y - lo.y, hi.z - lo.z);
  if (!(extent > tol.modelling)) {
    return refuse("geometry.refuse.surfaceHasNoExtent", { extent: num(extent) });
  }

  const surface: NurbsSurface = {
    degreeU,
    degreeV,
    controls: controls.map((row) => [...row]),
    knotsU: [...knotsU],
    knotsV: [...knotsV],
    ...(weights === undefined ? {} : { weights: weights.map((row) => [...row]) }),
    tolerance: tol,
  };
  return ok(surface);
}

const weightAt = (s: NurbsSurface, i: number, j: number): number => s.weights?.[i]?.[j] ?? 1;

/**
 * The point at `(u, v)`, and the two first partial derivatives.
 *
 * The tensor product: accumulate the homogeneous point as a double sum over the
 * non-zero basis functions in each direction, then project. The partials come
 * from the same table, with the derivative row substituted in one direction and
 * the value row kept in the other — which is what a partial derivative IS, and
 * why nothing here needs a second algorithm.
 */
export interface SurfaceJet {
  readonly point: Vec3;
  readonly du: Vec3;
  readonly dv: Vec3;
  /**
   * The three second partials.
   *
   * ⚠⚠ **T5 needs these and T4 does not.** A surface–surface intersection is
   * walked by a Newton step whose Jacobian is built from the first partials and
   * whose step length is governed by curvature — which is second order. T4
   * asks for evaluation, isocurves, normals and tessellation, none of which
   * need them; they are here because the tier above is the reason T4 exists.
   *
   * ⚠ For a RATIONAL surface these are not the homogeneous derivatives divided
   * through. The quotient rule compounds:
   *
   *     S_uu = (A_uu − 2 w_u S_u − w_uu S) / w
   *     S_uv = (A_uv − w_u S_v − w_v S_u − w_uv S) / w
   *
   * Dropping a term is right for every weight-1 surface, which is every STEP
   * fixture available and every spline in every real drawing.
   */
  readonly duu: Vec3;
  readonly duv: Vec3;
  readonly dvv: Vec3;
}

export function surfaceJetAt(s: NurbsSurface, u: number, v: number): SurfaceJet {
  const pu = s.degreeU;
  const pv = s.degreeV;
  const knotsU: KnotVector = { degree: pu, count: s.controls.length, knots: s.knotsU };
  const knotsV: KnotVector = { degree: pv, count: s.controls[0].length, knots: s.knotsV };
  const spanU = findSpan(knotsU, u);
  const spanV = findSpan(knotsV, v);
  const du = dersBasisFuns(knotsU, spanU, u, 2);
  const dv = dersBasisFuns(knotsV, spanV, v, 2);

  // A[k][l] is the homogeneous derivative of order k in u and l in v.
  // ⚠ Three by three so that `k + l <= 2` fits; the corner is never written.
  const A = [0, 1, 2].map(() => [v3(0, 0, 0), v3(0, 0, 0), v3(0, 0, 0)]);
  const W = [0, 1, 2].map(() => [0, 0, 0]);
  for (let a = 0; a <= pu; a++) {
    const i = spanU - pu + a;
    for (let b = 0; b <= pv; b++) {
      const j = spanV - pv + b;
      const w = weightAt(s, i, j);
      const c = s.controls[i][j];
      for (let k = 0; k <= 2; k++) {
        for (let l = 0; l <= 2; l++) {
          if (k + l > 2) continue;
          const n = du[k][a] * dv[l][b] * w;
          A[k][l] = v3(A[k][l].x + n * c.x, A[k][l].y + n * c.y, A[k][l].z + n * c.z);
          W[k][l] += n;
        }
      }
    }
  }

  const w0 = W[0][0];
  const point = v3(A[0][0].x / w0, A[0][0].y / w0, A[0][0].z / w0);
  // The same quotient rule as a curve's first derivative, once per direction.
  const partial = (Ak: Vec3, wk: number): Vec3 =>
    v3((Ak.x - wk * point.x) / w0, (Ak.y - wk * point.y) / w0, (Ak.z - wk * point.z) / w0);
  const su = partial(A[1][0], W[1][0]);
  const sv = partial(A[0][1], W[0][1]);

  /** `S_kl = (A_kl − w_kl S − Σ w_i S_j) / w`, the corrections given per case. */
  const second = (Akl: Vec3, wkl: number, terms: readonly (readonly [number, Vec3])[]): Vec3 => {
    let x = Akl.x - wkl * point.x;
    let y = Akl.y - wkl * point.y;
    let z = Akl.z - wkl * point.z;
    for (const [wk, sk] of terms) {
      x -= wk * sk.x;
      y -= wk * sk.y;
      z -= wk * sk.z;
    }
    return v3(x / w0, y / w0, z / w0);
  };

  return {
    point,
    du: su,
    dv: sv,
    duu: second(A[2][0], W[2][0], [[2 * W[1][0], su]]),
    duv: second(A[1][1], W[1][1], [[W[1][0], sv], [W[0][1], su]]),
    dvv: second(A[0][2], W[0][2], [[2 * W[0][1], sv]]),
  };
}

/**
 * The point at `(u, v)`, without the derivatives.
 *
 * ⚠⚠⚠ **Its own evaluation rather than `surfaceJetAt(...).point`, which is what
 * it was.** Measured 2026-09-18 on a degree-2×1 patch: the jet form cost
 * **10.31 µs** per point and the jet itself 10.36 µs — *the same*, which is the
 * tell. Every point evaluation was computing basis derivatives to order 2, six
 * homogeneous accumulators and the full rational quotient rule, then discarding
 * five of the six results.
 *
 * ⚠ This is not a micro-optimisation on a cold path. `importStep` meshes
 * B-spline faces by evaluating points, and a STEP fixture whose four surfaces
 * are `B_SPLINE_SURFACE_WITH_KNOTS` cost **0.164 ms per triangle** against
 * **0.015 ms** for an all-quadric file of three times the size — an 11x gap that
 * is mostly this.
 *
 * ⚠ The arithmetic is the order-0 case of `surfaceJetAt` and must stay that way:
 * `P = Σ Nᵤ Nᵥ w C / Σ Nᵤ Nᵥ w`. `test/nurbs/surface.test.ts` pins the two
 * against each other so they cannot drift.
 */
export function surfacePointAt(s: NurbsSurface, u: number, v: number): Vec3 {
  const pu = s.degreeU;
  const pv = s.degreeV;
  const knotsU: KnotVector = { degree: pu, count: s.controls.length, knots: s.knotsU };
  const knotsV: KnotVector = { degree: pv, count: s.controls[0].length, knots: s.knotsV };
  const spanU = findSpan(knotsU, u);
  const spanV = findSpan(knotsV, v);
  const nu = basisFuns(knotsU, spanU, u);
  const nv = basisFuns(knotsV, spanV, v);
  // ⚠ Scalars, not Vec3 accumulators: the jet form allocated a fresh vector per
  // control point per derivative order, which is most of what it was paying for.
  let x = 0;
  let y = 0;
  let z = 0;
  let w0 = 0;
  for (let a = 0; a <= pu; a++) {
    const i = spanU - pu + a;
    const column = s.controls[i];
    const nua = nu[a];
    for (let b = 0; b <= pv; b++) {
      const j = spanV - pv + b;
      const n = nua * nv[b] * weightAt(s, i, j);
      const c = column[j];
      x += n * c.x;
      y += n * c.y;
      z += n * c.z;
      w0 += n;
    }
  }
  return v3(x / w0, y / w0, z / w0);
}

/**
 * The surface normal — the cross product of the partials.
 *
 * ⚠ Not normalised, and not defined at a degenerate point. A pole of a
 * revolution, where a whole edge of the control net collapses to a point, has
 * one partial equal to zero and a cross product of zero. Callers that need a
 * direction there must say what they want; returning a fabricated unit vector
 * would be the forbidden "best-effort answer presented as exact".
 */
/**
 * Which parameter directions the surface closes in — where the domain's two
 * bounds are the SAME locus in space.
 *
 * ⚠⚠⚠ **A closed direction's domain bounds are a SEAM, not a boundary, and
 * confusing the two puts a face's edge down the middle of a surface.** Measured
 * on a 45° cone patch: the `u` bounds are **0.000e+0** apart and the `v` bounds
 * 5.657 — so `u` is a seam and `v` is two real rims. A trim loop that walks the
 * `u` bounds as though they bounded anything describes a region that actually
 * wraps around, and triangulating it over-measured the true area by **4%**,
 * caught by comparing against `trimmedArea` rather than against itself.
 *
 * ⚠ Compared in MODEL space, so `tol.modelling` is the right tolerance here and
 * is being used for exactly what it is for — are these two points the same
 * point. That is not the parameter-space quantity `trimmed.ts` warns against.
 *
 * ⚠ Sampled rather than derived from the knots: a surface can be closed by
 * coincident control points without a periodic knot vector, which is how STEP
 * writes one, so a knot-vector test would miss it.
 */
/**
 * A domain bound whose whole iso-line is ONE point in space — a pole.
 *
 * ⚠ `at` is the bound's own value out of `surfaceDomain`, bit for bit, so a
 * caller may compare a parameter to it with `===`. That is the entire purpose of
 * this type: `trimLoops.ts` decides which side of the domain rectangle a curve
 * ends on by exact equality, and a march that ends at a pole has to arrive at a
 * number that satisfies it rather than near it.
 */
export interface DegenerateBound {
  /** Which parameter is held constant along the collapsed line. */
  readonly along: "u" | "v";
  /** `0` for the domain's low bound, `1` for its high bound. */
  readonly end: 0 | 1;
  /** The bound's exact value — `surfaceDomain(s)[along][end]`. */
  readonly at: number;
  /** The single point the line collapses to: the shared control point itself. */
  readonly point: Vec3;
}

/**
 * The domain bounds whose iso-lines collapse to a point — DERIVED EXACTLY from
 * the control net, never sampled and never measured.
 *
 * ⚠⚠⚠ **A pole is not a place a tolerance finds; it is a place the control net
 * states.** A sphere's `v` bounds, a cone's apex row, the tip of a revolved
 * profile that meets its axis — all of them are one row or column of the net in
 * which every control point is the same point. That is a fact about the DATA,
 * and reading it needs no epsilon, no sample count and no probe.
 *
 * ⚠⚠ The two conditions, and neither is a judgement:
 *
 * 1. **The bound is isolated** — the knot multiplicity there is `degree + 1`, so
 *    exactly one row (or column) of the net carries the whole iso-line. Only
 *    then is the line a function of that row alone. A knot vector that is not
 *    clamped at that end has several rows blended into the line, and this
 *    function says nothing about it rather than guessing; a surface can still be
 *    degenerate there and will simply not be reported. ⚠ **That is a stated
 *    limit, not an oversight**.
 * 2. **That row is constant** — every control point in it is the same point,
 *    compared with `===` per coordinate.
 *
 * Under both, `S(·, at)` is the shared point for every value of the free
 * parameter, because the basis functions are a partition of unity and the
 * weights divide back out. Measured on the rational sphere of `quadrics.ts`:
 * `surfacePointAt(s, u, 0)` returns `(0, 0, −5)` **bit for bit** at `u ∈
 * {0, 0.5, 1, 2, 3, 4}`, so the claim is not merely near.
 *
 * ⚠ `===` rather than `Object.is`, deliberately. The sphere's pole row is built
 * as `cx * 0` over a ring that contains `−1`, so half its entries are `−0` and
 * half are `+0`. Those are the same point; `Object.is` would say they are not,
 * and this function would report no pole on the one fixture it exists for.
 *
 * ⚠⚠ **Only BOUNDS, never the interior.** `cone45` in `quadrics.ts` collapses at
 * `v = 1`, in the middle of its domain, and that is a different object: an
 * interior degeneracy is a branch point of whatever crosses it, handled by
 * `branchPoint.ts`, and it is not a place a trim loop may end. `trimLoops.ts`
 * needs a curve's ends ON the domain rectangle, so the rectangle is what this
 * reports.
 *
 * ⚠ Distinct from `closedDirections`, which is the OTHER way a domain bound can
 * fail to be a rim: there the two bounds are the same locus (a seam), here one
 * bound is a single point (a pole). A sphere has both, in different directions.
 */
export function degenerateBounds(s: NurbsSurface): readonly DegenerateBound[] {
  const d = surfaceDomain(s);
  const countU = s.controls.length;
  const countV = s.controls[0].length;
  const same = (a: Vec3, b: Vec3): boolean => a.x === b.x && a.y === b.y && a.z === b.z;
  /** Is the knot at this end repeated `degree + 1` times? */
  const isolated = (knots: readonly number[], degree: number, count: number, end: 0 | 1): boolean => {
    const first = end === 0 ? 0 : count;
    for (let i = first; i <= first + degree; i++) if (knots[i] !== knots[first]) return false;
    return true;
  };

  const found: DegenerateBound[] = [];
  for (const end of [0, 1] as const) {
    // A `v` bound is a column of the net, read across every `u` row.
    if (isolated(s.knotsV, s.degreeV, countV, end)) {
      const j = end === 0 ? 0 : countV - 1;
      const p = s.controls[0][j];
      if (s.controls.every((row) => same(row[j], p))) {
        found.push({ along: "v", end, at: d.v[end], point: p });
      }
    }
    // A `u` bound is one row of the net, read along `v`.
    if (isolated(s.knotsU, s.degreeU, countU, end)) {
      const row = s.controls[end === 0 ? 0 : countU - 1];
      const p = row[0];
      if (row.every((q) => same(q, p))) {
        found.push({ along: "u", end, at: d.u[end], point: p });
      }
    }
  }
  return found;
}

/**
 * A pair of domain bounds that are THE SAME LOCUS on the surface.
 *
 * ⚠ Not "the surface is closed". A seam is a statement about two bounds of the
 * parameter rectangle; whether the surface closes smoothly across it is a
 * different question this type does not answer and does not need to.
 *
 * ⚠⚠ `lo` and `hi` are the bounds' own values out of `surfaceDomain`, bit for
 * bit, for `DegenerateBound.at`'s reason: `trimLoops.ts` decides which side of
 * the domain rectangle a curve ends on by exact equality, so a caller may
 * compare a parameter to either with `===`.
 */
export interface Seam {
  /** Which parameter is held at its bounds — `"u"` means `uLo` meets `uHi`. */
  readonly along: "u" | "v";
  readonly lo: number;
  readonly hi: number;
}

/**
 * The domain bounds that MEET — derived exactly from the control net, never
 * sampled and never measured.
 *
 * ⚠⚠⚠ **The exact counterpart of `degenerateBounds`, and it lives here for the
 * same reason that one does.** A pole is a bound that collapses to a point; a
 * seam is a pair of bounds that are one locus. Both are facts about the DATA,
 * both are read with `===`, and both exist so that a march can END on a number
 * a later exact test accepts rather than near one.
 *
 * ⚠⚠ It is deliberately NOT `closedDirections`, which samples five parameters
 * along each bound and compares them within `tol.modelling`. That is the right
 * instrument for asking whether an imported surface *happens* to close, and it
 * is the wrong one here: what a trim needs is the ability to say *this
 * parameter IS that parameter*, and a bound arrived at within a tolerance does
 * not satisfy `===`.
 *
 * ⚠⚠ The two conditions are `degenerateBounds`'s own, in the other direction,
 * and neither is a judgement:
 *
 * 1. **Both bounds are isolated** — the knot multiplicity at each end is
 *    `degree + 1`, so one row (or column) of the net carries the whole iso-line
 *    there. A knot vector not clamped at an end blends several rows into it,
 *    and this function says nothing about such a surface rather than guessing.
 *    ⚠ That is a stated limit, not an oversight — the same one stated for a
 *    pole.
 * 2. **The two rows agree, point for point and weight for weight**, compared
 *    with `===`.
 *
 * Under both, `S(lo, ·)` and `S(hi, ·)` are the same rational combination of
 * the same data, so they agree BIT FOR BIT rather than nearly. ⚠ Measured on
 * the fixtures of `quadrics.ts` at 21 parameters each: cone patch, sphere,
 * cylinder and double cone all 21/21 exact, worst difference `0.000e+0`; the
 * plane reports no seam, which is the vacuity guard saying the test can fail.
 *
 * ⚠ `===` per coordinate rather than `Object.is`, for `degenerateBounds`'s own
 * reason: a ring built as `cx * r` over a net containing `−1` puts `−0` and
 * `+0` in the same position, and those are the same point.
 */
export function seamsOf(s: NurbsSurface): readonly Seam[] {
  const d = surfaceDomain(s);
  const countU = s.controls.length;
  const countV = s.controls[0].length;
  /** Is the knot at this end repeated `degree + 1` times? */
  const isolated = (knots: readonly number[], degree: number, count: number, end: 0 | 1): boolean => {
    const first = end === 0 ? 0 : count;
    for (let i = first; i <= first + degree; i++) if (knots[i] !== knots[first]) return false;
    return true;
  };
  const w = s.weights;
  const found: Seam[] = [];

  if (isolated(s.knotsU, s.degreeU, countU, 0) && isolated(s.knotsU, s.degreeU, countU, 1)) {
    const lo = s.controls[0];
    const hi = s.controls[countU - 1];
    const points = lo.every((p, j) => p.x === hi[j].x && p.y === hi[j].y && p.z === hi[j].z);
    const weights = w === undefined || w[0].every((x, j) => x === w[countU - 1][j]);
    if (points && weights) found.push({ along: "u", lo: d.u[0], hi: d.u[1] });
  }

  if (isolated(s.knotsV, s.degreeV, countV, 0) && isolated(s.knotsV, s.degreeV, countV, 1)) {
    const points = s.controls.every((row) => {
      const a = row[0];
      const b = row[countV - 1];
      return a.x === b.x && a.y === b.y && a.z === b.z;
    });
    const weights = w === undefined || w.every((row) => row[0] === row[countV - 1]);
    if (points && weights) found.push({ along: "v", lo: d.v[0], hi: d.v[1] });
  }

  return found;
}

/**
 * Whether two parameters on `s` are the two sides of ONE seam — the exact test
 * `traceCrossing` uses before it may call a curve closed, and `trimLoops.ts`'s
 * reason for wanting it exact.
 *
 * ⚠ It requires OPPOSITE bounds. Two ends on the SAME bound of a seam really
 * are the same point of the surface when they coincide in space, so the
 * model-space closure test is right about them; only a pair that straddles the
 * seam is the case where a closure in space is a division in the domain.
 */
export function seamBetween(
  s: NurbsSurface,
  a: { readonly u: number; readonly v: number },
  b: { readonly u: number; readonly v: number },
): Seam | null {
  for (const seam of seamsOf(s)) {
    const pa = seam.along === "u" ? a.u : a.v;
    const pb = seam.along === "u" ? b.u : b.v;
    if ((pa === seam.lo && pb === seam.hi) || (pa === seam.hi && pb === seam.lo)) return seam;
  }
  return null;
}

export const closedDirections = (
  s: NurbsSurface,
  tol: Tolerance,
): { readonly u: boolean; readonly v: boolean } => {
  const d = surfaceDomain(s);
  const fracs = [0, 0.25, 0.5, 0.75, 1];
  const same = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) <= tol.modelling;
  const along = (lo: number, hi: number, at: (t: number, edge: number) => Vec3) =>
    fracs.every((f) => same(at(lo + (hi - lo) * f, 0), at(lo + (hi - lo) * f, 1)));
  return {
    u: along(d.v[0], d.v[1], (v, edge) => surfacePointAt(s, edge === 0 ? d.u[0] : d.u[1], v)),
    v: along(d.u[0], d.u[1], (u, edge) => surfacePointAt(s, u, edge === 0 ? d.v[0] : d.v[1])),
  };
};

export const surfaceNormalAt = (s: NurbsSurface, u: number, v: number): Vec3 => {
  const jet = surfaceJetAt(s, u, v);
  return cross(jet.du, jet.dv);
};

/**
 * The UNIT normal, or a refusal naming where it is undefined.
 *
 * ⚠⚠ `surfaceNormalAt` returns the raw cross product, which at a pole is
 * exactly `(0, 0, 0)`. That is honest and it is also **an emptiness that
 * type-checks as an answer** — a caller asking for a direction receives a
 * `Vec3` and nothing tells it the vector has no direction. Measured on a
 * rational sphere: `|n|` is **exactly zero** at both poles.
 *
 * ⚠ The test is `|du × dv| <= tol · |du| · |dv|`, which is **relative and
 * introduces no constant**. It says the partials are parallel to within the
 * modelling tolerance — which is the actual condition, and covers both the pole
 * where one partial vanishes and the degenerate parametrisation where they
 * merely align. An absolute epsilon here would mean one thing on a 1 mm fillet
 * and another on a survey grid.
 */
export function unitNormalAt(
  s: NurbsSurface,
  u: number,
  v: number,
  tol: Tolerance,
): Result<Vec3> {
  const jet = surfaceJetAt(s, u, v);
  const lu = Math.hypot(jet.du.x, jet.du.y, jet.du.z);
  const lv = Math.hypot(jet.dv.x, jet.dv.y, jet.dv.z);
  const n = cross(jet.du, jet.dv);
  const len = Math.hypot(n.x, n.y, n.z);

  /**
   * ⚠⚠ **TWO conditions, because they are two different degeneracies and the
   * first test written here caught only one.**
   *
   * `|du × dv| <= tol · |du| · |dv|` is the parallelism test and it is correct
   * for parallelism. At a POLE it fails to fire, and the reason is worth
   * keeping: `|du|` vanishes, so the product it is compared against vanishes
   * too, and a tiny number beats an even tinier one. Measured on a sphere's
   * south pole — `|n|` is 1.7e-15 and `tol · |du| · |dv|` is around 1e-27, so
   * the guard passed a point with no normal.
   *
   * A vanishing partial needs a scale that does NOT vanish with it, and the
   * other partial is the one to hand. So: **one partial negligible beside the
   * other**, or **the two parallel**. Neither constant is new — both are the
   * caller's modelling tolerance used relatively.
   */
  if (!(Math.min(lu, lv) > tol.modelling * Math.max(lu, lv))) {
    return refuse("geometry.refuse.surfaceNormalUndefined", { u: num(u), v: num(v) });
  }
  if (!(len > tol.modelling * lu * lv)) {
    return refuse("geometry.refuse.surfaceNormalUndefined", { u: num(u), v: num(v) });
  }
  return ok(v3(n.x / len, n.y / len, n.z / len));
}

/** An isocurve is a curve; the type is here so callers do not invent one. */
export type Isocurve = NurbsCurve;

/**
 * The curve across a surface at a fixed value of the other parameter.
 *
 * ⚠⚠ **Exact, not sampled.** A tensor-product surface is a curve whose control
 * points are themselves curves, so fixing `v` collapses the net one direction
 * at a time and leaves a genuine NURBS curve in `u` — same degree, same knot
 * vector, control points combined by the `v` basis. Nothing is evaluated at a
 * grid and re-fitted; there is no tolerance in it and no approximation to
 * report.
 *
 * ⚠ The rational case is the one to get right. The combined control point is
 * `Σⱼ Nⱼ wᵢⱼ Pᵢⱼ / Σⱼ Nⱼ wᵢⱼ` and the combined weight is that denominator —
 * **the point is the weighted average, not the plain one.** Using the plain sum
 * is correct for every weight-1 surface, which is every STEP fixture and every
 * real spline, so only a rational fixture can catch it.
 */
export function isocurveAt(
  s: NurbsSurface,
  fixed: "u" | "v",
  t: number,
  tol: Tolerance,
): Result<Isocurve> {
  const rows = s.controls.length;
  const cols = s.controls[0].length;
  const alongU = fixed === "v";
  const p = alongU ? s.degreeV : s.degreeU;
  const knots: KnotVector = alongU
    ? { degree: s.degreeV, count: cols, knots: s.knotsV }
    : { degree: s.degreeU, count: rows, knots: s.knotsU };
  const span = findSpan(knots, t);
  const N = basisFuns(knots, span, t);

  const outer = alongU ? rows : cols;
  const controls: Vec3[] = [];
  const weights: number[] = [];
  for (let i = 0; i < outer; i++) {
    let x = 0;
    let y = 0;
    let z = 0;
    let w = 0;
    for (let k = 0; k <= p; k++) {
      const j = span - p + k;
      const [a, b] = alongU ? [i, j] : [j, i];
      const wij = weightAt(s, a, b) * N[k];
      const c = s.controls[a][b];
      x += wij * c.x;
      y += wij * c.y;
      z += wij * c.z;
      w += wij;
    }
    controls.push(v3(x / w, y / w, z / w));
    weights.push(w);
  }

  // ⚠ Omitted when they are all one, so a polynomial surface yields a
  // polynomial curve rather than a rational one that happens to be. Built as
  // two shapes rather than with `weights: undefined`, which
  // `exactOptionalPropertyTypes` rejects — and rightly: "absent" and "present
  // and undefined" are different, and this file has spent a day on that
  // distinction in other clothes.
  const base = {
    degree: alongU ? s.degreeU : s.degreeV,
    knots: alongU ? s.knotsU : s.knotsV,
    controls,
  };
  return nurbsCurve(weights.every((x) => x === 1) ? base : { ...base, weights }, tol);
}

/** A tessellated surface, and whether it is the mesh that was asked for. */
export interface SurfaceMesh {
  readonly positions: readonly Vec3[];
  readonly triangles: readonly (readonly [number, number, number])[];
  /** ⚠ The largest measured distance from the mesh to the surface. */
  readonly worstDeviation: number;
}

/**
 * What `tessellateSurface` returns, and **the shortfall is not a field a caller
 * can skip.**
 *
 * ⚠⚠ This used to be `SurfaceMesh` with a `withinTolerance: boolean` on it. That
 * is honest — the refusal rule prefers a flag saying NOT VERIFIED over a refusal claiming
 * UNUSABLE, and `tessellate` on the curve side keeps exactly that shape for a
 * measured reason: refusing there made splines **draw as nothing** across six
 * Draft call sites, none of which checked a flag.
 *
 * ⚠ But "six call sites and none checked a flag" is the same sentence read the
 * other way. A returned boolean nobody has to read is the shape that ships
 * silently wrong output, and a coarse mesh is *drawable* — so nothing downstream
 * ever objects. The failure is a picture that is quietly less accurate than it
 * was asked to be, which is the one nobody reports.
 *
 * ⚠⚠ So the mesh lives on the SUCCESS variant only, and the shortfall variant
 * names it `coarse`. A caller writing `result.value.mesh` without narrowing on
 * `met` gets a **compile error**, not a coarse mesh. That is one entry point,
 * no second function differing only in failure mode, and no flag anybody can
 * skip — the trap `tessellate.ts` records and the hazard it left open, both
 * closed by the type rather than by a convention.
 *
 * ⚠ Done now because it is FREE now: zero callers in `src/`, and Draft imports
 * no surface function at all. It stops being free the day `ea`'s surface entity
 * lands, which is this week.
 */
export type TessellatedSurface =
  | { readonly met: true; readonly mesh: SurfaceMesh }
  | {
      readonly met: false;
      /** ⚠ Deliberately NOT called `mesh`: reaching it has to be a decision. */
      readonly coarse: SurfaceMesh;
      /** The tolerance that was asked for and not reached. */
      readonly asked: number;
    };

/**
 * The most cells a tessellation grid may have in one direction.
 *
 * ⚠ A cap, and the cost either way: too low returns a mesh coarser than asked
 * for — **honestly**, via `withinTolerance` — and too high spends memory on a
 * surface nobody can see the difference on. This one has a measured side only
 * above (128² × 2 = 32,768 triangles, which is
 * the same order as `refineFace`'s 100,000 cap for a whole face) and no measured
 * side below.
 *
 * ⚠⚠ **It bounds the grid's TOTAL size, not its divisions in one direction —
 * changed 2026-09-07, and the rationale above is why.** The resource this
 * protects is triangles and vertices; *divisions per axis* was only ever a proxy
 * for them, and it was a proxy that made a whole class of surface impossible to
 * mesh. A cylinder needs hundreds of divisions around and ONE along its ruling.
 * Capping each axis at 128 spent the entire budget on a straight line and left
 * the circle at 128 — **so `tessellateSurface` could not reach 1e-4 on a
 * cylinder at any grid size, and the cap was not the reason: the coupling was.**
 *
 * ⚠ Both bounds below are the OLD worst case exactly, so nothing about memory
 * moved — only the shapes the budget may be spent on.
 */
const MAX_GRID = 128;
/** ⚠ `128 × 128` cells → 32,768 triangles, identical to the old square worst case. */
const MAX_CELLS = MAX_GRID * MAX_GRID;
/** ⚠ `129 × 129` vertices, identical to the old square worst case. */
const MAX_POINTS = (MAX_GRID + 1) * (MAX_GRID + 1);

/**
 * Tessellate an untrimmed surface to a stated deviation.
 *
 * ⚠⚠ **The tolerance does NOT mean quite what `refineFace`'s does, and saying
 * so is the point.** `refineFace` measures the true perpendicular distance from
 * the flat triangle to the surface. This measures the distance from the flat
 * midpoint to **the surface point at the parametric midpoint**, which is an
 * upper bound on it — they coincide only where the parametrisation is
 * symmetric about that point, as it is on a cylinder.
 *
 * ⚠ So this is conservative: a mesh reported as within τ really is, and one
 * reported as outside it may not be. **Reusing the shape of `refineFace` is
 * good; reusing the word while measuring a different distance is the
 * `MAX_TRIANGLES` / `MAX_MESH_TRIANGLES` trap one dimension up**, so the
 * difference is named here rather than left to be discovered.
 *
 * ⚠ The grid doubles per direction rather than splitting per triangle. A
 * tensor-product surface has no trimming loop to respect, so red-green
 * refinement buys nothing an untrimmed grid does not already have — and the
 * size is knowable before anything is allocated, which is the lesson from
 * `refineFace` worth carrying.
 */
export function tessellateSurface(s: NurbsSurface, tol: Tolerance): Result<TessellatedSurface> {
  const d = surfaceDomain(s);
  const at = (i: number, n: number, lo: number, hi: number): number => lo + ((hi - lo) * i) / n;

  let nu = 2;
  let nv = 2;
  let worst = Number.POSITIVE_INFINITY;
  let met = false;
  /**
   * ⚠⚠ **The two directions refine INDEPENDENTLY, and refining them in lockstep
   * was a defect rather than an inefficiency.**
   *
   * Measured on a unit cylinder — a circle one way, a straight ruling the other:
   *
   *     chord   coupled 128×128    decoupled       met the bound?
   *     1e-3     16,641 points        144 optimal  both did
   *     1e-4     16,641 points                     ⚠⚠ coupled did NOT
   *     1e-5     16,641 points      1,470 points   ⚠⚠ coupled did NOT
   *
   * The ruling was given 128 divisions it did not need while the circle starved
   * at 128 where it needed 734. **A decoupled grid meets 1e-5 in 1,470 points
   * where the coupled one fails at 16,641** — strictly better on both axes at
   * once, which is the signature of a bug and not of a tuning choice.
   *
   * ⚠ Which direction to refine is decided by MEASURING both, not by inspecting
   * the surface. One probe per direction per level, and the acceptance test is
   * still the same `gridDeviation` as before — so the guarantee this function
   * makes is unchanged, and only the shape of the grid it arrives at has moved.
   */
  const fits = (a: number, b: number): boolean =>
    2 * a * b <= MAX_CELLS && (2 * a + 1) * (b + 1) <= MAX_POINTS;
  for (;;) {
    worst = gridDeviation(s, nu, nv, d);
    if (worst <= tol.tessellation) {
      met = true;
      break;
    }
    const canU = fits(nu, nv);
    const canV = fits(nv, nu);
    if (!canU && !canV) break;
    if (canU && canV) {
      // ⚠ Whichever double actually buys more. A tie goes to `u` so the walk is
      // deterministic — a mesh that depends on iteration order is not a mesh.
      if (gridDeviation(s, nu * 2, nv, d) <= gridDeviation(s, nu, nv * 2, d)) nu *= 2;
      else nv *= 2;
    } else if (canU) nu *= 2;
    else nv *= 2;
  }

  /**
   * ⚠⚠ **A collapsed control row is ONE vertex, not `n` copies of one.**
   *
   * At a pole the whole parameter line maps to a single point, and evaluating
   * it once per grid column produced `n` vertices that are the same point —
   * except they are not bit-identical, because the evaluation rounds
   * differently along the row. Measured on a revolved sphere: two of them at
   *
   *     z = 5.00000000000000000000  vs  5.00000000000000088818
   *
   * **exactly one ulp apart.** An exact weld cannot merge them, every fan
   * triangle uses both, and the zero-length edge between them ends up used 16
   * or 32 times — a non-manifold mesh, from this function, for a sphere.
   *
   * ⚠ A merge rule keyed to ulps was measured and would have been safe: the
   * two populations sit 1 ulp and 8e11 ulps apart, eleven orders of separation
   * (`tools/weld-margins.mjs`). **It was rejected because
   * the entire bound rests on `MAX_GRID`**, and a constant is something a later
   * session raises. Raise it to 4096 for a smoother sphere and the gap narrows
   * while nothing fails — the threshold goes on returning confident answers
   * that are quietly less safe.
   *
   * ⚠⚠ **This needs no threshold at all.** Whether a control row has collapsed
   * is bit-exact and knowable from the input, so the shared vertex is emitted
   * once and there is nothing to size and nothing to rot.
   *
   * ⚠ Seams are deliberately NOT merged here. The two sides of a closed surface
   * evaluate bit-identically — measured at 0.00 ulps on every closed body tried
   * — so an exact weld already joins them, and merging them here would change
   * the grid's index structure for no correctness gain.
   */
  /**
   * ⚠⚠ **Exact equality, and the guarantee it rests on is the CALLER's, not
   * this function's**.
   *
   * These are control points **as supplied**, compared against each other and
   * never against anything computed, so the operands are copies of one value
   * and `===` sees every duplicate.
   *
   * ⚠ **What breaks it is a caller who BUILDS a pole twice.** A control net
   * whose collapsed row is written `v3(r * Math.cos(0), r * Math.sin(0), z)` in
   * one place and `v3(r, 0, z)` in another is a row of points that differ by an
   * ulp — this returns false, the row is not collapsed, and the tessellator
   * emits exactly the ring of near-identical vertices this test exists to
   * prevent. **Silently**: the mesh is right to within a tolerance, and only the
   * non-manifold edge count downstream would notice.
   */
  const same = (a: Vec3, b: Vec3): boolean => a.x === b.x && a.y === b.y && a.z === b.z;
  const lastU = s.controls.length - 1;
  const lastV = s.controls[0].length - 1;
  const collapsedAtV0 = s.controls.every((row) => same(row[0], s.controls[0][0]));
  const collapsedAtV1 = s.controls.every((row) => same(row[lastV], s.controls[0][lastV]));
  const collapsedAtU0 = s.controls[0].every((p) => same(p, s.controls[0][0]));
  const collapsedAtU1 = s.controls[lastU].every((p) => same(p, s.controls[lastU][0]));

  const index = (i: number, j: number): number => i * (nv + 1) + j;
  /** Where a grid node's vertex actually lives, after collapsing degeneracies. */
  const canonical = (i: number, j: number): number => {
    if (collapsedAtV0 && j === 0) return index(0, 0);
    if (collapsedAtV1 && j === nv) return index(0, nv);
    if (collapsedAtU0 && i === 0) return index(0, 0);
    if (collapsedAtU1 && i === nu) return index(nu, 0);
    return index(i, j);
  };

  const slot = new Map<number, number>();
  const positions: Vec3[] = [];
  for (let i = 0; i <= nu; i++) {
    for (let j = 0; j <= nv; j++) {
      const c = canonical(i, j);
      if (slot.has(c)) continue;
      slot.set(c, positions.length);
      positions.push(surfacePointAt(s, at(i, nu, d.u[0], d.u[1]), at(j, nv, d.v[0], d.v[1])));
    }
  }
  const vertexAt = (i: number, j: number): number => slot.get(canonical(i, j)) as number;

  const triangles: [number, number, number][] = [];
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      const a = vertexAt(i, j);
      const b = vertexAt(i + 1, j);
      const c = vertexAt(i + 1, j + 1);
      const e = vertexAt(i, j + 1);
      // ⚠ At a collapsed row one of each pair degenerates to a repeated index
      // and is dropped. It was always a zero-area triangle; before, it was
      // emitted anyway and carried a facing that is the sign of a zero.
      if (a !== b && b !== c && c !== a) triangles.push([a, b, c]);
      if (a !== c && c !== e && e !== a) triangles.push([a, c, e]);
    }
  }
  const mesh: SurfaceMesh = { positions, triangles, worstDeviation: worst };
  return ok(met ? { met: true, mesh } : { met: false, coarse: mesh, asked: tol.tessellation });
}

/** The worst midpoint deviation of an `nu × nv` grid, without building it. */
function gridDeviation(
  s: NurbsSurface,
  nu: number,
  nv: number,
  d: { readonly u: readonly [number, number]; readonly v: readonly [number, number] },
): number {
  const at = (i: number, n: number, lo: number, hi: number): number => lo + ((hi - lo) * i) / n;
  let worst = 0;
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      const u0 = at(i, nu, d.u[0], d.u[1]);
      const u1 = at(i + 1, nu, d.u[0], d.u[1]);
      const v0 = at(j, nv, d.v[0], d.v[1]);
      const v1 = at(j + 1, nv, d.v[0], d.v[1]);
      // ⚠ `surfacePointAt`, not `surfaceJetAt(...).point` — see its note. These
      // are the two hottest loops in the tessellator and want a point only.
      const corners = [
        surfacePointAt(s, u0, v0),
        surfacePointAt(s, u1, v0),
        surfacePointAt(s, u1, v1),
        surfacePointAt(s, u0, v1),
      ];
      // ⚠ The CELL CENTRE, where a bilinear patch is farthest from the surface
      // it stands in for — the same argument `refineFace` makes for sampling
      // edge midpoints rather than the centroid, in the grid's own terms.
      const flat = v3(
        (corners[0].x + corners[1].x + corners[2].x + corners[3].x) / 4,
        (corners[0].y + corners[1].y + corners[2].y + corners[3].y) / 4,
        (corners[0].z + corners[1].z + corners[2].z + corners[3].z) / 4,
      );
      const on = surfacePointAt(s, (u0 + u1) / 2, (v0 + v1) / 2);
      worst = Math.max(worst, Math.hypot(flat.x - on.x, flat.y - on.y, flat.z - on.z));
    }
  }
  return worst;
}

/**
 * A curve swept along a straight vector.
 *
 * ⚠⚠ **Exact, and structurally so.** An extrusion is `C(u) + v·d`, which is a
 * tensor product of the curve with a degree-1 curve — so the surface is the
 * curve's control net repeated once, translated, with the curve's own weights
 * on both rows and its own knot vector in `u`. There is no sampling and no
 * tolerance in it.
 *
 * ⚠ The weights are shared between the two rows rather than recomputed. A
 * translation does not change a weight, and computing them twice is how the two
 * rows come to disagree.
 */
export function extrudeSurface(c: NurbsCurve, d: Vec3, tol: Tolerance): Result<NurbsSurface> {
  const controls = c.controls.map((p) => [p, v3(p.x + d.x, p.y + d.y, p.z + d.z)]);
  const base = {
    degreeU: c.degree,
    degreeV: 1,
    controls,
    knotsU: c.knots,
    knotsV: [0, 0, 1, 1],
  };
  return nurbsSurface(
    c.weights === undefined ? base : { ...base, weights: c.weights.map((w) => [w, w]) },
    tol,
  );
}

/**
 * A curve in the XZ half-plane revolved a full turn about the Z axis.
 *
 * ⚠⚠ **Exact, because a circle is exactly a rational quadratic.** Each control
 * point at radius `r` and height `z` becomes the nine-point circle of radius
 * `r` at that height, and the weights multiply. A revolved line is a cylinder
 * *exactly*, not to a tolerance — which is what makes this checkable against
 * the hand-built cylinder in the tests rather than against an oracle.
 *
 * ⚠ Refuses a profile that crosses the axis. A negative radius revolves into a
 * surface that passes through itself, and every quantity computed from it —
 * area, volume, normal — is then answering about a shape nobody asked for.
 */
export function revolveSurface(c: NurbsCurve, tol: Tolerance): Result<NurbsSurface> {
  for (const [i, p] of c.controls.entries()) {
    if (p.x < 0) {
      return refuse("geometry.refuse.revolveProfileCrossesAxis", { index: num(i), radius: num(p.x) });
    }
  }
  const w = Math.SQRT1_2;
  /** The unit circle's nine control points, and their weights. */
  const ring: readonly (readonly [number, number])[] = [
    [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0],
  ];
  const controls = ring.map(([cx, cy]) =>
    c.controls.map((p) => v3(cx * p.x, cy * p.x, p.z)),
  );
  const weights = ring.map((_, k) =>
    c.controls.map((_, i) => (k % 2 === 1 ? w : 1) * (c.weights?.[i] ?? 1)),
  );
  return nurbsSurface(
    {
      degreeU: 2,
      degreeV: c.degree,
      controls,
      weights,
      knotsU: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4],
      knotsV: c.knots,
    },
    tol,
  );
}

/**
 * A ruled surface between two curves — the loft with two sections.
 *
 * ⚠⚠ **Loft was predicted to be the first oracle-only construction here.
 * Looked at rather than predicted, and it is not.** A ruled loft is
 * `(1 − v)·C₀(u) + v·C₁(u)`, which is a tensor product with a degree-1 curve —
 * so it has two closed-form checks and needs no reference implementation:
 *
 * 1. **The interpolation property**: `S(u, 0) = C₀(u)` and `S(u, 1) = C₁(u)`,
 *    exactly, for every `u`. A loft that does not pass through its own sections
 *    is wrong whatever else it does, and this is checkable against the section
 *    curves themselves.
 * 2. **A ruled surface between two circles is exactly a CONE**, so every point
 *    satisfies the cone equation. That is a check on the interior, which the
 *    interpolation property alone does not reach.
 *
 * ⚠ It requires the sections to be **compatible** — same degree, same knot
 * vector — and refuses rather than making them so. Degree elevation and knot
 * merging are real operations with their own failure modes, and doing them
 * silently inside a loft is how a caller ends up with a surface whose
 * parametrisation is not the one it handed in.
 *
 * ⚠⚠ **A loft through THREE OR MORE sections is not built here.** It needs
 * interpolation — solving for control points that make the surface pass through
 * every section — and that is a different piece of work with a different
 * evidence question. Named rather than left as an implied capability.
 */
export function ruledSurface(c0: NurbsCurve, c1: NurbsCurve, tol: Tolerance): Result<NurbsSurface> {
  if (c0.degree !== c1.degree) {
    return refuse("geometry.refuse.loftSectionsIncompatible", {
      what: "degree",
      first: num(c0.degree),
      second: num(c1.degree),
    });
  }
  if (c0.knots.length !== c1.knots.length || c0.knots.some((k, i) => k !== c1.knots[i])) {
    return refuse("geometry.refuse.loftSectionsIncompatible", {
      what: "knot vector",
      first: num(c0.knots.length),
      second: num(c1.knots.length),
    });
  }
  const controls = c0.controls.map((p, i) => [p, c1.controls[i]]);
  const base = { degreeU: c0.degree, degreeV: 1, controls, knotsU: c0.knots, knotsV: [0, 0, 1, 1] };
  const w0 = c0.weights;
  const w1 = c1.weights;
  if (w0 === undefined && w1 === undefined) return nurbsSurface(base, tol);
  /**
   * ⚠ A rational section and a polynomial one loft together — the polynomial
   * side is weight 1 — but the RESULT is rational and must say so. Treating it
   * as polynomial because one side was is how a weight goes missing.
   */
  const weights = c0.controls.map((_, i) => [w0?.[i] ?? 1, w1?.[i] ?? 1]);
  return nurbsSurface({ ...base, weights }, tol);
}
