import { num, ok, refuse, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import { cross, dist, dot, scale, sub, v2, type Vec2, type Vec3 } from "../core/vec";
import { curveDomain, curvePointAt, type StepCurve } from "./geometry";
import { surfaceAt, type StepSurface, type SurfacePeriods } from "./surface";
import { surfaceDomain, surfaceJetAt, surfacePointAt, type NurbsSurface } from "../nurbs/surface";

/**
 * The parameters of points known to lie on a surface — the trimming loop
 * recovered by INVERTING the surface, for files that do not carry pcurves.
 *
 * ⚠⚠ **This exists against the decision recorded at the top of `face.ts`**, and
 * that decision is still right for files that carry parameter curves. What
 * changed is the evidence: measured 2026-09-06 against NIST's published STEP
 * corpus — the reference set for conformance testing, 33 parts from commercial
 * CAD — **`facesMeshed = 0` on every file.** Pcurves are OPTIONAL in AP203 and
 * those exports omit them. A reader that requires them works on files it wrote
 * itself and on nothing a supplier sends.
 *
 * ## ⚠ What this does NOT do, and why that is the whole design
 *
 * It does not synthesise a `PCURVE` entity. `parametersAlong` uses a pcurve as a
 * map `s → (u,v) → 3D` and solves for `s`; **all the mesher ever wants out of
 * that is the `(u,v)` polyline.** Producing it directly removes the solve, the
 * synthetic entity, and the question of what parameterisation to give it.
 *
 * ⚠⚠ **And it is exact.** Every surface here inverts in closed form, so there is
 * no Newton iteration and no convergence to refuse. ⚠⚠⚠ **But exact is not the
 * same as checked**, and until 2026-09-23 nothing here checked. Closed-form
 * inversion returns parameters for ANY point, on the surface or not. A plane
 * edge 2.5e-3 off its plane was delivered, while a B-spline edge 2.03e-5 off
 * refused its face. Same fact, opposite outcome, decided by surface type. See
 * `SURFACE_GAP` below for the rule both paths now share. Measured on the two NIST files held: 71 plane, 58 cylinder,
 * 6 torus, 5 sphere, 4 cone, and **zero B_SPLINE surfaces.** The first of
 * `face.ts`'s three reasons — that inverting a B-spline surface is hard — is
 * true and **does not arise for this corpus**; `nurbs` is refused here rather
 * than solved.
 *
 * ## ⚠⚠ The two reasons that DO arise are the whole of the work
 *
 * **Seam.** On a closed surface `u = 0` and `u = 2π` are one point in space and
 * two in parameter space, so `atan2` alone cannot say which the loop meant.
 * **Pole.** At a sphere's pole every `u` gives the same point, so inversion has
 * no answer there at all.
 *
 * Both are resolved the same way and it is the reason this takes a SEQUENCE
 * rather than a point: **the samples are an ordered walk along an edge, so each
 * one is chosen to continue the last.** A loop that leaves the seam and returns
 * accumulates the full 2π instead of snapping back to zero.
 *
 * ⚠ The absolute branch of the FIRST sample is not determined and does not need
 * to be: on a periodic surface a loop translated by 2π maps to the same points.
 * Only the relative walk matters, which is what makes this well posed at all.
 */

/** Local coordinates of `p` in `surface`'s own frame. */
function local(surface: StepSurface, p: Vec3): { a: number; b: number; c: number } | null {
  if (surface.kind === "nurbs" || surface.kind === "extrusion" || surface.kind === "revolution") {
    return null;
  }
  const q = sub(p, surface.placement.origin);
  return {
    a: dot(q, surface.placement.x),
    b: dot(q, surface.placement.y),
    c: dot(q, surface.placement.z),
  };
}

/**
 * `x` moved by whole turns to lie within half a turn of `near`.
 *
 * ⚠ The step is what makes a seam work: after walking a bottom circle from 0 to
 * 2π, the seam edge's samples stay at 2π rather than snapping to 0, and the top
 * circle then unwraps back down. Nothing here knows what a seam is.
 */
const nearest = (x: number, near: number): number =>
  x + Math.round((near - x) / (2 * Math.PI)) * 2 * Math.PI;

/**
 * ⚠⚠⚠ **SURFACE_GAP — how far an edge may lie off its own surface, and why the
 * answer is the TESSELLATION tolerance.** The ruling of 2026-09-23.
 *
 * Real files contradict themselves at the micron scale: `linkrods.step`
 * states an accuracy of 2e-5 and puts edges up to 1.2e-2 off their
 * B-spline surfaces. Held to the modelling tolerance, every such face refused,
 * and the body with it.
 *
 * ⚠ **Why this is a bound on the MESH and not a licence to invent geometry.**
 * The face's boundary stays the EDGE's own 3D points (`xyz` in `face.ts`); the
 * inverse only supplies the `(u, v)` the triangulator walks. So a gap moves the
 * boundary strip at most that far off the surface, and nothing else. The
 * tessellation tolerance is already the caller's statement of how far a mesh
 * may stand from its surface, so it is the one budget here that nobody chose.
 *
 * ⚠⚠ **It is REPORTED, not absorbed.** `face.ts` measures every ring's gap by
 * round trip and folds it into the face's `worstDeviation`. A boundary vertex
 * that far off the surface is exactly what that figure claims to cover.
 *
 * ⚠ Both paths use it. An analytic surface used to accept any gap, 3 mm off a
 * torus included; a B-spline refused anything above the modelling tolerance.
 * One rule now, whatever the surface type.
 */
const surfaceGapBudget = (tol: Tolerance): number => tol.tessellation;


export function uvAlongSurface(
  surface: StepSurface,
  points: readonly Vec3[],
  tol: Tolerance,
): Result<Vec2[]> {
  const kind = surface.kind;
  if (kind === "nurbs") return uvOnNurbs(surface, points, tol);
  if (kind === "extrusion" || kind === "revolution") return uvOnSwept(surface, points, tol);

  const out: Vec2[] = [];
  /** Indices whose `u` was undefined at a pole and must inherit one. */
  const atPole: number[] = [];

  for (let i = 0; i < points.length; i++) {
    const l = local(surface, points[i]);
    if (l === null) {
      return refuse("geometry.refuse.stepNoParameterCurve", {
        id: num(surface.id),
        surface: num(surface.id),
      });
    }
    const { a, b, c } = l;
    const previous = out.length > 0 ? out[out.length - 1] : null;

    if (kind === "plane") {
      out.push(v2(a, b));
      continue;
    }

    const ring = Math.hypot(a, b);
    /**
     * ⚠⚠ **The pole test is on the RING RADIUS, not on a distance in space.**
     * `u` is undefined exactly when the point is on the axis, and how far along
     * the axis it sits is irrelevant. Compared against the modelling tolerance
     * because that is the caller's statement of what counts as the same place.
     */
    const onAxis = ring <= tol.modelling;
    let u: number;
    if (onAxis) {
      if (previous === null) {
        // ⚠ Marked, not guessed. Resolved from a later sample below, because a
        // pole at the START of an edge has its neighbour ahead of it.
        atPole.push(out.length);
        u = 0;
      } else {
        u = previous.x;
      }
    } else {
      u = Math.atan2(b, a);
      if (previous !== null) u = nearest(u, previous.x);
    }

    /**
     * ⚠⚠⚠ **A cone and a torus reach BOTH sides of their axis**, and until
     * 2026-09-23 this took the near side only. The forward map multiplies by a
     * SIGNED ring radius, `radius + v·tan(α)` or `major + minor·cos(v)`, and
     * where that is negative the point lands at `u + π`. So a cone past its
     * apex, and a spindle torus (`minor > major`) where the tube crosses the
     * axis, had points inverted to the wrong side: 3.09 off on `screw.step`'s
     * tori, 20 off on its cone. Found by an agent against an independent parse.
     *
     * ⚠ The branch is the one whose surface the point is NEARER, the same
     * two-sided distance `distanceToSurface` now takes. On a ring torus the far
     * branch is never strictly nearer (the two tube centres are `2·major`
     * apart, more than `2·minor`), so nothing changes there.
     */
    const flip = (): void => {
      u = previous !== null ? nearest(u + Math.PI, previous.x) : u + Math.PI;
    };
    let v: number;
    switch (kind) {
      case "cylinder":
        v = c;
        break;
      case "cone": {
        v = c;
        const signed = surface.radius + c * Math.tan(surface.semiAngle);
        if (!onAxis && Math.abs(ring + signed) < Math.abs(ring - signed)) flip();
        break;
      }
      case "sphere":
        // ⚠ `atan2`, not `asin(c / r)`: the point is on the sphere by
        // construction, so the ring radius is the exact adjacent side and this
        // needs no division by a radius that could be zero.
        v = Math.atan2(c, ring);
        break;
      case "torus": {
        // ⚠ `ring − major` is the signed distance from the tube's centre
        // circle, and it goes NEGATIVE on the inner half of the tube. That sign
        // is what carries `v` past ±π/2, and dropping it folds the inner half
        // of every torus onto the outer.
        v = Math.atan2(c, ring - surface.major);
        const near = Math.abs(Math.hypot(ring - surface.major, c) - surface.minor);
        const far = Math.abs(Math.hypot(ring + surface.major, c) - surface.minor);
        if (!onAxis && far < near) {
          flip();
          v = Math.atan2(c, -ring - surface.major);
        }
        break;
      }
    }
    if (kind === "sphere" || kind === "torus") {
      if (previous !== null) v = nearest(v, previous.y);
    }

    /**
     * ⚠⚠ **There is NO guard here against a sample step larger than half a
     * turn, and the first version of this file had one that could not fire.**
     *
     * It compared the unwrapped step against π — but `nearest` returns a value
     * within π **by construction**, so the comparison was true of every input
     * that could ever reach it. It was written, given a refusal key, given a
     * message, and given a reachable case in `test/step/refusals.ts` before
     * anything noticed; what noticed was the case failing to trigger. **The
     * catalogue's demand that every refusal be REACHED is what caught it**, and
     * nothing else in the suite would have.
     *
     * ⚠ The ambiguity it was reaching for is real: if the curve genuinely
     * turned more than half a turn between two samples, no unwrapping can know,
     * because the samples do not contain it. **It is not detectable from the
     * samples, and a threshold near π would be a number chosen rather than
     * derived.** What bounds it instead is the tessellation: samples come from
     * an edge tessellated to the caller's chord tolerance, so on a surface of
     * radius `r` the step is at most `2·acos(1 − τ/r)` — small for any τ a
     * caller would ask for. Measured on the NIST corpus below.
     */
    out.push(v2(u, v));
  }

  /**
   * ⚠ A pole that opened an edge takes its `u` from the sample after it. If the
   * whole edge is on the axis there is nothing to inherit and every `u` is as
   * good as every other — `0` stands, and the edge is degenerate in parameter
   * space exactly as it is in space.
   */
  for (const i of atPole) {
    const next = out[i + 1];
    if (next !== undefined) out[i] = v2(next.x, out[i].y);
  }

  /**
   * ⚠⚠ **The closed form is checked against the forward map**, the same test
   * the B-spline path applies to its solve. The key says "did not converge",
   * which is untrue here and was untrue for the B-spline path too (Newton
   * converged on every corpus case). Kept because its drafter-facing
   * sentence ("sits {residual} away from it") is right for both, and a new key
   * would reach Draft unmapped.
   */
  const gap = worstRoundTrip(surface, points, out);
  if (!(gap <= surfaceGapBudget(tol))) {
    return refuse("geometry.refuse.surfaceInversionDidNotConverge", {
      surface: num(surface.id),
      residual: num(gap),
    });
  }
  return ok(out);
}

/**
 * How far the inverse's own answers are from the points it was given — the
 * check that this file is not merely self-consistent.
 *
 * ⚠⚠ Every value here is put back through `surfaceAt` and compared to the point
 * it came from. **An inverse that agrees with itself proves nothing**; one that
 * round-trips through the forward map is measuring against the definition.
 */
export function worstRoundTrip(
  surface: StepSurface,
  points: readonly Vec3[],
  uv: readonly Vec2[],
): number {
  let worst = 0;
  for (let i = 0; i < points.length && i < uv.length; i++) {
    const back = surfaceAt(surface, uv[i].x, uv[i].y);
    const d = Math.hypot(back.x - points[i].x, back.y - points[i].y, back.z - points[i].z);
    if (d > worst) worst = d;
  }
  return worst;
}


/** How many Newton steps one point may take before the solve is abandoned. */
const MAX_INVERSION_STEPS = 40;

/** How many of the span-resolved seeds `uvOnNurbs` tries before it refuses. */
const FINE_SEEDS = 8;

/**
 * The parameters of points on a B-SPLINE surface, recovered by SOLVING.
 *
 * ⚠⚠ **A B-spline of general degree has no closed-form inverse**, so nothing
 * about the analytic path above carries over — `atan2` gives a cylinder's `u`
 * outright and there is no equivalent here. What does carry over is the
 * SEQUENCE: for an analytic surface, continuity along the edge chose between two
 * SPELLINGS of a point; here it chooses between several SOLUTIONS Newton could
 * land on. **Same information doing a different job**, which is why this fits
 * the walk that already existed rather than needing a new one.
 *
 * ⚠ Newton on the two stationary conditions of the distance,
 * `(S − P)·S_u = 0` and `(S − P)·S_v = 0`, with an **exact Jacobian** built from
 * `surfaceJetAt`'s first *and second* partials — which exist only because T5's
 * surface–surface intersection needed them. Measured before this was written:
 * **343 samples over all seven faces, worst `|Δuv|` 7.11e-15.**
 *
 * ## ⚠⚠ What this may claim, agreed before it was built
 *
 * The corpus holds **seven** NURBS faces: degrees `1×1`, `1×2` and `2×1` — none
 * above 2 — and control nets no larger than `7×2`. **Every freeform part a
 * drafter imports is degree 3 with a large net and there is not one here.**
 * Degree-3 surfaces are **untested, not unsupported**, and the refusal below is
 * what keeps that distinction honest.
 *
 * ⚠⚠ **Superseded 2026-09-23 as a statement about the corpus.** The foreign
 * corpus has `linkrods.step`, whose B-spline
 * surfaces are degree **6×8 and 6×10**; Newton converged on every one to
 * gradient cosines below 1e-10, and all 37 of its faces now mesh. The
 * paragraph above was true of the fixtures and the NIST pair it names.
 *
 * ⚠ Newton's characteristic failure is converging to a DIFFERENT equidistant
 * point, and exhibiting it needs a surface that comes back near itself. **This
 * corpus cannot produce one**, so it cannot express the failure it would have to
 * validate against. Stated in advance rather than found afterwards.
 */
function uvOnNurbs(
  surface: Extract<StepSurface, { kind: "nurbs" }>,
  points: readonly Vec3[],
  tol: Tolerance,
): Result<Vec2[]> {
  const s = surface.surface;
  const uLo = s.knotsU[s.degreeU];
  const uHi = s.knotsU[s.knotsU.length - 1 - s.degreeU];
  const vLo = s.knotsV[s.degreeV];
  const vHi = s.knotsV[s.knotsV.length - 1 - s.degreeV];
  const clampU = (x: number): number => Math.min(uHi, Math.max(uLo, x));
  const clampV = (x: number): number => Math.min(vHi, Math.max(vLo, x));

  /**
   * ⚠ The first point has no predecessor, so its seed comes from a coarse sweep
   * of the domain. Every later point is seeded by the one before it, which is
   * the continuity the analytic path used for its branch — and is why the sweep
   * runs once per edge rather than once per point.
   */
  const seedFor = (target: Vec3): Vec2 => {
    let best = v2(uLo, vLo);
    let nearest = Infinity;
    const steps = 8;
    for (let i = 0; i <= steps; i++) {
      for (let j = 0; j <= steps; j++) {
        const u = uLo + ((uHi - uLo) * i) / steps;
        const v = vLo + ((vHi - vLo) * j) / steps;
        const q = surfacePointAt(s, u, v);
        const gap = dist(q, target);
        if (gap < nearest) {
          nearest = gap;
          best = v2(u, v);
        }
      }
    }
    return best;
  };

  /**
   * ⚠⚠ **The seeds of last resort: every knot span, not a fixed 9 × 9.**
   *
   * `seedFor`'s sweep is nine samples a side whatever the surface, and on a
   * long net nine samples cannot tell one span from the next.
   * `gear_helix.stp` has two tooth flanks of degree 3 × 3 on a 6 × 38 net — 35
   * spans in `v` — and the first sample of one edge was seeded on the wrong
   * part of the flank: Newton ran to the domain's `u` bound and stopped there,
   * **4.8e-3 m** from a point a dense search puts **5.4e-8** from the surface.
   * The retry used `seedFor` again, so it repeated the same failure. Measured
   * 2026-09-23; both faces, and the gear's body with them, were refused.
   *
   * So when both have failed, the start and middle of every non-empty span in
   * each direction are tried, nearest first, a handful of them. It runs only
   * where the answer was going to be a refusal, so it costs nothing elsewhere.
   */
  const spanSamples = (knots: readonly number[], degree: number, count: number): number[] => {
    const out: number[] = [];
    for (let i = degree; i < count; i++) {
      if (!(knots[i + 1] > knots[i])) continue;
      out.push(knots[i], (knots[i] + knots[i + 1]) / 2);
    }
    out.push(knots[count]);
    return out;
  };
  const fineSeeds = (target: Vec3): Vec2[] => {
    const us = spanSamples(s.knotsU, s.degreeU, s.controls.length);
    const vs = spanSamples(s.knotsV, s.degreeV, s.controls[0].length);
    const all: { at: Vec2; gap: number }[] = [];
    for (const u of us) for (const v of vs) all.push({ at: v2(u, v), gap: dist(surfacePointAt(s, u, v), target) });
    all.sort((a, b) => a.gap - b.gap);
    return all.slice(0, FINE_SEEDS).map((x) => x.at);
  };

  /** Newton from one seed. Returns where it stopped, whether or not it arrived. */
  const solveFrom = (target: Vec3, seed: Vec2): Vec2 => {
    let u = seed.x;
    let v = seed.y;
    for (let k = 0; k < MAX_INVERSION_STEPS; k++) {
      const j = surfaceJetAt(s, u, v);
      const r = sub(j.point, target);
      const f = dot(r, j.du);
      const g = dot(r, j.dv);
      if (Math.hypot(f, g) === 0) break;
      // ⚠ The exact Jacobian of (f, g), which needs the second partials. A
      // secant or difference approximation would converge more slowly and, near
      // a flat spot, to somewhere else.
      const a11 = dot(j.du, j.du) + dot(r, j.duu);
      const a12 = dot(j.du, j.dv) + dot(r, j.duv);
      const a22 = dot(j.dv, j.dv) + dot(r, j.dvv);
      const det = a11 * a22 - a12 * a12;
      if (!Number.isFinite(det) || det === 0) break;
      const nu = clampU(u - (a22 * f - a12 * g) / det);
      const nv = clampV(v - (-a12 * f + a11 * g) / det);
      if (nu === u && nv === v) break;
      u = nu;
      v = nv;
    }

    return v2(u, v);
  };

  const residualAt = (target: Vec3, at: Vec2): number =>
    dist(surfacePointAt(s, at.x, at.y), target);

  const out: Vec2[] = [];
  /**
   * The solver's own answers, inside the domain. `out` is the same points
   * UNWRAPPED across a closed direction's seam; Newton is seeded from these,
   * never from a parameter past the end of the knot vector.
   */
  const solved: Vec2[] = [];
  const period = surface.periods;
  /**
   * ⚠⚠ On a CLOSED B-spline `lo` and `hi` are one place, and Newton lands on
   * whichever it is nearer, so an edge crossing the seam came back as a jump of
   * one whole period inside a single edge: `610_DC_Jack.step`'s seam edge on
   * face #797 read `v = 0` at one end and `v = 2π` at the other. Each sample is
   * moved by whole periods to lie beside the one before, exactly as the
   * analytic path's `nearest` does for `2π`.
   */
  const beside = (x: number, near: number, span: number | null): number =>
    span === null ? x : x + Math.round((near - x) / span) * span;
  for (const target of points) {
    /**
     * ⚠⚠ **The carried seed is a HINT, not a commitment — and the first version
     * treated it as one.**
     *
     * Seeding from the previous sample is what replaces the analytic path's
     * unwrapping, and it silently assumes the samples are CLOSE. **A straight
     * edge breaks that assumption completely**: a line needs no subdivision, so
     * the tessellator emits exactly its two endpoints, and the second point is
     * then seeded from a point a whole patch away.
     *
     * ⚠ Measured on `e.step#139` — a two-point edge from `(12, −7.2, 30)` to
     * `(16.8, 12, 30)`, **both exactly on the surface** — which refused at a
     * residual of **19.79** while its three sibling patches, whose edges curve
     * and are sampled densely, all meshed. Every component was individually
     * correct: the surface, the points, the solver and the walk. **The fault was
     * in the composition**, and only a differential between the two pipelines
     * found it.
     *
     * ⚠⚠ So a failed solve retries from a fresh sweep of the domain before it
     * refuses. **A refusal now means no seed in the domain reaches the point**,
     * which is a much stronger statement than "the previous point was a bad
     * guess".
     */
    const carried = solved.length > 0 ? solved[solved.length - 1] : null;
    let at = solveFrom(target, carried ?? seedFor(target));
    let residual = residualAt(target, at);
    if (!(residual <= tol.modelling) && carried !== null) {
      const fresh = solveFrom(target, seedFor(target));
      const freshResidual = residualAt(target, fresh);
      if (freshResidual < residual) {
        at = fresh;
        residual = freshResidual;
      }
    }
    if (!(residual <= surfaceGapBudget(tol))) {
      for (const seed of fineSeeds(target)) {
        const tried = solveFrom(target, seed);
        const triedResidual = residualAt(target, tried);
        if (triedResidual < residual) {
          at = tried;
          residual = triedResidual;
        }
        if (residual <= tol.modelling) break;
      }
    }

    /**
     * ⚠⚠ **The residual is checked against the point that was ASKED about, not
     * against the solver's own progress.** Newton converges happily to the
     * nearest place on the surface when handed a point that is not on it, and
     * that is a plausible answer to a question nobody asked. **Only the distance
     * to the target can tell the two apart.**
     */
    /**
     * ⚠⚠ The retry above still fires at the MODELLING tolerance: an exact foot
     * is always worth looking for. Only acceptance is held to the budget.
     */
    if (!(residual <= surfaceGapBudget(tol))) {
      return refuse("geometry.refuse.surfaceInversionDidNotConverge", {
        surface: num(surface.id),
        residual: num(residual),
      });
    }
    solved.push(at);
    const previous = out.length > 0 ? out[out.length - 1] : null;
    out.push(
      previous === null
        ? at
        : v2(beside(at.x, previous.x, period.u), beside(at.y, previous.y, period.v)),
    );
  }
  return ok(out);
}

/** How many samples choose WHICH minimum along a profile curve. */
const PROFILE_SAMPLES = 64;
/** Golden-section steps refining one bracket: 0.618^80 is below 1e-16. */
const PROFILE_REFINE = 80;

/**
 * The parameters of points on a SWEPT surface — a profile curve turned about an
 * axis (`revolution`) or pushed along a vector (`extrusion`).
 *
 * ⚠⚠ **Until 2026-09-23 these refused outright**, as `stepNoParameterCurve`,
 * whenever the file's pcurve was missing or disagreed. That was 7 of the last
 * 13 corpus refusals: every swept surface in `Schenkel.stp` (4
 * revolutions, 1 extrusion, B-spline profiles of degree 4 and 5) and two
 * revolutions in `SOT23.stp`.
 *
 * ## Both reduce to ONE dimension
 *
 * **Revolution.** Turning about the axis preserves a point's radius from the
 * axis `ρ` and its height along it `z`. So the distance from `P` to the circle
 * the profile point `C(t)` sweeps is `hypot(ρ_C(t) − ρ_P, z_C(t) − z_P)`, exact.
 * Minimise that over `t`; then `u` is the angle that turns `C(t)` onto `P`, and
 * `v = t`, the way round `surfaceAt` has it.
 *
 * **Extrusion.** A point `C(t) + v·d` differs from `P` by a vector whose
 * component across `d` is the distance from `C(t)` to the line through `P`
 * along `d`. Minimise that over `t`; then `u = t` and `v` is the component
 * along `d`, divided by `|d|²` because the file's vector need not be unit.
 *
 * ⚠ The minimum is found the way `uvOnNurbs` finds its: a coarse sweep decides
 * WHICH minimum, and refinement decides how accurately. Where two minima tie
 * (a point on the axis, a symmetric profile), the one nearest the previous
 * sample wins: the same continuity that picks a branch everywhere else here.
 *
 * ⚠ The result is checked by the same round trip and the same budget as every
 * other surface, so a profile this cannot follow refuses rather than guesses.
 */
function uvOnSwept(
  surface: Extract<StepSurface, { kind: "extrusion" | "revolution" }>,
  points: readonly Vec3[],
  tol: Tolerance,
): Result<Vec2[]> {
  const curve = surface.curve;
  const periodicProfile = curve.kind === "circle" || curve.kind === "ellipse";

  /** Distance from `p` to the part of the surface that profile parameter `t` generates. */
  const gap = (p: Vec3, t: number): number => {
    const c = curvePointAt(curve, t);
    if (surface.kind === "revolution") {
      const [rc, zc] = radial(surface, c);
      const [rp, zp] = radial(surface, p);
      return Math.hypot(rc - rp, zc - zp);
    }
    const d = surface.direction;
    const q = sub(p, c);
    return Math.hypot(...components(sub(q, scale(d, dot(q, d) / dot(d, d)))));
  };

  const out: Vec2[] = [];
  let previousT: number | null = null;
  /** How many samples at the START lie on the axis, where `u` is undefined. */
  let leading = 0;
  for (const p of points) {
    const window = profileWindow(surface, curve, p, tol);
    if (window === null) {
      return refuse("geometry.refuse.stepNoParameterCurve", {
        id: num(surface.id),
        surface: num(surface.id),
      });
    }
    const t = nearestOnProfile((x) => gap(p, x), window, previousT, periodicProfile, tol);
    previousT = t;

    const c = curvePointAt(curve, t);
    const previous = out.length > 0 ? out[out.length - 1] : null;
    if (surface.kind === "extrusion") {
      const d = surface.direction;
      out.push(v2(t, dot(sub(p, c), d) / dot(d, d)));
      continue;
    }
    // The signed angle about the axis from `C(t)` to `P`, each taken across
    // the axis. ⚠ On the axis it is undefined, exactly as at a sphere's pole,
    // and it inherits from the neighbour for the same reason.
    const a = surface.axis;
    const cp = across(sub(c, surface.origin), a);
    const pp = across(sub(p, surface.origin), a);
    const onAxis =
      Math.hypot(...components(cp)) <= tol.modelling ||
      Math.hypot(...components(pp)) <= tol.modelling;
    let u = onAxis ? (previous?.x ?? 0) : Math.atan2(dot(a, cross(cp, pp)), dot(cp, pp));
    if (previous !== null && !onAxis) u = nearest(u, previous.x);
    if (onAxis && leading === out.length) leading++;
    out.push(v2(u, t));
  }
  // ⚠ Samples on the axis BEFORE any off it — an edge that starts at the pole —
  // have no neighbour behind them to inherit from, and took `u = 0`: a
  // parameter no edge reaches the pole by, so the ring drew a diagonal across
  // the face to it. They take the first off-axis sample's `u` instead, as
  // `uvAlongSurface` does for a sphere.
  if (leading > 0 && leading < out.length) {
    for (let i = 0; i < leading; i++) out[i] = v2(out[leading].x, out[i].y);
  }

  const worst = worstRoundTrip(surface, points, out);
  if (!(worst <= surfaceGapBudget(tol))) {
    return refuse("geometry.refuse.surfaceInversionDidNotConverge", {
      surface: num(surface.id),
      residual: num(worst),
    });
  }
  return ok(out);
}

const components = (v: Vec3): [number, number, number] => [v.x, v.y, v.z];

/** `v` with its component along the unit vector `a` removed. */
const across = (v: Vec3, a: Vec3): Vec3 => sub(v, scale(a, dot(v, a)));

/** Radius from the revolution's axis, and height along it. */
function radial(
  surface: Extract<StepSurface, { kind: "revolution" }>,
  p: Vec3,
): [number, number] {
  const q = sub(p, surface.origin);
  const z = dot(q, surface.axis);
  return [Math.hypot(...components(across(q, surface.axis))), z];
}

/**
 * The profile parameters to search for `p`'s nearest point.
 *
 * A bounded curve is searched over its whole domain. ⚠⚠ **A LINE is infinite**,
 * so it gets a window, and the window is derived rather than chosen. Let `t₀`
 * be where `p` projects onto the line and `D` the distance from `p` to the
 * surface part `t₀` generates. The minimiser `t*` generates a part no farther
 * than `D`. So, for a revolution, `C(t*)` and `C(t₀)` both lie within `D` of
 * `p`'s height and within `D` of its radius, so they are no farther apart than
 * `2(ρ_P + 2D)`. For an extrusion both lie within `D` of the line through `p`,
 * so their components across `d` are no farther apart than `2D`. Either
 * distance divided by the rate the line moves, in the relevant component,
 * bounds `|t* − t₀|`.
 *
 * Null for an extrusion of a line PARALLEL to its own direction: that surface
 * is a line, not a surface, and it refuses.
 */
function profileWindow(
  surface: Extract<StepSurface, { kind: "extrusion" | "revolution" }>,
  curve: StepCurve,
  p: Vec3,
  tol: Tolerance,
): readonly [number, number] | null {
  if (curve.kind !== "line") return curveDomain(curve);
  const d = curve.direction;
  const t0 = dot(sub(p, curve.origin), d) / dot(d, d);
  const c0 = curvePointAt(curve, t0);
  if (surface.kind === "revolution") {
    const [rc, zc] = radial(surface, c0);
    const [rp, zp] = radial(surface, p);
    const reach = Math.hypot(rc - rp, zc - zp);
    const speed = Math.hypot(...components(d));
    const half = (2 * (rp + 2 * reach)) / speed + 1;
    return [t0 - half, t0 + half];
  }
  const e = surface.direction;
  const perp = across(d, scale(e, 1 / Math.hypot(...components(e))));
  const speed = Math.hypot(...components(perp));
  if (speed <= tol.modelling * Math.hypot(...components(d))) return null;
  const q = sub(p, c0);
  const reach = Math.hypot(...components(sub(q, scale(e, dot(q, e) / dot(e, e)))));
  const half = (2 * reach) / speed + 1;
  return [t0 - half, t0 + half];
}

/**
 * The parameter minimising `f` over `[lo, hi]`: sampled, then each local
 * minimum refined by golden section; among the minima within the modelling
 * tolerance of the best, the one nearest `previous`.
 */
function nearestOnProfile(
  f: (t: number) => number,
  [lo, hi]: readonly [number, number],
  previous: number | null,
  periodic: boolean,
  tol: Tolerance,
): number {
  const step = (hi - lo) / PROFILE_SAMPLES;
  const samples = Array.from({ length: PROFILE_SAMPLES + 1 }, (_, i) => f(lo + step * i));
  const candidates: { t: number; value: number }[] = [];
  for (let i = 0; i <= PROFILE_SAMPLES; i++) {
    const left = i > 0 ? samples[i - 1] : Infinity;
    const right = i < PROFILE_SAMPLES ? samples[i + 1] : Infinity;
    if (samples[i] > left || samples[i] > right) continue;
    let a = Math.max(lo, lo + step * (i - 1));
    let b = Math.min(hi, lo + step * (i + 1));
    const g = (Math.sqrt(5) - 1) / 2;
    let x1 = b - g * (b - a);
    let x2 = a + g * (b - a);
    let f1 = f(x1);
    let f2 = f(x2);
    for (let k = 0; k < PROFILE_REFINE && b - a > 0; k++) {
      if (f1 <= f2) {
        b = x2;
        x2 = x1;
        f2 = f1;
        x1 = b - g * (b - a);
        f1 = f(x1);
      } else {
        a = x1;
        x1 = x2;
        f1 = f2;
        x2 = a + g * (b - a);
        f2 = f(x2);
      }
    }
    const t = (a + b) / 2;
    candidates.push({ t, value: f(t) });
  }
  const best = Math.min(...candidates.map((c) => c.value));
  const tied = candidates.filter((c) => c.value <= best + tol.modelling);
  const place = (t: number): number => (periodic && previous !== null ? nearest(t, previous) : t);
  if (previous === null) return place(tied.reduce((x, y) => (y.value < x.value ? y : x)).t);
  return tied
    .map((c) => place(c.t))
    .reduce((x, y) => (Math.abs(y - previous) < Math.abs(x - previous) ? y : x));
}

/**
 * The distance from `p` to a SWEPT surface, found by walking the profile
 * parameter from `seed` (the parameter the caller already has, interpolated)
 * to the nearest point downhill.
 *
 * ⚠⚠ **Why this exists: refinement's deviation was measured against the wrong
 * point.** `distanceToSurface` has no closed form for a swept surface, so
 * `refineFace` measured the distance to `surfaceAt(interpolated u, v)`: one
 * particular surface point, not the nearest. On `SOT23.stp`'s surfaces of
 * revolution that read 6.58e-3 at every tolerance where the true figure, at the
 * same sample points, is 3.65e-3. The body was reported over 5e-3 when it met
 * it. Measured 2026-09-23.
 *
 * ⚠ **It can never report BETTER than the truth**: whatever it returns is the
 * distance to a genuine surface point, and the seed's own point is one of the
 * candidates. So it tightens an upper bound; it does not replace a bound with
 * a guess. Newton on the squared profile distance, central differences at the
 * cube root of epsilon (the same derivation as `surfaceScaleAt`), a step kept
 * only if it lowers the distance.
 */
export function distanceToSwept(
  surface: Extract<StepSurface, { kind: "extrusion" | "revolution" }>,
  p: Vec3,
  seed: number,
): number {
  const curve = surface.curve;
  const [rp, zp] = surface.kind === "revolution" ? radial(surface, p) : [0, 0];
  const d = surface.kind === "extrusion" ? surface.direction : null;
  const gap = (t: number): number => {
    const c = curvePointAt(curve, t);
    if (d === null) {
      const [rc, zc] = radial(surface as Extract<StepSurface, { kind: "revolution" }>, c);
      return Math.hypot(rc - rp, zc - zp);
    }
    const q = sub(p, c);
    return Math.hypot(...components(sub(q, scale(d, dot(q, d) / dot(d, d)))));
  };
  let t = seed;
  let best = gap(t);
  for (let k = 0; k < SWEPT_DISTANCE_STEPS && best > 0; k++) {
    const h = Math.cbrt(Number.EPSILON) * Math.max(Math.abs(t), 1);
    const here = best * best;
    const ahead = gap(t + h) ** 2;
    const behind = gap(t - h) ** 2;
    const slope = (ahead - behind) / (2 * h);
    const bend = (ahead - 2 * here + behind) / (h * h);
    if (!(bend > 0) || slope === 0) break;
    let step = slope / bend;
    let moved = false;
    for (let back = 0; back < 24; back++) {
      const next = gap(t - step);
      if (next < best) {
        t -= step;
        best = next;
        moved = true;
        break;
      }
      step /= 2;
    }
    if (!moved) break;
  }
  return best;
}

/** Newton steps `distanceToSwept` may take from its seed. */
const SWEPT_DISTANCE_STEPS = 12;

/**
 * The distance from `p` to a B-spline surface, walked from `seed` to the
 * nearest point — `distanceToSwept`'s counterpart, for the same reason.
 *
 * ⚠⚠ `refineFace` measures a surface with no closed-form distance by the gap
 * between a flat point and the surface at its INTERPOLATED parameters. On a
 * trimming chord that gap is mostly TANGENTIAL: the chord's 3D midpoint and
 * the surface at its parameter midpoint sit at different places ALONG the
 * edge wherever the parameter runs unevenly along it. `linkrods.step` face
 * 17221 read 4.481× the tolerance at one such chord whose true distance is
 * 0.297× (measured by a nearest-point search), and a boundary chord is never
 * split, so every round measured it again and the face ran out of rounds.
 * The same slip, smaller, on a RATIONAL rim: Fusion's `610_DC_Jack.step` face
 * #797 is bounded by a circle of radius 6.8 written as a rational quadratic,
 * whose rim chord sags 0.04959 under a tolerance of 0.05 and was measured at
 * 0.05244 — the face stopped on `rounds` at 1.049× while meeting it.
 *
 * ⚠ **It can never report BETTER than the truth**, for the reason
 * `distanceToSwept` gives: every candidate is a genuine surface point, the
 * parameters are held inside the surface's domain so no candidate is an
 * extrapolation, and the seed's own point is one of them. Gauss–Newton on the
 * first partials, a step kept only if it lowers the distance.
 *
 * ⚠⚠ **Inside the domain means MODULO the period in a closed direction, not
 * clamped to it.** A ring across a closed B-spline's seam is continuous in
 * parameter space (`continueFrom`), so a seed there can lie past `hi`; clamped,
 * it sits at the seam and every step towards the foot is clamped back, so the
 * walk returns the distance to the SEAM, an upper bound but no measure. Found
 * by the author of `nurbsPeriods` against the first version of this function.
 * `periods` is `surface.periods` for a STEP face; the T5 trimmed mesher passes
 * none, and its faces lie inside their own domain.
 */
export function distanceToNurbs(
  s: NurbsSurface,
  p: Vec3,
  seed: Vec2,
  periods: SurfacePeriods = { u: null, v: null },
): number {
  const domain = surfaceDomain(s);
  const into = (x: number, [lo, hi]: readonly [number, number], period: number | null): number => {
    if (x >= lo && x <= hi) return x;
    if (period !== null) x -= Math.floor((x - lo) / period) * period;
    return Math.min(hi, Math.max(lo, x));
  };
  let u = into(seed.x, domain.u, periods.u);
  let v = into(seed.y, domain.v, periods.v);
  let best = dist(surfacePointAt(s, u, v), p);
  for (let k = 0; k < NURBS_DISTANCE_STEPS && best > 0; k++) {
    const before = best;
    const jet = surfaceJetAt(s, u, v);
    const r = sub(p, jet.point);
    const a11 = dot(jet.du, jet.du);
    const a12 = dot(jet.du, jet.dv);
    const a22 = dot(jet.dv, jet.dv);
    const det = a11 * a22 - a12 * a12;
    if (!(det > 0)) break;
    const b1 = dot(jet.du, r);
    const b2 = dot(jet.dv, r);
    let du = (a22 * b1 - a12 * b2) / det;
    let dv = (a11 * b2 - a12 * b1) / det;
    let moved = false;
    for (let back = 0; back < NURBS_DISTANCE_BACKTRACKS; back++) {
      const nu = into(u + du, domain.u, periods.u);
      const nv = into(v + dv, domain.v, periods.v);
      const next = dist(surfacePointAt(s, nu, nv), p);
      if (next < best) {
        u = nu;
        v = nv;
        best = next;
        moved = true;
        break;
      }
      du /= 2;
      dv /= 2;
    }
    if (!moved) break;
    // ⚠ Settled once a step buys less than a sixteenth of what is left: the
    // answer is an upper bound either way, and chasing the last digits cost
    // 7× the refinement time on a trimmed ball at 5e-3 for the same mesh.
    if (before - best <= best / NURBS_DISTANCE_SETTLED) break;
  }
  return best;
}

/** Gauss–Newton steps `distanceToNurbs` may take, and halvings per step. */
const NURBS_DISTANCE_STEPS = 12;
const NURBS_DISTANCE_BACKTRACKS = 4;
/** See the settling test in `distanceToNurbs`. */
const NURBS_DISTANCE_SETTLED = 16;
