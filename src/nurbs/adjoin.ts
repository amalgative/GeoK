import { num, ok, refuse, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import { dist, type Vec3 } from "../core/vec";
import { surfaceDomain, surfacePointAt, type NurbsSurface } from "./surface";
import { crossingNear, type SurfaceCrossing } from "./intersect3";
import { traceCrossing } from "./traceCrossing";

/**
 * Where a curve that ran out of SURFACE continues — the face adjacency
 * `pairEnds` names as missing.
 *
 * ⚠⚠ `traceCrossing` distinguishes why each march stopped, and `patchBoundary`
 * means the curve ran out of surface rather than out of curve. `pairEnds` can
 * pair an end that stopped at a `degeneracy`, because a branch point carries a
 * proof and can be solved; it reports a `patchBoundary` end as **loose** and
 * says why, because the continuation is on a patch it was never given. Its own
 * fixture records the gap: *"it continues onto an adjoining face, and pairing it
 * needs face adjacency this package does not have."* This is that.
 *
 * ## ⚠⚠ Why this is a ONE-dimensional problem, which is the whole reason it is
 * cheap
 *
 * A first attempt searched the adjoining patch's whole domain — a coarse grid
 * for the nearest point, then `crossingNear` to refine. **It landed 6.4e-2 from
 * the loose end**, because the intersection is a CURVE: there are infinitely
 * many crossings near any guess and Newton lands on whichever, not on the one
 * asked for.
 *
 * ⚠ The constraint that makes it exact was already in the data. A
 * `patchBoundary` end is **on a domain edge by construction**, so the
 * continuation is on an adjoining patch's edge too, and an edge is a CURVE.
 * Inverting a curve for a point is one-dimensional and needs no intersection
 * machinery at all. Measured on two cone patches sharing a rim: the correct edge
 * contains the point to **3.56e-15**, and the other three edges of the same
 * patch are 5.7, 6.3 and 6.3 away. **The discrimination is fifteen orders, not a
 * threshold anybody has to choose.**
 *
 * ⚠⚠ It reports EVERY edge through the point rather than picking one. In a
 * manifold solid an edge is shared by exactly two faces, so one match is the
 * expected answer — but a loose end landing on a CORNER, where three or more
 * patches meet, is legitimate geometry and not an error. Choosing between them
 * needs the curve's direction, which belongs to whoever continues the march;
 * inventing a policy here would be deciding something this function cannot see.
 *
 * ⚠ An empty result is an ANSWER, not a failure: a curve reaching the outer
 * boundary of the whole model genuinely has no continuation.
 */
export interface PatchEdge {
  /** Index into the `patches` array that was passed in. */
  readonly patch: number;
  readonly edge: "uLo" | "uHi" | "vLo" | "vHi";
  /** The parameter on that patch, so a caller can re-seed a march there. */
  readonly u: number;
  readonly v: number;
  /** How far the point actually was from the edge. */
  readonly deviation: number;
}

/**
 * ⚠ Samples per control point, for the scan that brackets the minimum before it
 * is refined.
 *
 * An edge of a tensor-product surface is a NURBS curve in the other parameter,
 * and a curve with `n` control points cannot have more than about `n` turning
 * points — so a sample count proportional to `n` brackets every local minimum
 * of the distance rather than assuming the distance is unimodal, which it is
 * not. ⚠ The refinement that follows IS unimodal-assuming, and is only sound
 * because the bracket is one scan step wide.
 */
const SAMPLES_PER_CONTROL = 12;

/** The four domain edges of a patch, each as a curve of one parameter. */
function edgesOf(
  s: NurbsSurface,
): readonly {
  readonly edge: PatchEdge["edge"];
  readonly at: (t: number) => { u: number; v: number };
  readonly controls: number;
}[] {
  const d = surfaceDomain(s);
  const alongU = (t: number) => d.u[0] + (d.u[1] - d.u[0]) * t;
  const alongV = (t: number) => d.v[0] + (d.v[1] - d.v[0]) * t;
  const nu = s.controls.length;
  const nv = s.controls[0].length;
  return [
    { edge: "vLo", at: (t) => ({ u: alongU(t), v: d.v[0] }), controls: nu },
    { edge: "vHi", at: (t) => ({ u: alongU(t), v: d.v[1] }), controls: nu },
    { edge: "uLo", at: (t) => ({ u: d.u[0], v: alongV(t) }), controls: nv },
    { edge: "uHi", at: (t) => ({ u: d.u[1], v: alongV(t) }), controls: nv },
  ];
}

/**
 * The parameter on one edge closest to `point`, and how far it is.
 *
 * ⚠ Scan to bracket, then ternary-refine inside the bracket. No derivatives:
 * the distance to a rational surface's boundary is not a shape worth
 * differentiating here, and the bracket makes the refinement's unimodality
 * assumption true rather than hoped for.
 */
function nearestOnEdge(
  s: NurbsSurface,
  edge: ReturnType<typeof edgesOf>[number],
  point: Vec3,
): { t: number; deviation: number } {
  const samples = Math.max(16, edge.controls * SAMPLES_PER_CONTROL);
  const at = (t: number) => {
    const p = edge.at(t);
    return dist(surfacePointAt(s, p.u, p.v), point);
  };
  let bestT = 0;
  let best = Infinity;
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const d = at(t);
    if (d < best) {
      best = d;
      bestT = t;
    }
  }
  let lo = Math.max(0, bestT - 1 / samples);
  let hi = Math.min(1, bestT + 1 / samples);
  // ⚠ 200 thirds takes the bracket to well below double precision; it costs
  // four surface evaluations per round on a shape already scanned, and the
  // alternative is a convergence test whose tolerance would be a parameter
  // nobody can choose — a `(u,v)` distance is not a distance on the surface.
  for (let k = 0; k < 200 && hi - lo > 0; k++) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    if (at(m1) < at(m2)) hi = m2;
    else lo = m1;
  }
  const t = (lo + hi) / 2;
  return { t, deviation: at(t) };
}

