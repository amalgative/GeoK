import { num, ok, refuse, RefusalError, type Result } from "../core/refusal";
import { coarser, sameScalar, tolerance, type Tolerance } from "../core/tolerance";
import { length as norm, v3, type Vec3 } from "../core/vec";
import { derivativesAtUnchecked, pointAtUnchecked } from "../nurbs/evaluate";
import { arcLength } from "../nurbs/length";
import { tessellate } from "../nurbs/tessellate";
import { domainOf, nurbsCurve, type NurbsCurve } from "../nurbs/curve";

/**
 * The seam with Amalgative Draft.
 *
 * **Draft's interfaces are targeted exactly; no parallel vocabulary is invented
 * here.** The reason is leverage: anything
 * satisfying `Curve` gets Draft's intersection, TRIM, EXTEND, FILLET, CHAMFER
 * and Intersection snap for free, and `offsetCurve.ts` operates entirely over
 * that interface. Those four methods are "the highest-leverage four functions
 * in the project", and this file is the whole of what it takes to
 * hand a NURBS to all of them.
 *
 * The two interfaces below are RESTATED rather than imported: this package does
 * not depend on Draft (no dependency Draft would inherit, and the
 * dependency would point the wrong way besides). `test/adapters/contract.test.ts`
 * is what keeps the restatement honest.
 */

/** Draft's `Point`, from `src/engine/viewport/camera.ts`. Planar. */
export interface DraftPoint {
  readonly x: number;
  readonly y: number;
}

/** Draft's `Curve`, from `src/engine/geometry/curveIntersect.ts:69`. */
export interface DraftCurve {
  at(u: number): DraftPoint;
  deriv(u: number): DraftPoint;
  deriv2(u: number): DraftPoint;
  samples(tolerance: number): { u: number; p: DraftPoint }[];
  /**
   * ⚠ Parameter values in (0, 1) where the curve's own structure changes — a
   * NURBS's interior knots. Optional in Draft because a line, an arc and an
   * ellipse have none to declare, and for them the answer is genuinely
   * "nowhere" rather than "unknown". See `draftCurve` for the defect it exists
   * to prevent.
   */
  readonly breaks?: readonly number[];
}

/** Draft's `Station`, from `src/engine/geometry/along.ts`. */
export interface DraftStation {
  readonly point: DraftPoint;
  readonly angle: number;
}

/** Draft's `Span`, from `src/engine/geometry/along.ts:72` — exported there. */
export interface DraftSpan {
  readonly length: number;
  at(d: number): DraftStation;
}

/**
 * Is this curve flat in Draft's plane?
 *
 * A **proof rather than a sample**: a NURBS with positive weights lies inside
 * the convex hull of its control points, so a bound on the control points' `z`
 * is a bound on the curve's. Checking evaluated points instead would pass a
 * curve that leaves the plane between the parameters that happened to be tried.
 */
function planarRefusal(c: NurbsCurve, modelling: number): Result<null> {
  let worst = 0;
  let index = -1;
  c.controls.forEach((p, i) => {
    if (Math.abs(p.z) > worst) {
      worst = Math.abs(p.z);
      index = i;
    }
  });
  if (index >= 0 && !sameScalar(worst, 0, modelling)) {
    return refuse("geometry.refuse.notPlanarXY", {
      index: num(index),
      z: num(worst),
      tolerance: num(modelling),
    });
  }
  return ok(null);
}

const flatten = (v: Vec3): DraftPoint => ({ x: v.x, y: v.y });

/**
 * Present a NURBS curve as a Draft `Curve`.
 *
 * ## The reparameterisation, and why it is not hidden
 *
 * Draft's `u` runs `[0, 1]` across the whole curve; a NURBS runs over its knot
 * domain, which a DXF or STEP file states and which is very often neither 0 nor
 * 1. The map is affine — `u_domain = lo + t·(hi − lo)` — so the chain rule is a
 * constant factor per order:
 *
 *   dC/dt   = C'(u)  · (hi − lo)
 *   d²C/dt² = C''(u) · (hi − lo)²
 *
 * ⚠ **The square on the second is the whole of the risk here.** Omitting it
 * gives a first derivative that is right and a second that is wrong by the
 * domain length — which is exactly 1 for the normalised knot vectors most test
 * curves have, so a suite of `[0,1]` splines would never notice.
 * `quarter-circle-offset-domain` in the oracle case list exists for this.
 *
 * ## Evaluating outside [0, 1]
 *
 * Draft's `refine` in `curveIntersect.ts` runs Newton on `A(u) − B(v) = 0` and
 * evaluates at UNCLAMPED parameters mid-iteration, clamping only the answer. So
 * `at`, `deriv` and `deriv2` must return something outside the domain, and what
 * they return is the analytic continuation of the terminal knot span's own
 * polynomial — the same thing Draft's line adapter does when it extrapolates
 * `a + (b − a)·u`. That is a genuine value of a genuine polynomial, not a
 * fabricated one, which is why it does not break the refusal rule. The
 * kernel's own `pointAt` and `derivativesAt` refuse out-of-domain parameters;
 * these do not, and the difference is which contract is being satisfied.
 */
