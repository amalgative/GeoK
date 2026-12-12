import type { Tolerance } from "../core/tolerance";
import { dist, v2, v3, type Vec2, type Vec3 } from "../core/vec";
import type { Mesh } from "../mesh/mesh";
import {
  distanceToSurface,
  intoDomain,
  signedDistanceToSurface,
  surfaceAt,
  surfacePeriods,
  type StepSurface,
} from "./surface";
import { distanceToNurbs, distanceToSwept } from "./invert";
import { surfaceDomain, surfaceJetAt } from "../nurbs/surface";

/**
 * Bringing a face's triangles onto its surface — T6's remaining debt.
 *
 * ## Two attempts before this one, and why they failed
 *
 * ⚠⚠ **First: refine the BOUNDARY.** The reasoning was that interior triangles
 * can be no finer than the vertices they are built from, so a face over its
 * chord budget needs its edges sampled more densely — and to avoid cracking the
 * neighbouring face, every edge is tessellated once at the finest spacing any
 * face touching it asks for. That was built, and measured, and removed:
 *
 *     round               0       1       2       3       4
 *     filleted box     2.8e-1  2.3e-1  2.5e-1  2.3e-1  2.3e-1   (τ = 0.1)
 *     lofted body      6.3e-2  6.5e-1  6.5e-1  6.5e-1  6.5e-1   (τ = 0.002)
 *
 * It never converges, and on the lofted body it turned a mesh that was already
 * inside its budget into one ten times worse. Sharpening the rim changes which
 * ears the triangulator cuts, and quality is not monotone in boundary density.
 *
 * ⚠ **Second: split each triangle at its CENTROID.** Crack-free, because a
 * centroid belongs to one triangle and no neighbour is touched. It converges
 * far too slowly to be useful: a centroid split barely reduces a triangle's
 * DIAMETER, and diameter is what the deviation depends on. Four levels turned
 * 81 triangles into 6561 and moved the number by a few percent.
 *
 * ## What this does instead
 *
 * **Longest-edge bisection, restricted to INTERIOR edges.** Splitting an edge
 * halves the diameter of both triangles that share it, which is the quantity
 * the deviation depends on — where a centroid split barely changes it.
 *
 * Conformity comes from keying the midpoints by EDGE: an edge that is split is
 * split in both triangles that share it, so no T-junction can be created inside
 * the face. `subdivide` handles one, two or three cut edges per triangle, which
 * is what makes that sufficient on its own.
 *
 * ⚠⚠ **A boundary edge is never split, and that is the whole reason this is
 * safe.** A face's boundary polyline is shared, vertex for vertex, with the
 * faces across each of its edges — both sides tessellated the same 3D curve to
 * the same tolerance and got the same points. Adding a vertex to it here would
 * add it on ONE side, and every such vertex is a crack. So the boundary comes
 * out exactly as it went in, and only the inside of the face gets denser.
 *
 * ⚠ The cost is that a face whose deviation is caused by its boundary rather
 * than its interior cannot be improved at all. That is reported rather than
 * hidden: refinement stops when no splittable edge is left, and the deviation
 * that remains is the one `ImportReport` carries.
 */

/**
 * How many rounds of bisection a face may go through.
 *
 * ⚠⚠⚠ **Reaching this makes `metRequestedTolerance` NON-MONOTONIC in the
 * tolerance asked for, and that is measured rather than theorised.** `h.step`,
 * with the modelling tolerance fixed at 1e-7:
 *
 *     tol 0.01    32,356 tris   met = TRUE    1.000x
 *     tol 0.008   42,110 tris   met = FALSE   1.130x   ⚠ an island
 *     tol 0.006   61,144 tris   met = TRUE    1.000x
 *     tol 0.005   78,846 tris   met = TRUE    1.000x
 *
 * **A COARSER request fails where both a coarser one and a finer one succeed.**
 * It is not `MAX_TRIANGLES` — 42,110 is well under that — and it is not
 * `boundaryLimited`, which is 0 throughout. The refinement path at that one
 * tolerance simply needs more rounds than it is given.
 *
 * ⚠ So "a finer tolerance will not help" (the `boundaryLimited` note) has a
 * mirror nobody had written down: **a COARSER tolerance may not help either,
 * and asking for less can get you a refusal that asking for more does not.**
 * A caller retrying with a looser number on a miss is a reasonable thing to
 * build and it is not guaranteed to work.
 *
 * ⚠ Draft always asks for exactly 0.05, where no fixture in the corpus misses.
 * This is latent for that caller and would not be
 * for one that let a user choose.
 */
const MAX_ROUNDS = 24;

/**
 * The most triangles one face may be refined into.
 *
 * A structural cap, not a tolerance. Bisection at least doubles the count each
 * round for the triangles it touches.
 *
 * ⚠⚠⚠ **This used to add "and a face that has not converged inside a hundred
 * thousand triangles is not going to be fixed by more of them." That is
 * MEASURED FALSE.** NIST's spherical cap `#304`, once the cap-direction fix gave
 * it its true 130° extent, converges cleanly and is stopped by nothing but this
 * number:
 *
 *     tolerance   @100_000            @400_000            @1_600_000
 *     0.005        1.000x   40,810     1.000x   40,810    1.000x    40,810
 *     0.002        1.054x  100,000 ⚠   0.998x  102,138    0.998x   102,138
 *     0.001        1.542x  100,000 ⚠   0.999x  204,918    0.999x   204,918
 *     0.0005       1.551x  198,137 ⚠   1.054x  400,001 ⚠  0.997x   409,113
 *
 * **Every tolerance meets its request given room**, and the counts double per
 * halving — 40,810 → 102,138 → 204,918 → 409,113 — which is exactly the h²
 * convergence a surface deviation should show. The face was never failing to
 * converge; it was being cut off.
 *
 * ⚠⚠ **And that makes `withinTolerance`'s premise false for this face.** It
 * refuses on the grounds that *"not boundary-limited and still outside tolerance
 * means the mesher had every opportunity and produced something wrong"* — but a
 * face stopped HERE did not have every opportunity, and `boundaryLimited` is
 * `false` throughout the table above, so nothing distinguishes the two causes.
 * A budget stop is reported to the caller as a wrong face.
 *
 * ⚠ Why this was invisible: it needs a face that genuinely wants more than
 * 100,000 triangles, and until the cap direction was corrected the corpus had
 * none — the wrong 50° region is **4.58× smaller in area** than the right one
 * and converged at 40,810. The number was chosen when nothing could test it.
 *
 * ⚠ **Not changed here, because the value is a resource ceiling rather than a
 * correctness one**: one face at 409,113 triangles, on a part with 144 of them,
 * is a memory decision for the consumer and not this file's to take. Draft asks
 * for 0.05, where the cap is nowhere near binding.
 */
