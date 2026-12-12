import { num, ok, refuse, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import { isFinite3, type Vec3 } from "../core/vec";

/**
 * A NURBS curve, validated at construction — tier T0.
 *
 * **The shape of the data matches Draft's `BSpline`** in
 * `src/engine/geometry/bspline.ts` field for field, deliberately: that type is
 * what Draft's DXF importer already produces, and a kernel that needed its own
 * spelling of "degree, controls, knots, weights" would put a translation layer
 * on the one seam this package exists to cross. The two differences are stated
 * rather than smuggled — control points are spatial here (`core/vec.ts`), and a
 * curve carries the tolerance it was built at.
 *
 * **Construction is the only way in.** `nurbsCurve()` validates and returns a
 * `Result`; there is no way to hand an invalid curve to an evaluator, because
 * the alternative is every evaluator re-checking every invariant or — the thing
 * that actually happens — none of them checking and one of them dividing by a
 * zero-width knot interval.
 */
export interface NurbsCurve {
  /** Degree, not order. A cubic is 3. Matches DXF group 71 and Draft's field. */
  readonly degree: number;
  readonly controls: readonly Vec3[];
  /** Length is exactly `controls.length + degree + 1`. Clamped or not. */
  readonly knots: readonly number[];
  /** One per control point, all strictly positive. Absent means all 1. */
  readonly weights?: readonly number[];
  /** The tolerance this curve was built at, travelling with it. */
  readonly tolerance: Tolerance;
}

/** What a curve is defined over — `[knots[degree], knots[controls.length]]`. */
export const domainOf = (c: NurbsCurve): readonly [number, number] => [
  c.knots[c.degree],
  c.knots[c.controls.length],
];

/** The weight of control point `i`, with the polynomial default. */
export const weightAt = (c: NurbsCurve, i: number): number => c.weights?.[i] ?? 1;

/** Is this curve rational — does it have weights that are not all 1? */
export const isRational = (c: NurbsCurve): boolean =>
  c.weights !== undefined && c.weights.some((w) => w !== 1);

export interface NurbsCurveInput {
  readonly degree: number;
  readonly controls: readonly Vec3[];
  readonly knots: readonly number[];
  readonly weights?: readonly number[];
}

/**
 * Validate and build. Every refusal T0 promises lives here.
 *
 * The order matters: degree and counts first, because the later checks index
 * with `degree` and `controls.length` and would read past the end of an array
 * that has already failed. Finiteness last of the structural checks, because a
 * NaN knot passes a non-decreasing test by being false in both directions and
 * would otherwise reach `findSpan`'s binary search as an unorderable value.
 */
export function nurbsCurve(input: NurbsCurveInput, tol: Tolerance): Result<NurbsCurve> {
  const { degree, controls, knots, weights } = input;

  if (!Number.isInteger(degree)) {
    return refuse("geometry.refuse.degreeNotAnInteger", { degree: num(degree) });
  }
  if (degree < 1) return refuse("geometry.refuse.degreeBelowOne", { degree: num(degree) });

  // T0: "degree >= point count" refuses. A degree-p curve needs at least
  // p + 1 control points, one per basis function on a span.
  if (controls.length <= degree) {
    return refuse("geometry.refuse.tooFewControlPoints", {
      degree: num(degree),
      count: num(controls.length),
      needed: num(degree + 1),
    });
  }

  const expected = controls.length + degree + 1;
  if (knots.length !== expected) {
    return refuse("geometry.refuse.knotCountMismatch", {
      expected: num(expected),
      found: num(knots.length),
      degree: num(degree),
      count: num(controls.length),
    });
  }

  if (weights !== undefined && weights.length !== controls.length) {
    return refuse("geometry.refuse.weightCountMismatch", {
      expected: num(controls.length),
      found: num(weights.length),
    });
  }

  for (let i = 0; i < knots.length; i++) {
    if (!Number.isFinite(knots[i])) {
      return refuse("geometry.refuse.knotNotFinite", { index: num(i), value: String(knots[i]) });
    }
  }
  for (let i = 1; i < knots.length; i++) {
    if (knots[i] < knots[i - 1]) {
      return refuse("geometry.refuse.knotsNotNonDecreasing", {
        index: num(i),
        previous: num(knots[i - 1]),
        value: num(knots[i]),
      });
    }
  }

  for (let i = 0; i < controls.length; i++) {
    if (!isFinite3(controls[i])) {
      return refuse("geometry.refuse.coordinateNotFinite", { index: num(i) });
    }
    // T0: "weights <= 0" refuses. Strictly positive, and the reason is not
    // taste: the denominator of a rational curve is a convex combination of the
    // weights, so all-positive weights make it provably non-zero everywhere on
    // the domain and every evaluator in this package is entitled to divide by
    // it without a guard. A single negative weight puts a pole somewhere on the
    // curve, and the curve near a pole is not wrong so much as absent.
    if (weights !== undefined) {
      const w = weights[i];
      if (!Number.isFinite(w) || w <= 0) {
        return refuse("geometry.refuse.weightNotPositive", { index: num(i), value: String(w) });
      }
    }
  }

  const lo = knots[degree];
  const hi = knots[controls.length];
  if (hi <= lo) return refuse("geometry.refuse.emptyDomain", { lo: num(lo), hi: num(hi) });

  // ⚠ A NARROWER check than the domain one above, and not the same check twice.
  // Draft found this case and wrote it down in `bspline.ts`: a vector like
  // [0,0,0,1,1,1,1] at degree 2 spans [0,1] perfectly well and is still
  // malformed, because its end multiplicity is 4 where degree + 1 = 3 is the
  // most a clamped vector allows. The final span has collapsed, the last
  // control point is unreachable, and the curve silently stops short of its own
  // geometry. It is also the ONLY route to a zero-width knot interval inside
  // the basis recursion — which is why `basis.ts` proves its divisions are safe
  // rather than guarding them.
  // The same collapse at the OTHER end, which Draft's version does not check
  // and which is reachable: [0,0,0,0,1,1,1] at degree 2 has start multiplicity
  // 4, spans [0,1] by the domain test, passes the end-span test — and its FIRST
  // span is empty, so evaluating anywhere in it divides by a zero-width knot
  // interval and returns NaN. Symmetry is not the argument; the same proof in
  // `basis.ts` needs both ends.
  if (knots[degree] >= knots[degree + 1]) {
    return refuse("geometry.refuse.collapsedStartSpan", {
      lower: num(knots[degree]),
      upper: num(knots[degree + 1]),
    });
  }

  const last = controls.length;
  if (knots[last - 1] >= knots[last]) {
    return refuse("geometry.refuse.collapsedEndSpan", {
      lower: num(knots[last - 1]),
      upper: num(knots[last]),
    });
  }

  const curve: NurbsCurve =
    weights === undefined
      ? { degree, controls: [...controls], knots: [...knots], tolerance: tol }
      : { degree, controls: [...controls], knots: [...knots], weights: [...weights], tolerance: tol };
  return ok(curve);
}