/**
 * Every patch edge that passes through `point`, with the parameter there.
 *
 * ⚠⚠ The tolerance compared against is `modelling` — the one that decides
 * whether two points are the SAME point — because that is exactly the question:
 * does this patch's boundary pass through the place the curve stopped. It is a
 * model-space distance, so it is the caller's own tolerance and not a
 * parameter-space quantity dressed as one.
 */
export function adjoiningEdges(
  point: Vec3,
  patches: readonly NurbsSurface[],
  tol: Tolerance,
): Result<readonly PatchEdge[]> {
  if (patches.length === 0) {
    return refuse("geometry.refuse.pairingHasNoCurves", { curves: num(0) });
  }
  const found: PatchEdge[] = [];
  for (let i = 0; i < patches.length; i++) {
    const s = patches[i];
    for (const edge of edgesOf(s)) {
      const near = nearestOnEdge(s, edge, point);
      /**
       * ⚠⚠ **`!(d <= tol)` and not `d > tol`, and the difference is NaN.**
       *
       * A non-finite point makes every distance `NaN`, and `NaN > tol` is
       * **false** — so the `>` form would skip the `continue` and report every
       * edge of every patch as passing through a point that does not exist.
       * `NaN <= tol` is also false, so the negated form skips correctly and a
       * non-finite point matches nothing by CONSTRUCTION rather than by a
       * separate guard.
       *
       * ⚠ Preferred over refusing: there is no refusal key whose sentence fits
       * "the point you asked about is not a real position", and `point` here
       * comes from a traced curve that `traceCrossing` would already have
       * refused. An empty result is the honest answer — no edge passes through a
       * point that is not anywhere.
       */
      if (!(near.deviation <= tol.modelling)) continue;
      const p = edge.at(near.t);
      found.push({ patch: i, edge: edge.edge, u: p.u, v: p.v, deviation: near.deviation });
    }
  }
  return ok(found);
}