/**
 * ⚠⚠ **The DEFAULT, not the ceiling — a caller may raise it via
 * `StepContext.triangleBudget`.** It became adjustable on 2026-09-17 because a
 * triangle budget is a memory decision belonging to the consumer, which is the
 * same reasoning that keeps `tolerance` a caller's argument rather than a
 * constant here.
 *
 * ⚠⚠⚠ **Why the DEFAULT stays 100_000, measured on the whole 144-face part at
 * τ = 0.0005 before choosing:**
 *
 *     100_000   142 faces, 2 refused    5.5s     504MB
 *     250_000   142 faces, 2 refused   14.5s     723MB   <- DOMINATED
 *     500_000   144 faces, 0 refused   29.8s   1,372MB
 *
 * **250_000 refuses the same two faces as 100_000 while doing 2.6x the work**,
 * because `#304` needs 409,113 triangles at that tolerance and a 250_000 budget
 * grinds out 250_000 of them and then throws them away. Raising the default to
 * 500_000 does build the part whole — and breaks **five tests by timeout**,
 * including `meshSize.test.ts`'s *"importing at τ = 1e-5 RETURNS rather than
 * exhausting the heap"*, which is the guard a larger budget pushes against. It
 * also doubles the suite, 110s to 213s.
 *
 * ⚠⚠ And it would not deliver what it looks like it delivers:
 * `metRequestedTolerance` is **still false** at 0.0005 with all 144 faces
 * present, so this budget was never the only thing in the way.
 *
 * ⚠ Auto-sizing it from available memory was considered and rejected: it would
 * make the same file mesh differently on different machines, which for a CAD
 * kernel is a reproducibility failure rather than a tuning choice, and it would
 * make every exact figure in this suite depend on the box it ran on.
 *
 * ⚠⚠ **This budget is the ONLY bound on refinement's growth.** It used to say a
 * budget above `MAX_FACE_TRIANGLES` (1_000_000) could never bind because that
 * guard refuses on PREDICTED size first. Refuted, measured 2026-09-23: that
 * guard predicts only the strip and apex-cap constructions in `face.ts`, never
 * refinement. With the budget at 2_000_000, Draft's
 * `sphere-corner-r100000.step` refined ONE face to 1,574,218 triangles (met,
 * 206 s, 2.3 GB resident), past the guard. So raising this default is a memory
 * decision with nothing behind it. `faceTriangleCaps.test.ts` asserts only the
 * ordering of the constants, which is still the right ordering.
 *
 * ⚠⚠⚠ **DRAFT DEPENDS ON THIS BUDGET BINDING.** Since 2026-09-23 Draft's
 * `fixtures/step/sphere-corner-r100000.step` (its `sphere-corner-r10.step` at
 * radius 100,000) is its ONLY witness for a body delivered over tolerance, and
 * its accuracy warning is tested on it. It misses 5e-2 because it needs
 * 1,574,218 triangles (measured at `7e57697`; the ~900k first given here was
 * a prediction) and this allows 100k: measured met false, 0 refused, at the
 * cap, 89.0 off, and still 4.50 off at 1_000_000. Two ways to break it: raise
 * this past ~1M, or change
 * `MAX_FACE_TRIANGLES` or its size prediction so the face REFUSES
 * (`stepMeshTooLarge`) instead of missing. Either way, name that file in the
 * change's notes for Draft and give Draft a replacement before the pin
 * moves. It replaced `sphere-corner-r015.step`, which a real defect used to
 * keep over tolerance until `5e63af9` fixed it.
 */
export const DEFAULT_TRIANGLE_BUDGET = 100_000;

/**
 * ⚠⚠⚠ **Why refinement stopped — the question `boundaryLimited` answers only
 * one third of, and this file's own comments say so twice.**
 *
 * `DEFAULT_TRIANGLE_BUDGET` above records that *"a face stopped HERE did not
 * have every opportunity, and `boundaryLimited` is `false` throughout, so
 * nothing distinguishes the two causes. **A budget stop is reported to the
 * caller as a wrong face.**"* `src/step/face.ts` worked around that by carrying
 * `triangles` and `budget` into its refusal so the reader can compare them —
 * *"`triangles` at or near `budget` is a budget stop"* — which is a heuristic
 * every caller has to reinvent, and reinvent identically. This says it instead.
 *
 * ⚠ The four values are the four `return` sites below and nothing else, so a
 * new way to stop cannot be added without naming itself.
 *
 * - `tolerance` — every triangle is within `tol.tessellation`. The only value
 *   for which the mesh is the one that was asked for.
 * - `triangleBudget` — the triangle ceiling is what stopped it. A larger
 *   `triangleBudget` is what helps; a FINER tolerance makes it worse, because a
 *   finer request marks more triangles per round and so crosses the cap at a
 *   coarser point in the same sequence.
 * - `noSplittableEdge` — nothing was left that refinement is allowed to split.
 *   Neither a finer tolerance nor a larger budget helps; the BOUNDARY is the
 *   constraint. This is the case `boundaryLimited` has always named.
 * - `rounds` — `MAX_ROUNDS` ran out with room to spare. See the note on
 *   `MAX_ROUNDS`: this one is non-monotonic in the tolerance asked for, so a
 *   COARSER request may reach it where a finer one does not.
 */
export type RefinementStop = "tolerance" | "triangleBudget" | "noSplittableEdge" | "rounds";

export interface RefinedFace {
  readonly mesh: Mesh;
  /** The largest measured distance between the surface and the mesh. */
  readonly worstDeviation: number;
  /**
   * Whether refinement stopped because nothing was left that it may split.
   *
   * ⚠ Exactly `stoppedBecause === "noSplittableEdge"`, and kept because it is
   * what `src/step/import.ts` counts into `facesBoundaryLimited` and what Draft
   * reads. Derived in `finish` rather than tracked separately, so the two can
   * never disagree.
   */
  readonly boundaryLimited: boolean;
  /** ⚠⚠ Which of the four exits was taken. See `RefinementStop`. */
  readonly stoppedBecause: RefinementStop;
}

type Triangle = readonly [number, number, number];

/** An undirected edge, as a key. */
const edgeKey = (a: number, b: number): string => (a < b ? `${a},${b}` : `${b},${a}`);

/** The three edges of a triangle, in the order (ab, bc, ca). */
const edgesOf = (t: Triangle): [string, string, string] => [
  edgeKey(t[0], t[1]),
  edgeKey(t[1], t[2]),
  edgeKey(t[2], t[0]),
];

/**
 * ⚠⚠⚠ **The parameter halfway between two, ACROSS A SEAM — an arithmetic mean
 * of the two is the opposite side of the surface.**
 *
 * A closed surface's seam edge joins `u` near one end of the period to `u` near
 * the other: on NIST's spherical cap, `−2.9621` to `+3.1416`. Those are
 * neighbours geometrically and **6.10 apart as numbers**, so their mean is
 * `+0.0898` — a point π away, **diametrically opposite on the ball.** Splitting
 * the edge then plants a vertex there and the face acquires triangles with edges
 * **1.236 long on a radius of 0.625.**
 *
 * So `b` is first moved by whole periods to the representative nearest `a`,
 * which for every interior edge is `b` itself and changes nothing. ⚠⚠ **Only
 * while the edge spans less than half a period.** A face half a period wide or
 * wider has interior edges that span more, and there this moves `b` to the far
 * side of the surface. See `oneChart`, which is how a caller whose parameters
 * are continuous switches this off.
 *
 * ⚠⚠ **This was latent for EVERY closed surface, not just the sphere that
 * exposed it** — `refineFace` is shared by all the derived paths, and a cylinder,
 * cone or torus reaches it the moment a seam edge becomes the longest splittable
 * edge of an over-limit triangle. It surfaced only when the cap direction was
 * corrected and a 130° face finally needed its seam split. `meshBand` had
 * already been bitten by the same arithmetic one dimension up and fixed it
 * locally, which is exactly why nothing here was looking.
 *
 * ⚠⚠ **And the deviation measure could not see it**, which is why it survived
 * refinement rather than being refined away: `at()` prefers
 * `distanceToSurface(surface, on)`, an analytic distance from the interpolated
 * POSITION, and a vertex on the far side of the sphere is still exactly on the
 * sphere. **Zero deviation, wrong place.** The signature was a deviation that
 * ROSE across three tolerances (5.69e-1, 6.10e-1, 6.18e-1) and then collapsed
 * to 3.05e-5 — a topology fault being papered over, never coarseness.
 *
 * ⚠ The result is deliberately left unwrapped rather than folded back into a
 * canonical range. `surfaceAt` is periodic so the POSITION is identical either
 * way, and leaving it beside its neighbours is what keeps the NEXT split of an
 * edge touching it correct too.
 */
