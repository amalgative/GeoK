/**
 * @amalgative/geometry-kernel — the public surface.
 *
 * Pure TypeScript, no WASM, no native, **synchronous throughout**. Nothing
 * exported here returns a promise, and nothing may: Draft's recompute runs
 * inside the mutation and cannot await (`Drawing.propagate`).
 * `test/packaging.test.ts` is the guard on that, not this comment.
 *
 * T0, T2, T3 and T6 are built. T1 belongs to Draft's session; T4 and T5 are
 * gated and are not started. T7's area booleans are built (see their block
 * below).
 *
 * ⚠⚠ **This file is a SURFACE, and a symbol missing from it is unreachable
 * however well it works.** Draft installed `spike-2`, went to call FILLET, and
 * found `filletDraftSolid` absent — `./adapters/draft` was re-exported and
 * `./adapters/draftSolid` was not. They declined to deep-import
 * `…/src/adapters/draftSolid`, correctly: that couples a consumer to this
 * package's file layout and works right up until a file moves.
 *
 * ⚠ `test/packaging.test.ts` checks what must NOT ship and nothing checked that
 * what a consumer NEEDS is here. Both passed. `test/surface.test.ts` is the
 * other half, and it asserts the surface Draft relies on rather than a list
 * written from this same block.
 */

export {
  type Refusal,
  type RefusalKey,
  type Result,
  REFUSAL_KEYS,
  RETIRED_REFUSAL_KEYS,
  refusalKeyStatus,
  RefusalError,
  isRefusal,
  ok,
  refuse,
} from "./core/refusal";
export { type Tolerance, coarser, sameScalar, tolerance } from "./core/tolerance";
/**
 * ⚠⚠ **`Vec2` and `v2` were MISSING, and the area tier is unusable without
 * them.** `areaBoolean` takes loops of edges built by `edgeFromBulge`, which
 * takes `Vec2` — so a consumer could call the boolean and had no way to
 * construct its input. Found the first time a test imported the entry point
 * and tried to build a square through it, which is the whole argument for
 * `publicSurface.test.ts` existing.
 */
export { type Vec2, type Vec3, v2, v3 } from "./core/vec";

export { type NurbsCurve, type NurbsCurveInput, domainOf, isRational, nurbsCurve, weightAt } from "./nurbs/curve";
/**
 * ⚠⚠ The `Unchecked` pair is exported deliberately, and the cost of NOT
 * exporting it was measured rather than argued.
 *
 * `pointAt` returns a `Result` and validates the parameter. Over 43 real
 * splines at 200 points, interleaved, median of nine:
 *
 *     pointAtUnchecked   1.47 ms    0.83x Draft   (faster than Draft)
 *     pointAt            2.22 ms    1.25x Draft
 *
 * The wrapper costs 51%, and it is the difference between the kernel being
 * faster than the implementation it would replace and being slower than it.
 * Draft's session could not measure the two against each other at all —
 * `pointAtUnchecked is not a function` from outside the package — so the
 * fastest path this kernel has was one nobody outside it could call.
 *
 * ⚠ The contract is in the name. The caller must have established that `u` is
 * in the domain; a sampler that generates its parameters FROM the domain has,
 * and that is the case this exists for. Anything reading a parameter from a
 * file or a user has not, and should pay the 51%.
 */
export { type CurveJet, derivativesAt, derivativesAtUnchecked, pointAt, pointAtUnchecked } from "./nurbs/evaluate";
export { type ArcLength, arcLength } from "./nurbs/length";
export { type Sample, type Tessellation, tessellate, tessellateRange } from "./nurbs/tessellate";

/**
 * ⚠⚠ **T4's surface API — and seven of these were missing until 2026-09-06.**
 *
 * The line exported `nurbsSurface`, `surfaceJetAt`, `surfacePointAt`,
 * `surfaceNormalAt` and `surfaceDomain` and stopped. **So a consumer could
 * evaluate a surface and could not build one, mesh one, or take a safe normal.**
 * There was no way to make a `NurbsSurface` except by hand-writing a control
 * net, and no way to turn one into anything drawable.
 *
 * ⚠⚠ **The sharp part, found by the Draft session reading only the package:**
 * `surfaceNormalAt` returns the RAW cross product, which is the zero vector at a
 * pole and says nothing about it. `unitNormalAt` is the guarded one and refuses
 * there. **The export list published the trap and withheld the guard**, so a
 * consumer reading the package could reach only the unsafe half.
 *
 * ⚠ `test/publicSurface.test.ts` exists to catch exactly this — it was written
 * after `slice` and `trimByPlane` shipped unexported — and it missed this
 * because it exercises curves, areas, booleans and shells and **nothing
 * surface-side**. A gate written from one incident tests that incident.
 */
