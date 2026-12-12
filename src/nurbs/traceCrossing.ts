import { num, ok, refuse, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import { cross, dist, distanceToSegment, dot, length, sub, type Vec3 } from "../core/vec";
import {
  degenerateBounds,
  seamBetween,
  surfaceDomain,
  surfaceJetAt,
  surfacePointAt,
  type DegenerateBound,
  type NurbsSurface,
  type Seam,
} from "./surface";
import { crossingNear, type SurfaceCrossing } from "./intersect3";

/**
 * Why a march stopped — an OBSERVATION made at the moment it stopped, never a
 * conclusion drawn afterwards.
 *
 * ⚠⚠ This exists because a bare polyline cannot tell a complete intersection
 * from a sliver of one. Measured: tracing the great circle `y = 0` on a sphere
 * from beside the seam returns **4 points and a length of 0.028 against a true
 * 31.42** — 0.09% of the curve — and it is shaped exactly like the 459-point
 * meridian that is a genuine result. The caller has no way to tell them apart.
 *
 * ⚠ Draft named this as the `crossingStepUnbounded` lesson pointed the other
 * way: there a refusal claimed a cause the loop could not observe, and was
 * renamed to say only what it saw. Here the cause IS observed — at the stop,
 * with no inference — and was simply not being reported. Same asymmetry,
 * opposite sign.
 *
 * ⚠⚠ **ORDER-DEPENDENT. These name which check tripped first, not what the
 * curve did**, and the names sound like facts about the geometry when they are
 * not. The evidence is in this file's own fixtures: the Steinmetz edge is
 * symmetric, both its ends are branch points, and they report DIFFERENT causes
 * — `degeneracy` at one, `crossingLost` at the other, because at that end the
 * refiner failed before the flip test ran.
 *
 * ⚠⚠ So `crossingLost` still spans two situations a B-rep must treat
 * OPPOSITELY: a real geometric end, where the edge is complete and the loop
 * closes, and an instrument failure, where a crossing that exists was lost and
 * the edge is a hole that must not be closed over. `patchBoundary` is
 * unambiguous; `crossingLost` is not.
 *
 * ⚠⚠⚠ **ONE of those two was removed on 2026-09-18 rather than diagnosed, and
 * that is the shape to copy.** The great circle through a sphere's poles used to
 * stop at both and report `crossingLost` at both. It now reports
 * `degenerateBound`, because `degenerateBounds` reads the collapsed iso-line off
 * the CONTROL NET before any marching happens — so the end is named from the
 * surface's own data instead of being guessed at from how the refiner failed.
 * **The ambiguity was not in the values; it was in stopping short of a place the
 * geometry could have been asked about directly.**
 *
 * ⚠ **For what remains, do not resolve it from these values — ask the geometry
 * at the end point**, which does not care which check tripped. Measured over
 * this tier's fixtures, two ratios at a stopped end separate the three
 * situations:
 *
 * | stopped end | `min(|S_u|,|S_v|)/max(…)` | `|n₁×n₂|/(|n₁||n₂|)` |
 * |---|---|---|
 * | pole (great circle, MARCHED end) | **3.2e-3** | 1.0 |
 * | pole (structural terminus) | **0** | **0** |
 * | branch point (Steinmetz) | 0.35 | **8e-3** |
 * | patch edge (seam, conics) | 0.7–1.0 | 0.6–1.0 |
 *
 * ⚠⚠ The second row is why the ratios no longer identify a pole and no longer
 * need to: at the exact degeneracy every measure reads zero, including the one
 * this tier rejected as blind. The reading that separates anything is the one a
 * step short — the MARCHED end, `points[-2]` when the last point is a structural
 * terminus. `traceCrossing.test.ts` names that point `marchedEnd` and says so.
 *
 * ⚠ With the caveat that makes it a judgement rather than a test: the values
 * are read where the march STOPPED, which is a step short of the degeneracy it
 * was approaching, so the separation is about two orders rather than the clean
 * collapse to zero the exact point would give. Any threshold between 3e-3 and
 * 0.35 is a chosen number, and the tolerance discipline has opinions about
 * those. The first probe
 * written for this used `|S_u×S_v|/(|S_u||S_v|)` and reported 1.0 everywhere —
 * that ratio is the ANGLE between the derivatives and divides out the exact
 * magnitude in question.
 */
export type TraceStop =
  /** The march came back to where it began. See `CrossingCurve.closed`. */
  | "closed"
  /** A parameter reached the edge of one surface's domain. The curve may well
   *  continue on an adjoining patch; this march cannot say. */
  | "patchBoundary"
  /**
   * The curve ended ON a collapsed iso-line — a whole domain edge that is one
   * point in space, such as a sphere's pole.
   *
   * ⚠⚠ **The end parameter is EXACT**, because the bound it sits on is a number
   * out of `surfaceDomain` rather than a number the refiner converged to: see
   * `degenerateBounds`. `reach` is `0` for this end for the same reason, and it
   * is the only stop other than `closed` for which that is a fact rather than a
   * default.
   *
   * ⚠ It does NOT mean the curve ends in space. A great circle through a
   * sphere's poles carries on out of the pole at a different `u`; which one is
   * a question about the surface's parameterisation, not about this march, and
   * this march does not answer it. Same shape as `patchBoundary`.
   */
  | "degenerateBound"
  /** The direction vanished or reversed — a branch point or a tangency, where
   *  the intersection stops being one smooth curve. */
  | "degeneracy"
  /** The refiner could not land a crossing for the next step. */
  | "crossingLost"
  /** The sagitta could not be met even at the smallest step the tolerance
   *  allows, so continuing would have meant exceeding it silently. */
  | "toleranceUnreachable";

/**
 * Which surface's seam, if either, the two coincident ends of a closed curve
 * straddle.
 *
 * ⚠⚠⚠ **Both, separately, because a curve can be a HOLE in one domain and a
 * CUT in the other — and that is not a corner case, it is the drilled hole.**
 * A cylinder through a plane traces one circle. In the plane's domain it closes
 * in the interior, touches no bound, and is a hole `trimLoopsFromCurve` is
 * right to refuse. In the CYLINDER's domain the same circle runs from `u = uLo`
 * to `u = uHi` and divides it into two tubes. One `Seam | null` would have had
 * to pick one of those and would have told a caller trimming the plane that its
 * domain was divided.
 *
 * ⚠ Found by a test that asserted `null` for the drilled hole and got the
 * cylinder's seam. The test was wrong and the field was ambiguous; the
 * assertion now names the surface.
 */
export interface SeamCrossing {
  /** The seam of the FIRST surface the ends straddle, or `null`. */
  readonly s1: Seam | null;
  /** The seam of the SECOND surface the ends straddle, or `null`. */
  readonly s2: Seam | null;
}

/** Neither surface's seam is straddled — the value for every open curve. */
const NO_SEAM: SeamCrossing = { s1: null, s2: null };

/** A marched intersection curve, as points that each lie on both surfaces. */
export interface CrossingCurve {
  /**
   * The curve, in order. ⚠ When `closed`, the first point is NOT repeated at
   * the end — join last to first.
   *
   * ⚠⚠ **Unless `acrossSeam` names a seam, and then it is not a repeat to
   * remove.** The last point is the first point's position named by its OTHER
   * parameter — `(uHi, v)` beside `(uLo, v)` — so both are kept and joining
   * last to first adds a segment of length zero rather than closing anything.
   * A caller working in the domain needs both; a caller working in space may
   * ignore the duplicate position. See `acrossSeam`.
   */
  readonly points: readonly SurfaceCrossing[];
  /**
   * ⚠⚠ **`true` means THE TWO ENDS COINCIDE IN SPACE. It does not mean the
   * curve is closed**, and the difference is not pedantry.
   *
   * Draft named this and it is the same shape as the `surfacesTangent` error in
   * `intersect3.ts`: a geometric observation standing in for a topological
   * fact. On a closed surface the seam is exactly where distinct `(u,v)` map to
   * one `(x,y,z)` — and so is a pole, where a whole parameter line collapses to
   * a point. So two ends landing on the same 3D point does not establish that
   * they are the same point *on the surface*.
   *
   * ⚠ It is checked this way on purpose: comparing ends in model space works
   * without the tracer knowing what a seam is, or which surfaces have one, and
   * that independence is worth keeping while nothing needs otherwise. What is
   * NOT worth having is the next reader inferring the topological claim from
   * the geometric one.
   *
   * ⚠⚠ The trigger for changing it, agreed with Draft, was **the first fixture
   * where a traced curve reaches a pole from two directions** — two ends on one
   * pole from different `u`, which this flag would call closed. It was probed
   * and not reached: Viviani's curve (sphere R=5 against a cylinder r=2.5
   * through the axis) touches a pole at ONE end only, ends 7.06 apart, correctly
   * open. That was a failure to reach it, not a proof that it could not be.
   *
   * ⚠⚠⚠ **Reached and answered on 2026-09-18.** Terminating structurally at a
   * collapsed iso-line makes a pole an ordinary end, so two ends on one pole is
   * now constructible rather than hypothetical. The model-space comparison is
   * therefore SKIPPED when either end stopped at a degenerate bound — see the
   * `onCollapse` guard at the foot of `traceCrossing`. It answers in the safe
   * direction: a curve that leaves a pole and returns to it divides the domain
   * between two parameters on that bound, and calling it closed would turn a cut
   * into a hole.
   *
   * ⚠⚠⚠ **And the SEAM half of the same sentence was answered on 2026-09-19 —
   * the case this comment named FIRST and acted on last.** The paragraph above
   * lists the seam and the pole together as the two places distinct `(u,v)` map
   * to one `(x,y,z)`; `onCollapse` covered the pole, and the seam went on being
   * decided by the model-space comparison. A plane cutting right across a closed
   * patch — the commonest cut a half-space makes, and every circle of latitude
   * on a sphere — reaches both `u` bounds bit-true and was then reported
   * `closed` with one of those two ends DELETED, so `trimLoopsFromCurve` refused
   * it `parameterOutsideDomain`. The `onSeam` guard at the foot of
   * `traceCrossing` answers it in the same safe direction and from the same kind
   * of evidence: `seamsOf` reads the seam off the CONTROL NET, and no tolerance
   * appears in the decision.
   *
   * ⚠ What `closed` means is unchanged; it is simply reached by fewer curves. A
   * genuine loop in the interior of a patch — a drilled hole — still reports
   * `true`, and that is the case `trimLoops.ts` is right to refuse.
   */
  readonly closed: boolean;
  /**
   * ⚠⚠⚠ **The seams the two coincident ends straddle — the one case where
   * `closed` is true and the last point is NOT a repeat of the first.**
   *
   * Populated ONLY together with `closed`, and it says which of the two claims
   * `closed` used to conflate is being made, PER SURFACE — see `SeamCrossing`,
   * and the drilled hole that is a hole in one domain and a cut in the other. A curve that closes in the
   * interior of BOTH patches comes back with both fields `null` and its
   * duplicate end removed, exactly as before. A curve that closes ACROSS A SEAM
   * of EITHER surface keeps both ends, because they are one point in SPACE and two
   * different points in the DOMAIN: `(uLo, v)` and `(uHi, v)`, both bit-true
   * domain bounds.
   *
   * ⚠⚠ **This is the difference between a cut and a hole, and deleting the end
   * made every cut across a seam look like a hole.** A circle of latitude
   * divides a sphere into two discs; in the parameter rectangle it is a line
   * from `u = uLo` to `u = uHi`, which is what `trimLoopsFromCurve` divides a
   * domain with. With the end deleted it reached no boundary and was refused
   * `parameterOutsideDomain`.
   *
   * ⚠ Derived from the CONTROL NET by `seamsOf`, with no tolerance in the
   * decision — the same answer `degenerateBounds` gives for a pole, and for the
   * same reason: `trimLoops.ts` tests a curve's ends against the domain bounds
   * with `===`, so an end that is merely near one is no end at all.
   */
  readonly acrossSeam: SeamCrossing;
  /** The largest sagitta measured between a chord and the curve it spans. */
  readonly deviation: number;
  /**
   * Why the march stopped at each END of `points` — `first` for the beginning
   * of the polyline, `last` for its end. Both are `"closed"` when `closed`.
   *
   * ⚠ `"patchBoundary"` is the one to read carefully: it means the curve ran
   * out of SURFACE, not that it ran out of curve, and a caller stitching a
   * B-rep together has to decide what continues there.
   */
  readonly stoppedBecause: { readonly first: TraceStop; readonly last: TraceStop };
  /**
   * How far this curve may extend beyond each end — the length of the last step
   * the march took there, in model units.
   *
   * ⚠⚠ **A bound carried as data, because the quantity it bounds is not a
   * function of anything.** A march stops one step before the feature it is
   * approaching, and where that step happened to land is arbitrary. Measured on
   * the Steinmetz edge over 30 ends, varying radius from 0.3 to 300 and
   * tessellation tolerance from 1e-2 to 1e-5:
   *
   * - the shortfall follows **neither** model scale (`gap/radius` drifts two
   *   orders) **nor** tolerance (3.3e-2 at τ=1e-4 but 8.0e-4 at τ=1e-5,
   *   non-monotonic)
   * - it is distributed roughly uniformly across `[0, one step]` — 0.000,
   *   0.093, 0.250, 0.897, 0.546, 0.086, 0.948 …
   * - and it **never exceeded one final step**; worst ratio 0.948
   *
   * ⚠ So no formula can predict it and no constant can be right for every
   * model. What is well defined is this bound, which the march knows exactly at
   * the moment it stops. A caller joining edges into a shell needs "how far
   * might this end be from where the curve really ends", and that is a
   * different question from "what is the modelling tolerance" — 0.025 on a
   * 10 mm part is a fillet, not a rounding error.
   *
   * ⚠⚠ **The bound is STRUCTURAL for a `degeneracy` end and OBSERVED for the
   * others, and the difference matters to anyone joining edges.**
   *
   * Draft asked whether an earlier "worst ratio 0.948 over 30 ends" was a proof
   * or a maximum. It was a maximum, and sweeping 912 ends found it violated —
   * so the question was worth asking and the answer changed the code twice.
   *
   * For `degeneracy` the argument is now structural: the tangent reversed
   * between the last accepted point and the rejected one, so the branch point
   * lies **between them on the curve**, and `reach` is the chord spanning it.
   * Swept over 538 such ends across nine radii and nine tolerances: never
   * exceeded, and **attained with equality** in 8 of them to within 5e-14
   * relative — the rejected step had landed exactly on the branch point.
   *
   * ⚠ For `crossingLost` and `toleranceUnreachable` it is the attempted step
   * length and is NOT a proof: the refiner gave up, and nothing establishes
   * that the curve ends within one more step. Treat those as "at least this
   * far, possibly more". `patchBoundary` ends at the patch edge exactly, and a
   * `closed` curve has no ends at all.
   *
   * ⚠⚠ `degenerateBound` reports **0**, and it is a fact rather than a default:
   * the end is the domain bound itself, taken from `surfaceDomain`, so there is
   * no shortfall for a bound to describe. ⚠ A caller reading `reach === 0` must
   * therefore read it as *"this end is exact"* rather than *"this curve is
   * closed"* — the two stops that report it are `closed` and `degenerateBound`,
   * and `stoppedBecause` is what tells them apart.
   */
  readonly reach: { readonly first: number; readonly last: number };
}

/**
 * The parameters at which a surface passes through a given point, or `null`.
 *
 * ⚠⚠ **Two unknowns and three equations, which is why this is not
 * `crossingNear`.** `crossingNear` solves `S₁ − S₂ = 0` in four unknowns, an
 * under-determined system whose solution set is a curve. Here the target is a
 * fixed point, so the system is OVER-determined and the question it answers is
 * different in kind: *is this point on the surface at all?* Gauss–Newton on the
 * normal equations descends to the nearest point of the surface, and the
 * residual there is the answer.
 *
 * ⚠⚠ It exists because at a degenerate bound `crossingNear` cannot be used:
 * `∂S/∂u` is identically zero along the collapsed line, so one column of its
 * Jacobian is zero and the minimum-norm step is unbounded. Measured on the
 * rational sphere against the plane `y = 0`: seeded at `v₁ = 10⁻⁹` it converges
 * happily, and seeded at `v₁ = 0` — the pole itself, a point that IS on both
 * surfaces — it returns `crossingStepUnbounded` with a gap of 9.6e-6. The pole
 * is a genuine crossing that the general solver structurally cannot land.
 *
 * ⚠ The acceptance test is `gap <= tol.modelling`, in MODEL space — the same
 * test `crossingNear` applies, for the same reason `intersect3.ts` gives: a
 * distance between two 3D points is what the caller's modelling tolerance is
 * for. No parameter-space quantity is compared to anything here.
 *
 * ⚠ `null` rather than a `Result` because the only caller treats failure as
 * "nothing established" and reports that through `TraceStop`. A refusal key
 * nothing can surface is a promise the catalogue cannot keep.
 */
function preimageOn(
  s: NurbsSurface,
  target: Vec3,
  seedU: number,
  seedV: number,
  tol: Tolerance,
  maxSteps = 60,
): { readonly u: number; readonly v: number } | null {
  const d = surfaceDomain(s);
  const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
  let u = clamp(seedU, d.u[0], d.u[1]);
  let v = clamp(seedV, d.v[0], d.v[1]);
  for (let step = 0; step < maxSteps; step++) {
    const j = surfaceJetAt(s, u, v);
    const r = sub(j.point, target);
    if (length(r) <= tol.modelling) return { u, v };
    const auu = dot(j.du, j.du);
    const auv = dot(j.du, j.dv);
    const avv = dot(j.dv, j.dv);
    const bu = dot(j.du, r);
    const bv = dot(j.dv, r);
    const det = auu * avv - auv * auv;
    // ⚠ `!(|det| > 0)` rather than a small number, for `solve3`'s reason in
    // `intersect3.ts`: the system is unusable exactly when it is singular, and
    // this form catches NaN too without anyone choosing a threshold.
    if (!(Math.abs(det) > 0)) return null;
    u = clamp(u - (bu * avv - bv * auv) / det, d.u[0], d.u[1]);
    v = clamp(v - (bv * auu - bu * auv) / det, d.v[0], d.v[1]);
  }
  return null;
}

/**
 * March the intersection curve of two surfaces, starting from a crossing on it.
 *
 * ⚠⚠ **The direction is the cross product of the two normals.** At a point on
 * the intersection the curve lies in both tangent planes, so it runs along
 * `n₁ × n₂`. That is exact, not estimated — and it is also the whole reason a
 * tangency cannot be marched: when the normals align the cross product
 * vanishes, and there is no direction to go. `crossingNear` will happily *find*
 * a tangential contact point (see `intersect3.ts`); this refuses to pretend a
 * curve leaves it.
 *
 * ⚠⚠ **Step size is set by MEASURED deviation, not by a curvature formula.**
 * Each proposed step is checked by refining the midpoint and measuring how far
 * it sits off the chord — the actual sagitta, in model units. Too far and the
 * step halves; comfortably inside and it grows. A curvature estimate would be a
 * second implementation of the surface's second derivatives, and the failure
 * mode of getting it slightly wrong is a curve that looks converged.
 *
 * ⚠ Draft's caution, which is this repository's own slice-1 finding pointed
 * back at it: **do not check a marched curve by a convergence rate in the
 * sample count.** A quadrature over a curved boundary oscillates inside a
 * shrinking envelope rather than descending monotonically, and a marched curve
 * has the same character for the same reason. The tests compare against the
 * analytic curve directly.
 */
export function traceCrossing(
  s1: NurbsSurface,
  s2: NurbsSurface,
  start: SurfaceCrossing,
  tol: Tolerance,
  maxPoints = 2000,
): Result<CrossingCurve> {
  const d1 = surfaceDomain(s1);
  const d2 = surfaceDomain(s2);

  /** The curve's unit tangent at a crossing, or null where it has none. */
  const tangentAt = (c: SurfaceCrossing): Vec3 | null => {
    const a = surfaceJetAt(s1, c.u1, c.v1);
    const b = surfaceJetAt(s2, c.u2, c.v2);
    const n1 = cross(a.du, a.dv);
    const n2 = cross(b.du, b.dv);
    const t = cross(n1, n2);
    const len = length(t);
    /**
     * ⚠ RELATIVE and DERIVED. `|n₁ × n₂| = |n₁||n₂| sin θ`, so comparing it to a
     * fixed number would make the test depend on how the surfaces happen to be
     * scaled — and the first such number written inline is the beginning of
     * the end. The floor is instead the rounding level of the
     * products that formed the cross product: a few ULP of `|n₁||n₂|`.
     *
     * ⚠⚠ It separates the two situations by eleven orders of magnitude, so no
     * judgement is being smuggled in. Measured: a cylinder tangent to a plane
     * along a whole line gives `sin θ = 1.0e-16`, below the floor; a plane
     * resting on a sphere's pole gives 1.4e-5, far above it. The second is NOT
     * caught here and is not meant to be — it is caught by the march producing
     * no curve, which is the observation rather than the cause.
     */
    const scale = length(n1) * length(n2);
    if (!(scale > 0) || !(len > scale * Number.EPSILON * 8)) return null;
    return { x: t.x / len, y: t.y / len, z: t.z / len };
  };

  /**
   * ⚠⚠⚠ **Which surface, if either, has no normal here at all.**
   *
   * `tangentAt` returns one `null` for two observations that a B-rep must treat
   * OPPOSITELY, and the collapse was invisible because both arrive as the same
   * value: `scale > 0` fails when one surface's `S_u × S_v` VANISHES — a pole,
   * an apex, a collapsed parameter row — and the second clause fails when both
   * normals exist and are parallel. The first is a fact about ONE surface's
   * parameterisation and is readable on the spot; the second is a statement
   * about how two surfaces sit relative to each other, and `intersect3.ts`
   * argues at length that it cannot be resolved from local information.
   *
   * ⚠⚠ Measured on the thirteen B-rep boolean fixture pairs:
   * `crossingHasNoDirection` covered **four** situations needing four different
   * treatments — coincident faces (keep one copy), a tangency (contributes
   * nothing), a surface against itself (the input is broken) and **a cut through
   * a cone's apex (contributes four edges and a vertex)**. The last is this one,
   * and it is the only one of the four the loop can actually tell apart.
   *
   * ⚠ It returns `0` when both surfaces have a normal, so the caller sees "not
   * this" rather than a boolean that has to be read the right way round.
   */
  const normalLessSurface = (c: SurfaceCrossing): 0 | 1 | 2 => {
    const a = surfaceJetAt(s1, c.u1, c.v1);
    const b = surfaceJetAt(s2, c.u2, c.v2);
    if (!(length(cross(a.du, a.dv)) > 0)) return 1;
    if (!(length(cross(b.du, b.dv)) > 0)) return 2;
    return 0;
  };

  const t0 = tangentAt(start);
  if (t0 === null) {
    const bare = normalLessSurface(start);
    if (bare !== 0) {
      return refuse("geometry.refuse.crossingSurfaceHasNoNormal", {
        surface: num(bare),
        gap: num(start.gap),
      });
    }
    return refuse("geometry.refuse.crossingHasNoDirection", { gap: num(start.gap) });
  }

  /**
   * Take one step of length `h` along the curve from `c`, in direction `sign`.
   *
   * The parameter guess for the far end comes from the tangent: moving `h·t` in
   * space is `h` along each surface's own tangent basis, which is exact to
   * first order and is only a *guess* — `crossingNear` does the rest.
   */
  const stepFrom = (
    c: SurfaceCrossing,
    h: number,
    sign: number,
  ): { readonly at: SurfaceCrossing } | { readonly stop: TraceStop } => {
    /**
     * ⚠ Two different failures, reported as two causes rather than collapsed
     * into one null: no direction to go is a degeneracy, a step the refiner
     * cannot land is a lost crossing.
     *
     * ⚠⚠ This particular branch is a BACKSTOP and no fixture reaches it —
     * mutating it to report `crossingLost` survives the whole file. To take it
     * the march would have to be standing ON a degeneracy, and two checks
     * already prevent that: `t0` refuses before the loop starts, and the
     * tangent-flip test stops the march before it steps onto one. It is kept
     * because the two checks guarding it are the two this file has already been
     * wrong about once each, and recorded here rather than deleted to make a
     * mutant die.
     */
    const t = tangentAt(c);
    if (t === null) return { stop: "degeneracy" };
    const a = surfaceJetAt(s1, c.u1, c.v1);
    const b = surfaceJetAt(s2, c.u2, c.v2);
    /** Solve `S_u du + S_v dv ≈ h·t` in the least-squares sense, on one surface. */
    const guess = (du: Vec3, dv: Vec3): readonly [number, number] => {
      const auu = du.x * du.x + du.y * du.y + du.z * du.z;
      const auv = du.x * dv.x + du.y * dv.y + du.z * dv.z;
      const avv = dv.x * dv.x + dv.y * dv.y + dv.z * dv.z;
      const bu = (du.x * t.x + du.y * t.y + du.z * t.z) * h * sign;
      const bv = (dv.x * t.x + dv.y * t.y + dv.z * t.z) * h * sign;
      const det = auu * avv - auv * auv;
      if (!(Math.abs(det) > 0)) return [0, 0];
      return [(bu * avv - bv * auv) / det, (bv * auu - bu * auv) / det];
    };
    const [du1, dv1] = guess(a.du, a.dv);
    const [du2, dv2] = guess(b.du, b.dv);
    const next = crossingNear(
      s1,
      s2,
      { u1: c.u1 + du1, v1: c.v1 + dv1, u2: c.u2 + du2, v2: c.v2 + dv2 },
      tol,
    );
    return next.ok ? { at: next.value } : { stop: "crossingLost" };
  };

  /**
   * Has a crossing reached the edge of either surface's domain?
   *
   * ⚠ EXACT equality, and it is not a shortcut: `crossingNear` clamps every
   * parameter it returns into the domain with `Math.min`/`Math.max`, so a point
   * that ran off the edge comes back carrying the bound itself, bit for bit.
   * An epsilon here would be a number chosen to approximate something already
   * known exactly.
   */
  const atEdge = (c: SurfaceCrossing): boolean => {
    const e = (x: number, lo: number, hi: number): boolean => x <= lo || x >= hi;
    return (
      e(c.u1, d1.u[0], d1.u[1]) ||
      e(c.v1, d1.v[0], d1.v[1]) ||
      e(c.u2, d2.u[0], d2.u[1]) ||
      e(c.v2, d2.v[0], d2.v[1])
    );
  };

  /**
   * ⚠⚠⚠ **The collapsed iso-lines of both surfaces, derived once and exactly.**
   *
   * A pole is where `|∂u|` vanishes identically, and `degenerateBounds` reads
   * that off the control net rather than measuring it — see its own comment.
   * Nothing below consults a distance in parameter space, and the bound value
   * carried here is the one `surfaceDomain` reports, bit for bit, which is what
   * makes `trimLoops.ts`'s exact `sideOf` reachable from a marched curve.
   */
  const collapses: readonly { readonly which: 1 | 2; readonly bound: DegenerateBound }[] = [
    ...degenerateBounds(s1).map((bound) => ({ which: 1 as const, bound })),
    ...degenerateBounds(s2).map((bound) => ({ which: 2 as const, bound })),
  ];

  /** The crossing's own value of the parameter a collapse is a bound on. */
  const parameterAt = (c: SurfaceCrossing, k: { which: 1 | 2; bound: DegenerateBound }): number =>
    k.which === 1
      ? k.bound.along === "u"
        ? c.u1
        : c.v1
      : k.bound.along === "u"
        ? c.u2
        : c.v2;

  /**
   * ⚠⚠⚠ **The structural termination: a march heading into a pole ENDS at it.**
   *
   * A march stops one step short of a degeneracy because the refiner cannot
   * land there — `∂S/∂u` is zero on the line, the Jacobian loses rank, and the
   * step becomes unbounded. Measured on the rational sphere cut by the plane
   * through its axis, the shortfall in `v` is **2.35e-2, 7.71e-3, 3.71e-3,
   * 7.92e-4** at tessellation tolerances `1e-2 … 1e-5`: it converges on zero
   * and never arrives, so `trimLoops.ts` refuses the curve as not dividing the
   * domain and a closed surface can never be cut.
   *
   * ⚠⚠ **Three conditions, and not one of them is a proximity.**
   *
   * 1. **Heading into it** — a SIGN, read off the march's own last two points:
   *    `(bound − here) · (here − previous) > 0`. No magnitude is compared to
   *    anything. Without a previous point nothing is established and the march
   *    stops where it stopped.
   * 2. **The collapse point is on the other surface** — `preimageOn`, accepted
   *    at `tol.modelling` in MODEL space. This is the one tolerance in the
   *    decision and it is the caller's own, applied to the same quantity
   *    `crossingNear` applies it to: are these two 3D points the same point.
   *    The pole either is a crossing or it is not; where the march stopped does
   *    not enter.
   * 3. **Inside the step already being attempted** — the chord from the last
   *    accepted point to the collapse point may not exceed `budget`, the step
   *    the march was taking when it failed. ⚠ This is the continuity guard, and
   *    it is the march's own quantity rather than a chosen one: a pole that
   *    happens to lie on both surfaces somewhere else entirely must not be
   *    stitched onto a curve that was never going there. Measured ratios of
   *    chord to budget on the sphere's meridian: 0.74, 0.48, 0.93, 0.40 across
   *    four tolerances — comfortably inside, and the guard is a real one.
   *
   * ⚠⚠ **(1) and (3) are JOINTLY load-bearing and individually redundant on the
   * fixtures that exist, and that is a measurement rather than a guess.**
   * Removing either alone survives the whole nurbs suite; removing BOTH kills
   * eight tests, because the north-going march then attaches the SOUTH pole. The
   * reason neither alone is witnessed is structural: a sphere's two poles are
   * `2r` apart, and the tracer refuses a curve whose whole extent is within the
   * tessellation tolerance BEFORE a step could grow long enough to span them —
   * swept over seven radii and six tolerances looking for one that could, and
   * every candidate was refused as `crossingTraceStalled` first. ⚠ Both are
   * kept. They answer different questions — *was it going there* and *could it
   * have got there* — and a corpus two surfaces wide is not evidence that one
   * implies the other.
   *
   * ⚠ The end parameter is then the bound ITSELF and the free parameter is
   * carried across unchanged. Carrying it is exact rather than approximate:
   * every value of the free parameter names the same point in space, so there
   * is no choice being made. That is the whole content of "degenerate".
   *
   * ⚠⚠ What this does NOT establish: that the final chord meets the
   * tessellation tolerance. The sagitta test needs a refined midpoint and the
   * refiner is exactly what fails in this neighbourhood, so the last segment is
   * accepted on the continuity guard alone. Measured on the sphere, the true
   * sagitta of that chord is `c²/8R` ≈ 7e-4 against a tolerance of 1e-2 at the
   * coarsest, and it shrinks with the chord. **Recorded rather than
   * asserted.**
   */
  const closeOnCollapse = (
    here: SurfaceCrossing,
    previous: SurfaceCrossing | null,
    budget: number,
  ): SurfaceCrossing | null => {
    if (previous === null) return null;
    for (const k of collapses) {
      const at = parameterAt(here, k);
      const was = parameterAt(previous, k);
      // (1) The sign test. Equality on either factor means "not heading into
      // it" — already there, or not moving — and both fail this honestly.
      if (!((k.bound.at - at) * (at - was) > 0)) continue;
      // (3) The continuity guard, before the solve because it is the cheap one.
      if (!(dist(here.point, k.bound.point) <= budget)) continue;
      // (2) Is the collapse point a crossing at all?
      const other = k.which === 1 ? s2 : s1;
      const seedU = k.which === 1 ? here.u2 : here.u1;
      const seedV = k.which === 1 ? here.v2 : here.v1;
      const inverse = preimageOn(other, k.bound.point, seedU, seedV, tol);
      /**
       * ⚠ A BACKSTOP on this corpus: mutating it to attach anyway survives the
       * whole nurbs suite, because every fixture whose pole reaches a plane has
       * a preimage and the solve finds it. What DOES die is loosening the
       * solve's own acceptance — `preimageOn` returning its last iterate rather
       * than a converged one fails nine tests. So the question "is the collapse
       * point on the other surface" is witnessed; only this particular way of
       * answering no is not. Kept rather than deleted because the answer is
       * load-bearing and the corpus is two surfaces wide.
       */
      if (inverse === null) continue;

      const held = (along: "u" | "v", carried: number): number =>
        k.bound.along === along ? k.bound.at : carried;
      const ends =
        k.which === 1
          ? {
              u1: held("u", here.u1),
              v1: held("v", here.v1),
              u2: inverse.u,
              v2: inverse.v,
            }
          : {
              u1: inverse.u,
              v1: inverse.v,
              u2: held("u", here.u2),
              v2: held("v", here.v2),
            };
      /**
       * ⚠ The point reported is `s1`'s evaluation at the end parameters, which
       * is `crossingNear`'s own convention — a caller reading `point` and a
       * caller reading `(u1, v1)` must not be describing different places. The
       * gap is then measured rather than inherited from the solve, because the
       * solve targeted the control point and this reports the evaluation.
       */
      const p1 = surfacePointAt(s1, ends.u1, ends.v1);
      const p2 = surfacePointAt(s2, ends.u2, ends.v2);
      const gap = dist(p1, p2);
      /**
       * ⚠ Also a backstop, and it survives mutation for a measurable reason:
       * `preimageOn` targeted the control POINT and this measures the surface's
       * EVALUATION at the bound, and on every fixture here those are the same
       * number bit for bit — `surfacePointAt(sphere, u, 0)` is exactly
       * `(0, 0, −5)` at every `u` probed. It is kept because `gap` is REPORTED
       * on the crossing this function returns, and returning a crossing whose
       * own stated gap exceeds the modelling tolerance would be a lie about the
       * value rather than a missing guard.
       */
      if (!(gap <= tol.modelling)) continue;
      /**
       * ⚠⚠ `band: 0`, and it is a FACT rather than a default — the same fact
       * `reach: 0` records at this end. `SurfaceCrossing.band` is normally
       * `tol.modelling / sin θ`, which is `Infinity` here because a collapsed
       * iso-line has no normal and so no transverse direction. But this point's
       * parameters are not something the refiner converged to: the bound is the
       * number `surfaceDomain` reports, bit for bit, and the free parameter
       * names the same point in space at every value. There is no band of
       * positions that would also have been accepted, because no position was
       * accepted — one was READ. ⚠ Reporting `Infinity` here would be the
       * mirror of the defect `band` exists to fix: a number saying nothing is
       * known where the answer is exact.
       */
      return { point: p1, ...ends, gap, band: 0 };
    }
    return null;
  };

  /**
   * March in one direction until the curve closes, leaves a domain, or stalls.
   * Returns the points AFTER `start`, in order.
   */
  const march = (
    sign: number,
  ): {
    pts: SurfaceCrossing[];
    closed: boolean;
    dev: number;
    truncated: boolean;
    stop: TraceStop;
    /** Length of the last step taken, in model units — the shortfall's bound. */
    lastStep: number;
  } => {
    const pts: SurfaceCrossing[] = [];
    let here = start;
    let dev = 0;
    // A first step of a thousandth of the model's extent: small enough to be
    // safe on anything, and the adaptive rule below grows it within a few steps.
    let h = Math.max(length(sub(surfacePointAt(s1, d1.u[1], d1.v[1]), start.point)), 1) / 1000;
    // The length of the last step actually accepted, which bounds how far short
    // of the true end this march stops. Zero until a step is taken.
    let lastStep = 0;

    /**
     * Give up here — unless the march was heading into a collapsed iso-line, in
     * which case it ends ON it rather than short of it.
     *
     * ⚠ `budget` is the span the march was already committed to when it failed,
     * and it differs by stop: the attempted step for a lost crossing, the chord
     * spanning the branch point for a degeneracy. Both are quantities the march
     * knows exactly at the moment it stops; see `closeOnCollapse`.
     *
     * ⚠⚠ The previous point is `pts[-2]`, or `start` when one step has been
     * taken, or NOTHING when none has. With no previous point there is no
     * direction to read, so no closure is attempted — the march reports what it
     * saw. **That is not a gap to be filled by reading the tangent instead**:
     * the tangent's parameter-space components come from the same rank-deficient
     * solve that failed, which is how this defect was reachable at all.
     */
    const stopAt = (
      stop: TraceStop,
      budget: number,
    ): { pts: SurfaceCrossing[]; closed: boolean; dev: number; truncated: boolean; stop: TraceStop; lastStep: number } => {
      const previous = pts.length >= 2 ? pts[pts.length - 2] : pts.length === 1 ? start : null;
      const end = closeOnCollapse(here, previous, budget);
      if (end === null) {
        return { pts, closed: false, dev, truncated: false, stop, lastStep: budget };
      }
      // ⚠ `lastStep` is 0 because the END IS EXACT — the curve reaches the
      // bound, it does not stop near it. `reach` is a fact here, as it is for a
      // closed curve, and not a default.
      return { pts: [...pts, end], closed: false, dev, truncated: false, stop: "degenerateBound", lastStep: 0 };
    };

    for (let i = 0; i < maxPoints; i++) {
      // ⚠ A null step is the curve ENDING — no direction, or no crossing to
      // refine onto. That is a real edge of the curve, not a budget problem, so
      // it returns rather than falling through to the truncation case below.
      /**
       * ⚠⚠ The bound is the ATTEMPTED step, not the last accepted one. `h`
       * doubles AFTER a step is accepted, so the step that fails can be twice
       * the length of the one before it — and recording the accepted length
       * understates the bound by up to that factor. Measured before this: one
       * end in 912 exceeded its recorded reach.
       */
      lastStep = h;
      const stepped = stepFrom(here, h, sign);
      if ("stop" in stepped) {
        return stopAt(stepped.stop, lastStep);
      }
      const far = stepped.at;

      /**
       * ⚠⚠ **A tangent that reverses means the march crossed a branch point,
       * and the march must stop there.**
       *
       * `n₁` and `n₂` vary continuously along the curve, so `n₁ × n₂` does too,
       * and a continuous vector field can only reverse by passing through
       * zero. Zero is exactly the degeneracy where the intersection stops being
       * a single smooth curve. So the sign flip IS the branch point — no
       * threshold is chosen, only a sign is read.
       *
       * ⚠ What happens without this check, measured on the Steinmetz edge with
       * a real point budget: the march reaches the branch point at (−3, 0, 0)
       * after ~1,000 points and then **oscillates across it for the next
       * 100,000** — 80,574 direction reversals, 652 distinct points out of
       * 108,840, a traced length of 4,034 against a true half-ellipse of 11.46.
       *
       * ⚠⚠ It looked correct for as long as the point budget hid it. The march
       * was truncated at 2,000 points, which happened to fall near the branch
       * point, and the result was written up — in a test and a commit message —
       * as "traces one half-ellipse and stops at the branch point". Refusing
       * truncation rather than returning it is what exposed the stall.
       *
       * ⚠⚠⚠ **THE CONTINUITY ARGUMENT ABOVE NEEDS `far` TO BE THE NEXT POINT ON
       * THE CURVE, AND ONLY THE SAGITTA TEST ESTABLISHES THAT** — so the flip is
       * read AFTER it, not before. It used to be read first, on a step of
       * whatever length `h` happened to hold, and a step that skips an arbitrary
       * amount of curve makes the reversal an ALIASING artefact rather than an
       * observation. Measured on a plane 1e-8 below a sphere's pole, whose true
       * intersection is a circle of circumference 1.99e-3: the first step of the
       * backward march is `extent/1000 = 1e-3`, half the whole circle, and the
       * tangent at the far end reads `dot = −0.988`. There is no branch point
       * anywhere on that circle. The march stopped at its first step and the
       * whole trace came back as **two points spanning 0.1218 of the circle**,
       * unrefused. With the sagitta consulted first the step halves to the
       * curve's own scale and the same fixture traces **17 points, closed,
       * 0.9936 of the true circle**.
       */
      const tHere = tangentAt(here);
      const tFar = tangentAt(far);
      const reversed = tHere === null || tFar === null || dot(tHere, tFar) <= 0;

      /**
       * ⚠⚠⚠ **The sagitta, measured rather than predicted — from every witness
       * the march can place between the two ends, and never from one that has
       * collapsed onto an end.**
       *
       * A witness is a point the refiner lands ON the intersection curve; the
       * sagitta is how far the furthest of them sits off the chord. Taking the
       * LARGEST is the honest reading — the quantity wanted is a supremum over
       * the curve, and each witness is a sample of it — and it can only ever
       * reject a step that one witness alone would have accepted.
       *
       * ⚠⚠ **The second witness exists because the first one collapses, and the
       * collapse is silent.** The half-step witness refines a guess `h/2` along
       * the TANGENT AT `here`, and when `h` overshoots the feature the refiner
       * pulls that guess onto the same crossing the full step landed on.
       * `distanceToSegment` of a point that IS one of the segment's own
       * endpoints is zero BY CONSTRUCTION, whatever the curve does in between,
       * so the step is certified flat on no evidence at all.
       *
       * Measured on the plane 1e-8 below a sphere's pole, at the first step of
       * the march: the half-step witness landed **1.4e-11 from `far`** — a
       * projection parameter of 0.99999998 along the chord — and reported a
       * sagitta of **1.297e-11** where the true sagitta of that 45° arc is
       * **2.406e-5**, a factor of **1.9e6**. The step was accepted, and 45° of a
       * circle became one straight segment.
       *
       * ⚠ The second witness is the crossing nearest the step's own PARAMETER
       * midpoint, `(here + far)/2` in all four parameters. It cannot collapse
       * the same way: its guess is strictly between the two ends in both
       * surfaces' domains rather than extrapolated from one of them, so a step
       * that overshoots moves the witness *away* from the ends instead of onto
       * them. Nothing is compared to a chosen number — the two sagittas are
       * measured in model units and compared to `tol.tessellation`, exactly as
       * one of them already was.
       *
       * ⚠ Both are kept and each is individually load-bearing, measured over the
       * near-tangency table: with only the half-step witness, δ=1e-10 comes back
       * as a two-point CLOSED curve at 0.2438 of the truth; with only the
       * parameter-midpoint witness, δ=1e-8 comes back as four points at 0.1243.
       * Together the same two fixtures trace 0.9629 and 0.9936. They fail on
       * different geometry and neither implies the other.
       */
      const witnesses: SurfaceCrossing[] = [];
      const halfStep = stepFrom(here, h / 2, sign);
      if (!("stop" in halfStep)) witnesses.push(halfStep.at);
      const between = crossingNear(
        s1,
        s2,
        {
          u1: (here.u1 + far.u1) / 2,
          v1: (here.v1 + far.v1) / 2,
          u2: (here.u2 + far.u2) / 2,
          v2: (here.v2 + far.v2) / 2,
        },
        tol,
      );
      if (between.ok) witnesses.push(between.value);
      // ⚠ A step no witness could be placed on is not a short step, it is an
      // unmeasured one — infinite rather than zero, so it halves. Both witnesses
      // failing is the same situation the single one used to report alone.
      let sag = witnesses.length === 2 ? 0 : Number.POSITIVE_INFINITY;
      for (const w of witnesses) sag = Math.max(sag, distanceToSegment(w.point, here.point, far.point));

      if (sag > tol.tessellation) {
        // Cannot subdivide further: stop honestly, but this is the curve
        // defeating the tolerance, not the budget running out.
        if (h <= tol.modelling) {
          return stopAt("toleranceUnreachable", lastStep);
        }
        h /= 2;
        continue;
      }
      if (reversed) {
        /**
         * ⚠⚠ The degenerate end is the one case with a STRUCTURAL bound: the
         * tangent reversed between `here` and `far`, so the branch point lies
         * between them on the curve. The chord to the rejected point is
         * therefore the span containing it, and is recorded in preference to
         * the step parameter `h`.
         *
         * ⚠ It is a bound on the SPAN, not a proof about the point: the branch
         * point's straight-line distance from `here` is at most the arc length
         * to `far`, and a chord is shorter than its arc. Over one adaptive step
         * the difference is the sagitta, which the march has just held below
         * the tessellation tolerance — but that is an argument with a residual
         * in it, not an identity. Swept rather than assumed; see the test.
         *
         * ⚠⚠ That last sentence is now literally true of the code and was not
         * before: the sagitta is held below the tolerance ABOVE this line, so
         * the chord being close to the arc is a property the step has actually
         * been checked for rather than one the comment asserted.
         */
        return stopAt("degeneracy", dist(here.point, far.point));
      }
      dev = Math.max(dev, sag);

      /**
       * ⚠ Closure is tested against the SEGMENT, not against the point landed
       * on. Measured on a traced equator: 1,115 points around a circumference
       * of 31.4 is a stride of 0.028, so the probability of a step finishing
       * within a 1e-4 window of the start is nil — the march walks straight
       * past its own beginning. Asking whether the chord passes the start
       * catches it whatever the stride.
       */
      if (pts.length > 2 && distanceToSegment(start.point, here.point, far.point) <= tol.tessellation) {
        return { pts, closed: true, dev, truncated: false, stop: "closed", lastStep };
      }

      pts.push(far);
      here = far;
      if (atEdge(far)) {
        return { pts, closed: false, dev, truncated: false, stop: "patchBoundary", lastStep };
      }
      // Grow the step while the curve stays flat, so a long gentle arc does not
      // cost thousands of points. Capped at 2× per step to stay stable.
      if (sag < tol.tessellation / 8) h *= 2;
    }
    /**
     * ⚠⚠ Falling out of the loop means the point budget ran out — the curve did
     * NOT end here, the march merely stopped. Every other exit above returns
     * explicitly, precisely so that reaching this line means truncation and
     * nothing else. ⚠ The first version of this flag was set on every `break`,
     * which swept up the normal geometric endings too and refused four traces
     * that had finished perfectly well.
     */
    // ⚠ The cause here is never surfaced: `truncated` makes the caller refuse,
    // so no `CrossingCurve` carrying it is ever built. It is filled in only
    // because the shape demands a value.
    return { pts, closed: false, dev, truncated: true, stop: "crossingLost", lastStep };
  };

  /**
   * ⚠⚠ **A curve has to go somewhere, and this is what checks that it did.**
   *
   * The direction test above compares `sin θ` between the two normals against a
   * relative floor, and at a *numerically* fuzzy tangency that test passes: a
   * plane resting on a sphere's pole gives `sin θ = 1.4e-5`, two tangent spheres
   * give 2.7e-5, because the contact point `crossingNear` converges to is a
   * hair off the exact pole and the normals are correspondingly a hair apart.
   * The march then sets off in that spurious direction and gets nowhere —
   * measured, **2 points spanning 7.3e-5 of model space**, which the end
   * comparison then cheerfully labelled a CLOSED curve.
   *
   * ⚠ A closed curve of two points is this repository's oldest failure wearing
   * new clothes: an emptiness that type-checks as an answer. The fix is not a
   * tighter threshold on `sin θ` — that is a number chosen to make one fixture
   * behave, and it would start rejecting genuine shallow crossings. It is to
   * check the thing actually wanted: **did a curve of any extent come out?**
   */
  const extentOf = (pts: readonly SurfaceCrossing[]): number => {
    let far = 0;
    for (const p of pts) far = Math.max(far, dist(p.point, pts[0].point));
    return far;
  };

  /**
   * ⚠⚠⚠ **Hand the curve back only if its points could be PLACED to the
   * accuracy the caller asked for — and at a tangency they cannot.**
   *
   * `SurfaceCrossing.band` is `tol.modelling / sin θ`: how far transverse to the
   * intersection a point could move and still be accepted as a crossing. When
   * that exceeds `tol.tessellation` the polyline's points are scattered across a
   * band wider than the tolerance the polyline is supposed to hold, so the
   * deviation the march measured is a statement about a curve the march cannot
   * locate. ⚠ **Both numbers are the CALLER'S OWN**, compared in model units to
   * each other; the only thing measured is `sin θ`. No threshold is chosen here.
   *
   * ⚠⚠ **This is the answer to "one surface pair, four outcomes, chosen by seed
   * alone".** A cylinder of radius 2 tangent to the plane `x = 2` — true contact
   * a straight line of length 10 — gave `crossingHasNoDirection`,
   * `crossingStepUnbounded`, the full line, and **a length-5.11 half-line with
   * both ends `crossingLost`**, depending only on where it was seeded. The two
   * that returned a curve both returned points 3.5e-6 to 4.6e-6 off the true
   * line while reporting gaps of 5.6e-12, and an earlier table read as though
   * the refusal were a property of the geometry. It is not: seeded ON the
   * line `sin θ` falls to 1.0e-16 and the direction test catches it; seeded 0.02
   * away it is 1.75e-6, nine orders above that floor, and the march sets off.
   *
   * Measured here: every traced seed on that fixture has a point with
   * `band ≥ 4.4e-6` — 1.5e-3 at the worst point — against tessellation
   * tolerances of 1e-3 and below. Every genuine curve in this tier's corpus has
   * `band ≤ 1.3e-11`, because its `sin θ` is 0.8 or more. ⚠ Between those lies
   * the plane 1e-8 below a sphere's pole, whose `sin θ = 6.3e-5` gives
   * `band = 1.6e-7` — traced at `τ = 1e-5` and `1e-3` where it is deliverable,
   * refused at `τ = 1e-7` where it is not.
   *
   * ⚠⚠ **That last row is the direction this comparison runs, and it is the
   * opposite of the defect it replaces.** `crossingTraceStalled`'s window
   * SHRANK as the tolerance tightened, so asking for more accuracy turned a
   * refusal into a wrong answer. Here asking for more accuracy turns an answer
   * into a refusal, which is the only safe direction for a tolerance to move an
   * outcome in. ⚠ It is also why this is not a way of detecting tangency: it
   * detects **undeliverability**, and a caller who asks for less gets more.
   */
  const placed = (c: CrossingCurve): Result<CrossingCurve> => {
    /**
     * ⚠⚠⚠ **The BEST-placed point on the curve, not the worst — and the worst
     * was tried first and measured to be wrong.**
     *
     * A wide band is not by itself a fault. At a BRANCH POINT the two normals
     * are parallel, because that is what a branch point is, so a curve running
     * into one or through one legitimately carries a wide band there while
     * being a perfectly real curve everywhere else. Measured on the Steinmetz
     * edge, `sin θ` is 8e-3 at the marched end against 0.8–1.0 along the rest —
     * a hundredfold — and the two equal cylinders of radius 0.3 trace a CLOSED
     * ellipse straight THROUGH both branch points.
     *
     * Refusing on the worst point took **four guards red at once**, three of
     * them vacuity guards that named the loss rather than hiding it:
     * `traceCrossing.test.ts`'s 538-end reach sweep fell from 21 curves to 18,
     * `pairEnds.test.ts` lost two of its nine solved ends,
     * `branchPointClassifier.test.ts` lost one of four true-vertex ends, and the
     * closed Steinmetz ellipse was refused outright. ⚠ Exempting the two ENDS
     * fixed the first three and not the fourth, because a closed curve has no
     * ends to exempt and its branch points are in the middle of it.
     *
     * ⚠⚠ So the claim made here is the one that is actually wanted and is also
     * the one that survives a branch point: **not a single point of this curve
     * could be placed to the accuracy asked for.** A tangency gives that,
     * because there every point is in the band — measured on the cylinder
     * tangent to a plane, `band ≥ 4.2e-5` at EVERY point of all four traced
     * seeds. A branch point does not, because the curve leaves it.
     *
     * ⚠ The limitation, stated rather than left to be discovered: a curve that
     * is genuine over part of its length and inside a tangency band over the
     * rest passes this, on the strength of its good half. Nothing here measures
     * how much of a curve is well placed; `SurfaceCrossing.band` is carried on
     * every point so that a caller who needs that can ask.
     */
    let best = Number.POSITIVE_INFINITY;
    let worst = -1;
    for (const p of c.points) {
      best = Math.min(best, p.band);
      worst = Math.max(worst, p.band);
    }
    if (!(best > tol.tessellation)) return ok(c);
    return refuse("geometry.refuse.crossingNotPlaceable", {
      band: num(best),
      widest: num(worst),
      tolerance: num(tol.tessellation),
      points: num(c.points.length),
    });
  };

  const forward = march(1);
  if (forward.truncated) {
    return refuse("geometry.refuse.crossingTraceTruncated", {
      points: num(forward.pts.length + 1),
      budget: num(maxPoints),
    });
  }
  if (forward.closed && extentOf([start, ...forward.pts]) <= tol.tessellation) {
    return refuse("geometry.refuse.crossingTraceStalled", {
      points: num(forward.pts.length + 1),
      gap: num(start.gap),
    });
  }
  if (forward.closed) {
    return placed({
      points: [start, ...forward.pts],
      closed: true,
      // ⚠ The march closed on its OWN START PARAMETERS — a loop in the interior
      // of the patch, not a crossing of a seam. See `acrossSeam`.
      acrossSeam: NO_SEAM,
      deviation: forward.dev,
      stoppedBecause: { first: "closed", last: "closed" },
      // ⚠ A closed curve has no ends, so nothing extends beyond them. Zero here
      // is a fact, not a default — and a caller must not read it as "no bound
      // known", which is why `stoppedBecause` says `closed` alongside it.
      reach: { first: 0, last: 0 },
    });
  }
  // Open here: the curve ran to an edge or stalled, so pick up the other half.
  const backward = march(-1);
  /**
   * ⚠⚠ **A backward march that closes closes the curve.** This branch did not
   * exist: `forward.closed` was handled and `backward.closed` was silently
   * dropped, producing an OPEN curve whose first end reported
   * `stoppedBecause: "closed"` with a non-zero `reach` — a contradiction the
   * type permitted and nothing checked. Found by anatomising a single
   * apparently-violating end rather than trusting the count it appeared in.
   */
  if (backward.closed) {
    const points = [...backward.pts].reverse();
    return placed({
      points: [start, ...points],
      closed: true,
      // ⚠ Same as the forward branch: closed on its own start parameters.
      acrossSeam: NO_SEAM,
      deviation: Math.max(forward.dev, backward.dev),
      stoppedBecause: { first: "closed", last: "closed" },
      reach: { first: 0, last: 0 },
    });
  }
  if (backward.truncated) {
    return refuse("geometry.refuse.crossingTraceTruncated", {
      points: num(backward.pts.length + forward.pts.length + 1),
      budget: num(maxPoints),
    });
  }
  const points = [...backward.pts.slice().reverse(), start, ...forward.pts];
  /**
   * ⚠⚠ **A closed curve on a closed surface does not close where it started —
   * it closes at the seam.** Marching the equator of a sphere runs `u` up to
   * the end of its domain and stops there, because the parameterization ends
   * even though the geometry does not. The backward march stops at the same
   * place from the other side. So the assembled curve is a complete circle
   * whose two ENDS are the two sides of the seam, and testing closure at the
   * start point reports it open — which is what happened before this check
   * existed: three traced circles, every one geometrically complete, every one
   * flagged `closed: false`.
   *
   * ⚠⚠⚠ **That paragraph described the defect, not a feature, and the
   * sentence that used to follow it here has been retracted.** It read
   * *"comparing the two ends in MODEL space settles it without the tracer
   * having to know what a seam is, or which surfaces have one"* — and it does
   * not settle it. A circle of latitude on a sphere is geometrically complete
   * AND divides the domain, and those are not in tension: in the parameter
   * rectangle it is a line from `u = uLo` to `u = uHi`, which is a CUT. Calling
   * it closed and deleting one of its two ends turned every such cut into a
   * hole — see `onSeam` below.
   *
   * ⚠ So the tracer now does know what a seam is, by asking `seamsOf` rather
   * than by measuring: the independence the retracted sentence was protecting
   * cost more than it was worth, and it was bought with a model-space
   * comparison that is wrong at exactly the place a seam exists.
   */
  if (extentOf(points) <= tol.tessellation) {
    return refuse("geometry.refuse.crossingTraceStalled", {
      points: num(points.length),
      gap: num(start.gap),
    });
  }

  const first = points[0].point;
  const last = points[points.length - 1].point;
  /**
   * ⚠⚠⚠ **An end on a collapsed iso-line may not be compared in model space,
   * and this is the fixture `closed`'s own comment said would force the change.**
   *
   * That comment named the trigger: *"the first fixture where a traced curve
   * reaches a pole from two directions — two ends on one pole from different
   * `u`, which this flag would call closed"*. Terminating structurally at a pole
   * is what makes it reachable. A degenerate bound is the strongest possible
   * case of distinct surface points sharing one model point — an ENTIRE domain
   * edge collapsed onto it — so `dist(first, last)` establishes nothing there.
   *
   * ⚠ And the safe direction is the useful one. A curve leaving a pole and
   * returning to it divides the domain into two regions whose shared boundary
   * runs from `(u_a, bound)` to `(u_b, bound)`; calling it closed would make it
   * a hole instead, which `trimLoops.ts` refuses. The march that closes for real
   * is caught inside `march` by the segment test, which compares parameters'
   * own crossings rather than two ends.
   *
   * ⚠⚠ **NO FIXTURE REACHES IT, measured — removing it survives the whole nurbs
   * suite.** Every pole-ending curve in this corpus ends on the two DIFFERENT
   * poles of one sphere, ten apart. A one-pole return would need the two ends
   * within the tessellation tolerance of each other, and on a sphere that is the
   * same quantity as the curve's whole extent, which `crossingTraceStalled`
   * refuses first. ⚠ It is written anyway because the flag's own comment named
   * this as the trigger, and a decision recorded before the case arrives is
   * worth more than one taken under the pressure of a failing build.
   */
  const onCollapse = backward.stop === "degenerateBound" || forward.stop === "degenerateBound";
  /**
   * ⚠⚠⚠ **A curve that closes across a SEAM must not have an end DELETED, and
   * that is a different repair from `onCollapse` above.**
   *
   * `closed`'s comment names both hazards in one breath: *"on a closed surface
   * the seam is exactly where distinct `(u,v)` map to one `(x,y,z)` — and so is
   * a pole"*. The pole half is answered by skipping the closure test outright.
   * The seam half is NOT the same answer, and the difference is worth the two
   * paragraphs:
   *
   * - At a pole the ends coincide because a whole domain edge collapsed onto
   *   one point, so `dist(first, last)` establishes nothing at all and the
   *   flag would be actively misleading.
   * - At a seam the ends coincide because the curve **is** geometrically
   *   closed — a circle of latitude, the commonest cut a half-space makes. The
   *   flag is RIGHT. What is wrong is the deletion that follows it.
   *
   * ⚠⚠ `points.slice(0, -1)` implements *"the first point is NOT repeated at
   * the end"*, and a seam is exactly where that inference fails: the last point
   * is the same point in SPACE and a different point in the DOMAIN, at the
   * opposite bound. Deleting it leaves a curve one end short of the boundary,
   * and `trimLoopsFromCurve` then refuses `parameterOutsideDomain` — turning
   * every cut across a seam into a hole. Measured on `cutCone.ts`'s 45° cone
   * against the plane `z = 3`, before this guard existed:
   *
   * | τ | points | first `u` | last `u` | shortfall | `trimLoopsFromCurve` |
   * |---|---|---|---|---|---|
   * | 1e-2 | 107 | `4` | 0.028651282074223242 | 2.8651e-2 | `parameterOutsideDomain` |
   * | 1e-3 | 202 | `4` | 0.0052924399045341216 | 5.2924e-3 | `parameterOutsideDomain` |
   * | 1e-5 | 3089 | `4` | 0.000056544421975084885 | 5.6544e-5 | `parameterOutsideDomain` |
   *
   * ⚠ A shortfall converging on zero and never arriving, non-monotonically —
   * **exactly the shape that made a proximity fix tempting at a pole**, and
   * answered the same way: `seamsOf` reads the seam off the CONTROL NET, so no
   * tolerance appears in the decision. Either both ends sit on the two bounds
   * `surfaceDomain` reports, by `===`, or this does not fire. The shortfall is
   * now **exactly zero** at every τ rather than small.
   *
   * ⚠⚠ Asked of BOTH surfaces, because either may be the closed one and the
   * point the slice deletes is shared: a cut across a cylinder's seam is the
   * same polyline whichever surface is `s1`.
   *
   * ⚠ Two ends on the SAME bound of a seam are NOT this case — `seamBetween`
   * requires OPPOSITE bounds. There the coincidence really does say the two
   * ends are one point of the surface, and the slice is right.
   */
  const far = points[points.length - 1];
  const acrossSeam: SeamCrossing = {
    s1: seamBetween(s1, { u: points[0].u1, v: points[0].v1 }, { u: far.u1, v: far.v1 }),
    s2: seamBetween(s2, { u: points[0].u2, v: points[0].v2 }, { u: far.u2, v: far.v2 }),
  };
  // ⚠ EITHER surface is enough: the deleted point is shared, so a seam on one
  // of the two is a reason to keep it whatever the other one is.
  const straddles = acrossSeam.s1 !== null || acrossSeam.s2 !== null;
  if (!onCollapse && points.length > 2 && dist(first, last) <= tol.tessellation) {
    return placed({
      /**
       * ⚠ The whole fix is this ternary. Everything else about a closed curve
       * is unchanged, including the flag — see `acrossSeam` on `CrossingCurve`.
       *
       * ⚠⚠⚠ **THE FALSE BRANCH IS NEVER TAKEN IN THIS CORPUS, measured**, and
       * that is `onCollapse`'s situation written down the same way rather than
       * left for someone to rediscover. Replacing the slice with a `throw`
       * survives the entire `test/nurbs` tier —
       * `node tools/mutate-seam.mjs --only=REACHABILITY --tests=test/nurbs`.
       *
       * ⚠⚠ The reason is structural. A curve that closes inside a patch is
       * caught by `march`'s own segment test and returns through the
       * `forward.closed` branch far above, which never reaches this line. What
       * reaches it is a curve whose two ENDS coincide while the march never saw
       * it return — and the paragraph above this `if` says what that is: the
       * seam. So the slice was written for the seam and was wrong for the only
       * case that reaches it.
       *
       * ⚠ It is kept, not simplified to `points`, for the reason `onCollapse`
       * gives for keeping an unreached guard: a curve that coincides at its
       * ends on a patch with no seam would still be a duplicate end to remove,
       * and a decision recorded before that case arrives is worth more than one
       * taken under the pressure of a failing build. **The mutant
       * "never delete the end, seam or not" therefore SURVIVES, and that is a
       * fact about the corpus rather than a gap in the tests** — `mutate-seam`
       * carries the probe that distinguishes the two.
       */
      points: straddles ? points : points.slice(0, -1),
      closed: true,
      acrossSeam,
      deviation: Math.max(forward.dev, backward.dev),
      stoppedBecause: { first: "closed", last: "closed" },
      reach: { first: 0, last: 0 },
    });
  }

  return placed({
    points,
    closed: false,
    // ⚠ Populated only alongside `closed` — an OPEN curve's two ends are two
    // points wherever they sit, and a caller reads `stoppedBecause` for them.
    acrossSeam: NO_SEAM,
    deviation: Math.max(forward.dev, backward.dev),
    // ⚠ `points` runs backward-march-reversed, start, forward-march — so the
    // FIRST point is where the backward march gave up and the LAST is where the
    // forward one did.
    stoppedBecause: { first: backward.stop, last: forward.stop },
    // ⚠ A CLOSED curve has no ends, so its reach is zero rather than unknown.
    reach: { first: backward.lastStep, last: forward.lastStep },
  });
}