function halfway(a: number, b: number, span: number | null): number {
  if (span === null) return (a + b) / 2;
  return (a + (b - Math.round((b - a) / span) * span)) / 2;
}

export function refineFace(
  positions: Vec3[],
  parameters: Vec2[],
  triangles: readonly Triangle[],
  boundary: ReadonlySet<string>,
  surface: StepSurface,
  tol: Tolerance,
  /**
   * The most triangles this face may be refined into. See
   * `DEFAULT_TRIANGLE_BUDGET`.
   *
   * ⚠ Named in full rather than `budget`, which is already taken by the
   * per-round mark allowance below — two different budgets, and conflating them
   * in one scope is how a ceiling becomes a per-round quota.
   */
  triangleBudget: number,
  /**
   * ⚠⚠⚠ **True when every parameter is on ONE continuous chart**, so a
   * midpoint is the plain average and never wraps. `meshRings` passes it:
   * its rings are laid out continuously by `continueFrom`.
   *
   * `halfway` takes the shorter way round a period, which is right for the
   * paths that store WRAPPED parameters (the apex cap's closed rim) and wrong
   * for an interior edge of a face half a period wide or wider. Found
   * 2026-09-23 on `Schenkel.stp` faces 9292 and 9303, quarter spheres exactly
   * π wide: a chord from `u = 0` to `u = π` is `Math.round(0.5)`, which rounds
   * UP, so its midpoint went to `u = −π/2`, the far side of the ball. The
   * deviation stalled at 0.089 while triangles grew 14×. With one chart they
   * meet the tolerance at every level measured.
   */
  oneChart = false,
): RefinedFace {
  /**
   * ⚠⚠⚠ **This claims the WHOLE tolerance, and something else is quietly
   * paying for it.**
   *
   * The refiner stops as soon as every triangle is within `limit`, so it spends
   * the entire budget by construction and keeps no headroom. But the boundary
   * it cannot split was sampled from the same budget by the trim curves — so
   * **the curve path has been carrying a margin for a consumer that does not
   * know it is being carried.** An implicit subsidy between two components is
   * invisible from either end: the curve path looks merely conservative and
   * this function looks correct, and neither file can say otherwise.
   *
   * ⚠ Measured, and the numbers are why this comment exists rather than a fix.
   * `e.step` lands at **1.00× of the tolerance asked** at two separate levels —
   * not close to it, at it. A sound improvement anywhere upstream then puts the
   * total over, and the person who made it will assume their own change is
   * wrong, because it is the thing that moved. **That already happened once**:
   * a correct, tighter curve bound was built, worked, and was reverted for
   * "breaking" four imports it had not broken.
   *
   * ⚠⚠ The fix is an allocation, and it is NOT a fixed fraction — that was
   * measured too. Giving the boundary half the budget makes two of `h.step`'s
   * faces stop converging and be REFUSED outright: a reported tolerance miss
   * becomes lost geometry, which is strictly worse. See
   * `test/step/boundaryLimited.test.ts` for the pin that fires when this
   * function ever does leave itself a margin.
   */
  const limit = tol.tessellation;
  const period = oneChart ? { u: null, v: null } : surfacePeriods(surface);
  let current: Triangle[] = triangles.map((t) => [...t] as unknown as Triangle);
  let worst = 0;
  /** Whether the last round's marks were cut short by the triangle budget. */
  let rationed = false;
  /**
   * ⚠⚠ **A fourth stop was considered here and REJECTED as unreachable, and
   * that is recorded rather than dropped, because the argument is what stops
   * the next person writing it.**
   *
   * A ball cut by a half-space was read pinned at **99,996 triangles
   * against a 100,000 budget**, and the obvious reading is that `room` had
   * collapsed so far that each round added a handful of triangles and
   * `MAX_ROUNDS` ran out short of the cap — a budget binding without being
   * reached, which the check below cannot see. A `budgetStarved` flag for it
   * was written, and then the arithmetic was done:
   *
   * `room` is `(triangleBudget − current.length) / 3` and a marked edge adds
   * about two triangles, so a starved round closes **two thirds of the gap**.
   * The gap therefore falls by roughly 3× per round, and from any starting
   * point under 100,000 it reaches zero in about **eleven** rounds — well
   * inside `MAX_ROUNDS`. A starved face runs into the cap and reports
   * `triangleBudget` on the line below; it does not run out of rounds.
   *
   * ⚠⚠ Measured rather than argued: the same ball (`sphere(5)` cut at `z = 2`)
   * at τ = 1e-3 stops at **100,001 triangles on the check below**, both regions,
   * 1.36× and 4.40× the tolerance asked for. The 99,996 in that document is a
   * whole shell's total, not one face's.
   *
   * ⚠ And the flag as first written was WRONG as well as inert: it fired on
   * `room < current.length && overLimit.length > budget`, which is also true of
   * a face whose marking is limited by SPLITTABILITY rather than by room — so
   * it would have reported `triangleBudget` for a face no budget could help.
   * An unreachable branch that mislabels when reached is the worst of both.
   *
   * ⚠⚠⚠ **"Well inside `MAX_ROUNDS`" was REFUTED on 2026-09-24**, when B-spline
   * faces began to be measured to the nearest point: the ball's region 1 lost
   * four rounds to a stall before starving and ended at 99,997, one mark a
   * round, reporting `rounds`. The label is now decided by whether the LAST
   * round was cut short by the room (`rationed`), which is true only when
   * marking actually broke off with over-limit triangles left — not by
   * `overLimit.length > budget`, the flaw above. See the exit at the bottom.
   */

  /** How far one point of the flat triangle is from the surface it approximates. */
  const at = (weights: readonly [number, number, number], t: Triangle): number => {
    const [a, b, c] = t;
    const [wa, wb, wc] = weights;
    const uv = v2(
      parameters[a].x * wa + parameters[b].x * wb + parameters[c].x * wc,
      parameters[a].y * wa + parameters[b].y * wb + parameters[c].y * wc,
    );
    const on = v3(
      positions[a].x * wa + positions[b].x * wb + positions[c].x * wc,
      positions[a].y * wa + positions[b].y * wb + positions[c].y * wc,
      positions[a].z * wa + positions[b].z * wb + positions[c].z * wc,
    );
    const exact = distanceToSurface(surface, on);
    if (exact !== null) return exact;
    const bound = dist(surfaceAt(surface, uv.x, uv.y), on);
    /**
     * ⚠ The distance to the INTERPOLATED point is an upper bound on the true
     * distance, and it overstated `SOT23.stp`'s surfaces of revolution 1.8×
     * (6.58e-3 where the truth is 3.65e-3). A swept surface's profile is
     * walked to the nearest point, see `distanceToSwept`, but ONLY when the
     * bound is over the limit: under it, the truth is under it too, and the
     * walk would cost 2.5× the import time on `h.step` to change nothing.
     */
    if (bound <= limit) return bound;
    /**
     * ⚠⚠ **Walked however FAR over the limit the bound is.** This used to
     * return a bound over twice the limit unwalked, on the argument that such
     * a triangle is split whichever figure is used. That is false for any
     * triangle holding a BOUNDARY edge: the edge is never split, so its
     * midpoint is measured again every round, and a bound that is mostly
     * tangential slip along the trimming curve (not distance) never falls.
     * `linkrods.step` face 17221 at 1e-3: 4.481× reported at a chord whose true
     * distance is 0.297×, all 24 rounds spent pulling an apex onto that chord.
     * And one such triangle sets `focus` at a quarter of a false worst, which
     * starves the real ones: `SOT23.stp`'s octants missed 5e-4 in truth (1.11×)
     * behind a false 4.78×.
     *
     * ⚠⚠ A B-spline is walked on BOTH paths, the STEP importer and the T5
     * trimmed mesher (`trimmedMesh.ts`), and that was a ruling, not a default:
     * a prototype that walked only STEP faces left the T5 shells measured by
     * the slip. What it moved there is recorded where it was pinned —
     * `halfSpaceCut`, `sphereShell`, `trimmedMesh`, `trimmedMeshTolerance`,
     * `weldToSolid`.
     */
    if (surface.kind === "revolution") return Math.min(bound, distanceToSwept(surface, on, uv.y));
    if (surface.kind === "extrusion") return Math.min(bound, distanceToSwept(surface, on, uv.x));
    if (surface.kind === "nurbs") {
      return Math.min(bound, distanceToNurbs(surface.surface, on, uv, surface.periods));
    }
    return bound;
  };

  /**
   * ⚠⚠ **The centroid is NOT where a flat triangle is farthest from a curved
   * surface — its EDGE MIDPOINTS are, and sampling only the centroid reports a
   * tolerance as met when it is not.**
   *
   * A triangle inscribed in a surface deviates like the surface's second
   * derivative over the triangle. Along an edge that is a chord of length `L`
   * with normal curvature `κ`, the sag at the midpoint is about `κL²/8`. The
   * centroid is the average of three vertices and sits at roughly two-thirds of
   * that, so a centroid-only measure is systematically low by about a third —
   * always in the direction of claiming success.
   *
   * Measured with an independent implementation, at τ = 0.05, on the mesh this
   * produced when only the centroid was sampled — true worst distance from the
   * committed fixtures' exact faces:
   *
   * ```
   *                    reported   vertices   chord midpoints   centroids
   *   cylinder          0.04167    0.00000           0.04690     0.04167
   *   filleted-box      0.04528    0.00000           0.06005 ✗   0.04528
   *   plate-with-holes  0.04137    0.00000           0.04657     0.04137
   *   swept-surfaces    0.04984    0.00000           0.06962 ✗   0.04915
   *   assembly          0.04265    0.00000           0.04804     0.04265
   * ```
   *
   * Two of them were OVER the 0.05 they were given while `metRequestedTolerance`
   * said `true`. The centroid column reproduces the reported figure to five
   * decimals, so the measurement was never wrong — it was taken in the one place
   * on the triangle that flatters it. Vertices are exactly zero everywhere,
   * which is what says the mesh is anchored on the surface and the shortfall is
   * the facets between the anchors rather than the anchors.
   *
   * ⚠ Boundary edges are included even though refinement may not split them. A
   * boundary chord is a chord of the trimming CURVE, tessellated to the same
   * tolerance, and the curve lies on the surface — so its sag is already bounded
   * by τ and it can never be the reason a face is boundary-limited. Leaving it
   * out would be assuming that rather than measuring it.
   */
  /**
   * Edge-midpoint deviations, keyed by edge.
   *
   * ⚠ Every interior edge belongs to two triangles, so without this each one is
   * measured twice — and a measurement here is a surface evaluation, which for
   * a surface of revolution means evaluating its generating NURBS curve. The
   * cache is per-`refineFace` and the keys are vertex-index pairs, which only
   * grow; nothing is ever invalidated because a midpoint's deviation does not
   * depend on the triangles around it.
   */
  const edgeDeviation = new Map<string, number>();
  /**
   * ⚠ A triangle's deviation depends only on its three corners, which never
   * move once they exist, so it is measured once per triangle, not once per
   * round. Without this, a triangle sitting just under the limit was
   * re-measured, and re-climbed, every round it survived: 3.6× the import
   * time with the sharpening below, against 1.2× with this.
   */
  const triangleDeviation = new Map<string, number>();
  const midpointOf = (i: number, j: number, t: Triangle): number => {
    const key = edgeKey(i, j);
    const cached = edgeDeviation.get(key);
    if (cached !== undefined) return cached;
    const weights: [number, number, number] = [
      t[0] === i || t[0] === j ? 0.5 : 0,
      t[1] === i || t[1] === j ? 0.5 : 0,
      t[2] === i || t[2] === j ? 0.5 : 0,
    ];
    const value = at(weights, t);
    edgeDeviation.set(key, value);
    return value;
  };

  /**
   * ⚠⚠⚠ **The worst point of a flat triangle is usually NEITHER its centroid
   * NOR an edge midpoint.** Measured 2026-09-23 against 45 exact samples per
   * triangle on every analytic face of 22 fixtures and 31 corpus files: the
   * four points above caught as little as **91%** of the true maximum, and
   * **5 faces at 5e-2 and 19 at 5e-3 were over the tolerance while
   * `metRequestedTolerance` said true** (worst 3.2% over, `Schenkel.stp` at
   * 5e-3). The maximum sits inside the triangle and off-centre, at barycentric
   * weights like (0.25, 0.31, 0.44).
   *
   * **Sharpening, in two steps, and only near the limit:**
   *
   * 1. **The quadratic peak.** A triangle's sag is, to second order, a
   *    quadratic that is zero at its corners; the three SIGNED edge-midpoint
   *    values fix it completely, and its stationary point is closed-form. The
   *    true distance is then evaluated there. Signed, because on a saddle (a
   *    torus's inner half) the sag changes sign across the triangle, and
   *    absolute values put the extremum in the wrong place.
   * 2. **A short climb** on the true distance from the best point so far, for
   *    what the quadratic misses: a coarse triangle is not quite quadratic, and
   *    on a torus an edge's maximum sits off its midpoint.
   *
   * Result, by the same 45-point check: **0 faces over at 5e-2 and 0 at
   * 5e-3**, for 0.1% more triangles.
   *
   * ⚠ Both steps run only where they can change a verdict. Above the limit the
   * triangle is split whatever the sharper figure is. Below `SHARPEN_FROM` of
   * it the four samples already settle it: across the corpus they caught at
   * least 91% of the true maximum, so 0.9 of the limit sampled is under the
   * limit in truth. The climb starts at `CLIMB_FROM`, above the 97% the peak
   * caught at worst. Both margins are MEASURED on this corpus, not proven:
   * a stranger surface could need them lower.
   */
  const deviationOf = (t: Triangle, always = false): number => {
    let worst = Math.max(
      at([1 / 3, 1 / 3, 1 / 3], t),
      midpointOf(t[0], t[1], t),
      midpointOf(t[1], t[2], t),
      midpointOf(t[2], t[0], t),
    );
    if (!always && !(worst > SHARPEN_FROM * limit && worst <= limit)) return worst;
    const ab = signedMidpointOf(t[0], t[1], t);
    const bc = signedMidpointOf(t[1], t[2], t);
    const ca = signedMidpointOf(t[2], t[0], t);
    if (ab === null || bc === null || ca === null) {
      /**
       * ⚠⚠ A SWEPT surface has no signed distance, so it fits the quadratic to
       * the unsigned midpoint values, which describe it everywhere except on a
       * saddle, and climbs only where that fit has no interior peak. Climbing
       * every near-limit triangle instead ran the swept-distance walk behind
       * each of the climb's ~80 evaluations: 51% of 24 s on one seeded face
       * of `h.step` at 5e-4. Measured by a 10-point nearest-point check: no
       * revolution face over tolerance either way.
       */
      const peak = quadraticPeak(
        midpointOf(t[0], t[1], t),
        midpointOf(t[1], t[2], t),
        midpointOf(t[2], t[0], t),
      );
      if (peak !== null) return Math.max(worst, at(peak, t));
      return always || worst > CLIMB_FROM * limit ? climb([1 / 3, 1 / 3, 1 / 3], t, worst) : worst;
    }
    let best: Weights = [1 / 3, 1 / 3, 1 / 3];
    /**
     * ⚠⚠ For a B-spline the climb starts from the WORST of the four samples.
     * From the centroid it must beat `worst` in one step to move at all, and
     * when `worst` is an edge midpoint that never happens: `linkrods.step`
     * face 18165 at 5e-3 read 0.94τ at a midpoint, 1.01τ at 0.375 along the
     * same edge, and the climb from the centroid (0.37τ) returned 0.94τ.
     * ⚠ The analytic kinds start from the centroid still; the same trap
     * applies to them and is not measured here.
     */
    if (surface.kind === "nurbs") {
      const mids: [number, Weights][] = [
        [midpointOf(t[0], t[1], t), [0.5, 0.5, 0]],
        [midpointOf(t[1], t[2], t), [0, 0.5, 0.5]],
        [midpointOf(t[2], t[0], t), [0.5, 0, 0.5]],
      ];
      for (const [value, w] of mids) if (value >= worst) best = w;
    }
    const peak = quadraticPeak(ab, bc, ca);
    if (peak !== null) {
      const value = at(peak, t);
      if (value >= worst) {
        worst = value;
        best = peak;
      }
    }
    /**
     * ⚠⚠ A B-spline climbs from `SHARPEN_FROM`, not `CLIMB_FROM`. Its
     * curvature can vary along a single chord, which puts an edge's maximum
     * well off its midpoint: `linkrods.step` face 18165 at 5e-3 had an edge
     * whose midpoint read 0.94τ and whose true worst, at 0.375 along it, was
     * 1.01τ. The quadratic peak cannot see that; only the climb can.
     */
    const climbFrom = surface.kind === "nurbs" ? SHARPEN_FROM : CLIMB_FROM;
    if (always || (worst > climbFrom * limit && worst <= limit)) worst = climb(best, t, worst);
    return worst;
  };

  /** The signed distance at barycentric weights `w` on `t`; null where unsigned. */
  const signedAt = (w: Weights, t: Triangle): number | null => {
    const [a, b, c] = t;
    /**
     * ⚠⚠ A B-spline's measure is now a walked distance, not the parametric
     * bound, so it carries no hidden margin and the sharpening must see its
     * SIGN, as it does for the analytic kinds. Measured without this: 2 faces
     * of `linkrods.step` 1% over τ at 5e-3 by a 45-point nearest-point check.
     * The sign is the side of the surface's normal at the interpolated
     * parameter.
     */
    if (surface.kind === "nurbs") {
      const uv = v2(
        parameters[a].x * w[0] + parameters[b].x * w[1] + parameters[c].x * w[2],
        parameters[a].y * w[0] + parameters[b].y * w[1] + parameters[c].y * w[2],
      );
      const q = v3(
        positions[a].x * w[0] + positions[b].x * w[1] + positions[c].x * w[2],
        positions[a].y * w[0] + positions[b].y * w[1] + positions[c].y * w[2],
        positions[a].z * w[0] + positions[b].z * w[1] + positions[c].z * w[2],
      );
      // ⚠ Moved into the domain by whole periods, as `surfaceAt` moves it: the
      // jet does not wrap, and past a closed seam it would extrapolate.
      const d = surfaceDomain(surface.surface);
      const j = surfaceJetAt(
        surface.surface,
        intoDomain(uv.x, d.u[0], d.u[1], surface.periods.u),
        intoDomain(uv.y, d.v[0], d.v[1], surface.periods.v),
      );
      const side =
        (q.x - j.point.x) * (j.du.y * j.dv.z - j.du.z * j.dv.y) +
        (q.y - j.point.y) * (j.du.z * j.dv.x - j.du.x * j.dv.z) +
        (q.z - j.point.z) * (j.du.x * j.dv.y - j.du.y * j.dv.x);
      return (side < 0 ? -1 : 1) * at(w, t);
    }
    return signedDistanceToSurface(
      surface,
      v3(
        positions[a].x * w[0] + positions[b].x * w[1] + positions[c].x * w[2],
        positions[a].y * w[0] + positions[b].y * w[1] + positions[c].y * w[2],
        positions[a].z * w[0] + positions[b].z * w[1] + positions[c].z * w[2],
      ),
    );
  };
  /** Signed edge-midpoint distances, cached by edge like `edgeDeviation`. */
  const signedMidpoint = new Map<string, number | null>();
  const signedMidpointOf = (i: number, j: number, t: Triangle): number | null => {
    const key = edgeKey(i, j);
    if (signedMidpoint.has(key)) return signedMidpoint.get(key)!;
    const value = signedAt(
      [
        t[0] === i || t[0] === j ? 0.5 : 0,
        t[1] === i || t[1] === j ? 0.5 : 0,
        t[2] === i || t[2] === j ? 0.5 : 0,
      ],
      t,
    );
    signedMidpoint.set(key, value);
    return value;
  };

  /**
   * Uphill on the true distance from `start`, in barycentric steps that halve
   * when no direction improves, never leaving the triangle. Returns the best
   * value found, which is at least `from`.
   */
  const climb = (start: Weights, t: Triangle, from: number): number => {
    let here = start;
    let value = from;
    let step = CLIMB_FIRST_STEP;
    let halvings = 0;
    for (let k = 0; k < CLIMB_STEPS && halvings <= CLIMB_HALVINGS; k++) {
      let moved = false;
      for (const [d0, d1] of CLIMB_DIRECTIONS) {
        const next: Weights = [
          here[0] + step * d0,
          here[1] + step * d1,
          1 - (here[0] + step * d0) - (here[1] + step * d1),
        ];
        if (next[0] < 0 || next[1] < 0 || next[2] < 0) continue;
        const candidate = at(next, t);
        if (candidate > value) {
          value = candidate;
          here = next;
          moved = true;
          break;
        }
      }
      if (!moved) {
        step /= 2;
        halvings++;
      }
    }
    return value;
  };

  /**
   * ⚠⚠⚠ **The worst deviation REPORTED for a face that stops short of its
   * tolerance, measured on the mesh actually returned and sharpened like a met
   * one.** Two things made it read below the truth, and the walked distance
   * exposed both:
   *
   * 1. Above the limit a triangle is only SAMPLED (three midpoints and the
   *    centroid), because it is split whatever the sharper figure is. That is
   *    right for the decision and wrong for the number reported when
   *    refinement stops: the parametric bound used to over-read B-spline and
   *    swept faces enough to hide it. Measured on the ball of
   *    `trimmedMeshTolerance.test.ts` at τ = 1e-3, stopped on its budget:
   *    reported 1.0847τ against 1.1351τ by a 28-point exact check per
   *    triangle, where the bound had read 1.3621τ against 1.3615τ.
   * 2. The exit after the last round reported the worst measured BEFORE that
   *    round's split, of a mesh it did not return.
   *
   * ⚠ Sharpened only for the WALKED kinds, whose measure this is; the analytic
   * kinds read an exact distance at the same samples and are left as they were.
   * The band is `SHARPEN_FROM` of the sampled worst, the same margin the met
   * path trusts. ⚠ Still a LOWER bound on the triangle's true maximum, as every
   * climb is: closer, not proven.
   */
  const settled = (triangles: readonly Triangle[]): number => {
    const values = triangles.map((t) => {
      const key = `${t[0]},${t[1]},${t[2]}`;
      const cached = triangleDeviation.get(key);
      if (cached !== undefined) return cached;
      const value = deviationOf(t);
      triangleDeviation.set(key, value);
      return value;
    });
    let most = values.reduce((m, d) => Math.max(m, d), 0);
    if (surface.kind !== "nurbs" && surface.kind !== "revolution" && surface.kind !== "extrusion") {
      return most;
    }
    const band = SHARPEN_FROM * most;
    for (let i = 0; i < triangles.length; i++) {
      if (values[i] >= band) most = Math.max(most, deviationOf(triangles[i], true));
    }
    return most;
  };

  /** The longest edge of `t` that may be split, or null when none may. */
  const longestSplittable = (t: Triangle): string | null => {
    let best: string | null = null;
    let bestLength = -1;
    const keys = edgesOf(t);
    const ends: [number, number][] = [
      [t[0], t[1]],
      [t[1], t[2]],
      [t[2], t[0]],
    ];
    keys.forEach((key, i) => {
      if (boundary.has(key)) return;
      const length = dist(positions[ends[i][0]], positions[ends[i][1]]);
      if (length > bestLength) {
        bestLength = length;
        best = key;
      }
    });
    return best;
  };

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const deviations = current.map((t) => {
      const key = `${t[0]},${t[1]},${t[2]}`;
      const cached = triangleDeviation.get(key);
      if (cached !== undefined) return cached;
      const value = deviationOf(t);
      triangleDeviation.set(key, value);
      return value;
    });
    worst = deviations.reduce((m, d) => Math.max(m, d), 0);
    if (worst <= limit) return finish(current, positions, worst, "tolerance");
    /**
     * ⚠⚠⚠ **WHAT A DRAFTER GETS WHEN THIS FIRES: a complete solid that is
     * quietly too coarse.** Measured on `h.step`, which reaches it on a real
     * file at a tolerance somebody could plausibly ask for:
     *
     *     h.step @ 0.005    78,846 tris   met = true    1.0x of tolerance
     *     h.step @ 0.0005  101,738 tris   met = FALSE  28.5x of tolerance
     *
     * **Nothing refuses. No face is missing. No entry appears in the refusals
     * list.** Every face meshes, the body is whole, and it looks exactly like a
     * body that met its tolerance — because a complete solid that is 28× coarse
     * looks like a complete solid. ⚠ The ONLY signal is
     * `metRequestedTolerance: false` and the deviation beside it.
     *
     * ⚠⚠ That is bounded, reported and non-destructive, and it is still the
     * kind of thing that reaches a drafter as a wrong drawing rather than as an
     * error. **Draft's session reports that the flag is carried into their
     * `stepImport.ts` and that NOTHING there reads it** — the pipe was built and
     * the tap never was. Their finding, not mine, and it is assigned on their
     * side; recorded here because this is the line that causes it.
     */
    if (current.length >= triangleBudget) {
      return finish(current, positions, settled(current), "triangleBudget");
    }

    /**
     * ⚠⚠ **Marked WORST-FIRST and within the remaining triangle budget, and
     * that is the whole difference between converging and overshooting.**
     *
     * Measured on `h.step` before this, with the round-by-round worst:
     *
     *     τ=0.005    ... 3.9e-2 at  98,222 -> 1.9e-2 at 117,608, stop
     *     τ=0.0005   ... 4.1e-1 at  71,554 -> 1.9e-1 at 162,430, stop
     *
     * Both stopped on `MAX_TRIANGLES`, neither on tolerance. A finer request
     * marks MORE triangles per round, so each round multiplies the count
     * faster, so it crosses the cap at a COARSER point in the same sequence.
     * The result: **asking for 0.0005 gave a mesh ten times worse than asking
     * for 0.005** — 1.9e-1 against 1.9e-2, confirmed against independently
     * measured exact faces at both tolerances rather than believed from our
     * own number.
     *
     * ⚠ That is the shape the refusal rule hates most: not a refusal, not a
     * crash, but a worse answer returned for a better request. Nobody checks
     * whether asking for more made things worse.
     *
     * So the budget is spent on the worst triangles first, and only as much of
     * it as remains. The count now approaches the cap instead of leaping past
     * it, and a finer request can only refine further than a coarser one.
     */
    /**
     * ⚠⚠ **Over the limit AND near the current worst — because at a fine
     * tolerance the limit stops discriminating.**
     *
     * At τ=0.005 only a few thousand triangles exceed the limit, so refinement
     * is naturally targeted. At τ=0.0005 nearly EVERY triangle exceeds it, so
     * "over the limit" selects the whole mesh and the budget is spent refining
     * uniformly — including regions that were already an order of magnitude
     * better than the worst. Same budget, far worse result: 6.9e-3 against
     * 3.3e-2 for a request ten times finer.
     *
     * The threshold that keeps discriminating is relative to what is actually
     * wrong RIGHT NOW. A quarter of the current worst: everything materially
     * contributing to the maximum is refined, and nothing else competes for the
     * budget. As the worst falls the threshold falls with it, so the set stays
     * meaningful at every scale rather than at the one the caller happened to
     * ask for.
     */
    const focus = Math.max(limit, worst / 4);
    const overLimit = [];
    for (let i = 0; i < current.length; i++) {
      if (deviations[i] > focus) overLimit.push(i);
    }
    overLimit.sort((a, b) => deviations[b] - deviations[a]);
    /**
     * ⚠ Three per mark, because a red-green split turns one triangle into as
     * many as four and a marked edge is shared by two. It is an over-estimate
     * of the cost, which is the safe direction: it stops early rather than
     * overshooting, and stopping early is what the round after this one fixes.
     */
    /**
     * ⚠⚠ And bounded by the CURRENT SIZE as well as the remaining room, so the
     * mesh at most roughly doubles in a round.
     *
     * Worst-first alone was not enough. With only the remaining-room bound, the
     * first round at a fine tolerance has ~33,000 marks available and spends
     * them all at once — arriving at the cap in a single badly-distributed leap
     * before the deviations have been re-measured even once. Graded growth lets
     * every round re-rank against fresh measurements, which is the entire value
     * of measuring per round rather than predicting.
     *
     * ⚠⚠ **Measured, and it changes NOTHING on the fixtures available**:
     * `h.step` at τ=0.0005 gives 3.26e-2 with worst-first alone and 3.26e-2
     * with this bound too. The remaining-room bound is already tighter in every
     * round that matters here, so this one never binds.
     *
     * ⚠ I wrote "1.1e-2 with both bounds" into this comment before running it.
     * That is the exact habit this repository keeps finding in its own
     * instruments — a plausible number, written as though measured. It is kept
     * only because the reasoning holds for a face whose first round has more
     * room than triangles, and no fixture here has one.
     */
    const room = Math.max(1, Math.floor((triangleBudget - current.length) / 3));
    const budget = Math.max(1, Math.min(room, current.length));
    const marked = new Set<string>();
    /**
     * ⚠⚠⚠ **An over-limit triangle with NO splittable edge gets a point at its
     * centre.** Refinement never splits a boundary edge (that is the whole
     * crack-freeness argument), so a triangle whose three edges are all
     * boundary could never improve. The SMD files' sphere octants are exactly
     * that: one triangle per face, radius 0.15, its centre r(1 − 1/√3) = 0.0634
     * off the sphere, stopped as boundary-limited at every tolerance. A point
     * inside the face touches no boundary, so it cannot open a crack, and the
     * three edges it makes are interior and splittable in the next round.
     * Diagnosed by an agent, 2026-09-23.
     */
    const centred = new Set<number>();
    rationed = false;
    for (const i of overLimit) {
      if (marked.size + centred.size >= budget) {
        // ⚠ Cut short by the ROOM, not by the doubling bound. See the exit.
        rationed = budget === room;
        break;
      }
      const key = longestSplittable(current[i]);
      if (key !== null) marked.add(key);
      else centred.add(i);
    }
    if (marked.size === 0 && centred.size === 0) {
      // Nothing this refinement is allowed to touch. The face is limited by its
      // own boundary, and saying so is more useful than another round that
      // cannot change anything.
      /**
       * ⚠⚠ **NOTHING IN THE CORPUS REACHES THIS LINE.** `facesBoundaryLimited`
       * is 0 across all 68 imports at all four sweep tolerances — see
       * `test/step/boundaryLimited.test.ts`, which exists to say that the
       * sweep is inert rather than passing.
       *
       * ⚠ So read that 0 as "never exercised", NOT as "covered". A branch that
       * never fires is indistinguishable from one that is broken, and this
       * repository has shipped exactly that shape before. Exercising it needs a
       * synthetic face built for the purpose, and none exists because nothing
       * yet depends on the branch being right.
       */
      return finish(current, positions, settled(current), "noSplittableEdge");
    }

    // ⚠⚠ **There is no propagation step here, and the comment that used to
    // claim one was necessary was simply wrong.**
    //
    // Rivara's scheme marks a neighbour's own longest edge before splitting a
    // shared one, and the usual reason given is conformity. That is not where
    // conformity comes from in this implementation: `midpoints` is keyed by
    // EDGE, so any edge that is split is split in both triangles that share it,
    // whichever of their edges it happens to be. `subdivide` below handles one,
    // two or three cut edges per triangle for exactly that reason.
    //
    // Propagation would buy shape QUALITY — always bisecting the longest edge
    // keeps triangles from degenerating over many rounds. It was written,
    // measured, and removed: disabling it changed no deviation, no triangle
    // count and no volume on any of the seven fixtures THAT EXISTED THEN. A
    // change no measurement distinguishes is not an improvement, and machinery
    // with a confident comment and no effect is worse than no machinery.
    //
    // ⚠⚠⚠ **2026-09-18: the fixture arrived, propagation was written and
    // measured against it, and it DOES NOTHING. Do not reach for this again.**
    // On the trimmed cone face, with propagation on against off:
    //
    //     seam region, τ=5e-4    1409 ppm -> 1404 ppm   slivers 65.0% -> 64.8%
    //                            worst triangle quality 3.0e-6 -> 3.0e-6
    //     sibling,     τ=5e-4      25 ppm ->   25 ppm   slivers 44.6% -> 44.8%
    //
    // ⚠⚠ **The reason is that refinement is not where the slivers come from.**
    // Measured at a tolerance so coarse that this function returns on its first
    // check, so what is seen is the EAR-CLIPPER's own output:
    //
    //     initial triangulation, 108 triangles:  98.1% slivers, worst quality 0.0
    //     after refinement to τ=1e-3, 52,297:    57.1% slivers, worst quality 1.8e-4
    //
    // The ear-clipper emits a triangulation that is almost entirely slivers,
    // including at least one EXACTLY degenerate triangle. Refinement makes that
    // better, not worse. **Longest-edge propagation bounds how much refinement
    // may DEGRADE shape; it cannot repair shape that was bad before the first
    // round.** Bisecting a sliver's longest edge yields two smaller slivers.
    //
    // ⚠ So the remedy for the over-measure is upstream of here: a triangulator
    // that does not emit slivers, or a flip pass over the result. Not this.
    //
    // ⚠ That measurement predates `swept-surfaces`, which refines harder than
    // anything in the original seven (5212 triangles at τ = 0.05, 118k at
    // 0.005). It has not been re-run against it, so the claim above is "no
    // effect on the seven it was measured on", not "no effect".
    //
    // ⚠⚠⚠ **THE FIXTURE THIS ASKED FOR NOW EXISTS — 2026-09-17.** A trimmed face
    // on a cone patch (`trimmedMesh`, cut of a 45° cone by `z = 4 + x`) meshes
    // to an area of **44.5871 against an analytic 44.5633 — it OVER-measures a
    // convex surface by 0.05%**, which an inscribed mesh cannot do. Everything
    // else was ruled out by measurement: the parameter tiling is exact to
    // 3.4e-15, every vertex is on the cone, the oracle matches the closed form
    // to 2e-4, only 74 of the 4857 over-measuring triangles touch the
    // unsplittable boundary, and a plain (u,v) GRID mesh of the same patch
    // converges from BELOW as it should (233.41 → 248.79 against 248.8014).
    //
    // ⚠⚠ What is left is SHAPE: **4857 of 8410 triangles have a flat 3D area
    // exceeding the true surface area over their own parameter footprint.** That
    // is possible because shrinking a triangle's sides can INCREASE its area —
    // a near-degenerate triangle's chords pull in and make it non-degenerate —
    // so a slivered mesh over-measures even with an exact tiling and every
    // vertex on the surface. Refinement splits on DEVIATION and never on shape,
    // which is exactly the gap propagation was written to fill.
    //
    // ⚠ Not re-enabled here, and deliberately: this is a SHIPPING path that
    // Draft's STEP import runs over 144 faces, and the fixture that motivates
    // the change lives in a different, unshipped one. Turning it on is a
    // measurement to make against both corpora, not a line to flip.

    const midpoints = new Map<string, number>();
    for (const key of marked) {
      const [a, b] = key.split(",").map(Number);
      const uv = v2(
        halfway(parameters[a].x, parameters[b].x, period.u),
        halfway(parameters[a].y, parameters[b].y, period.v),
      );
      midpoints.set(key, positions.length);
      parameters.push(uv);
      positions.push(surfaceAt(surface, uv.x, uv.y));
    }

    const next: Triangle[] = [];
    for (let i = 0; i < current.length; i++) {
      const t = current[i];
      // ⚠ Only a triangle none of whose edges is being split this round: a
      // neighbour's midpoint on one of its edges would be left hanging.
      if (centred.has(i) && edgesOf(t).every((k) => !midpoints.has(k))) {
        const [a, b, c] = t;
        const pa = parameters[a];
        const near = (x: number, to: number, span: number | null): number =>
          span === null ? x : x - Math.round((x - to) / span) * span;
        const uv = v2(
          (pa.x + near(parameters[b].x, pa.x, period.u) + near(parameters[c].x, pa.x, period.u)) / 3,
          (pa.y + near(parameters[b].y, pa.y, period.v) + near(parameters[c].y, pa.y, period.v)) / 3,
        );
        const m = positions.length;
        parameters.push(uv);
        positions.push(surfaceAt(surface, uv.x, uv.y));
        next.push([a, b, m], [b, c, m], [c, a, m]);
        continue;
      }
      next.push(...subdivide(t, midpoints));
    }
    current = next;
  }

  /**
   * ⚠⚠⚠ **The budget is re-checked HERE, and leaving it out mislabelled a real
   * face on the first fixture it was run against.**
   *
   * The check inside the loop runs at the TOP of a round, so a face that
   * crosses the cap on the split at the BOTTOM of round 23 never reaches it —
   * `MAX_ROUNDS` ends the loop first and the face reports `rounds` while
   * sitting over its triangle budget. Measured on `sphere(5)` cut at `z = 2`,
   * τ = 1e-3: both regions stop at **100,001 triangles against a 100,000
   * budget**, and region 0 reported `triangleBudget` while region 1 reported
   * `rounds` — *the same number, two different reasons*, decided by nothing but
   * which round the crossing happened to land on.
   *
   * ⚠ That is the defect this whole type exists to remove, reproduced one level
   * down: a caller told `rounds` would ask for more iterations, and more
   * iterations cannot help a face the budget has already stopped.
   *
   * ⚠ `rounds` therefore means what it says: rounds ran out with room to spare.
   * `h.step` at τ = 0.008 is the documented instance — 42,110 triangles against
   * 100,000, met false. See `MAX_ROUNDS`, whose note records that this exit is
   * NON-MONOTONIC in the tolerance asked for.
   *
   * ⚠⚠⚠ **And a face whose LAST round was rationed by the budget stopped on
   * the budget, below it or not.** The note at the top of this function argued
   * that a starved face always reaches the cap inside `MAX_ROUNDS`, so rounds
   * could not run out on one. Refuted once B-spline faces were measured to the
   * nearest point: the same ball's region 1 spent rounds 10–13 marking 143, 5,
   * 2 and 1 triangles (one triangle held the worst at 40.37τ while it was split
   * around, and `focus` isolated it), so the starved approach began four
   * rounds late and round 23 ended at **99,997** — 3 short, one mark a round,
   * reported as `rounds`. More rounds cannot help that face and a larger
   * budget does (it converges at 400,000). ⚠ "Rationed" is exact: the marking
   * loop broke with over-limit triangles left AND the room, not the doubling
   * bound, was the binding one — the refinement the budget withheld.
   *
   * ⚠ The mesh returned is measured again: `worst` above belongs to the mesh
   * BEFORE the last split. If that split brought it inside the tolerance, it
   * is `tolerance`, which is what STEP's `worst <= tessellation` would say of
   * the same number.
   */
  worst = settled(current);
  if (worst <= limit) return finish(current, positions, worst, "tolerance");
  return finish(
    current,
    positions,
    worst,
    current.length >= triangleBudget || rationed ? "triangleBudget" : "rounds",
  );
}

