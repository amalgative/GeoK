/**
 * Refusals and results.
 *
 * **Every operation returns a result or a reason.** Never a best-effort answer
 * presented as exact. That rule is the difference between a kernel that is
 * wrong in ways someone finds, and one that is wrong in ways nobody does: a
 * fillet that cannot be built returns *why*, not a slightly-wrong fillet; an
 * iteration that does not converge returns *why*, not its last iterate.
 *
 * **A refusal carries a KEY and PARAMETERS, never a rendered sentence.** This
 * is Draft's convention and it is copied deliberately rather than reinvented —
 * see `src/engine/graph/nodeGraph.ts`'s `Refusal` in the Draft tree. The engine
 * knows WHY; the surface knows how to say it. A rendered string here would
 * defeat Draft's i18n guards at the moment this package is vendored,
 * because those guards detect unkeyed echoes by CALL FORM and cannot see that a
 * string sitting in a variable was translated in another repository.
 *
 * Parameters are STRINGS, matching Draft's `Record<string, string>`, because
 * the substitution happens inside a translated template where a number's
 * formatting is the translator's business and not this package's.
 */

/**
 * Every reason this kernel can refuse, enumerated in one place.
 *
 * A closed list rather than a free string, so that adding a refusal is a visible
 * change and so that the eventual i18n catalogue in Draft has something
 * exhaustive to be checked against. The `geometry.refuse.` prefix mirrors
 * Draft's `graph.refuse.` namespace.
 */
/**
 * ⚠⚠⚠ **Keys this kernel once had and deliberately retired.**
 *
 * A consumer that pins a version and checks for a key has a problem the key
 * itself cannot answer: **absence has two causes.** The key may have been
 * retired upstream, or the install may have silently done nothing — and those
 * need opposite responses. Draft hit exactly this: its pin guard used
 * `trimRunsAlongSeam` as the observable proving an install had taken effect, so
 * retiring the key here would have failed that guard with the message *"the
 * install did nothing … npm reads `node_modules/.package-lock.json` and a copied
 * tree lies in it"* — **false in every particular**, and someone would have gone
 * hunting a phantom npm bug.
 *
 * ⚠ A guard is built on the assumption that its observable's absence has ONE
 * cause. Publishing the retirements is what makes that true again: a consumer
 * can ask this list whether a missing key was taken away on purpose.
 *
 * ⚠⚠ Entries are never removed. The point is answering questions about versions
 * older than the current one, which is precisely when the answer is not obvious.
 *
 * ⚠⚠⚠ **THIS LIST CREATES A TRAP, AND IT IS THE ONE IT EXISTS TO PREVENT.**
 * A retired key's literal string necessarily appears in this file — it is right
 * there in the entry. So a consumer that checks liveness by **grepping this
 * file's TEXT** finds the string and concludes the key is live, going green over
 * a key that is dead. Draft's pin guard did exactly that at this tip: we both
 * predicted a loud failure and got a silent pass.
 *
 * That is the same shape as the `unitNotApplied` story Draft sent as a warning
 * from the past — a deletion "confirmed" by finding the name inside a comment
 * saying it had been deleted — and it was live in their own guard while they
 * were quoting it.
 *
 * ⚠ **Read these arrays as DATA.** `refusalKeyStatus` below answers the question
 * directly so that grepping is never the shorter path.
 */
export const RETIRED_REFUSAL_KEYS: readonly { readonly key: string; readonly since: string; readonly why: string }[] = [
  {
    key: "geometry.refuse.trimRunsAlongSeam",
    since: "2026-09-18",
    why: "A trim running along a seam was refused because meshing it over-measured by 4%. The cause was triangle SHAPE, not the seam: the ear clipper emitted a triangulation that was 98% slivers. With a Delaunay flip pass and circumcentre refinement the same region converges from below, so the refusal was removed rather than narrowed.",
  },
];