export {
  type NurbsSurface,
  type NurbsSurfaceInput,
  type SurfaceJet,
  type SurfaceMesh,
  type TessellatedSurface,
  type Isocurve,
  nurbsSurface,
  surfaceJetAt,
  surfacePointAt,
  surfaceNormalAt,
  unitNormalAt,
  closedDirections, surfaceDomain,
  /**
   * ⚠⚠ A seam is read off the CONTROL NET, exactly as a pole is — see
   * `seamsOf`. It lives beside `degenerateBounds` because it answers the same
   * kind of question about the same object, and because `traceCrossing` needs
   * it: a cut running across a seam closes in MODEL space while dividing the
   * domain, and only an exact test may decide that.
   */
  type Seam,
  seamsOf,
  seamBetween,
  isocurveAt,
  tessellateSurface,
  extrudeSurface,
  revolveSurface,
  ruledSurface,
} from "./nurbs/surface";

export { type Mesh, concatMeshes } from "./mesh/mesh";
export { type DefectEdge, type ShellDefect, shellDefects } from "./mesh/defects";
export { type Sewn, sewShell } from "./mesh/sew";
export { triangulate } from "./mesh/triangulate";

// ── Reading STEP (T6) ───────────────────────────────────────────────────────
export { type StepFile, type StepInstance, type StepRecord, type StepValue, parseStepFile } from "./step/parse";
export { type StepContext, type LengthUnit, readContext } from "./step/context";
export { type StepCurve, type Placement, readCurve, readPoint, readPlacement, curvePointAt, curveDomain, paramAtPoint, tessellateStepCurve } from "./step/geometry";
export { type StepSurface, readSurface, surfaceAt, surfaceScaleAt } from "./step/surface";
export {
  chamferBoxEdges, chamferConeEdges, chamferCrossSection, chamferCylinderEdges,
  chamferExtrusionEdges, chamferFaceWidth, chamferRevolutionEdges,
} from "./fillet/chamfer";
export {
  scaleCurveParameter,
  scaleStepCurve,
  scaleStepSurface,
  scaleSurfaceParameters,
} from "./step/scale";

// ── Fillets on parametric primitives (T3) ───────────────────────────────────
export {
  type FilletSolid,
  type FilletBox,
  type FilletCylinder,
  type FilletCone,
  type FilletExtrusion,
  type FilletRevolution,
  type SectionPoint,
  EDGELESS_SOLIDS,
  KNOWN_UNFILLETABLE,
  MESH_BODIES,
} from "./fillet/solid";
export { type FilletedSolid, filletSolid } from "./fillet/fillet";
export { type FilletedImportedEdge, filletImportedEdge } from "./fillet/imported";
export {
  BOX_EDGES,
  type BoxEdgeId,
  type FilletedEdges,
  filletBoxEdges,
  CYLINDER_EDGES,
  type CylinderEdgeId,
  filletCylinderEdges,
  CONE_EDGES,
  type ConeEdgeId,
  filletConeEdges,
  extrusionEdgeId,
  filletExtrusionEdges,
  revolutionEdgeId,
  filletRevolutionEdges,
} from "./fillet/edge";
export { filletMesh } from "./fillet/mesh";
export {
  type ChamferMesh, type ChamferSelection, type TaggedMesh,
  chamferMesh, edgeIdOf, edgesOfFace, facesOfEdge, facesOfSolid, taggedSolidMesh,
} from "./fillet/chamferMesh";
export { type DraftSolidLike, filletDraftSolid } from "./adapters/draftSolid";

// ── 2D area booleans (T7) ───────────────────────────────────────────────────
// ⚠ This block was exported while UNBUILT, so Draft could wire its REGION
// commands against a refusal that named itself. It is built now: union,
// subtract and intersect over lines and arcs.
//
// ⚠⚠ `Bulge` is the seam type and it is BRANDED. Draft's PolyVertex carries the
// same marker declared independently, so a value from a `tan(θ/2)` convention
// cannot be passed here even though it is also "a bulge" and also a number.
export {
  type Area,
  type Loop,
  type Edge,
  type AreaOp,
  AREA_OPS,
  areaOf,
  edgeEnd,
  edgeStart,
  loopArea,
  normaliseLoop,
} from "./area/area";
// ⚠ `areaFrameOf` ships beside `areaBoolean` rather than being left internal:
// the frame is opt-in, and an opt-in a consumer cannot reach is not opt-in. A
// caller composing several booleans needs it to spell the one thing that makes
// them agree — see the `frame` parameter's note in `area/boolean.ts`.
export { type AreaFrame, areaBoolean, areaFrameOf } from "./area/boolean";
export { type Bulge, type PolyVertex, bulgeOfArc, edgeFromBulge, sweepOf } from "./area/bulge";
export { type Crossing, intersectEdges } from "./area/intersect";
// ⚠ `pointAt` is aliased: the fillet tier already exports one for meridians,
// and two different `pointAt`s on one surface is a name that tells you nothing.
export { type Side, classify, containsPoint, pointAt as edgePointAt, reverseEdge, subEdge } from "./area/split";
export { type FaceMesh, meshFace, readFaceRings } from "./step/face";
export {
  type ImportReport,
  type ImportedEdge,
  type ImportedFace,
  type ImportedSolid,
  type StepImport,
  importStep,
  importStepFile,
  LOST_KEYS,
  type LostKey,
  RETIRED_LOSS_KEYS,
  lossKeyStatus,
} from "./step/import";

