import { num, ok, refuse, type Result } from "../core/refusal";
import { coarser, sameScalar, type Tolerance } from "../core/tolerance";
import { length as norm } from "../core/vec";
import { tangentAtUnchecked } from "./evaluate";
import { domainOf, type NurbsCurve } from "./curve";

/**
 * Arc length, and the inversion of it — T0's third item.
 *
 * Draft's `Span` is the reason both halves are here rather than just the first:
 * Draft's DIVIDE and MEASURE walk a curve BY LENGTH, and `along.ts` says in as
 * many words that it wants "true arc length, not chord length". A curve
 * that can report its length and cannot answer "where am I 40 units along?"
 * satisfies neither command.
 *
 * **Gauss–Legendre per knot span, with panel doubling.** Per span because the
 * speed |C'(u)| is smooth INSIDE a span and generally is not across one — an
 * interior knot at full multiplicity is a corner, and a quadrature rule that
 * straddles it is integrating a function that does not have the derivatives the
 * rule's error bound assumes. Draft integrates ellipses the same way at
 * `ellipse.ts:329` and reaches the same conclusion from the other direction.
 *
 * **Doubling until two estimates agree, rather than a fixed panel count.** A
 * fixed count is a silent approximation: it is right for the curves it was tuned
 * on and quietly wrong for a tighter one, which is the refusal rule's whole
 * subject. This converges or it refuses.
 */

/** 10-point Gauss–Legendre nodes and weights on [−1, 1]. */
const GAUSS_NODES = [
  -0.9739065285171717, -0.8650633666889845, -0.6794095682990244, -0.4333953941292472,
  -0.1488743389816312, 0.1488743389816312, 0.4333953941292472, 0.6794095682990244,
  0.8650633666889845, 0.9739065285171717,
];
const GAUSS_WEIGHTS = [
  0.0666713443086881, 0.1494513491505806, 0.219086362515982, 0.2692667193099963,
  0.2955242247147529, 0.2955242247147529, 0.2692667193099963, 0.219086362515982,
  0.1494513491505806, 0.0666713443086881,
];

/**
 * How many times a panel count may double before the integral is called
 * non-convergent.
 *
 * A structural cap, not a tolerance: it bounds work, it does not decide what
 * "close enough" means. Twelve doublings is 4096 panels of a ten-point rule on a
 * single knot span — 40,960 evaluations of a function that is a polynomial
 * quotient on that span. A smooth integrand converges geometrically and gets
 * there in three or four; anything that reaches twelve is not going to arrive.
 */
const MAX_DOUBLINGS = 12;

/** How many safeguarded Newton steps a length inversion may take. */
const MAX_NEWTON = 100;

/**
 * A curve's length, and the map from distance back to parameter.
 *
 * Built once and reused, because the cumulative table costs a full integration
 * and DIVIDE asks for N stations along the same curve. Draft's `Span` has
 * exactly this shape for exactly this reason.
 */
export interface ArcLength {
  /** Total length over the curve's whole domain. */
  readonly total: number;
  /** Cumulative length at each knot break, `breaks[i]` ↔ `cumulative[i]`. */
  readonly breaks: readonly number[];
  readonly cumulative: readonly number[];
  /**
   * The parameter at `distance` along the curve from its start.
   *
   * Refuses a distance off the end rather than clamping. Draft's ellipse
   * clamps and says why — DIVIDE never asks and MEASURE stops when it would —
   * but that is a decision about a CALLER's contract, and making it here would
   * bake one caller's convenience into the kernel. `adapters/draft.ts` clamps
   * at the seam, where Draft's contract is the thing being satisfied.
   */
  paramAt(distance: number): Result<number>;
}

/** The distinct knot values bounding the spans inside the domain, ends included. */
function breaksOf(c: NurbsCurve): number[] {
  const [lo, hi] = domainOf(c);
  const out: number[] = [lo];
  for (const k of c.knots) {
    // Strict, and exact: a repeated knot is the SAME break, and admitting it
    // twice would hand the integrator a zero-width panel whose Gauss nodes all
    // coincide. Nothing here needs a tolerance to tell two floats apart —
    // either they are the same double or they bound a real interval.
    if (k > out[out.length - 1] && k < hi) out.push(k);
  }
  out.push(hi);
  return out;
}

/** ∫|C'(u)| du over `[a, b]`, by `panels` panels of the ten-point rule. */
function quadrature(c: NurbsCurve, a: number, b: number, panels: number): number {
  const h = (b - a) / panels;
  let total = 0;
  for (let i = 0; i < panels; i++) {
    const mid = a + h * (i + 0.5);
    for (let k = 0; k < GAUSS_NODES.length; k++) {
      total += GAUSS_WEIGHTS[k] * norm(tangentAtUnchecked(c, mid + (h * GAUSS_NODES[k]) / 2));
    }
  }
  return (total * h) / 2;
}

/**
 * ∫|C'(u)| du over `[a, b]`, refined until two successive estimates agree.
 *
 * ⚠ Agreement is `sameScalar` — the SAME scale-relative comparison the rest of
 * the kernel uses for "is this the same as that", not a private absolute test.
 * That matters more here than anywhere: an absolute modelling tolerance of 1e-9
 * against `circle-huge-offset`, whose length is 6.3e4, would demand a relative
 * precision of 1e-14 from a sum of positive doubles and could not be met by any
 * quadrature. Refusing that curve would be a bug in the tolerance model, not an
 * honest refusal — the two lengths ARE the same length at the tolerance asked
 * for, and only a comparison that knows about scale can say so.
 */