export const REFUSAL_KEYS = [
  // The tolerance model
  "geometry.refuse.toleranceNotPositive",
  "geometry.refuse.toleranceNotFinite",
  // NURBS curve validity — T0's refusal list, plus what Draft's own importer found
  "geometry.refuse.degreeNotAnInteger",
  "geometry.refuse.degreeBelowOne",
  "geometry.refuse.tooFewControlPoints",
  "geometry.refuse.knotCountMismatch",
  "geometry.refuse.knotsNotNonDecreasing",
  "geometry.refuse.emptyDomain",
  "geometry.refuse.collapsedStartSpan",
  "geometry.refuse.collapsedEndSpan",
  "geometry.refuse.weightCountMismatch",
  "geometry.refuse.controlNetNotRectangular",
  "geometry.refuse.weightNotPositive",
  "geometry.refuse.coordinateNotFinite",
  "geometry.refuse.knotNotFinite",
  "geometry.refuse.parameterOutsideDomain",
  // Numeric processes that are allowed to fail rather than lie
  "geometry.refuse.lengthDidNotConverge",
  "geometry.refuse.parameterSearchDidNotConverge",
  /**
   * ⚠⚠ A point could not be placed on a B-spline surface — either the solve did
   * not converge, or it converged somewhere that is not the point asked about.
   *
   * ⚠ The analytic surfaces need no such key: `atan2` cannot fail. **This is the
   * one genuinely new thing about inverting a B-spline** — closed-form inversion
   * cannot fail and a solve can, so it must refuse rather than hand back
   * whatever the last iterate held.
   */
  "geometry.refuse.surfaceInversionDidNotConverge",
  "geometry.refuse.tessellationDidNotConverge",
  "geometry.refuse.distanceOutsideCurve",
  // Reading a STEP physical file — ISO 10303-21 (T6)
  "geometry.refuse.stepNotAPart21File",
  "geometry.refuse.stepUnterminatedString",
  "geometry.refuse.stepUnterminatedComment",
  "geometry.refuse.stepUnexpectedCharacter",
  "geometry.refuse.stepUnexpectedToken",
  "geometry.refuse.stepMissingSection",
  "geometry.refuse.stepDuplicateInstance",
  "geometry.refuse.stepUnresolvedReference",
  "geometry.refuse.stepTruncated",
  "geometry.refuse.stepNoUnitContext",
  "geometry.refuse.stepUnknownUnit",
  "geometry.refuse.stepUnsupportedCurve",
  "geometry.refuse.stepDegenerateGeometry",
  "geometry.refuse.stepPointNotOnCurve",
  "geometry.refuse.stepUnsupportedSurface",
  "geometry.refuse.stepNoParameterCurve",
  /**
   * ⚠⚠ A face this reader meshed and then measured to be outside the tolerance
   * it was given, with refinement free to split further and unable to fix it.
   *
   * *Never a best-effort answer presented as exact.* A face 382× outside
   * tolerance is not a coarse answer, it is a wrong one — and it is worse than
   * the refusal it replaced, because a refusal is counted in the report and a
   * wrong face is not.
   */
  "geometry.refuse.stepFaceOutsideTolerance",
  /**
   * ⚠⚠ A face whose mesh would be larger than this kernel will build, predicted
   * from the construction BEFORE anything is allocated.
   *
   * A crash is the one failure mode that cannot report itself. `fillet/mesh.ts`
   * learned this and wrote it down: *a refusal that arrives after a gigabyte of
   * allocation is a refusal that only works while the machine has room to
   * spare.*
   */
  "geometry.refuse.stepMeshTooLarge",
  "geometry.refuse.stepParameterCurveDisagrees",
  "geometry.refuse.stepFaceNotClosed",
  "geometry.refuse.stepUnsupportedTopology",
  /**
   * ⚠⚠ **An edge used other than exactly twice.** Measured across all 17
   * fixtures before the reader was written: every declared `EDGE_CURVE` is found
   * and used exactly twice on 16 of them, with zero orphans. The seventeenth is
   * an OPEN SHELL, whose four singly-used edges are its boundary — and that
   * agrees with the `closed` flag computed by a different route.
   *
   * ⚠ Once is a boundary and three times is non-manifold. Both are facts about
   * the file, and a rolling ball has no dihedral to roll into in either case, so
   * the edge is reported rather than retained.
   */
  "geometry.refuse.stepEdgeNotManifold",
  // Triangulating a trimmed face (T6)
  "geometry.refuse.polygonTooSmall",
  "geometry.refuse.polygonTooManyVertices",
  "geometry.refuse.polygonHoleNotInside",
  "geometry.refuse.polygonNotSimple",
  // The Draft adapter
  // ── Fillets on parametric primitives (T3) ─────────────────────────────────
  "geometry.refuse.filletRadiusNotPositive",
  "geometry.refuse.filletRadiusTooLarge",
  /**
   * ⚠⚠ **A gap with a DELETION CONDITION, written while someone knew it.**
   *
   * This key means "a body this kernel has not got to yet", and its occupants
   * are `KNOWN_UNFILLETABLE` — now just `sweep` and `loft`. It has been
   * rewritten three times by bodies being built: it named `sphere` until
   * spheres moved to `filletSolidHasNoEdge`, `wedge` until a wedge turned out
   * to be an extrusion of a right triangle, and `pyramid` until that was built
   * as the opening of a convex polytope.
   *
   * ⚠⚠ **When the list empties, DELETE the key — do not invent a fixture to
   * keep it reachable.** A refusal reachable only through a case constructed to
   * reach it has stopped describing anything, and it reads to the next person
   * as a live restriction on a kernel that no longer has one. Every key is meant
   * to be reachable; the honest way to satisfy that here is
   * subtraction, and `test/refusalCases.ts` carries the same note at the case.
   */
  "geometry.refuse.filletSolidNotPrimitive",
  "geometry.refuse.filletSolidIsMesh",
  "geometry.refuse.filletSolidUnknownKind",
  "geometry.refuse.filletSolidDegenerate",
  /**
   * ⚠⚠ **A solid with no edge to round — DECIDED, not pending.**
   *
   * `sphere` and `torus` sat on `KNOWN_UNFILLETABLE` beside `wedge` and `loft`,
   * which reads as *"this kernel has not got to them yet"*. It never will,
   * because there is nothing to get to: **a sphere has no edge and a torus has
   * none.** Filleting one is not unimplemented, it is undefined.
   *
   * ⚠ The alternative was to return the solid unchanged, and that is worse: a
   * drafter who selects a sphere and presses FILLET would see the command do
   * nothing and be told nothing. The reason a refusal gives is what it is
   * worth.
   *
   * ⚠⚠ Found by Draft asking which declared gaps a general edge fillet would
   * subsume. Four of the six do. **These two were never work; they were a
   * category error sitting in a remaining-work list, which is the direction that
   * list has been wrong every time it has been wrong.**
   */
  "geometry.refuse.filletSolidHasNoEdge",

  // ── Fillets on SELECTED edges (T3 continued) ──────────────────────────────
  /** No edge was named. Rounding nothing is a question, not an instruction. */
  "geometry.refuse.filletEdgeNotSelected",
  /** A name that is not one of this solid's edges — a typo or a stale id. */
  "geometry.refuse.filletEdgeNotFound",
  /**
   * ⚠⚠ Two rounded edges eating toward each other across the same face. They
   * never share a vertex, so the vertex check says nothing, and the arithmetic
   * stays additive while the flat between them has already gone.
   */
  "geometry.refuse.filletWouldSelfIntersect",
  /**
   * ⚠⚠ **A true cone's apex is a SINGULARITY, not an edge** — the same
   * reclassification `EDGELESS_SOLIDS` made for the sphere and the torus, one
   * feature down. A frustum has two rims and both round; take its top radius to
   * zero and the upper rim shrinks to a point, and a point has no dihedral for a
   * ball to roll into. **Filleting it is undefined rather than unimplemented.**
   *
   * ⚠ Found by Draft's PM reading my plan and noticing I had described a
   * FRUSTUM throughout while calling it a cone.
   */
  "geometry.refuse.filletApexIsNotAnEdge",
  /**
   * ⚠⚠ **A CONCAVE profile corner, which is a gap rather than a category
   * error** — and the distinction matters, because `filletApexIsNotAnEdge` says
   * a thing does not exist and this one says a thing is not done yet.
   *
   * At a concave edge a fillet ADDS material instead of removing it, so the
   * kite-minus-sector construction changes sign and `r/tan(θ/2)` goes negative.
   * ⚠ The primitive tier already records the hazard from the other side: a
   * concave corner's widest arc grows to **2r**, and its sag bound was wrong
   * once for assuming otherwise. **An arbitrary profile is the first place a
   * drafter can author one at will**, so getting it wrong here is reachable in a
   * way it was not before.
   */
  "geometry.refuse.filletConcaveEdgeUnsupported",
  /**
   * ⚠⚠ Two selected edges whose fillets MEET, at a corner neither derivation
   * covers — a rim and a vertical edge of the same extrusion always do.
   */
  "geometry.refuse.filletSelectionInteracts",
  /** ⚠ A curved edge, where v1 of the imported path handles only straight ones. */
  "geometry.refuse.filletEdgeNotStraight",
  /**
   * ⚠⚠ One of the edge's faces is in `facesRefused`, so the solid is incomplete
   * exactly there. Filleting across a face the reader could not read would be a
   * confident wrong number on a body that is not the drawing's.
   */
  "geometry.refuse.filletFaceNotRetained",
  /** ⚠ v1 of the imported path handles plane–plane edges only. */
  "geometry.refuse.filletFaceNotPlanar",
  /**
   * ⚠⚠ Two faces meeting tangentially: there is no dihedral for a ball to roll
   * into. The fact `filletApexIsNotAnEdge` names, at a fifth geometry.
   */
  "geometry.refuse.filletEdgeTangent",
  /**
   * ⚠⚠ **An edge that does not terminate square.**
   *
   * The area term subtracts a corner notch at each end of the fillet, and that
   * notch is a quarter disc only when the face capping the end is perpendicular
   * to the edge. It is true of every edge of a box — which is why every fixture
   * in this corpus satisfies it and none can witness the failure — and false of
   * an oblique prism or a wedge, where an edge meets its end face at a slant.
   *
   * ⚠ Detected rather than characterised: `|d · n| = 1` against the capping
   * face's own stated normal. **A characterisation is a claim about every solid
   * anyone will ever import; a test is a fact about the one in front of you.**
   * Draft's PM's distinction, and it is the same shape as measuring the seam
   * angle instead of declaring seams smooth.
   */
  "geometry.refuse.filletEndNotSquare",
  /**
   * ⚠⚠ **`filletVertexBlendUnsupported` STOOD HERE and is deleted, because
   * vertex blends were built and nothing can reach it any more.**
   *
   * It was designed before the happy path, on Draft's instruction, and that was
   * right: naming what a tier refuses before building it is what made the corner
   * geometry a decision rather than a discovery. ⚠ But this repository deletes
   * what nobody can trigger — the rule that removed `areaBooleanNotBuilt` and
   * the two duplicated guards in `filletExtrusion` — and a key with no reachable
   * case is a promise the catalogue cannot keep. **Three separate instruments
   * said so within a minute of the corners landing: the reachability sweep, the
   * i18n catalogue, and the parameters-never-said check.**
   */


  // ── 2D area booleans (T7) ─────────────────────────────────────────────────
  "geometry.refuse.areaBooleanOpenResult",
  "geometry.refuse.areaFeatureBelowTolerance",
  "geometry.refuse.areaLoopSelfIntersects",
  "geometry.refuse.profileSelfIntersects",
  "geometry.refuse.areaCoordinateNotFinite",
  /**
   * ⚠⚠ A separate key from `areaCoordinateNotFinite`, which it otherwise
   * duplicates, because that message says *"Edge {index} of the {operand}
   * outline"* and a frame is neither an edge nor an outline. Reusing it would
   * have kept this list unchanged at the cost of rendering a sentence that is
   * false — and a refusal's whole job is being a true sentence.
   */
  "geometry.refuse.areaFrameNotFinite",
  "geometry.refuse.filletMeshTooLarge",
  "geometry.refuse.filletSolidNotFinite",
  "geometry.refuse.surfaceNormalUndefined",
  "geometry.refuse.surfaceHasNoExtent",
  "geometry.refuse.revolveProfileCrossesAxis",
  "geometry.refuse.loftSectionsIncompatible",
  "geometry.refuse.trimOutsideDomain",
  "geometry.refuse.crossingStepUnbounded",
  "geometry.refuse.crossingDidNotConverge",
  "geometry.refuse.crossingHasNoDirection",
  "geometry.refuse.crossingTraceStalled",
  "geometry.refuse.crossingTraceTruncated",
  /**
   * ⚠⚠⚠ **The march traced a curve it cannot PLACE to the accuracy asked for.**
   *
   * Every crossing carries `band = tol.modelling / sin θ`: how far transverse to
   * the intersection a point could move and still be accepted. When that exceeds
   * `tol.tessellation` the polyline's own points are scattered wider than the
   * tolerance the polyline claims to hold.
   *
   * ⚠⚠ It exists because the alternative was a WRONG ANSWER, not a stricter
   * refusal. A cylinder of radius 2 tangent to the plane `x = 2` — true contact a
   * straight line of length 10 — returned four different things depending only on
   * the seed: `crossingHasNoDirection`, `crossingStepUnbounded`, the full line,
   * and **half the line with both ends `crossingLost`**. The two that returned a
   * curve put their points 3.5e-6 to 4.6e-6 off the true line while reporting
   * gaps of 5.6e-12. A B-rep boolean generates its own seeds and cannot choose a
   * branch, so "seed it well" is not available to it.
   *
   * ⚠ Both numbers in the comparison are the caller's own tolerances, in model
   * units; the only thing measured is `sin θ`. ⚠⚠ And the direction is the safe
   * one: asking for MORE accuracy turns an answer into a refusal. Its neighbour
   * `crossingTraceStalled` used to do the opposite — see that key.
   */
  "geometry.refuse.crossingNotPlaceable",
  /**
   * ⚠⚠⚠ **One of the two surfaces has no normal at this point at all** — a
   * sphere's pole, a cone's apex, any collapsed parameter row where `S_u` or
   * `S_v` vanishes identically. Split out of `crossingHasNoDirection`, which
   * reported it alongside three unrelated situations.
   *
   * ⚠⚠ The split is worth having because the treatments are OPPOSITE. A
   * `crossingHasNoDirection` pair is tangent or coincident, and a boolean either
   * keeps one copy of a face or contributes nothing. This is a cut through a
   * VERTEX — measured on the plane `x = 0` against the cone `x² + y² = z²`,
   * which is four rays meeting at the apex — and it contributes four edges and a
   * vertex. Reported with the same key, a caller could not tell "these faces lie
   * on one another" from "your cut passes through a corner".
   *
   * ⚠ It names ONE surface, not the pair, and says which. That is the whole
   * difference: `crossingHasNoDirection` is a statement about how two surfaces
   * sit relative to each other and cannot be resolved from local information;
   * this is a fact about one surface's parameterisation, readable on the spot.
   */
  "geometry.refuse.crossingSurfaceHasNoNormal",
  "geometry.refuse.sectionPlaneDegenerate",
  "geometry.refuse.sectionDidNotClose",
  "geometry.refuse.trimRemovedEverything",
  "geometry.refuse.meshNotClosed",
  "geometry.refuse.pairingHasNoCurves",
  "geometry.refuse.branchPointNotFound",
  "geometry.refuse.branchPointDegenerate",
  "geometry.refuse.shellHasNoFaces",
  "geometry.refuse.shellFaceDegenerate",
  "geometry.refuse.shellVertexOutOfRange",
  "geometry.refuse.shellEdgeNotShared",
  "geometry.refuse.shellFacesDisagree",
  "geometry.refuse.areaLoopNotClosed",
  /**
   * Sewing — the only operations here that MOVE geometry, so the only ones
   * that refuse on the shape of the request rather than on the shape of the
   * input. See `src/mesh/sew.ts`.
   */
  "geometry.refuse.sewBudgetNotUsable",
  "geometry.refuse.sewChainWiderThanBudget",
  "geometry.refuse.sewCollapsesTriangle",
  "geometry.refuse.areaLoopTooLargeToMeasure",

  // ── Silhouettes of a closed mesh ──────────────────────────────────────────
  "geometry.refuse.silhouetteDirectionDegenerate",
  "geometry.refuse.silhouetteDidNotConverge",

  // ── Choosing which side of a cut is SOLID ─────────────────────────────────
  /**
   * ⚠⚠ **The two surfaces are TANGENT where they meet, so the cut has no side.**
   *
   * The discriminator is `sign(n₂ · (n₁ × t))` with `t = n₁ × n₂`, and when the
   * normals are parallel that cross product is not a small direction, it is no
   * direction — the sign it yields is the sign of the rounding error in two
   * products. `traceCrossing` refuses the same configuration one step earlier
   * with `crossingHasNoDirection`; this key exists because a caller can arrive
   * here with crossings from somewhere else, and because the question *"is this
   * a cut at all"* is worth being able to ask on its own.
   *
   * ⚠ The floor is `EPSILON * 8` on `|sin θ|` between UNIT normals — rounding,
   * not tolerance. Measured, on the two tangent cylinder-and-plane fixtures
   * here: 1.05e-16 and 1.26e-16, against a floor of 1.78e-15. Every real cut
   * in this repository gives 0.8 or more — fourteen orders ABOVE the floor.
   */
  "geometry.refuse.cutSideTangent",
  /**
   * ⚠⚠ **The region is on BOTH sides of the cutter, and the samples said so.**
   *
   * The side test is first order, and it is promoted to a claim about a whole
   * region only by every sample along the cut agreeing. When they do not, the
   * region genuinely straddles — measured on a DOUBLE CONE cut by a plane
   * through its axis, where the parameterisation reverses across the apex and
   * one region is on the `+y` side above it and the `−y` side below. The cut is
   * perfectly transverse there (`sin θ = 1` exactly), so this is not a tangency
   * wearing another name.
   *
   * ⚠ Answering anyway would put half a face on the wrong side of a cut, which
   * is exactly the silent wrong answer a refusal exists to prevent, and is
   * invisible to every manifold check: the shell still closes, the areas still
   * sum, the volume is still positive.
   */
  "geometry.refuse.cutRegionStraddles",
  /**
   * ⚠⚠ The two loops were not found on opposite sides of the cut — either a
   * loop does not use the cut curve at all, or both use it the same way round.
   * A pair like that did not come from one `trimLoopsFromCurve` call on this
   * curve, and guessing which of the two the caller meant is not a geometric
   * question.
   */
  "geometry.refuse.cutRegionsNotOpposed",
  /**
   * ⚠ A caller's retained-point pick lies ON a region boundary, where "which
   * region" has no answer — `area/split` already declines to guess there, and
   * this key is that refusal given a name at this level rather than silently
   * resolved to whichever side rounding chose.
   */
  "geometry.refuse.cutPickOnBoundary",

  "geometry.refuse.notPlanarXY",
  "geometry.refuse.tangentUndefined",
] as const;

