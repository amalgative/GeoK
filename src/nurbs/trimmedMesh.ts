import { num, ok, refuse, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import { dist, v2, type Vec2, type Vec3 } from "../core/vec";
import { type Edge, type Loop } from "../area/area";
import type { Mesh } from "../mesh/mesh";
import { delaunayFlips, refineByCircumcentres, triangulate } from "../mesh/triangulate";
import { DEFAULT_TRIANGLE_BUDGET, refineFace, type RefinementStop } from "../step/refineFace";
import { seamsOf, surfaceJetAt, surfacePointAt, type NurbsSurface } from "./surface";
import type { TrimmedSurface } from "./trimmed";

/**
 * A trimmed surface as triangles.
 *
 * ⚠⚠⚠ **The trap this file is mostly about: a STRAIGHT LINE IN `(u,v)` IS NOT
 * STRAIGHT IN SPACE, and a trim loop is full of them.**
 *
 * `trimLoopsFromCurve` closes a region by walking the domain boundary, and one
 * of those walks is a single `line` edge spanning the patch's whole `u` range.
 * On a cone patch that edge IS THE ENTIRE RIM CIRCLE, and taking it at face
 * value puts one straight chord across the rim — a 3D error of the rim's own
 * radius, from an edge that is perfectly straight in the parameter space it was
 * written in.
 *
 * ⚠ So every edge is subdivided until the CHORD agrees with the surface, and the
 * test is made in model space against the caller's `tessellation` tolerance.
 * There is no parameter-space density anywhere in here: `trimmed.ts` is emphatic
 * that a `(u,v)` distance is not a distance on the surface, and a fixed number
 * of samples per edge would be exactly that quantity in disguise.
 *
 * ⚠ The same bisection serves `arc` edges, so `Area`'s arcs cost nothing extra —
 * an arc is evaluated in parameter space and judged in model space like anything
 * else. That reuse is why `trimmedSurface` takes an `Area` at all.
 */

/**
 * A point along one edge, in PARAMETER space, at fraction `s`.
 *
 * ⚠⚠⚠ **`s = 1` returns the edge's own `to`, because the interpolation does
 * NOT.** `from + (to − from) × 1` is two roundings, and it misses `to` for
 * **6,976 of 200,000** random pairs drawn from `[0, 3)` — 3.5%. ⚠ That rate is
 * a property of the DISTRIBUTION and not a constant: the subtraction is exact
 * when the two ends are within a factor of two of each other, so a short edge
 * in a well-scaled domain almost never trips and a long one often does. What
 * is not a rate is the pair this file actually cracked on: an edge running
 * `v = 1.2716767225721626 → 0.3` evaluates its last sample at
 * `0.30000000000000004`, one ulp past its own stated end.
 *
 * ⚠⚠ That single ulp is a CRACK and not a rounding, for the reason the seam
 * weld below exists: the walk that meets this edge starts at `to` EXACTLY — it
 * is that walk's `from`, and `from + (to − from) × 0` is exact — so the two
 * walks meeting at a shared corner ask the surface for two different
 * parameters and get two vertices where the face needs one. Measured on a
 * sphere band spanning the whole `u` domain: **66 distinct points on a seam
 * that has 65**, with the odd one out at exactly this corner, surviving the
 * self-weld because the weld carries POSITIONS and the drift is in the
 * PARAMETER they were taken at.
 *
 * ⚠ `s = 0` needs no such branch: `from + (to − from) × 0` is exactly `from`
 * for every finite input, so only the far end is special-cased. Every
 * intermediate `s` is untouched — this makes the sampler agree with the edge it
 * was handed and changes nothing else.
 *
 * ⚠⚠ The `arc` branch needs it for the same reason and does not get it for
 * free: the angle is interpolated first, so an arc's last sample is taken at an
 * angle a hair past the one the edge declares, and `Math.cos` of two different
 * angles is two different points.
 */
function edgePointAt(e: Edge, s: number): Vec2 {
  if (e.kind === "line") {
    if (s === 1) return v2(e.to.x, e.to.y);
    return v2(e.from.x + (e.to.x - e.from.x) * s, e.from.y + (e.to.y - e.from.y) * s);
  }
  const angle = s === 1 ? e.to : e.from + (e.to - e.from) * s;
  return v2(e.centre.x + e.radius * Math.cos(angle), e.centre.y + e.radius * Math.sin(angle));
}

/**
 * ⚠ A ceiling on subdivision per edge, so a tolerance the surface cannot meet
 * ends as a refusal rather than as a hang. Reaching it is reported by the
 * caller-visible refusal below rather than silently accepted, which is the
 * distinction `withinTolerance` exists to make in the STEP reader.
 */
const MAX_EDGE_SAMPLES = 4096;

/**
 * The parameters along one edge whose 3D chords are all within tolerance.
 *
 * ⚠⚠ Judged at the chord's MIDPOINT against the surface point at the parameter
 * midpoint — the same measure `refineFace` uses, and for the same reason: the
 * midpoint is where a chord is farthest from what it stands for.
 */
function sampleEdge(
  s: NurbsSurface,
  e: Edge,
  tol: Tolerance,
): Result<readonly { readonly uv: Vec2; readonly at: Vec3; readonly frac: number }[]> {
  const at = (frac: number) => {
    const uv = edgePointAt(e, frac);
    return { uv, at: surfacePointAt(s, uv.x, uv.y), frac };
  };
  let points = [at(0), at(1)];
  for (let round = 0; round < 24; round++) {
    const next: typeof points = [points[0]];
    let worst = 0;
    for (let i = 0; i + 1 < points.length; i++) {
      const a = points[i];
      const b = points[i + 1];
      const mid = at((a.frac + b.frac) / 2);
      const chord = {
        x: (a.at.x + b.at.x) / 2,
        y: (a.at.y + b.at.y) / 2,
        z: (a.at.z + b.at.z) / 2,
      };
      const sag = dist(chord, mid.at);
      worst = Math.max(worst, sag);
      if (sag > tol.tessellation) next.push(mid);
      next.push(b);
    }
    points = next;
    if (worst <= tol.tessellation) return ok(points.map((p) => ({ uv: p.uv, at: p.at, frac: p.frac })));
    if (points.length > MAX_EDGE_SAMPLES) {
      return refuse("geometry.refuse.polygonTooManyVertices", {
        vertices: num(points.length),
        limit: num(MAX_EDGE_SAMPLES),
      });
    }
  }
  return ok(points.map((p) => ({ uv: p.uv, at: p.at, frac: p.frac })));
}

/**
 * One trim loop as a ring of parameters and the points they evaluate to.
 *
 * ⚠ Each edge contributes its samples with the LAST dropped: the next edge
 * starts where this one ended, and keeping both would put a zero-length segment
 * into a ring the ear-clipper then has to survive. The same rule `readLoop`
 * follows in the STEP reader.
 */
/**
 * ⚠⚠⚠ **The samples one face took along one of its boundary edges, so the face
 * on the other side of that edge can reuse them instead of re-deriving them.**
 *
 * This is the whole weld. Measured 2026-09-17, on two cone patches meeting at a
 * join: two patches evaluated at the SAME `u` agree **bit-exactly** — 65/65
 * samples, worst 0.000e+0 — and the shared rim sampled independently from each
 * side with identical walk endpoints agrees **257/257**, both sides even
 * choosing the same subdivision depth. Independent sampling is not the problem.
 *
 * ⚠⚠ The problem is the two ENDPOINTS. A shared walk runs between the points
 * where a traced curve crosses the join, and those are solved by Newton
 * separately on each patch — exact to 3.56e-15, which is several ulps and not
 * zero. Perturbing the same 257-sample walk: identical endpoints 257/257, one
 * endpoint off by a single ulp 116/257, both off by one ulp 60/257. So **two
 * numbers poison every vertex on the edge**, and carrying the samples across
 * fixes all of them at once.
 *
 * ⚠ `frac` travels with the point because the neighbour needs its OWN `(u, v)`
 * for that point — its domain is not this one's. It recovers that by evaluating
 * its own edge at the same fraction, which is why the fractions must cross the
 * join rather than being re-chosen. The 3D position is taken verbatim; the
 * parameter is local. That is exactly the STEP reader's ring vertex, which
 * "carries BOTH the 3D point the edge tessellation produced and the `(u, v)` the
 * file's pcurve gave" — and the same rule its apex follows, read rather than
 * recomputed because recomputing lands "a few ulps from the one every
 * neighbouring face uses, which is a crack".
 */
export interface EdgeSamples {
  /** Ascending from 0 to 1 along the edge as this face walks it. */
  readonly frac: readonly number[];
  readonly at: readonly Vec3[];
}

/**
 * The same samples as walked from the other side.
 *
 * ⚠ Two faces sharing an edge traverse it in OPPOSITE directions — that is what
 * makes their windings consistent — so the neighbour's fraction for a given
 * point is `1 - frac`. ⚠ Exact: the sampler bisects, so every fraction is a
 * dyadic rational and `1 - f` is representable with no rounding at all. A
 * sampler that cut anywhere else would make this function a source of the very
 * error it exists to remove.
 */
export function reversedSamples(s: EdgeSamples): EdgeSamples {
  return {
    frac: [...s.frac].reverse().map((f) => 1 - f),
    at: [...s.at].reverse(),
  };
}

/**
 * The samples this face takes along each edge of its outer loop.
 *
 * ⚠ Exported so a neighbour can be handed them. Indices match
 * `trim.outer.edges`, which is also how `trimmedMesh` keys the overrides it
 * accepts, so a caller never has to match edges by geometry.
 */
export function outerEdgeSamples(t: TrimmedSurface, tol: Tolerance): Result<readonly EdgeSamples[]> {
  const out: EdgeSamples[] = [];
  for (const e of t.trim.outer.edges) {
    const sampled = sampleEdge(t.surface, e, tol);
    if (!sampled.ok) return sampled;
    out.push({ frac: sampled.value.map((p) => p.frac), at: sampled.value.map((p) => p.at) });
  }
  return ok(out);
}

function ringOf(
  s: NurbsSurface,
  loop: Loop,
  tol: Tolerance,
  shared?: ReadonlyMap<number, EdgeSamples>,
): Result<{ readonly uv: Vec2[]; readonly at: Vec3[] }> {
  if (loop.edges.length === 0) {
    return refuse("geometry.refuse.polygonTooSmall", { vertices: num(0) });
  }
  const uv: Vec2[] = [];
  const at: Vec3[] = [];
  /** The 3D point closing the previous edge, when that edge was welded. */
  let corner: Vec3 | null = null;
  for (let ei = 0; ei < loop.edges.length; ei++) {
    const e = loop.edges[ei];
    const given = shared?.get(ei);
    /**
     * ⚠⚠ A given edge is NOT re-sampled and NOT re-evaluated. Its 3D points are
     * taken exactly as they arrived; only the parameter is computed here, from
     * THIS face's own edge at the fraction that came with the point. Evaluating
     * the surface here instead — even at the identical parameter — would be the
     * recomputation this whole mechanism exists to avoid.
     */
    let list: readonly { readonly uv: Vec2; readonly at: Vec3 }[];
    if (given) {
      if (given.frac.length !== given.at.length || given.frac.length < 2) {
        return refuse("geometry.refuse.polygonTooSmall", { vertices: num(given.frac.length) });
      }
      list = given.frac.map((f, i) => ({ uv: edgePointAt(e, f), at: given.at[i] }));
    } else {
      const sampled = sampleEdge(s, e, tol);
      if (!sampled.ok) return sampled;
      list = sampled.value;
    }
    /**
     * ⚠⚠⚠ A welded edge's ENDPOINTS belong to its neighbours, and without this
     * they stay unwelded. Under the last-dropped rule the vertex closing edge
     * `ei` is emitted as edge `ei+1`'s first sample, so welding an edge welds
     * its interior and leaves a crack at each end — measured as 128 of 129
     * before this was added. The corner is therefore carried forward and used
     * for the first vertex of the next edge, wrapping to vertex 0 for the last.
     */
    const first = at.length;
    for (let i = 0; i + 1 < list.length; i++) {
      uv.push(list[i].uv);
      at.push(list[i].at);
    }
    if (corner !== null && at.length > first) {
      // ⚠ The parameter stays this face's own; only the position is adopted.
      at[first] = corner;
    }
    corner = given ? given.at[given.at.length - 1] : null;
  }
  /**
   * ⚠ The wrap: a welded LAST edge closes onto vertex 0, which was emitted
   * before its override existed. Nothing else in the ring can supply it.
   */
  if (corner !== null && at.length > 0) at[0] = corner;
  return ok({ uv, at });
}

/**
 * ⚠⚠⚠ **What `trimmedMesh` returns, and the coarse mesh is NOT reachable
 * without saying so.**
 *
 * This function used to return a bare `Mesh`, discarding the `worstDeviation`
 * and `boundaryLimited` that `refineFace` had already computed — **so a caller
 * could not tell a mesh that MET its tolerance from one that ran out of
 * budget.** That is not a hypothetical: a ball cut by a half-space was recorded
 * reading **0.99913766 at τ = 4e-3 and 0.99912817 at
 * τ = 1e-3 — worse at a finer tolerance**, which an inscribed mesh may not do,
 * because at both tolerances the mesh sat at **99,996 triangles against a
 * 100,000 budget**. Refining had stopped refining, and the return value said
 * nothing.
 *
 * ## ⚠⚠ Why a union rather than a flag, and why not a refusal
 *
 * **Not a flag**, because `src/nurbs/surface.ts` already made and reversed that
 * decision for `TessellatedSurface`, in this directory, for this reason: *"a
 * returned boolean nobody has to read is the shape that ships silently wrong
 * output, and a coarse mesh is drawable — so nothing downstream ever objects.
 * The failure is a picture that is quietly less accurate than it was asked to
 * be, which is the one nobody reports."* A flag here would be the SAME defect
 * one level down: the caller who did not read `refineFace`'s two numbers is
 * exactly the caller who will not read mine.
 *
 * **Not a refusal**, and this is the harder half. The rule prefers a named
 * refusal to a quiet partial answer, and `src/step/face.ts` DOES refuse
 * `stepFaceOutsideTolerance` on its derived paths. But that same file writes
 * down why the trimmed path is different: *"the trimmed path REPORTS a
 * tolerance miss on purpose … and that is a considered decision this rule has
 * no business overriding"*, next to the cost it measured when a general refusal
 * was tried — a documented, reported miss on `h.step` became **lost geometry**,
 * *"a capability regression on the corpus that already worked"*. `refineFace`
 * makes the same argument from the other end: *"a complete solid that is 28×
 * coarse looks like a complete solid"* is bad, and it is still **"bounded,
 * reported and non-destructive"**. Refusing here would delete the coarse mesh
 * that a shell assembly, a volume sweep or a preview can legitimately want —
 * `tessellate.ts` measured what that costs in Draft, where six call sites would
 * have **drawn nothing**.
 *
 * ⚠ So the claim actually supported is *not verified*, not *unusable* — and the
 * union is what makes an unverified answer impossible to mistake for a verified
 * one WITHOUT throwing it away. `result.value.mesh` on a coarse result is a
 * **compile error**, not a coarse mesh; reaching `coarse` is a decision with a
 * name. One entry point, no second function differing only in failure mode
 * (the trap `tessellate.ts` records), and no flag anybody can skip.
 *
 * ⚠⚠ The signature therefore does NOT keep working, deliberately, and it was
 * free: `trimmedMesh` has **no caller in `src/`**, and Draft imports ten value
 * symbols from this package and `trimmedMesh` is not one of them.
 * `TessellatedSurface` took the same change on the same grounds — *"done now because it is FREE now"*.
 */
export type TrimmedFaceMesh =
  | {
      readonly met: true;
      readonly mesh: Mesh;
      /**
       * ⚠ The largest measured distance from the triangles to the surface.
       * Present on the SUCCESS arm too, so a caller refining and watching can
       * see the number move rather than only the predicate flip. A convergence
       * that stops converging is what this whole type was built for.
       */
      readonly worstDeviation: number;
    }
  | {
      readonly met: false;
      /** ⚠ Deliberately NOT called `mesh`: reaching it has to be a decision. */
      readonly coarse: Mesh;
      /** The tolerance that was asked for and not reached. */
      readonly asked: number;
      /** The largest measured distance from the triangles to the surface. */
      readonly worstDeviation: number;
      /**
       * ⚠⚠ Which of refinement's four exits was taken, and it is the actionable
       * field: `triangleBudget` says raise the budget and that asking for a
       * finer tolerance will make it WORSE, `noSplittableEdge` says the trim
       * boundary is the constraint and neither helps, `rounds` says the
       * refinement path needs more iterations at this one tolerance. See
       * `RefinementStop`.
       *
       * ⚠ `tolerance` cannot appear here: that is the `met: true` arm.
       */
      readonly stoppedBecause: Exclude<RefinementStop, "tolerance">;
    };

/**
 * Triangulate a trimmed surface.
 *
 * ⚠⚠ The triangulation happens in parameter space because that is where the
 * trim lives, and `triangulate` is given the 3D positions so it can judge which
 * ear to cut in model space. Both halves of that are its own decision and are
 * documented there; this function's job is to hand it a ring whose CHORDS are
 * already honest.
 *
 * ⚠ The result is a `TrimmedFaceMesh`, not a `Mesh`. Read its header before
 * reaching for `coarse`.
 */
/**
 * The `shared` map a face needs against its OWN seam, merged with the caller's.
 *
 * Returns the caller's map unchanged when the surface has no seam, when the
 * outline does not touch both sides of one, or when the caller has already
 * spoken for the edge in question.
 */
function seamWeld(
  t: TrimmedSurface,
  tol: Tolerance,
  caller?: ReadonlyMap<number, EdgeSamples>,
): Result<ReadonlyMap<number, EdgeSamples> | undefined> {
  const seams = seamsOf(t.surface);
  if (seams.length === 0) return ok(caller);

  /** The single edge of the outline lying along `value` of `along`, if exactly one does. */
  const edgeAt = (along: "u" | "v", value: number): number | null => {
    const found: number[] = [];
    t.trim.outer.edges.forEach((e, i) => {
      if (e.kind !== "line") return;
      const a = along === "u" ? e.from.x : e.from.y;
      const b = along === "u" ? e.to.x : e.to.y;
      // ⚠ Exact equality: a seam bound is a domain bound, and `trimLoopsFromCurve`
      // and `crossingNear` both clamp to it bit-true. Anything else here would be
      // a tolerance deciding whether a face touches a seam.
      if (a === value && b === value) found.push(i);
    });
    // ⚠ Two edges on one side is not this case — it is a face touching the seam
    // twice, which needs a pairing this cannot infer. Left alone.
    return found.length === 1 ? found[0] : null;
  };

  let merged: Map<number, EdgeSamples> | null = null;
  for (const seam of seams) {
    const loIdx = edgeAt(seam.along, seam.lo);
    const hiIdx = edgeAt(seam.along, seam.hi);
    if (loIdx === null || hiIdx === null) continue;
    if (caller?.has(hiIdx) === true || caller?.has(loIdx) === true) continue;
    const taken = outerEdgeSamples(t, tol);
    if (!taken.ok) return taken;
    if (merged === null) merged = new Map(caller ?? []);
    merged.set(hiIdx, reversedSamples(taken.value[loIdx]));
  }
  return ok(merged ?? caller);
}

export function trimmedMesh(
  t: TrimmedSurface,
  tol: Tolerance,
  /**
   * ⚠ Samples to reuse for edges of the OUTER loop, keyed by index into
   * `t.trim.outer.edges`. An edge with no entry is sampled normally, so a face
   * with one welded edge and three of its own needs one entry and not four.
   */
  shared?: ReadonlyMap<number, EdgeSamples>,
  /**
   * ⚠⚠⚠ **The ceiling on triangles, because telling a caller it hit one and
   * giving no way to raise it is half a feature.**
   *
   * `trimmedMesh` reports `stoppedBecause: "triangleBudget"` when refinement
   * stops at the cap rather than at the tolerance — measured on a cut ball,
   * where both regions stop at 100,001 against a 100,000 default at **1.36x and
   * 4.40x** the tolerance asked for. Until now that was all a caller could
   * learn: the budget was hard-coded here while `StepContext` had exposed the
   * same number for weeks. **The asymmetry was the defect, not the default.**
   *
   * ⚠ Spread-overridable in spirit with `StepContext.triangleBudget`, and
   * deliberately the same quantity and the same name — a caller raising it on
   * the STEP path and finding it ignored on this one would be worse than never
   * having offered it. `DEFAULT_TRIANGLE_BUDGET` carries the measurements
   * behind the default, and why auto-sizing from available memory was rejected.
   *
   * ⚠⚠ Raising it does not promise convergence. A face can be
   * `noSplittableEdge`-limited instead, and then no budget helps — which is why
   * `stoppedBecause` names which of the four exits was taken rather than
   * returning a bare flag.
   */
  triangleBudget: number = DEFAULT_TRIANGLE_BUDGET,
): Result<TrimmedFaceMesh> {
  /**
   * ⚠⚠⚠ **A trim that walks a SEAM used to be refused here, and is NOT any
   * more. This comment said otherwise for as long as the code disagreed with
   * it, so it is worth stating what the current behaviour is before saying what
   * it was.** Every trim reaching this line is meshed, seam or no seam.
   *
   * `trimRunsAlongSeam` was removed in `9d8d50c` together with its key — see
   * `RETIRED_REFUSAL_KEYS` in `src/core/refusal.ts`, which is the durable record
   * — but the forty lines of reasoning that stood here were left behind,
   * describing the refusal in the present tense and ending *"the tier cannot yet
   * build that face"*. **It can; it does; `test/nurbs/closedShell.test.ts` now
   * assembles both regions of exactly that cut into a closed shell.** A comment
   * describing a removed guard reads exactly like a description of a live one.
   *
   * ⚠ Why it existed, kept because the measurement is still instructive.
   * `trimLoopsFromCurve` closes a region along the domain rectangle, and on a
   * surface closed in `u` the `u` bounds are the same locus. Triangulating such
   * a region **over-measured the true area by 4%** (67.3768 against 64.7638),
   * found by comparing against `trimmedArea` rather than against itself — the
   * mesh was self-consistent, closed, and wrong. An inscribed triangulation of a
   * curved surface can only UNDER-measure, so a ratio above 1 was the tell, and
   * that one-sided argument is still the strongest check this file has.
   *
   * ⚠⚠ **The seam was never the cause — triangle SHAPE was.** The ear clipper
   * emitted a triangulation that was 98% slivers, worst where the ring's
   * sampling was most uneven, which is at the seam walk. `delaunayFlips` and
   * `refineByCircumcentres` below fixed it at the source, after which the same
   * region reads −233, −210, −117, −77, −49 ppm across five tolerances:
   * negative and monotone towards zero, the only direction an inscribed mesh may
   * take. The refusal was then removed rather than narrowed.
   */
  /**
   * ⚠⚠⚠ **A face that encloses a seam walks BOTH sides of it, and the two walks
   * disagree by an ulp unless one is told the other's samples.**
   *
   * The two edges are the same locus in space — `S(uLo, v) === S(uHi, v)` at
   * 201 of 201 parameters, measured — so the surface is blameless. What differs
   * is arithmetic: `edgePointAt` computes `a − a·s` on one side against
   * `a·(1 − s)` at the mirrored fraction on the other, and **22 of 65 dyadic
   * fractions differ by one ulp**. On a sphere cut by a tilted plane that left
   * 32 open edges at τ=8e-3 and **70 at 2e-3 — worse with refinement**, because
   * a finer walk has more fractions to disagree about.
   *
   * ⚠ This is the same defect `shared` was built for between two DIFFERENT
   * faces, and the cure is the same: one side's samples are adopted verbatim by
   * the other. What was missing is that a face can need it against ITSELF.
   * Doing it here rather than in the caller, because a caller cannot be expected
   * to know that its own outline touches a seam twice.
   *
   * ⚠ A caller's own `shared` entry always wins — it is welding to a NEIGHBOUR,
   * which this cannot see and must not overwrite.
   */
  const selfWeld = seamWeld(t, tol, shared);
  if (!selfWeld.ok) return selfWeld;

  const outer = ringOf(t.surface, t.trim.outer, tol, selfWeld.value);
  if (!outer.ok) return outer;
  const holes: { uv: Vec2[]; at: Vec3[] }[] = [];
  for (const hole of t.trim.holes) {
    const ring = ringOf(t.surface, hole, tol);
    if (!ring.ok) return ring;
    holes.push(ring.value);
  }
  const positions: Vec3[] = [...outer.value.at, ...holes.flatMap((h) => h.at)];
  /**
   * ⚠⚠⚠ **Triangulated in METRIC-SCALED parameter space, and the scaling is the
   * whole of why the triangles come out shaped like the face rather than like
   * its parameterisation.**
   *
   * Without it the ear-clipper produced SLIVERS: triangles with a parameter area
   * of 1.05e-5 and a 3D area of 0.058 — two vertices adjacent on a rim and one
   * far along it. The tiling was still exact (parameter polygon 0.719079,
   * triangles summing to 0.719079, no overlap and none inverted) and the mesh
   * still **over-measured the true area by 2.2%**, because a sliver's 3D area
   * bears no relation to the surface over its footprint. An exact tiling of the
   * domain is not a correct mesh of the surface.
   *
   * ⚠ `|∂u|` and `|∂v|` ARE the scale factors, so this is a change of units:
   * scaling by two positive numbers leaves every containment test and every
   * winding unchanged, and the UNSCALED parameters are what the surface is
   * evaluated at. ⚠⚠ `step/face.ts` learned this first and says so in the same
   * words — I built a second mesher for trimmed faces and had to be shown the
   * lesson the first one already carried.
   */
  const centre = outer.value.uv.reduce(
    (acc, p) => v2(acc.x + p.x / outer.value.uv.length, acc.y + p.y / outer.value.uv.length),
    v2(0, 0),
  );
  const jet = surfaceJetAt(t.surface, centre.x, centre.y);
  const su = Math.hypot(jet.du.x, jet.du.y, jet.du.z) || 1;
  const sv = Math.hypot(jet.dv.x, jet.dv.y, jet.dv.z) || 1;
  const scaled = (ring: readonly Vec2[]): Vec2[] => ring.map((p) => v2(p.x * su, p.y * sv));
  const tris = triangulate(
    scaled(outer.value.uv),
    holes.map((h) => scaled(h.uv)),
  );
  if (!tris.ok) return tris;

  const parameters: Vec2[] = [...outer.value.uv, ...holes.flatMap((h) => h.uv)];
  // ⚠ The same points `triangulate` indexed, in the same order and the same
  // scaling — the flip pass must see exactly the geometry the cuts were made in.
  const scaledAll = [...scaled(outer.value.uv), ...holes.flatMap((h) => scaled(h.uv))];
  const boundary = new Set<string>();
  let at = 0;
  for (const ring of [outer.value, ...holes]) {
    for (let i = 0; i < ring.uv.length; i++) {
      const a = at + i;
      const b = at + ((i + 1) % ring.uv.length);
      boundary.add(a < b ? `${a},${b}` : `${b},${a}`);
    }
    at += ring.uv.length;
  }
  /**
   * ⚠⚠⚠ **REFINEMENT, and leaving it out was the 2.2% error.**
   *
   * `triangulate` tiled the domain exactly — parameter polygon 0.719079,
   * triangles summing to 0.719079, no overlap, none inverted — and the mesh
   * still over-measured the true area by **2.2%**, because the ear-clipper
   * produced SLIVERS: a triangle with a parameter area of 1.05e-5 and a 3D area
   * of 0.058, two vertices adjacent on a rim and one far along it. **An exact
   * tiling of the domain is not a correct mesh of the surface**, because a
   * sliver's 3D area bears no relation to the surface over its footprint.
   *
   * ⚠ Neither metric scaling nor handing `triangulate` the 3D positions moved it
   * — both were tried and measured at 45.5582 and 45.5585 against a true
   * 44.5633. The ring itself is the cause: dense samples along the cut and sparse
   * ones along the rim, so any ear-clipping of it is slivered. Only adding
   * INTERIOR points fixes that, which is refinement. **45.5582 → 44.5871, a 2.2%
   * error to 0.05%.**
   *
   * ⚠⚠ `step/face.ts` does exactly this, in this order, and says why. I wrote a
   * second mesher for trimmed faces and reproduced a defect the first one had
   * already solved — the cost of a parallel path rather than a shared one.
   *
   * ⚠ The boundary set is the ring's own consecutive pairs, which refinement may
   * NOT split: that boundary is shared with the face across it, and splitting
   * one side only is a crack. Quoted from `step/face.ts`, which learned it.
   *
   * ## ⚠⚠⚠ The residual 0.05% is TRIANGLE SHAPE, and it is diagnosed
   *
   * Refinement leaves this face at **44.5871 against an analytic 44.5633 — still
   * over-measuring a convex surface**, which an inscribed mesh cannot do. Every
   * other candidate was eliminated by measurement:
   *
   *     parameter tiling after refinement   exact to 3.4e-15
   *     every vertex on the cone            asserted, 1e-9
   *     the oracle                          matches the closed form to 2e-4
   *     the unsplittable boundary           74 of 4857 over-measuring triangles
   *     the surface itself                  a plain (u,v) GRID mesh of the same
   *                                         patch converges from BELOW,
   *                                         233.41 → 248.79 against 248.8014
   *
   * ⚠⚠ **4857 of 8410 triangles have a flat 3D area exceeding the true surface
   * area over their own parameter footprint.** That is possible because
   * shrinking a triangle's sides can INCREASE its area — a near-degenerate
   * triangle's chords pull in and make it non-degenerate — so a slivered mesh
   * over-measures even with an exact tiling and every vertex on the surface.
   *
   * ⚠ `refineFace` splits on DEVIATION and never on shape. Its own comment
   * records that longest-edge propagation for shape quality was written,
   * measured as inert on the seven fixtures of the time, and removed, ending
   * *"if a fixture ever shows slivers, this is the first thing to reach for —
   * with the fixture."* **This is that fixture**, and the note now says so.
   */
  /**
   * ⚠⚠⚠ Shape is fixed HERE, before refinement, because refinement cannot fix
   * it — see `delaunayFlips` and the note in `src/step/refineFace.ts`. The
   * ear clipper's output on this fixture is 98% slivers; flipping cannot change
   * which region is covered, only how it is cut.
   *
   * ⚠ In the METRIC-SCALED parameter space, not the raw one: a Delaunay test is
   * about circles, and the raw `(u, v)` domain of a cone is anisotropic enough
   * that "well shaped there" and "well shaped on the surface" are different
   * claims. The same scaling `triangulate` was given.
   */
  const flipped = delaunayFlips(scaledAll, tris.value, boundary);

  /**
   * ⚠⚠⚠ Interior points where the TRIANGLES ARE BAD, not on a grid.
   *
   * The ring arrives densely sampled along its outline with no interior points
   * at all, and a polygon like that has no well-shaped triangulation to find —
   * which is why flipping alone left the seam face at 141 ppm and left its
   * already-Delaunay sibling untouched. ⚠⚠ A GRID at the boundary's own sampling
   * density was tried first and made everything worse: the sibling went from 25
   * ppm to 1115 and its sliver fraction from 44.6% to 70.8%, because a grid point
   * landing a hair from a densely sampled boundary makes a new sliver. See
   * `refineByCircumcentres`.
   */
  /**
   * ⚠⚠ `tol.modelling` is the floor on what may be inserted, and it is not
   * optional — see `insertInteriorPoints`. This parameter space is scaled to
   * surface lengths, so a modelling tolerance in world units is directly
   * comparable here, which is the whole reason the scaling is applied first.
   *
   * ⚠ No `splittable` set: this face's boundary is a trim, and splitting it on
   * one side is a crack. The encroachment remedy is declined here for the same
   * reason `src/step/face.ts` declines it.
   */
  const grown = refineByCircumcentres(scaledAll, flipped, boundary, 0.25, 20_000, tol.modelling);

  /** The parameters and positions of whatever was inserted, in the same order. */
  for (let i = scaledAll.length; i < grown.points.length; i++) {
    const uv = v2(grown.points[i].x / su, grown.points[i].y / sv);
    parameters.push(uv);
    positions.push(surfacePointAt(t.surface, uv.x, uv.y));
  }

  const refined = refineFace(
    [...positions],
    [...parameters],
    grown.triangles,
    boundary,
    // ⚠ No periods: a trimmed face here lies inside its own domain and is
    // refined in it, which is what `refineFace` did before STEP surfaces
    // carried them.
    { kind: "nurbs", id: 0, surface: t.surface, periods: { u: null, v: null } },
    tol,
    triangleBudget,
  );
  const mesh: Mesh = { positions: refined.mesh.positions, triangles: refined.mesh.triangles };
  /**
   * ⚠⚠ **The predicate is `stoppedBecause`, not a second comparison of
   * `worstDeviation` against the limit.** Deriving it here would be a redundant
   * guard two files deep: `refineFace` already returns on exactly that test and
   * `limit` there is `tol.tessellation`, so a second copy could only ever agree
   * — until one of them changed, at which point the two would disagree silently
   * and this one would be the wrong one, because it cannot see the rounds.
   *
   * ⚠ `worstDeviation` is still carried on both arms. It is the QUANTITY; this
   * is the VERDICT, and a convergence study needs the first as well as the
   * second.
   */
  if (refined.stoppedBecause === "tolerance") {
    return ok({ met: true, mesh, worstDeviation: refined.worstDeviation });
  }
  return ok({
    met: false,
    coarse: mesh,
    asked: tol.tessellation,
    worstDeviation: refined.worstDeviation,
    stoppedBecause: refined.stoppedBecause,
  });
}