function integrate(c: NurbsCurve, a: number, b: number, modelling: number): Result<number> {
  if (b <= a) return ok(0);
  let panels = 1;
  let previous = quadrature(c, a, b, panels);
  for (let i = 0; i < MAX_DOUBLINGS; i++) {
    panels *= 2;
    const next = quadrature(c, a, b, panels);
    if (sameScalar(previous, next, modelling)) return ok(next);
    previous = next;
  }
  return refuse("geometry.refuse.lengthDidNotConverge", {
    lo: num(a),
    hi: num(b),
    panels: num(panels),
    estimate: num(previous),
  });
}

/**
 * Build the length map for a curve.
 *
 * The tolerance is BOTH explicit and carried: the caller is required to state
 * one, and requires the curve's own to travel with it, so the effective
 * tolerance is the coarser of the two. A caller asking for 1e-12 on a body built
 * at 0.01 gets 0.01 — the precision the geometry actually supports — rather than
 * a number that pretends the construction was tighter than it was.
 */
export function arcLength(c: NurbsCurve, tol: Tolerance): Result<ArcLength> {
  const effective = coarser(tol, c.tolerance);
  const breaks = breaksOf(c);
  const cumulative: number[] = [0];

  for (let i = 0; i + 1 < breaks.length; i++) {
    const piece = integrate(c, breaks[i], breaks[i + 1], effective.modelling);
    if (!piece.ok) return piece;
    cumulative.push(cumulative[cumulative.length - 1] + piece.value);
  }
  const total = cumulative[cumulative.length - 1];

  const paramAt = (distance: number): Result<number> => {
    if (!Number.isFinite(distance) || distance < 0 || distance > total) {
      // Float dust at the ends is not an error — a caller who computed
      // `total * (i / n)` can land a few ulps past `total` — but anything
      // further is a question about geometry that does not exist.
      if (sameScalar(distance, 0, effective.modelling)) return ok(breaks[0]);
      if (sameScalar(distance, total, effective.modelling)) {
        return ok(breaks[breaks.length - 1]);
      }
      return refuse("geometry.refuse.distanceOutsideCurve", {
        distance: String(distance),
        total: num(total),
      });
    }

    // Which knot span the distance falls in. Linear: a knot vector has tens of
    // entries, and a binary search here would be optimising the cheap half of a
    // function whose expensive half is a Newton loop over quadratures.
    let i = 0;
    while (i + 2 < breaks.length && cumulative[i + 1] < distance) i++;

    const lo = breaks[i];
    const hi = breaks[i + 1];
    const target = distance - cumulative[i];
    const spanLength = cumulative[i + 1] - cumulative[i];

    // The two ends of the span are known exactly and no search can improve on
    // them. This is not a shortcut for speed: the safeguarded loop below starts
    // by rejecting any initial guess that sits ON a bracket end, so a distance
    // of zero would be answered by a Newton iteration converging TOWARDS the
    // start parameter and stopping when it was close enough — which is a
    // different number from the start parameter, and at a cusp it is the
    // difference between a tangent that is undefined and one that is small,
    // noisy and confidently wrong.
    if (target <= 0) return ok(lo);
    if (target >= spanLength) return ok(hi);

    // Safeguarded Newton: the step is `remaining / speed`, which is exact for a
    // straight line and excellent for anything smooth — and which walks clean
    // off the curve where the speed is small.
    //
    // ⚠ Draft found this the expensive way and wrote it down at
    // `ellipse.ts`'s `paramAtDistance`: on a 1000:1 sliver the speed near the
    // ends of the major axis is the MINOR radius, the step is three orders of
    // magnitude too long, and the iteration converges to a parameter on another
    // lap. Fuzzing 20,000 arcs found it in 0.07% of cases. A NURBS has no
    // "another lap" to land on, but it has cusps, where the speed is zero and
    // the step is infinite — so the bracket is not belt-and-braces, it is the
    // only thing that terminates.
    let bracketLo = lo;
    let bracketHi = hi;
    let u = lo + ((hi - lo) * target) / spanLength;
    if (!(u > bracketLo && u < bracketHi)) u = (bracketLo + bracketHi) / 2;

    for (let step = 0; step < MAX_NEWTON; step++) {
      const so_far = integrate(c, lo, u, effective.modelling);
      if (!so_far.ok) return so_far;
      const error = so_far.value - target;
      if (sameScalar(so_far.value, target, effective.modelling)) return ok(u);

      if (error > 0) bracketHi = u;
      else bracketLo = u;

      const speed = norm(tangentAtUnchecked(c, u));
      const newton = speed > 0 ? u - error / speed : Number.NaN;
      u =
        Number.isFinite(newton) && newton > bracketLo && newton < bracketHi
          ? newton
          : (bracketLo + bracketHi) / 2;
    }

    return refuse("geometry.refuse.parameterSearchDidNotConverge", {
      distance: num(distance),
      lo: num(bracketLo),
      hi: num(bracketHi),
      steps: num(MAX_NEWTON),
    });
  };

  return ok({ total, breaks, cumulative, paramAt });
}