function finish(
  triangles: readonly Triangle[],
  positions: readonly Vec3[],
  worst: number,
  stoppedBecause: RefinementStop,
): RefinedFace {
  return {
    mesh: { positions: [...positions], triangles: triangles.map((t) => [...t] as Triangle) },
    worstDeviation: worst,
    // ⚠ Derived, never tracked: the two cannot drift apart.
    boundaryLimited: stoppedBecause === "noSplittableEdge",
    stoppedBecause,
  };
}

/**
 * One triangle, split according to which of its edges carry a midpoint.
 *
 * The four cases are the standard red-green set. Which vertex plays which role
 * is decided by rotating the triangle so that the marked edges land in a known
 * position, rather than by writing out twelve orderings — the rotation is the
 * only part that is easy to get wrong, and doing it once is why it is a loop.
 */
function subdivide(t: Triangle, midpoints: ReadonlyMap<string, number>): Triangle[] {
  const keys = edgesOf(t);
  const cut = keys.map((k) => midpoints.get(k));
  const count = cut.filter((m) => m !== undefined).length;

  if (count === 0) return [t];

  if (count === 3) {
    const [ab, bc, ca] = cut as [number, number, number];
    return [
      [t[0], ab, ca],
      [ab, t[1], bc],
      [ca, bc, t[2]],
      [ab, bc, ca],
    ];
  }

  if (count === 1) {
    // Rotate so the single cut edge is (a, b).
    const at = cut.findIndex((m) => m !== undefined);
    const [a, b, c] = rotate(t, at);
    const m = cut[at]!;
    return [
      [a, m, c],
      [m, b, c],
    ];
  }

  // Two cut edges. Rotate so the UNCUT edge is (c, a), leaving cuts on (a, b)
  // and (b, c) — the one arrangement the three triangles below assume.
  const uncut = cut.findIndex((m) => m === undefined);
  const [a, b, c] = rotate(t, (uncut + 1) % 3);
  const rotated = edgesOf([a, b, c]);
  const m = midpoints.get(rotated[0])!;
  const n = midpoints.get(rotated[1])!;
  return [
    [a, m, c],
    [m, b, n],
    [m, n, c],
  ];
}