/**
 * One step of a march that ran out of surface, continued onto the patch next to
 * it.
 *
 * ⚠⚠ **Not a refusal for either of the two answers that are not geometry
 * failures.** A curve reaching the outer boundary of the model has no
 * continuation, and a curve reaching a CORNER has several — three or more
 * patches meet there legitimately. Both are reported as outcomes so a caller can
 * see them; only a genuine trace failure refuses.
 *
 * ⚠ Choosing between several candidates needs the curve's direction at the join,
 * which is the caller's to supply and not visible here. Guessing would put a
 * continuation on the wrong face silently, which is the failure a refusal
 * exists to prevent.
 */
export type Continuation =
  | {
      readonly kind: "continued";
      /** Index into `patches`. */
      readonly patch: number;
      /** ⚠ Oriented so `points[0]` is AT the join, whichever way the march ran. */
      readonly points: readonly SurfaceCrossing[];
    }
  | { readonly kind: "noAdjoiningPatch" }
  | { readonly kind: "ambiguous"; readonly candidates: readonly PatchEdge[] };

/**
 * Continue a crossing curve across a patch boundary.
 *
 * ## ⚠⚠ Two things measured before this was written, both of which shaped it
 *
 * **Seeding a crossing EXACTLY on a domain boundary works**, which was the risk
 * worth checking first and did not materialise: `crossingNear` given the edge
 * parameter landed at distance **0.000e+0** from the join. ⚠ What does NOT work
 * is seeding from a 2-D guess — that lands 6.4e-2 away, on a different crossing
 * of the same curve, which is why `adjoiningEdges` solves the 1-D problem first.
 *
 * **A march seeded on a boundary runs one way only**, because the other
 * direction exits immediately. So the join is at ONE end of the new segment, and
 * which end is not predictable: measured 3.16e-12 at the last point and 6.219 at
 * the first. It is oriented here by distance rather than by assuming the tracer's
 * convention.
 *
 * ⚠ Verified against a closed form rather than a snapshot: a 45° cone
 * `z = hypot(x, y)` cut by the plane `z = 4 + x` is `x = (y² − 16)/8`, and both
 * the original and continued segments satisfy it to **2.5e-12** while together
 * covering `z` from 2 to 9 across a join at exactly 5.
 */
export function continueAcross(
  patches: readonly NurbsSurface[],
  other: NurbsSurface,
  from: {
    /** Index into `patches` of the patch the march ran off. */
    readonly patch: number;
    /** The loose end, in model space. */
    readonly point: Vec3;
    /** Its parameter on `other`, which does not change across the join. */
    readonly onOther: { readonly u: number; readonly v: number };
  },
  tol: Tolerance,
  maxPoints = 400_000,
): Result<Continuation> {
  const edges = adjoiningEdges(from.point, patches, tol);
  if (!edges.ok) return edges;
  // ⚠ The join lies on the ORIGIN patch's boundary too, by construction. Its own
  // edge is not a continuation and dropping it is not an optimisation.
  const candidates = edges.value.filter((e) => e.patch !== from.patch);
  if (candidates.length === 0) return ok({ kind: "noAdjoiningPatch" });
  if (candidates.length > 1) return ok({ kind: "ambiguous", candidates });

  const [next] = candidates;
  const surface = patches[next.patch];
  const seed = crossingNear(
    surface,
    other,
    { u1: next.u, v1: next.v, u2: from.onOther.u, v2: from.onOther.v },
    tol,
  );
  if (!seed.ok) return seed;
  const traced = traceCrossing(surface, other, seed.value, tol, maxPoints);
  if (!traced.ok) return traced;

  const points = traced.value.points;
  if (points.length === 0) return ok({ kind: "noAdjoiningPatch" });
  const atJoin = (c: SurfaceCrossing) =>
    dist(surfacePointAt(surface, c.u1, c.v1), from.point);
  const forward = atJoin(points[0]) <= atJoin(points[points.length - 1]);
  return ok({
    kind: "continued",
    patch: next.patch,
    points: forward ? points : [...points].reverse(),
  });
}