/**
 * Draft's `BSpline`, restated — the shape their `bspline.ts` takes, and the
 * only thing this package needs in order to be the engine underneath it.
 *
 * ⚠ Restated rather than imported, for the same reason as `DraftCurve` below:
 * a dependency Draft would inherit is forbidden, and it would point the wrong
 * way. Field-for-field with `src/engine/geometry/bspline.ts`.
 */
export interface DraftBSpline {
  /** Degree, not order — DXF group 71. A cubic is 3. */
  readonly degree: number;
  /** ⚠ 2D. Draft's splines are planar; `z` is supplied as 0. */
  readonly controls: readonly { readonly x: number; readonly y: number }[];
  readonly knots: readonly number[];
  /** Absent means all 1 — a polynomial B-spline rather than a rational one. */
  readonly weights?: readonly number[];
}

/**
 * The direction that was missing: Draft's spline INTO this kernel.
 *
 * ⚠⚠ **`draftCurve` and `draftSpan` only went outward**, so Draft could receive
 * a kernel curve but could not hand its own splines to the engine — which is
 * precisely what Draft's option B requires and the only kernel-side obstacle to
 * it. Everything else B needs (`nurbsCurve`, `pointAt`, `derivativesAt`,
 * `tessellate`, `arcLength`) has been exported since T0.
 *
 * ⚠ Validation is NOT duplicated here. Every refusal comes from `nurbsCurve`,
 * so a spline Draft accepts and this refuses produces the kernel's own named
 * key rather than a second opinion invented at the seam. Draft's
 * `bsplineRefusal` and this must agree or one of them is wrong, and
 * `test/adapters/contract.test.ts` is where that is checked by RUNNING both.
 */
export function kernelCurve(spline: DraftBSpline, tol: Tolerance): Result<NurbsCurve> {
  // ⚠ z = 0, not "some z". Draft's plane is the drawing plane and a spline that
  // arrived from a DXF has no third coordinate to preserve or to invent.
  const controls = spline.controls.map((p) => v3(p.x, p.y, 0));
  return nurbsCurve(
    {
      degree: spline.degree,
      controls,
      knots: spline.knots,
      ...(spline.weights === undefined ? {} : { weights: spline.weights }),
    },
    tol,
  );
}