/** The triangle with its vertices rotated so that vertex `by` comes first. */
const rotate = (t: Triangle, by: number): Triangle => [t[by % 3], t[(by + 1) % 3], t[(by + 2) % 3]];

type Weights = [number, number, number];

/** Sharpen a triangle's measure only above this fraction of the limit. See `deviationOf`. */
const SHARPEN_FROM = 0.9;
/** And climb only above this one. See `deviationOf`. */
const CLIMB_FROM = 0.95;
/**
 * The climb's barycentric steps: dimensionless fractions of the triangle, not
 * lengths. A tenth to start, halved at most ten times (about a ten-thousandth
 * of the triangle), in at most twenty moves. Caps on COUNTS, not a floor on a
 * size, so no tolerance is chosen here.
 */
const CLIMB_FIRST_STEP = 0.1;
const CLIMB_HALVINGS = 10;
const CLIMB_STEPS = 20;
const CLIMB_DIRECTIONS: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, -1],
  [-1, 1],
];

/**
 * The interior stationary point of the quadratic that is zero at the corners
 * and `ab`, `bc`, `ca` (SIGNED) at the edge midpoints, in barycentric weights;
 * null when it is not strictly inside.
 *
 * With `λ2 = 1 − λ0 − λ1`, the quadratic is
 * `f = 4(ab·λ0λ1 + bc·λ1λ2 + ca·λ2λ0)`, and setting both partial derivatives
 * to zero is the 2×2 linear system below.
 */
function quadraticPeak(ab: number, bc: number, ca: number): Weights | null {
  const a11 = -2 * ca;
  const a12 = ab - bc - ca;
  const a22 = -2 * bc;
  const det = a11 * a22 - a12 * a12;
  if (!(Math.abs(det) > 0)) return null;
  const l0 = (-ca * a22 + a12 * bc) / det;
  const l1 = (-a11 * bc + ca * a12) / det;
  const l2 = 1 - l0 - l1;
  return l0 > 0 && l1 > 0 && l2 > 0 ? [l0, l1, l2] : null;
}