/**
 * Every reason this kernel can refuse.
 *
 * ⚠ **Derived from the array above rather than declared beside it**, so that
 * `test/refusals.test.ts` can walk the list at run time and the gate condition
 * "every refusal in its list is tested and REACHABLE" is a check
 * rather than a promise. A hand-maintained second copy of this list is how a
 * refusal gets added, never reached, and counted as covered.
 */
export type RefusalKey = (typeof REFUSAL_KEYS)[number];

/** Why something was refused — a key and its substitutions, not a sentence. */
export interface Refusal {
  readonly key: RefusalKey;
  readonly params?: Readonly<Record<string, string>>;
}

/**
 * A value or a reason.
 *
 * A discriminated union rather than exceptions, because this
 * package is required to be synchronous and callable from inside Draft's recompute pass,
 * and because a refusal is an ordinary outcome here rather than an error: a
 * knot vector that is not non-decreasing is a fact about the input, not a bug
 * in the caller.
 */
export type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly refusal: Refusal };

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });

export function refuse<T = never>(
  key: RefusalKey,
  params?: Readonly<Record<string, string>>,
): Result<T> {
  return params === undefined ? { ok: false, refusal: { key } } : { ok: false, refusal: { key, params } };
}

/** Narrowing helper for call sites that have already handled the refusal. */
export const isRefusal = <T>(r: Result<T>): r is { ok: false; refusal: Refusal } => !r.ok;