export function draftCurve(c: NurbsCurve, tol: Tolerance): Result<DraftCurve> {
  const effective = coarser(tol, c.tolerance);
  const planar = planarRefusal(c, effective.modelling);
  if (!planar.ok) return planar;

  const [lo, hi] = domainOf(c);
  const width = hi - lo;
  const toDomain = (t: number): number => lo + width * t;

  /**
   * ⚠⚠ **Where the curve's own structure changes — its interior knots, mapped
   * onto Draft's `[0, 1]`.**
   *
   * Draft added this to `Curve` after this session handed them the endpoint
   * conditioning fixture, and the defect it fixes is worth recording here
   * because it is the reason the field exists rather than a convenience:
   * `offsetCurve`'s `regularity()` scans on a UNIFORM 1/512 step, **126 of
   * 1,753 splines in one real architectural drawing have an end knot span narrower than that**,
   * and the narrowest is 7.26e-5 — twenty-seven times finer than the step. The
   * second derivative half a span in is a hundred and fifty times its value at
   * the end, so a scan that steps over the span understates the peak curvature
   * and `regularity` ACCEPTS an offset distance it should refuse. The result is
   * a self-intersecting offset with nothing to say so.
   *
   * ⚠ This is the curve telling a sampler where to look, rather than the
   * sampler guessing finer and hoping. Distinct values only, ends excluded —
   * a break at 0 or 1 is not interior and a sampler already visits both.
   */
  const [dlo, dhi] = [c.knots[c.degree], c.knots[c.controls.length]];
  const breaks: number[] = [];
  for (const k of c.knots) {
    if (k <= dlo || k >= dhi) continue;
    const t = (k - dlo) / (dhi - dlo);
    if (breaks.length === 0 || Math.abs(breaks[breaks.length - 1] - t) > 0) breaks.push(t);
  }

  return ok({
    breaks,
    at: (t) => flatten(pointAtUnchecked(c, toDomain(t))),
    deriv: (t) => {
      const d = derivativesAtUnchecked(c, toDomain(t)).first;
      return { x: d.x * width, y: d.y * width };
    },
    deriv2: (t) => {
      const d = derivativesAtUnchecked(c, toDomain(t)).second;
      return { x: d.x * width * width, y: d.y * width * width };
    },
    /**
     * ⚠ **The one place in this package that throws** — see `RefusalError`.
     *
     * Draft's signature is `samples(tolerance): {u, p}[]`, an array with nowhere
     * to put a reason, and the refusal rule does not leave a third option: a polyline that
     * silently misses the tolerance it was handed is the failure this document
     * is about. Every structural refusal has already happened, at `draftCurve`,
     * so the only way here is a subdivision that will not converge.
     *
     * The bare number Draft passes is a TESSELLATION tolerance — it is the
     * chord deviation `arcCurve` bounds with a sagitta in `curveIntersect.ts`.
     * The tolerance model's other tolerance is not available on this call and
     * is taken from the curve, which is what "tolerance travels with geometry" buys.
     */
    samples: (chordTolerance) => {
      const built = tolerance(effective.modelling, chordTolerance);
      if (!built.ok) throw new RefusalError(built.refusal);
      const result = tessellate(c, built.value);
      // ⚠ Only INVALID INPUT throws now. Non-convergence returns points with
      // the flag false, and Draft's `Curve.samples` has nowhere to put a flag —
      // its callers draw what they are given. Throwing there was this adapter
      // committing the same defect Draft found in the proposal: a curve that
      // renders today would have stopped rendering.
      if (!result.ok) throw new RefusalError(result.refusal);
      return result.value.samples.map((s) => ({ u: (s.u - lo) / width, p: flatten(s.p) }));
    },
  });
}

/**
 * Present a NURBS curve as a Draft `Span` — DIVIDE, MEASURE, and length.
 *
 * The length table is built once, here, rather than per station: DIVIDE asks for
 * N points along one curve and `along.ts` walks the spans in order, so rebuilding
 * the cumulative integral per call would make an N-way divide cost N integrations
 * of the whole curve.
 */
export function draftSpan(c: NurbsCurve, tol: Tolerance): Result<DraftSpan> {
  const effective = coarser(tol, c.tolerance);
  const planar = planarRefusal(c, effective.modelling);
  if (!planar.ok) return planar;

  const table = arcLength(c, effective);
  if (!table.ok) return table;
  const { total, paramAt } = table.value;

  return ok({
    length: total,
    at: (d) => {
      // Clamped, because Draft's contract is clamped: `along.ts` walks
      // `[0, length]` and `ellipse.ts` records why a distance past the end
      // returns the end — DIVIDE never asks and MEASURE stops when it would.
      // The kernel's `paramAt` refuses instead; the decision belongs to the
      // caller's contract and this is where that contract is.
      const clamped = Math.max(0, Math.min(d, total));
      const u = paramAt(clamped);
      if (!u.ok) throw new RefusalError(u.refusal);

      const jet = derivativesAtUnchecked(c, u.value);
      // The direction of travel, exactly. At an ordinary point that is the
      // first derivative. At a CUSP — repeated control points at full knot
      // multiplicity — the first derivative vanishes and the tangent direction
      // is the limit of `C'/|C'|`, which Taylor gives as the direction of the
      // first non-vanishing derivative. Using `C''` there is the exact answer,
      // not a nearby-sample approximation to it.
      const dir = norm(jet.first) > 0 ? jet.first : jet.second;
      /**
       * ⚠ `Number.isFinite`, not `> 0`. The control points reaching here are
       * already checked finite by `nurbsCurve`, so this is defence rather than
       * a live defect — but the cost of being wrong is specific: `atan2` of a
       * non-finite direction returns **NaN**, and this function's whole output
       * is an angle. A NaN angle crosses the seam into Draft looking exactly
       * like an angle.
       *
       * ⚠⚠ The same signature as the STEP radii fixed beside it and as Draft's
       * own solid dimensions: `!(x > 0)` catches NaN and accepts Infinity.
       * Fixed here too rather than argued away, because a reachability argument
       * is a claim about code somewhere else and it decays silently.
       */
      if (!Number.isFinite(norm(dir)) || !(norm(dir) > 0)) {
        throw new RefusalError({
          key: "geometry.refuse.tangentUndefined",
          params: { u: num(u.value) },
        });
      }
      return { point: flatten(jet.point), angle: Math.atan2(dir.y, dir.x) };
    },
  });
}