export {
  type DraftBSpline,
  kernelCurve,
  type DraftCurve,
  type DraftPoint,
  type DraftSpan,
  type DraftStation,
  draftCurve,
  draftSpan,
} from "./adapters/draft";

/**
 * ⚠⚠ **T5 and the mesh operations, and they were MISSING from this file until
 * a caller went to use one.**
 *
 * Draft asked to wire `meshBoolean`, was told it existed, checked the installed
 * package and found nothing — because every module of T5 plus both mesh files
 * had been built, tested, gated and never exported. **Built is not delivered**,
 * and nothing here checked the difference; `packaging.test.ts` verified that
 * `index.ts` ships, not that anything reaches it.
 *
 * `test/exports.test.ts` now pins the list of modules that are deliberately
 * internal, so a new one cannot become unreachable in silence.
 */
export { type TrimmedSurface, containsParameter, parameterArea, pointOnTrimmed, trimmedArea, trimmedSurface } from "./nurbs/trimmed";
export { type Continuation, type PatchEdge, adjoiningEdges, continueAcross } from "./nurbs/adjoin";
export { type TrimLoops, trimLoopsFromCurve } from "./nurbs/trimLoops";
// ⚠ `trimLoopsFromCurve` returns BOTH regions on purpose; this is the half that
// says which of them is solid, and it will not answer without a stated intent.
export {
  type CutIntent,
  type CutterSense,
  type KeptSide,
  type PickedSide,
  type SolidSide,
  cutTransversality,
  keptSideFor,
  solidSideAtParameter,
  solidSideFromCut,
} from "./nurbs/solidSide";
/**
 * ⚠⚠ `trimmedMesh` returns a `TrimmedFaceMesh`, not a `Mesh` — a union whose
 * coarse arm cannot be read as a fine one. Changed 2026-09-19; see that type's
 * header for why it is neither a flag nor a refusal. The type is exported because a caller has to be able to name it.
 */
export { type TrimmedFaceMesh, trimmedMesh } from "./nurbs/trimmedMesh";
export { type SurfaceCrossing, crossingNear } from "./nurbs/intersect3";
/**
 * ⚠ `SeamCrossing` is exported alongside `CrossingCurve` because it is the type
 * of one of its fields: a consumer reading `curve.acrossSeam` and wanting to
 * name that value needs it. It reports BOTH surfaces separately.
 */
export {
  type CrossingCurve,
  type SeamCrossing,
  type TraceStop,
  traceCrossing,
} from "./nurbs/traceCrossing";
export { type BranchPoint, branchPointNear, normalsAlignAt } from "./nurbs/branchPoint";
export { type EndRef, type LooseEnd, type SharedVertex, type VertexSet, pairEnds } from "./nurbs/pairEnds";
export { type Shell, type ShellFace, shell, shellArea, shellVolume } from "./nurbs/shell";
/**
 * ⚠⚠ The two things a SECOND cut on one patch needs, which a first one did not:
 * a seam is not a closure, and two area booleans that must agree on a shared
 * boundary have to come out of ONE operand pair.
 */
export { type DividedTrim, divideTrim } from "./nurbs/halfSpaceCut";
// ⚠ Aliased: `mesh/triangulate` already exports a `Mesh`, and two different
// types under one name is exactly the collision `edgePointAt` above was
// renamed for. A CSG body is a closed triangle soup; the other is not.
export {
  type BooleanOp as MeshBooleanOp,
  type Mesh as SolidMesh,
  type MeshBoolean,
  meshBoolean,
  /**
   * ⚠⚠ **The crossing between this package's two mesh shapes.** `importStep`,
   * `tessellateSurface` and the fillet mesher all produce `Mesh` (`positions`,
   * built face by face); `meshBoolean`, `sliceAt`, `trimByPlane` and
   * `silhouette` all take `SolidMesh` (`vertices`). Until 2026-09-06 nothing in
   * this package crossed that seam and every consumer had to hand-write it.
   *
   * ⚠ **It is not a field rename and exporting one would have been a trap.**
   * Measured over the 24 solids in the STEP corpus: renamed only, 2 of 24 are
   * accepted downstream; welded, 22 of 24, and the two refused are the cracked
   * shell and the file-declared open one.
   */
  weldToSolidMesh,
  weldMesh,
} from "./mesh/csg";
export { type Plane, sliceAt, trimByPlane } from "./mesh/section";
export { silhouette, type Silhouette } from "./mesh/silhouette";