/**
 * A refusal crossing a boundary that has no channel for one.
 *
 * ⚠ **This exists for exactly one caller and must not spread.** Draft's `Curve`
 * interface declares `samples(tolerance): {u, p}[]` — an array, with
 * nowhere to put a reason. When a tessellation genuinely cannot meet its stated
 * tolerance the choice is between throwing and returning a polyline that misses
 * it silently, and the refusal rule decides that: the silent miss is the failure mode this
 * whole document exists to prevent. Every *structural* refusal is still a value,
 * surfaced when the adapter is built rather than when it is sampled, so this
 * throw is reachable only from a non-converging subdivision.
 */
export class RefusalError extends Error {
  readonly refusal: Refusal;
  constructor(refusal: Refusal) {
    super(`geometry kernel refused: ${refusal.key}`);
    this.name = "RefusalError";
    this.refusal = refusal;
  }
}

/** Format a number for a refusal parameter without deciding its presentation. */
export const num = (n: number): string => String(n);

/**
 * Is this key live, retired, or unknown to this build?
 *
 * ⚠⚠ Exists so a consumer never has to read the source to find out. A guard
 * spelled `src.includes("geometry.refuse.someKey")` cannot distinguish a live
 * key from a retired one — the retired entry contains the literal — and cannot
 * distinguish either from a key that appears only in a comment. This can, and
 * it is one call.
 *
 * ⚠ `"unknown"` is a real answer rather than an error: a key from a NEWER
 * kernel, or one retired before retirements were recorded, is legitimately
 * neither live nor retired here.
 */
export function refusalKeyStatus(key: string): "live" | "retired" | "unknown" {
  if ((REFUSAL_KEYS as readonly string[]).includes(key)) return "live";
  if (RETIRED_REFUSAL_KEYS.some((r) => r.key === key)) return "retired";
  return "unknown";
}
