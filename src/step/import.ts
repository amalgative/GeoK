import { num, ok, refuse, type Refusal, type Result } from "../core/refusal";
import { tolerance, type Tolerance } from "../core/tolerance";
import { add, dot, scale, sub, v3, type Vec3 } from "../core/vec";
import { concatMeshes, type Mesh } from "../mesh/mesh";
import { shellDefects, type ShellDefect } from "../mesh/defects";
import { readContext, type LengthUnit, type StepContext } from "./context";
import { meshFace } from "./face";
import { readPlacement, readPoint, type Placement, type StepCurve } from "./geometry";
import { readSurface, type StepSurface } from "./surface";
import { readCurve } from "./geometry";
import { instance, instancesOf, isA, nameOf, recordNamed, refAt, refListAt, stringAt } from "./model";
import { parseStepFile, type StepFile, type StepInstance } from "./parse";

/**
 * Importing a STEP file — T6, the tier that comes first.
 *
 * ⚠⚠ **The report is not a diagnostic; it is half the deliverable.** T6 is
 * done when a real supplier assembly imports as meshes and the
 * lossy-degradation report says what was approximated and by how much, and
 * Draft's own specification is blunter still: tessellating a B-rep on the way in *"is
 * not the same thing as supporting the format, and the message must not pretend
 * it is."*
 *
 * So `ImportReport` carries the numbers that make the loss legible — how many
 * faces became triangles, how many were refused and for what reason, the worst
 * distance between the surfaces and the mesh standing in for them, and whether
 * that met the tolerance asked for. A caller that shows none of it has not
 * finished implementing this tier.
 *
 * **Curves come back exact, alongside the meshes.** Draft again: *"CURVES are
 * the part that always survives, whatever the format."* A STEP file's edges are
 * lines, arcs, ellipses and NURBS, all of which Draft holds exactly, and
 * flattening them into the triangle soup would throw away the one part of the
 * file that did not have to be approximated.
 */

/**
 * One edge of an imported B-rep: its curve, and the two faces it separates.
 *
 * ⚠⚠ **Faces are named by STEP ENTITY ID, never by index into `mesh` or into any
 * array this reader produces.** `facesRefused` exists, so a solid can have faces
 * the reader dropped — and an index into a filtered array points at the wrong
 * face silently, with every type still checking out. An entity id is stable
 * under any filtering, traces back to a line in the file, and is already the
 * currency `facesRefused` uses.
 *
 * ⚠ Draft's session met the same shape this morning in `Placement.offset`: a
 * correct-looking line that goes wrong because the thing underneath it changed
 * shape. Decided before this was typed rather than discovered afterwards.
 */
export interface ImportedEdge {
  /** The `EDGE_CURVE` entity id, so a report traces to a line. */
  readonly id: number;
  readonly curve: StepCurve;
  /**
   * The two `ADVANCED_FACE` ids this edge separates.
   *
   * ⚠ Exactly two, or the edge is not here — see `edgesRefused`. An edge used
   * once is an open shell's boundary and an edge used three times is
   * non-manifold; both are facts about the file rather than about the reader,
   * and both make a rolling-ball fillet undefined.
   */
  readonly faces: readonly [number, number];
  /** The two `VERTEX_POINT` ids, so `V − E + F` can be counted without a vertex list. */
  readonly ends: readonly [number, number];
  /**
   * Where those two vertices actually are.
   *
   * ⚠⚠ **Retained because an edge's LENGTH is otherwise unknowable, and that was
   * not obvious.** A STEP `LINE` is `origin + direction·t` with a unit
   * direction, so evaluating it over `t ∈ [0, 1]` gives length 1 whatever the
   * edge really measures — a curve carries the edge's SHAPE and its vertices
   * carry its EXTENT.
   *
   * ⚠ Found by the first free-oracle run: every edge of a 30×20×10 box reported
   * length 1, so every fillet removed the same material regardless of which edge
   * it was on. The dihedral was already exactly π/2 on all twelve, which is what
   * made it clear the fault was the extent and not the geometry.
   */
  readonly from: Vec3;
  readonly to: Vec3;
}

/**
 * One face of an imported B-rep: its id and the exact surface it lies on.
 *
 * ⚠⚠ **The surface VERBATIM, as `readSurface` returned it.** Draft's session
 * asked for exactly this and gave the reason: a consumer must not re-derive it.
 * A plane re-fitted from triangles is a different plane from the one the file
 * declared, and everything downstream — a fillet's dihedral, a snap, a
 * silhouette — would be computed against the fit rather than the model.
 */
export interface ImportedFace {
  readonly id: number;
  readonly surface: StepSurface;
}

export interface ImportedSolid {
  /** The body's entity id, so a report can be traced to a line. */
  readonly id: number;
  /**
   * Is this a closed solid, or an open shell?
   *
   * ⚠ **An open shell is not a lesser solid; it is a different thing.** It has
   * no inside, so it has no volume, and it is not watertight by definition —
   * asking either question of it gets a meaningless answer rather than a bad
   * one. A sheet body, an imported surface, a face someone exported on its own:
   * all arrive as `SHELL_BASED_SURFACE_MODEL`, and a reader that only looks for
   * `MANIFOLD_SOLID_BREP` drops them WITHOUT REFUSING, which is "unbuilt is
   * not the same as refused" exactly.
   *
   * ⚠⚠ **FIXED. `SHELL_BASED_SURFACE_MODEL` is read, and an open shell arrives
   * as an `ImportedSolid` with `closed: false`.** Verified 2026-09-06 across all
   * 17 fixtures: **declared `ADVANCED_FACE` count equals `facesMeshed` plus
   * `facesRefused`, every time.** Nothing is dropped silently.
   *
   * ⚠ **The history, kept and marked as history**, because it is the reason the
   * field exists: this reader *did* drop them, until the `swept-surfaces`
   * fixture reported four faces meshed and zero refused for a file with five
   * faces in it.
   *
   * ⚠⚠ **That sentence used to sit here in a tense that read as current, and it
   * cost a real consumer real time on 2026-09-06.** The Draft session read it as
   * a live limitation, raised it as an open question, and this kernel measured
   * `h.step` at four tolerances to reproduce a defect that had been fixed before
   * either of them arrived. **A past-tense claim about a fixed defect is
   * indistinguishable from a present-tense one about a live defect unless the
   * comment says which** — the same failure the dated revision rows in Draft's
   * register avoid by construction. Marked, rather than deleted: the incident is
   * why the field is here.
   */
  readonly closed: boolean;
  readonly name: string;
  readonly mesh: Mesh;
  /**
   * Which triangles of `mesh` came from which face, as contiguous ranges.
   *
   * ⚠ `concatMeshes` appends in order, so face `faceSpans[k]` owns triangles
   * `[from, from + count)`. Present so a defect found in the mesh can name a
   * face id a drafter can look up, rather than only a position in space.
   */
  readonly faceSpans: readonly { readonly id: number; readonly from: number; readonly count: number }[];
  /**
   * What is wrong with this body, when it claims to be closed and is not.
   *
   * ⚠⚠ **Empty for a healthy solid, and empty for an OPEN shell** — an open
   * shell's rim edges are used once by design, so reporting them as defects
   * would bury the real thing under hundreds of non-findings. The condition
   * matches `report.closedShellsWithCracks` exactly, deliberately: a body that
   * contributes to that count is a body with entries here, and one that does
   * not has none. Two answers to the same question that could disagree would be
   * worse than either.
   *
   * ⚠ **Millimetres.** Computed from the SCALED mesh, after unit conversion,
   * so there is no second frame to keep in step — the distances here are in
   * the same units as `worstDeviation` beside them.
   */
  readonly defects: readonly ShellDefect[];
  readonly facesMeshed: number;
  readonly facesBoundaryLimited: number;
  readonly facesRefused: readonly { readonly id: number; readonly refusal: Refusal }[];
  /**
   * The B-rep's edges — **an ADDITION to the mesh, never a replacement.**
   *
   * ⚠⚠ Rendering, picking and the 3D pane consume triangles today, so a reader
   * that returned a B-rep INSTEAD of a mesh would break something
   * drafter-visible the day it landed. Draft's PM's carry, and it decides the
   * shape rather than the order of work.
   *
   * ⚠ Empty is not the same as absent: a solid whose faces all refused has no
   * edges either, and `edgesRefused` says why.
   */
  readonly edges: readonly ImportedEdge[];
  /**
   * Edges the reader could not represent, with the reason — the `facesRefused`
   * equivalent, and it exists for the same reason.
   *
   * ⚠⚠ **A topology complete except for two edges is a different object from one
   * that is whole**, and every downstream operation needs to know which it has.
   * A selected-edge fillet on a solid missing an edge is not a fillet that fails;
   * it is one that succeeds on the wrong body.
   */
  readonly edgesRefused: readonly { readonly id: number; readonly refusal: Refusal }[];
  /**
   * How many boundary rings this solid's faces carry in total — one per face
   * plus one per hole.
   *
   * ⚠⚠ **Retained because the Euler characteristic needs it and the face count
   * alone is not enough.** `V − E + F` counts a characteristic only when every
   * face is a DISC, and a face with a hole is an annulus. The corrected form is
   * `V − E + 2F − R`, and it matters: on `g.step` the naive sum gives **2** — a
   * perfectly plausible answer for a closed solid — where the truth is **−4**,
   * which the mesh confirms independently. **A wrong oracle that returns 2 is
   * worse than one that returns 59**, because nobody looks twice at 2.
   *
   * ⚠ Counted as rings rather than as holes because this corpus does not
   * distinguish them reliably: `a.step` labels every ring `FACE_BOUND` including
   * its outer ones, so classifying by entity name reported six holes on a box.
   * One outer ring per face is the assumption, and `R − F` is the hole count.
   */
  readonly rings: number;
  /**
   * How many distinct topological vertices this solid has.
   *
   * ⚠⚠ **Counted from `VERTEX_LOOP`s as well as from edges, and the two that
   * only a vertex loop names are the reason.** `nist-ftc-06` declares 227
   * `VERTEX_POINT`s and only 225 are named by any `EDGE_CURVE`; the other two
   * are each the sole member of a `VERTEX_LOOP`, on faces **#368 and #370**,
   * both CONES. They are apexes — a loop of one vertex is exactly what STEP
   * provides for a degenerate boundary, a cone's tip or a sphere's pole.
   *
   * ⚠ With 225 the characteristic comes out −20 and with 227 it comes out −18,
   * which is what the mesh says. **Choosing by which number matched would have
   * been a fit**; the vertex loops make it a fact, and Draft's PM asked the
   * question that got there — *what references them, if not an edge?*
   */
  readonly vertices: number;
  /**
   * The faces, with their exact surfaces — **alongside the mesh, not instead**.
   *
   * ⚠ Only faces that MESHED appear here. A face in `facesRefused` has no
   * surface this reader was able to read, and inventing an entry for it would
   * make a partial body look whole — the distinction `facesRefused` exists to
   * preserve.
   */
  readonly faces: readonly ImportedFace[];
  /** ⚠ Millimetres, like the mesh beside it — NOT the file's units. */
  readonly worstDeviation: number;
  /**
   * The boundary counterpart — see `ImportReport.worstEdgeDeviation` for what it
   * measures.
   *
   * ⚠⚠ **Millimetres, and this comment used to say only "see
   * `ImportReport.worstEdgeDeviation`" while the field was in FILE UNITS.** A
   * cross-reference is a claim about units as much as about meaning, and it was
   * the wrong one: measured 2.334630e-2 here against 5.929961e-1 there, for one
   * quantity, on one import. Fixed 2026-09-10 at `0620fbe`; see the conversion
   * block in `importStep` for the measurement and for why a spread was the
   * shape that allowed it.
   */
  readonly worstEdgeDeviation: number;
}

/**
 * Everything a mesh cannot carry, as keys.
 *
 * ⚠ **These are user-visible messages, so they are keys and not sentences**,
 * for the same reason a refusal is: the engine knows what was lost, the surface
 * knows how to say it, and a string in a variable defeats Draft's i18n guards.
 * They were `string[]` until an open shell needed a fifth one, which is when it
 * became clear a typo here would ship silently and render as its own key.
 *
 * The union is derived from the array so that `i18n/refusals.en-US.ts` can
 * declare a `Record<LostKey, string>` and the compiler, not a reviewer, catches
 * a key added without English behind it.
 *
 * ⚠⚠ **A key here does NOT imply a sentence in Draft, and assuming it did cost
 * an exchange.** Adding `closedShellHasCracks`, this file's author offered the
 * English to Draft on the standing rule that added keys are told rather than
 * discovered. Draft measured before landing it: `step.lost.*` appears **nowhere**
 * in Draft's catalogue, and Draft has **no STEP importer at all** — the only
 * mention anywhere is a file-extension sniffer. **Landing it there would have
 * created an orphan key their own gate names within the hour.**
 *
 * ⚠ So the key/sentence split is still right, and these are still keys rather
 * than sentences. What is NOT true is that a second catalogue is owed one:
 * **a surface owes a sentence when it surfaces the loss**, and nothing in Draft
 * surfaces a STEP loss because nothing in Draft reads a STEP file. Until that
 * changes, the `step.lost.*` family is rendered here and only here.
 */
export const LOST_KEYS = [
  /** A B-rep became triangles: how it was built is not in the file's mesh. */
  "step.lost.parametricHistory",
  /** Analytic surfaces were tessellated; the exact surfaces are gone. */
  "step.lost.exactSurfaces",
  /** ⚠ A body with no inside came in. Its volume is not small — it is absent. */
  "step.lost.openShellHasNoVolume",
  /** Faces this reader would not guess at. `facesRefused` says how many. */
  "step.lost.refusedFaces",
  /**
   * ⚠⚠ The file declared a CLOSED_SHELL and the mesh built from it has cracks.
   *
   * `closed` is read from the file's own entity, never derived, and it is what
   * decides whether a volume is reported as meaningful. So a shell the file
   * calls closed but that this reader could not mesh watertight yields a
   * confident WRONG volume unless someone is told. A missing volume is a gap; a
   * wrong one is a lie, and this is the difference between them.
   */
  "step.lost.closedShellHasCracks",
  /**
   * ⚠⚠ **The file was READ and nothing was BUILT.** Every face refused; the
   * solid carries no triangles at all.
   *
   * `ok: true` is correct here — the file parsed, its units read, its topology
   * walked, and `facesRefused` says exactly what happened. **But at the
   * consumer a truthful `ok` on a result with no geometry is indistinguishable
   * from success**, and on 2026-09-06 that cost Draft an invisible body: `ok`,
   * one solid, zero vertices, committed to the scene and shown to a drafter as
   * an entity they could select and could not see.
   *
   * ⚠ Measured that day on NIST's published STEP corpus, which is what found
   * it: **`facesMeshed = 0` on every file**, six faces refused in the smallest
   * and 144 in the next, all `stepNoParameterCurve`. `refusedFaces` was already
   * being reported and was already true — it just did not distinguish *some* of
   * the file from *all* of it, and those are different events.
   *
   * ⚠⚠ It is a LOSS, not a refusal, and deliberately: nothing went wrong that
   * `importStep` could name as an error. The file is valid and this reader
   * cannot use it. **That is exactly what the `lost` channel is for.**
   */
  "step.lost.nothingMeshed",
  /**
   * ⚠⚠ **Some faces built and some did not, so the body was WITHHELD rather
   * than handed over with holes in it.**
   *
   * The ruling of 2026-09-06: derive the trimming loops for files that carry no
   * pcurves, and accept a body only if EVERY face meshed. **A part with one face
   * missing is not a part with a hole; it is a wrong shape shown confidently**,
   * and this reader spent a day establishing that a wrong answer costs more than
   * an absent one.
   *
   * ⚠ Distinct from `nothingMeshed`, and a consumer acting on either alone
   * should be right: that one means the file yielded no geometry at all, this
   * one means it yielded most of a body and most of a body is not a body. The
   * counts in the report stay honest either way — `facesMeshed` says how many
   * really were built.
   */
  "step.lost.incompleteBodyWithheld",
  /**
   * ⚠⚠ **Geometry the file carries OUTSIDE every body, which this reader does
   * not import** — the items of a `GEOMETRIC_CURVE_SET` or `GEOMETRIC_SET`
   * (a wireframe, construction curves and points, a surface set) or an edge-
   * or shell-based wireframe model.
   *
   * ⚠ Measured 2026-09-23 on NIST's `NACA_airfoil.stp`, before this
   * existed: **`ok: true`, zero solids, zero curves and an EMPTY `lost`** — for
   * a file whose whole content is a wireframe of eleven curves and six points.
   * `curves` holds edge geometry only (`recoverCurves` walks `EDGE_CURVE`), so
   * nothing in the report distinguished that file from an empty one. The
   * NIST `nist-ftc-06` fixture carries 107 such items beside its B-rep and
   * they were dropped just as silently.
   *
   * ⚠ Not pushed for a file that is genuinely empty — `ebox.stp` is
   * a `SHAPE_REPRESENTATION` with no items — because nothing was lost there.
   */
  "step.lost.looseGeometry",
] as const;

export type LostKey = (typeof LOST_KEYS)[number];

/**
 * ⚠⚠⚠ **Loss keys this reader once emitted and deliberately retired.**
 *
 * The same contract as `RETIRED_REFUSAL_KEYS`, and for the same reason: a
 * consumer that maps a key has no way to tell *retired upstream* from *my
 * install did nothing*, and those need opposite responses.
 *
 * ⚠⚠ This family is the one that has already rotted. `step.lost.unitNotApplied`
 * was **deleted rather than recorded** when units began being applied, and the
 * only trace is a sentence in `ImportReport.lengthUnit`'s comment. Draft mapped
 * it in `importFormats.ts` *after* the deletion, and the guard over that mapping
 * reads only Draft's own files, so it stayed green over a mapping with no
 * subject. **Deleting a name does not delete the consumers who map it.**
 *
 * ⚠ Entries are never removed. The point is answering about versions older than
 * this one, which is exactly when the answer is not obvious.
 *
 * ⚠⚠⚠ **Same trap as `RETIRED_REFUSAL_KEYS`**: a retired key's literal string is
 * in this file by necessity, so grepping the TEXT reports it live. Read these as
 * DATA — `lossKeyStatus` answers directly.
 */
export const RETIRED_LOSS_KEYS: readonly {
  readonly key: string;
  readonly since: string;
  readonly why: string;
}[] = [
  {
    key: "step.lost.unitNotApplied",
    since: "2026-09-06",
    why: "The reader used to report a file's length unit without applying it, and this named that loss. Units are applied now — every coordinate, tolerance, floor and deviation on the report is in millimetres regardless of what the file says — so nothing can emit it. Recorded here in 2026-09-19 from the note left in ImportReport.lengthUnit, which is the only place the deletion survived.",
  },
];

/**
 * How many of a mesh's edges are not shared by exactly two triangles.
 *
 * Zero means watertight. ⚠ Edges are identified by the POSITIONS of their ends
 * rather than by vertex index, because a mesh may hold two indices for one point
 * — a seam, or a pole evaluated twice — and those are the same edge.
 *
 * ⚠ Exported for its own test rather than for callers: a check that only ever
 * runs on real files is a check nobody has watched fail.
 */
export function unsharedEdgeCount(mesh: {
  readonly positions: readonly Vec3[];
  readonly triangles: readonly (readonly [number, number, number])[];
}): number {
  const id = new Map<string, number>();
  const at = new Int32Array(mesh.positions.length);
  for (let i = 0; i < mesh.positions.length; i++) {
    const p = mesh.positions[i];
    const k = `${p.x},${p.y},${p.z}`;
    let n = id.get(k);
    if (n === undefined) {
      n = id.size;
      id.set(k, n);
    }
    at[i] = n;
  }
  const STRIDE = 2 ** 26;
  const uses = new Map<number, number>();
  for (const [a, b, c] of mesh.triangles) {
    const p = at[a];
    const q = at[b];
    const r = at[c];
    // A triangle collapsed to a line or a point has no edges to share.
    if (p === q || q === r || r === p) continue;
    for (const [x, y] of [[p, q], [q, r], [r, p]] as const) {
      const key = x < y ? x * STRIDE + y : y * STRIDE + x;
      uses.set(key, (uses.get(key) ?? 0) + 1);
    }
  }
  let unshared = 0;
  for (const n of uses.values()) if (n !== 2) unshared++;
  return unshared;
}

export interface ImportReport {
  /**
   * What the file said its lengths were in.
   *
   * ⚠⚠ **Metadata, not a frame for the numbers beside it.** Coordinates, the
   * tolerance, the representation floor, the stated uncertainty and the worst
   * deviation on this report are all in MILLIMETRES regardless of what this
   * says. It used to be the other way round — reported and never applied — and
   * `step.lost.unitNotApplied` is deleted rather than left as dead vocabulary,
   * because nothing can emit it now.
   */
  readonly lengthUnit: LengthUnit;
  /** The file's own `distance_accuracy_value`, in file units, or null. */
  readonly statedUncertainty: number | null;
  /** What the import actually worked at: the caller's, coarsened by the file's. */
  readonly tolerance: Tolerance;
  /**
   * ⚠ Set when the model's own coordinates could not express the tolerance
   * asked for, and it was coarsened to what a double resolves there. Null when
   * the request was representable. A site plan at 1e9 cannot be worked at 1e-7
   * however firmly the file states it.
   */
  readonly representationFloor: number | null;
  /** Closed solids. */
  readonly solids: number;
  /** Open shells — geometry with no inside. See `ImportedSolid.closed`. */
  readonly openShells: number;
  /**
   * Solids the file declared closed whose mesh is not watertight.
   *
   * ⚠ Zero on every fixture in this repository, and that is a statement about
   * the corpus rather than about the reader — see `tools/closed-flag-audit.mjs`.
   * The count exists so a user's file gets the scrutiny our fixtures get.
   */
  readonly closedShellsWithCracks: number;
  readonly facesMeshed: number;
  readonly facesRefused: number;
  /** Every distinct reason a face was refused, with a count and one example id. */
  readonly refusals: readonly {
    readonly key: string;
    readonly count: number;
    readonly example: Refusal;
  }[];
  readonly curvesRecovered: number;
  /**
   * The largest measured distance between a surface and the triangles standing
   * in for it. **This is the "by how much" the loss report asks for.**
   */
  readonly worstSurfaceDeviation: number;
  /**
   * ⚠⚠ **The largest distance found between a face's BOUNDARY POLYLINE and the
   * curve it stands for.** A different question from the line above, and until
   * this existed nothing asked it.
   *
   * `worstSurfaceDeviation` measures triangles against the SURFACE. A boundary
   * chord that cuts a corner stays close to the surface while missing the true
   * EDGE — so a face can meet its tolerance over an outline that does not
   * follow its own trim curve, and the report would agree it had been met.
   *
   * ⚠ What keeps this small today is the curve path's own bound, which is a
   * margin nobody had measured and which an allocation of the tolerance budget
   * would spend. **Loosen that without this number and the guarantee leaves
   * with no instrument watching.**
   *
   * ⚠ Sampled, so it is a LOWER bound: it can miss a violation and cannot
   * invent one. A non-zero figure above the tolerance is real.
   */
  readonly worstEdgeDeviation: number;
  readonly metRequestedTolerance: boolean;
  /**
   * How many faces stopped refining because nothing was left that refinement
   * was allowed to split.
   *
   * ⚠⚠ Non-zero with `metRequestedTolerance: false` means asking for a finer
   * tolerance will NOT help — those faces are limited by the coarseness of
   * their own boundary, not by how hard the refiner tried. Without this the two
   * causes are indistinguishable from the report, and the obvious response to a
   * missed tolerance is the one that cannot work.
   *
   * ⚠ This flag existed inside `refineFace` from the day it was written and
   * reached NOBODY — computed, returned on `RefinedFace`, and read by no code,
   * test, tool or document. Found by auditing for the shape Draft's session
   * reported in their own `sampleBSplineWithin`, which is the only reason it
   * was found at all: it is invisible from inside the file that computes it.
   *
   * ⚠⚠ **AND IT IS INERT TODAY. Measured, not assumed** — every fixture at
   * four tolerances, 2026-09-05: **non-zero in 0 of 44 imports**, including the
   * two that missed the requested tolerance. Those two missed for a different
   * reason (the iteration cap), which is precisely the distinction this field
   * exists to draw, and it has never once had to draw it.
   *
   * What would make it fire: a face whose over-tolerance triangles have only
   * BOUNDARY edges, so refinement has nothing it is allowed to split. A
   * triangular face on a strongly curved surface is the shape — all three edges
   * on the boundary, no interior edge to bisect. None of the eleven fixtures
   * has one, and nine of them came from the same preprocessor.
   *
   * ⚠ Recorded rather than removed, and the reason is Draft's: *consuming a
   * signal that cannot currently fire is still right, because the alternative
   * is discarding what is offered and rediscovering its absence later — which
   * is exactly how it came to be missing.* `test/step/boundaryLimited.test.ts`
   * pins the measurement so that the day it fires, somebody sees it.
   */
  readonly facesBoundaryLimited: number;
  /** String control directives this reader could not decode — see `token.ts`. */
  readonly undecodedStringEscapes: readonly string[];
  /** Plain statements of what a mesh cannot carry, for a caller to show verbatim. */
  readonly lost: readonly LostKey[];
}

export interface StepImport {
  readonly solids: readonly ImportedSolid[];
  /** Every distinct edge geometry in the file, exactly as the file states it. */
  readonly curves: readonly { readonly id: number; readonly curve: StepCurve }[];
  readonly report: ImportReport;
}

/**
 * The largest coordinate magnitude anywhere in the file.
 *
 * ⚠ Read from the TEXT rather than from parsed geometry, because the floor has
 * to be known before any geometry is built with it. Only 3-component points
 * count: a two-component CARTESIAN_POINT is a parameter-space position on a
 * pcurve and its magnitude says nothing about where the model sits.
 */
function coordinateExtent(file: StepFile): number {
  let worst = 0;
  for (const inst of instancesOf(file, "CARTESIAN_POINT")) {
    for (const record of inst.records) {
      if (record.name !== "CARTESIAN_POINT") continue;
      const list = record.params[1];
      if (list === undefined || list.kind !== "list" || list.items.length !== 3) continue;
      for (const item of list.items) {
        if (item.kind === "real" || item.kind === "integer") worst = Math.max(worst, Math.abs(item.value));
      }
    }
  }
  return worst;
}

/**
 * Read a STEP file into solids.
 *
 * ⚠⚠ **`tol.tessellation` is a decision about TIME, and here is the price.**
 * Measured on NIST's 144-face part:
 *
 *     tessellation 0.05    import    400 ms
 *     tessellation 1e-6    import 19,642 ms      ⚠ 49×
 *
 * The mesher is doing exactly what it was asked; nothing is wrong at either
 * figure. But a caller lowering this for a smoother import is buying seconds
 * per part, and the number is not obvious from the parameter's name.
 *
 * ⚠ Stated here rather than warned about at runtime, because a warning would
 * reach the wrong reader: this value arrives as a constant from the calling
 * application, so a drafter cannot choose it and a developer lowering it will
 * not see the warning. Draft's PM's distinction, and it is the right one.
 *
 * ⚠ `test/step/fineTolerance.test.ts` carries the other half — below about
 * `5e-4` a single fixture takes 10–20 seconds, which is why the full
 * cross-tolerance sweep lives in `tools/step/sweep-tolerance.mjs` and not in
 * the gate.
 */
/**
 * Options a caller may set that `readContext` cannot read out of the file.
 *
 * ⚠⚠ `importStep` builds its own `StepContext`, so a field on that type is
 * reachable only by callers who assemble one themselves — which is nobody
 * outside this repository. `loops` and `triangleBudget` have both been settable
 * *in principle* and unreachable *in practice* for exactly that reason; adding
 * a fourth of those would have been building the option and not delivering it,
 * twice in one day.
 *
 * ⚠ Only `partialBodies` is lifted here, because only it was asked for. The
 * other two remain unreachable and that is a known gap, not an oversight.
 */
export interface StepImportOptions {
  readonly partialBodies?: "withhold" | "deliver";
  /**
   * Where a face's trimming loop comes from. See `StepContext.loops`.
   *
   * ⚠⚠ Lifted here the moment a fourth mode existed. `loops` had been settable
   * in principle and unreachable in practice since it was written, and adding
   * `"fromFileUnlessUnusable"` without this would have been the third option
   * built and not delivered in one day — after `shellDefects` shipped with no
   * caller, and after this interface was created for exactly that reason.
   */
  readonly loops?: StepContext["loops"];
}

export function importStep(
  text: string,
  tol: Tolerance,
  options?: StepImportOptions,
): Result<StepImport> {
  const parsed = parseStepFile(text);
  if (!parsed.ok) return parsed;
  return importStepFile(parsed.value, tol, options);
}

/**
 * `importStep` for a file already parsed with `parseStepFile` — so a caller
 * that also reads faces with `meshFace` or `readFaceRings` parses once.
 *
 * ⚠ It saves the PARSE only. `importStep` coarsens the tolerance (the file's
 * stated accuracy, the representation floor) and converts to millimetres, so
 * its meshes are not the ones `meshFace` makes at the file's own tolerance in
 * file units; a caller wanting both still meshes both.
 *
 * ⚠ The file is read, never written: `StepFile` is readonly throughout, and
 * the same value may be passed here and to `meshFace` in either order.
 * `importStep(text)` is exactly `parseStepFile(text)` followed by this.
 */
export function importStepFile(
  file: StepFile,
  tol: Tolerance,
  options?: StepImportOptions,
): Result<StepImport> {
  const read = readContext(file, tol);
  if (!read.ok) return read;
  /**
   * ⚠ Kept in the `{ ok, value }` shape the rest of this function reads, rather
   * than re-wrapping with `ok()`: a fresh `Result` loses the narrowing that the
   * `if (!read.ok) return` above established, and every `context.value` below
   * would stop compiling.
   */
  const context = {
    ok: true as const,
    value: {
      ...read.value,
      ...(options?.partialBodies === undefined ? {} : { partialBodies: options.partialBodies }),
      ...(options?.loops === undefined ? {} : { loops: options.loops }),
    },
  };

  /**
   * ⚠⚠ **A third floor under the tolerance: what the COORDINATES can express.**
   *
   * The tolerance model already coarsens the caller's tolerance by the file's own stated
   * accuracy, because a file built at 1e-4 cannot be interrogated at 1e-9. The
   * same argument applies to the numbers themselves. A double holds a
   * coordinate near 1e9 to about 1.2e-7, so asking for 1e-7 there is asking to
   * distinguish differences the file cannot express — and vertices that ought
   * to coincide stop being recognised as coincident.
   *
   * Measured, before this existed, on a model translated to 1e9:
   *
   *     i.step   188 triangles -> ZERO, volume 5582 -> 0, and ok: true
   *     h.step  5180 triangles -> 150, volume 3004 -> 110.7 (96% wrong)
   *     e.step  1362 triangles -> 4,   volume 7089 -> 5558 (21.6% wrong)
   *
   * With the tolerance coarsened to the representable floor, all three return
   * their original meshes and volumes. ⚠ A supplier's site plan sits at these
   * coordinates as a matter of course, and the STEP files themselves state
   * 1e-7 as their accuracy — so this is the ordinary case, not an extreme one.
   *
   * ⚠ Coarsened and REPORTED rather than refused. The geometry is fine and the
   * request was merely finer than the arithmetic; the rule is to say so, and
   * `report.representationFloor` is where it says it.
   */
  /**
   * ⚠⚠ **The caller's tolerance is in MILLIMETRES; the file's numbers are not.**
   *
   * Everything below works in the file's own unit, because that is what the
   * entities contain — so the tolerance is converted INTO file units here and
   * every length is converted back out at the end. The alternative, scaling at
   * `readPoint`, would touch every call site and still leave the tolerance
   * comparison in whichever frame the file chose.
   *
   * ⚠ Measured before this existed: `h.step` and an inch-declared twin of the
   * same geometry returned **identical** meshes — 4,456 triangles, worst
   * 4.958e-2 — with `metRequestedTolerance: true` for both. A caller asking for
   * 0.05 got 0.05 INCHES, 25.4× coarser than intended, and the report agreed it
   * had been met.
   *
   * ⚠⚠ Draft's session decided it, and the argument is two files rather than
   * one: *"everything in file units" is coherent exactly as long as a caller
   * handles one file at a time. The moment somebody imports an inch STEP and a
   * millimetre STEP into one assembly they must convert anyway — and now they
   * are doing it at the least informed point in the system.* The middle
   * position, where the number is in one frame and the flag describing it is in
   * another, is the one thing not to ship.
   */
  const perUnit = context.value.lengthUnit.millimetres;
  // ⚠ `readContext` now returns the tolerance already in the file's units — see
  // the note there for why the conversion moved. `asked` is the CALLER's
  // request, which is what `metRequestedTolerance` has to be measured against
  // and is this function's own parameter rather than anything derived.
  const asked = tol;
  let working = context.value.tolerance;

  const extent = coordinateExtent(file);
  const floor = extent === 0 ? 0 : 2 ** (Math.floor(Math.log2(extent)) - 52) * 8;
  /**
   * ⚠ Remembered BEFORE the coarsening, because the report has to say whether
   * the floor bit — and after coarsening `working.modelling` IS the floor, so
   * comparing against it is always false. I made exactly that mistake adding
   * the unit conversion; `invariance.test.ts` caught it as
   * `representationFloor` coming back null where it should name a number.
   *
   * ⚠⚠ It surfaced as *"actual value must be number or bigint, received
   * object"* — because `typeof null === "object"`. A null wearing the error
   * message of a wrong type is the same shape as everything else this week: the
   * failure was real and the description pointed elsewhere.
   */
  const requestedInFileUnits = working.modelling;
  if (floor > working.modelling) {
    const coarsened = tolerance(floor, working.tessellation);
    if (coarsened.ok) working = coarsened.value;
  }

  const solids: ImportedSolid[] = [];
  const refusalCounts = new Map<string, { count: number; example: Refusal }>();
  let facesMeshed = 0;
  let facesBoundaryLimited = 0;
  let facesRefused = 0;
  let worst = 0;
  let worstEdge = 0;

  for (const body of bodiesOf(file)) {
    const solid = importSolid(file, body, { ...context.value, tolerance: working });
    if (!solid.ok) return solid;
    /**
     * ⚠⚠ **A body arrives WHOLE or not at all** — the ruling of 2026-09-06.
     *
     * A solid with any refused face carries no mesh. **A part with one face
     * missing is not a part with a hole in it; it is a wrong shape shown
     * confidently**, and a drafter shown 96% of a bracket concludes the file is
     * damaged rather than that this reader is incomplete.
     *
     * ⚠ The COUNTS are untouched. `facesMeshed` still says how many really were
     * built, `facesRefused` how many were not, and `step.lost.
     * incompleteBodyWithheld` says the body was held back — three facts that a
     * consumer can act on separately. Withholding the mesh while lying about the
     * count would be the same failure one level down.
     *
     * ⚠⚠ **A safety claim that was measured, and is now REFUTED.** It read:
     * *across 80 imports — every fixture at τ = 0.5, 0.05, 0.005 and 0.0005 —
     * not one ships a partial body. Files with refusals refuse every face, so
     * this cannot take geometry from anything that had it.* That was true of
     * the corpus it was measured on, and the corpus was twenty-two files of
     * which twenty came from one exporter.
     *
     * ⚠⚠⚠ **2026-09-19, the first file from another writer refutes it.**
     * `Schenkel.stp` meshes **384** faces
     * and refuses **25** — so this branch now throws away 94% of a body that
     * read perfectly well. Four operating points across one writer is not four
     * operating points. The behaviour is unchanged pending a decision, because
     * shipping a body with 25 invisible holes is not obviously better, but the
     * claim that nothing reaches here must not stand while it is false.
     *
     * ⚠ `faceSpans` is emptied with the mesh. It describes triangle RANGES,
     * so leaving it behind would hand back 384 spans indexing an array with
     * nothing in it — which is what the spread did, silently, for one commit.
     *
     * ⚠⚠ `StepContext.partialBodies: "deliver"` skips the withholding. The
     * default is unchanged and the ruling stands; the option exists because
     * this branch's own evidence went stale for thirteen days and nothing
     * could see past it without a source edit. `step.lost.incompleteBodyWithheld`
     * is pushed only when a body really was withheld: the key names an action,
     * and a caller who opted in learns the body is short from
     * `step.lost.refusedFaces` instead.
     */
    const whole =
      solid.value.facesRefused.length === 0 || context.value.partialBodies === "deliver"
        ? solid.value
        : {
            ...solid.value,
            mesh: { positions: [], triangles: [] },
            faceSpans: [],
            defects: [],
          };
    solids.push(whole);
    facesMeshed += solid.value.facesMeshed;
    facesBoundaryLimited += solid.value.facesBoundaryLimited;
    facesRefused += solid.value.facesRefused.length;
    worst = Math.max(worst, solid.value.worstDeviation);
    worstEdge = Math.max(worstEdge, solid.value.worstEdgeDeviation);
    for (const { refusal } of solid.value.facesRefused) {
      const seen = refusalCounts.get(refusal.key);
      if (seen === undefined) refusalCounts.set(refusal.key, { count: 1, example: refusal });
      else seen.count++;
    }
  }

  const curves = recoverCurves(file, context.value);

  /**
   * ⚠⚠ **Derived, where `closed` is declared** — and the two are separate facts.
   *
   * `closed` comes from `recordNamed(shell, "CLOSED_SHELL")`: it is what the
   * FILE asserts. This counts what the MESH is. When they disagree the file
   * promised an inside that this reader could not build, and since `closed`
   * decides whether a volume is meaningful, saying nothing would ship a
   * confident wrong number.
   *
   * ⚠ Keyed on POSITION, not on vertex index. A seam carries two indices for
   * one point — that is exactly how the untrimmed torus imported with 114 edges
   * used once — so an index-keyed count would report cracks that welding
   * removes, and miss none that it does not.
   *
   * ⚠ Positions are welded once into a numeric id, then edges counted with
   * numeric keys, so this is two linear passes rather than a string key per
   * edge. Same shape as `test/step/watertight.test.ts` asserts on fixtures; the
   * point of having it here is the files that are not fixtures.
   */
  const crackedClosedShells = solids.filter((s) => s.closed && unsharedEdgeCount(s.mesh) > 0).length;

  const lost: LostKey[] = [];
  if (solids.length > 0) {
    lost.push("step.lost.parametricHistory");
    lost.push("step.lost.exactSurfaces");
  }
  if (solids.some((s) => !s.closed)) lost.push("step.lost.openShellHasNoVolume");
  if (facesRefused > 0) lost.push("step.lost.refusedFaces");
  // ⚠ Both, when everything refused: `refusedFaces` says faces were lost and
  // this says nothing survived. A consumer acting on either alone is right.
  if (facesRefused > 0 && facesMeshed === 0) lost.push("step.lost.nothingMeshed");
  /**
   * ⚠ Some but not all: the body is withheld. `nothingMeshed` covers
   * none-at-all.
   *
   * ⚠⚠⚠ **Gated on the option, because the key names an ACTION.** Under
   * `partialBodies: "deliver"` nothing is withheld, and pushing a key called
   * `incompleteBodyWithheld` would report something that did not happen — the
   * exact failure this file already warns about one level down, where
   * *"withholding the mesh while lying about the count would be the same
   * failure one level down"*. A caller who opted in still learns the body is
   * short from `step.lost.refusedFaces`, which is pushed above regardless.
   */
  if (facesRefused > 0 && facesMeshed > 0 && context.value.partialBodies === "withhold") {
    lost.push("step.lost.incompleteBodyWithheld");
  }
  if (crackedClosedShells > 0) lost.push("step.lost.closedShellHasCracks");
  if (carriesLooseGeometry(file)) lost.push("step.lost.looseGeometry");

  /**
   * ⚠⚠ **Out of file units and into millimetres — every length, once, here.**
   *
   * Coordinates, the tolerance actually worked at, the representation floor, the
   * file's stated uncertainty and the worst deviation are all in the file's own
   * unit above this line and all in millimetres below it. Doing it in one place
   * is the point: a conversion applied to the geometry but not to the figure
   * DESCRIBING the geometry is the exact defect this replaces.
   *
   * ⚠ `lengthUnit` stays on the report as metadata. It is genuinely useful — it
   * says what the file said — and it no longer describes the numbers beside it.
   */
  const toMm = (n: number): number => n * perUnit;
  /**
   * ⚠⚠⚠ **EXHAUSTIVE, with no spread, and `worstEdgeDeviation` is why.**
   *
   * This was `{ ...sd, mesh, worstDeviation }` — a WHITELIST of the two length
   * fields that existed when it was written. A spread carries every other field
   * through untouched, so a length added to `ImportedSolid` later travels in the
   * file's units past a block whose whole job is units, and nothing anywhere
   * disagrees. That is not hypothetical: it happened.
   *
   * ⚠⚠ **Measured 2026-09-10 at `0620fbe`, on the inch twin of `i.step`:**
   *
   *     solid.worstDeviation        5.933820e-1    millimetres
   *     solid.worstEdgeDeviation    2.334630e-2    ⚠ FILE UNITS
   *     report.worstEdgeDeviation   5.929961e-1    millimetres
   *
   * **Two adjacent fields measuring the same kind of quantity in two frames**,
   * and the third is the SAME NAME as the second in the other one — while
   * `ImportedSolid.worstEdgeDeviation`'s own doc comment said *"see
   * `ImportReport.worstEdgeDeviation`"*, pointing the reader at a definition in
   * the unit it is not in.
   *
   * ⚠ Corroborated from the opposite direction rather than by one reading:
   * `report.worstEdgeDeviation` is `toMm(max over solids)`, so the two must
   * stand at exactly `perUnit`. They did — `2.334630e-2 x 25.4 = 5.929961e-1`
   * on `i.step` and `4.689634e-2 x 25.4 = 1.191167e+0` on `h.step`, exact. A
   * ratio that landed near 25.4 would have been a coincidence worth doubting;
   * one that lands ON it is the conversion, missing.
   *
   * ⚠ **Invisible to the whole suite, because nothing reads it.** Every test in
   * `test/step/` takes `report.worstEdgeDeviation`; the per-solid field is
   * produced and never consumed, so it was wrong from the commit that added it.
   *
   * ⚠⚠ Listing every member is what makes the NEXT one safe: a field added to
   * `ImportedSolid` fails to compile here until somebody states its frame,
   * exactly as `scaleStepSurface` refuses a ninth surface kind.
   *
   * ⚠⚠⚠ **`faces`, `edges` and `edgesRefused` STAY IN FILE UNITS, and that is
   * a known mixed frame — deliberately NOT resolved here.** Which way `importStep` unifies is a cross-repository decision:
   * Draft compensates for today's split by converting the body mesh back into
   * file units, so a change on this side alone puts a mesh 25.4x wrong on a
   * path where nothing refuses. Named per field so the split is a statement
   * rather than an omission.
   */
  const scaledSolids: ImportedSolid[] =
    perUnit === 1
      ? solids
      : solids.map(
          (sd): ImportedSolid => ({
            id: sd.id,
            closed: sd.closed,
            name: sd.name,
            ...withoutCollapsed(
              sd.mesh.positions.map((p) => v3(p.x * perUnit, p.y * perUnit, p.z * perUnit)),
              sd.mesh.triangles,
              sd.faceSpans,
            ),
            // ⚠ Filled in after this map — see `describeDefects`.
            defects: sd.defects,
            facesMeshed: sd.facesMeshed,
            facesBoundaryLimited: sd.facesBoundaryLimited,
            facesRefused: sd.facesRefused,
            // ⚠ FILE UNITS. See the block comment above.
            edges: sd.edges,
            edgesRefused: sd.edgesRefused,
            // Counts, not lengths.
            rings: sd.rings,
            vertices: sd.vertices,
            // ⚠ FILE UNITS. See the block comment above.
            faces: sd.faces,
            worstDeviation: toMm(sd.worstDeviation),
            // ⚠⚠ FIXED 2026-09-10. Millimetres, like `worstDeviation` above it
            // and like `report.worstEdgeDeviation`, which is this figure's
            // maximum across solids.
            worstEdgeDeviation: toMm(sd.worstEdgeDeviation),
          }),
        );

  /**
   * Describe the defects of any body that says it is closed and is not.
   *
   * ⚠⚠ **Run here, on the SCALED solids, and nowhere else.** The distances are
   * lengths, so computing them before unit conversion would leave a second
   * frame to remember — the mistake `step.lost.unitNotApplied` is named after.
   *
   * ⚠ Gated on the same condition as `crackedClosedShells`, so the count and
   * the description cannot disagree. Cost on a healthy import is one extra
   * watertightness scan per closed body and nothing else: the describing pass
   * runs only where that scan already said something is wrong, which on every
   * fixture in this repository is never.
   */
  const described: ImportedSolid[] = scaledSolids.map((sd) => {
    if (!sd.closed || unsharedEdgeCount(sd.mesh) === 0) return sd;
    const spans = sd.faceSpans;
    return {
      ...sd,
      defects: shellDefects(sd.mesh, (t) => {
        // Ranges are contiguous and in order, so a scan is enough; bodies have
        // faces in the tens, not the millions.
        for (const sp of spans) if (t >= sp.from && t < sp.from + sp.count) return sp.id;
        return undefined;
      }),
    };
  });

  return ok({
    solids: described,
    curves,
    report: {
      lengthUnit: context.value.lengthUnit,
      statedUncertainty:
        context.value.statedUncertainty === null ? null : toMm(context.value.statedUncertainty),
      representationFloor: floor > requestedInFileUnits ? toMm(floor) : null,
      // ⚠ What was ACTUALLY worked at, including the representation floor —
      // not what was asked for. A report that echoes the request is a report
      // that cannot tell you the request was not met. ⚠⚠ In millimetres, like
      // the request: `working` is in file units above and is converted here.
      tolerance: (() => {
        if (perUnit === 1) return working;
        const back = tolerance(toMm(working.modelling), toMm(working.tessellation));
        return back.ok ? back.value : working;
      })(),
      solids: solids.filter((s) => s.closed).length,
      openShells: solids.filter((s) => !s.closed).length,
      closedShellsWithCracks: crackedClosedShells,
      facesMeshed,
      facesRefused,
      refusals: [...refusalCounts].map(([key, v]) => ({ key, count: v.count, example: v.example })),
      curvesRecovered: curves.length,
      worstSurfaceDeviation: toMm(worst),
      worstEdgeDeviation: toMm(worstEdge),
      // ⚠ Both sides in millimetres now. Before the conversion this compared a
      // file-unit deviation against a millimetre request and said `true`.
      metRequestedTolerance: toMm(worst) <= asked.tessellation,
      facesBoundaryLimited,
      undecodedStringEscapes: [...new Set(file.undecodedStringEscapes.map((e) => e.escape))],
      lost,
    },
  });
}

/**
 * One solid.
 *
 * ⚠ **A face that cannot be meshed is recorded, not fatal.** This is the one
 * place in the package where a refusal is collected rather than returned, and
 * the reason is the tier: a supplier assembly with one `SURFACE_OF_REVOLUTION`
 * among four hundred planes is not a file to reject — it is a file with one
 * hole in it, and saying which hole is more useful than saying no. The refusal
 * keeps its key and its parameters and travels into the report intact, so
 * "unsupported" never degrades into "missing".
 */
/** One body to mesh: a shell, and whether it bounds a volume. */
interface Body {
  /** The entity the report should name — the solid, or the shell itself. */
  readonly id: number;
  readonly shell: StepInstance;
  readonly closed: boolean;
  readonly name: string;
}

/**
 * Every body in the file — closed solids AND open shells.
 *
 * ⚠ `MANIFOLD_SOLID_BREP` is not the only way a file states geometry, and
 * treating it as though it were loses whole bodies in silence. A
 * `SHELL_BASED_SURFACE_MODEL` carries a set of shells that may be open; that is
 * how a sheet body, an imported surface or a lone exported face arrives, and it
 * is ordinary in files this project did not write.
 */
function bodiesOf(file: StepFile): Body[] {
  const out: Body[] = [];

  for (const brep of instancesOf(file, "MANIFOLD_SOLID_BREP")) {
    const record = recordNamed(brep, "MANIFOLD_SOLID_BREP")!;
    const shellId = refAt(brep, record, 1);
    if (!shellId.ok) continue;
    const shell = file.instances.get(shellId.value);
    if (shell === undefined) continue;
    const name = stringAt(brep, record, 0);
    out.push({
      id: brep.id,
      shell,
      closed: recordNamed(shell, "CLOSED_SHELL") !== null,
      name: name.ok ? name.value : "",
    });
  }

  for (const model of instancesOf(file, "SHELL_BASED_SURFACE_MODEL")) {
    const record = recordNamed(model, "SHELL_BASED_SURFACE_MODEL")!;
    const shellIds = refListAt(model, record, 1);
    if (!shellIds.ok) continue;
    const name = stringAt(model, record, 0);
    for (const id of shellIds.value) {
      const shell = file.instances.get(id);
      if (shell === undefined) continue;
      out.push({
        id,
        shell,
        closed: recordNamed(shell, "CLOSED_SHELL") !== null,
        name: name.ok ? name.value : "",
      });
    }
  }

  return out;
}


/**
 * The edges of one shell, with the two faces each separates.
 *
 * ⚠⚠ **Adjacency is DERIVED from `ORIENTED_EDGE` references rather than declared
 * anywhere** — an edge shared by two faces appears in both their `EDGE_LOOP`s
 * pointing at the same `EDGE_CURVE`. Measured across all 17 fixtures before this
 * was written: every declared `EDGE_CURVE` is found and used exactly twice, with
 * zero orphans, on 16 of them. The seventeenth is `h.step`, whose four
 * singly-used edges are an OPEN SHELL's boundary — which agrees with the
 * `closed` flag computed by a different route entirely.
 *
 * ⚠ So an edge not used exactly twice is refused rather than kept: once is a
 * boundary and three times is non-manifold, and a rolling ball has no dihedral
 * to roll into in either case.
 */
function readEdges(
  file: StepFile,
  faceIds: readonly number[],
  context: StepContext,
): {
  readonly edges: ImportedEdge[];
  readonly refused: { id: number; refusal: Refusal }[];
} {
  const uses = new Map<number, number[]>();
  for (const faceId of faceIds) {
    const face = file.instances.get(faceId);
    const fr = face ? (recordNamed(face, "ADVANCED_FACE") ?? recordNamed(face, "FACE_SURFACE")) : null;
    if (!face || !fr) continue;
    const bounds = refListAt(face, fr, 1);
    if (!bounds.ok) continue;
    for (const boundId of bounds.value) {
      const bound = file.instances.get(boundId);
      const br = bound
        ? (recordNamed(bound, "FACE_OUTER_BOUND") ?? recordNamed(bound, "FACE_BOUND"))
        : null;
      if (!bound || !br) continue;
      const loopId = refAt(bound, br, 1);
      if (!loopId.ok) continue;
      const loop = file.instances.get(loopId.value);
      const lr = loop ? recordNamed(loop, "EDGE_LOOP") : null;
      if (!loop || !lr) continue;
      const oriented = refListAt(loop, lr, 1);
      if (!oriented.ok) continue;
      for (const orientedId of oriented.value) {
        const o = file.instances.get(orientedId);
        const or = o ? recordNamed(o, "ORIENTED_EDGE") : null;
        if (!o || !or) continue;
        const edgeId = refAt(o, or, 3);
        if (!edgeId.ok) continue;
        const at = uses.get(edgeId.value) ?? [];
        at.push(faceId);
        uses.set(edgeId.value, at);
      }
    }
  }

  const edges: ImportedEdge[] = [];
  const refused: { id: number; refusal: Refusal }[] = [];
  for (const [edgeId, faces] of uses) {
    const inst = file.instances.get(edgeId);
    const er = inst ? recordNamed(inst, "EDGE_CURVE") : null;
    if (!inst || !er) {
      const why = refuse("geometry.refuse.stepUnsupportedTopology", {
        entity: inst === undefined ? "missing" : nameOf(inst),
        id: String(edgeId),
      });
      if (!why.ok) refused.push({ id: edgeId, refusal: why.refusal });
      continue;
    }
    if (faces.length !== 2) {
      const why = refuse("geometry.refuse.stepEdgeNotManifold", {
        id: String(edgeId),
        uses: num(faces.length),
      });
      if (!why.ok) refused.push({ id: edgeId, refusal: why.refusal });
      continue;
    }
    const start = refAt(inst, er, 1);
    const end = refAt(inst, er, 2);
    const geometryId = refAt(inst, er, 3);
    if (!geometryId.ok) {
      refused.push({ id: edgeId, refusal: geometryId.refusal });
      continue;
    }
    const curve = readCurve(file, geometryId.value, context);
    if (!curve.ok) {
      refused.push({ id: edgeId, refusal: curve.refusal });
      continue;
    }
    const at = (vertexId: number): Vec3 | null => {
      const vertex = file.instances.get(vertexId);
      const vr = vertex ? recordNamed(vertex, "VERTEX_POINT") : null;
      if (!vertex || !vr) return null;
      const pointId = refAt(vertex, vr, 1);
      if (!pointId.ok) return null;
      const point = readPoint(file, pointId.value);
      return point.ok ? point.value : null;
    };
    const from = start.ok ? at(start.value) : null;
    const to = end.ok ? at(end.value) : null;
    if (from === null || to === null) {
      // ⚠ An edge whose ends cannot be located has no extent, and every
      // quantity computed on it would be a guess with a plausible magnitude.
      refused.push({
        id: edgeId,
        refusal: { key: "geometry.refuse.stepEdgeNotManifold", params: { id: String(edgeId), uses: num(faces.length) } } as Refusal,
      });
      continue;
    }
    edges.push({
      id: edgeId,
      curve: curve.value,
      faces: [faces[0], faces[1]],
      from,
      to,
      // ⚠ A vertex id of −1 where the file gives none: `V − E + F` then counts
      // one vertex rather than silently counting none, and a degenerate edge
      // shows up as a wrong characteristic instead of a plausible one.
      ends: [start.ok ? start.value : -1, end.ok ? end.value : -1],
    });
  }
  return { edges, refused };
}

function importSolid(
  file: StepFile,
  body: Body,
  context: StepContext,
): Result<ImportedSolid> {
  const brep = body.shell;
  const shellRecord =
    recordNamed(body.shell, "CLOSED_SHELL") ?? recordNamed(body.shell, "OPEN_SHELL");
  if (shellRecord === null) {
    return refuse("geometry.refuse.stepUnsupportedTopology", {
      entity: nameOf(body.shell),
      id: String(body.shell.id),
    });
  }
  const faceIds = refListAt(body.shell, shellRecord, 1);
  if (!faceIds.ok) return faceIds;

  const placement = placementOf(file, brep);
  const meshes: Mesh[] = [];
  const faceSpans: { id: number; from: number; count: number }[] = [];
  let triangleCount = 0;
  const refusals: { id: number; refusal: Refusal }[] = [];
  let worst = 0;
  let worstEdge = 0;
  let boundaryLimited = 0;

  const faces: ImportedFace[] = [];
  for (const faceId of faceIds.value) {
    const meshed = meshFace(file, faceId, context);
    if (!meshed.ok) {
      refusals.push({ id: faceId, refusal: meshed.refusal });
      continue;
    }
    worst = Math.max(worst, meshed.value.worstDeviation);
    worstEdge = Math.max(worstEdge, meshed.value.worstEdgeDeviation);
    if (meshed.value.boundaryLimited) boundaryLimited++;
    {
      // ⚠ The surface of a face that meshed, kept verbatim. A face that refused
      // contributes nothing here, so `faces.length === facesMeshed` always.
      const face = file.instances.get(faceId);
      const fr = face
        ? (recordNamed(face, "ADVANCED_FACE") ?? recordNamed(face, "FACE_SURFACE"))
        : null;
      const surfaceId = face && fr ? refAt(face, fr, 2) : null;
      if (surfaceId?.ok) {
        const surface = readSurface(file, surfaceId.value, context);
        if (surface.ok) faces.push({ id: faceId, surface: surface.value });
      }
    }
    {
      /**
       * ⚠ Which face each triangle came from, kept as a RANGE rather than a
       * per-triangle array: `concatMeshes` appends in order, so a face owns a
       * contiguous block and two numbers describe it. Without this a defect
       * can be located in space and not attributed to anything a drafter can
       * open — `shellDefects` reports the geometry either way, and the face
       * ids are what make it actionable.
       */
      const placed = placement === null ? meshed.value.mesh : place(meshed.value.mesh, placement);
      faceSpans.push({ id: faceId, from: triangleCount, count: placed.triangles.length });
      triangleCount += placed.triangles.length;
      meshes.push(placed);
    }
  }

  const topology = readEdges(file, faceIds.value, context);

  // ⚠ Rings per face, for the Euler correction — see `rings`. Vertices are
  // gathered here too, because a VERTEX_LOOP names one that no edge does.
  const vertexIds = new Set<number>(topology.edges.flatMap((e) => [...e.ends]));
  let rings = 0;
  for (const faceId of faceIds.value) {
    const face = file.instances.get(faceId);
    const fr = face
      ? (recordNamed(face, "ADVANCED_FACE") ?? recordNamed(face, "FACE_SURFACE"))
      : null;
    if (!face || !fr) continue;
    const bounds = refListAt(face, fr, 1);
    rings += bounds.ok ? bounds.value.length : 1;
    if (!bounds.ok) continue;
    for (const boundId of bounds.value) {
      const bound = file.instances.get(boundId);
      const br = bound
        ? (recordNamed(bound, "FACE_OUTER_BOUND") ?? recordNamed(bound, "FACE_BOUND"))
        : null;
      if (!bound || !br) continue;
      const loopId = refAt(bound, br, 1);
      if (!loopId.ok) continue;
      const loop = file.instances.get(loopId.value);
      const vr = loop ? recordNamed(loop, "VERTEX_LOOP") : null;
      if (!loop || !vr) continue;
      const only = refAt(loop, vr, 1);
      if (only.ok) vertexIds.add(only.value);
    }
  }

  return ok({
    id: body.id,
    closed: body.closed,
    name: body.name,
    mesh: concatMeshes(meshes),
    faceSpans,
    // ⚠ Filled in after unit scaling — see `describeDefects`.
    defects: [],
    facesMeshed: meshes.length,
    facesRefused: refusals,
    edges: topology.edges,
    edgesRefused: topology.refused,
    rings,
    vertices: vertexIds.size,
    faces,
    worstDeviation: worst,
    worstEdgeDeviation: worstEdge,
    facesBoundaryLimited: boundaryLimited,
  });
}

/**
 * The transform that puts a solid where the assembly says it goes.
 *
 * An assembly writes each part in its OWN coordinate system and places it with
 * a `CONTEXT_DEPENDENT_SHAPE_REPRESENTATION` carrying an
 * `ITEM_DEFINED_TRANSFORMATION` between two placements. Ignoring it works
 * perfectly on every file whose transforms happen to be identity — which
 * includes the six fixtures here, and is exactly the reason to read them
 * anyway. A part silently at the origin is the failure this prevents, and it
 * cannot be caught by looking at a file that does not have the problem.
 *
 * Returns `null` when the transform is the identity, so the common case costs
 * nothing and the mesh keeps its own numbers.
 */
function placementOf(
  file: StepFile,
  brep: StepInstance,
): { readonly from: Placement; readonly to: Placement } | null {
  for (const representation of file.instances.values()) {
    if (!isA(representation, "ADVANCED_BREP_SHAPE_REPRESENTATION")) continue;
    const record = recordNamed(representation, "ADVANCED_BREP_SHAPE_REPRESENTATION")!;
    const items = refListAt(representation, record, 1);
    if (!items.ok || !items.value.includes(brep.id)) continue;

    for (const relationship of file.instances.values()) {
      const relation = recordNamed(relationship, "REPRESENTATION_RELATIONSHIP");
      const transformed = recordNamed(relationship, "REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION");
      if (relation === null || transformed === null) continue;
      const repId = refAt(relationship, relation, 2);
      if (!repId.ok || repId.value !== representation.id) continue;

      const transformId = refAt(relationship, transformed, 0);
      if (!transformId.ok) continue;
      const transform = instance(file, transformId.value);
      if (!transform.ok) continue;
      const itemRecord = recordNamed(transform.value, "ITEM_DEFINED_TRANSFORMATION");
      if (itemRecord === null) continue;

      const fromId = refAt(transform.value, itemRecord, 2);
      const toId = refAt(transform.value, itemRecord, 3);
      if (!fromId.ok || !toId.ok) continue;
      const from = readPlacement(file, fromId.value);
      const to = readPlacement(file, toId.value);
      if (!from.ok || !to.ok) continue;
      if (isIdentity(from.value) && isIdentity(to.value)) return null;
      return { from: from.value, to: to.value };
    }
  }
  return null;
}

/**
 * ⚠ Exact, and it is the one exact-equality site where being wrong either way
 * is harmless — which is why it is allowed to be a fast path rather
 * than a judgement.
 *
 * A false NEGATIVE costs an identity transform, and an identity transform is
 * exact: `p − 0` then `dot(p, (1,0,0))` is `p.x` bit for bit. A false POSITIVE
 * needs a frame whose normalised axis rounds to exactly 1 on the diagonal, which
 * bounds the skipped rotation at an ulp. **Neither produces a wrong answer**,
 * so the diagonal-only test is not the incomplete guard it looks like.
 */
const isIdentity = (p: Placement): boolean =>
  p.origin.x === 0 &&
  p.origin.y === 0 &&
  p.origin.z === 0 &&
  p.x.x === 1 &&
  p.y.y === 1 &&
  p.z.z === 1;

/** Re-express a mesh's points from one frame in another. */
function place(mesh: Mesh, frames: { from: Placement; to: Placement }): Mesh {
  const { from, to } = frames;
  const moved: Vec3[] = mesh.positions.map((p) => {
    const local = sub(p, from.origin);
    const a = dot(local, from.x);
    const b = dot(local, from.y);
    const c = dot(local, from.z);
    return add(to.origin, add(add(scale(to.x, a), scale(to.y, b)), scale(to.z, c)));
  });
  return { positions: moved, triangles: mesh.triangles };
}

/**
 * Every edge geometry in the file, read exactly.
 *
 * Distinct by entity id: an edge shared between two faces is one curve, and
 * returning it twice would make a wireframe with every line drawn on top of
 * itself. A curve this tier cannot read is skipped here rather than refused —
 * the same geometry has already been counted, with its reason, wherever a face
 * needed it.
 */
function recoverCurves(
  file: StepFile,
  context: StepContext,
): { id: number; curve: StepCurve }[] {
  const out: { id: number; curve: StepCurve }[] = [];
  const seen = new Set<number>();
  for (const edge of instancesOf(file, "EDGE_CURVE")) {
    const record = recordNamed(edge, "EDGE_CURVE")!;
    const geometryId = refAt(edge, record, 3);
    if (!geometryId.ok || seen.has(geometryId.value)) continue;
    seen.add(geometryId.value);
    const curve = readCurve(file, geometryId.value, context);
    if (curve.ok) out.push({ id: geometryId.value, curve: curve.value });
  }
  return out;
}

/**
 * Does the file state any geometry outside its bodies — see
 * `step.lost.looseGeometry`?
 *
 * ⚠ An empty set is not a loss, and an unreadable element list is counted as
 * one: the answer errs toward saying something was not imported.
 */
function carriesLooseGeometry(file: StepFile): boolean {
  for (const name of ["GEOMETRIC_CURVE_SET", "GEOMETRIC_SET"]) {
    for (const set of instancesOf(file, name)) {
      const elements = refListAt(set, recordNamed(set, name)!, 1);
      if (!elements.ok || elements.value.length > 0) return true;
    }
  }
  return (
    instancesOf(file, "EDGE_BASED_WIREFRAME_MODEL").length > 0 ||
    instancesOf(file, "SHELL_BASED_WIREFRAME_MODEL").length > 0
  );
}

/**
 * Is this loss key live, retired, or unknown to this build?
 *
 * ⚠ The counterpart of `refusalKeyStatus`, and for the same reason: a consumer
 * mapping `step.lost.*` keys needs to tell a retired one from a live one, and
 * the retired entry contains the literal so a text search cannot.
 */
export function lossKeyStatus(key: string): "live" | "retired" | "unknown" {
  if ((LOST_KEYS as readonly string[]).includes(key)) return "live";
  if (RETIRED_LOSS_KEYS.some((r) => r.key === key)) return "retired";
  return "unknown";
}

/**
 * A scaled mesh with any triangle whose corners now COINCIDE dropped, and its
 * face spans recomputed to match.
 *
 * ⚠⚠ **Scaling can create what meshing removed.** `buildFace` drops triangles
 * with two coincident corners, in file units. Multiplying by the length unit
 * rounds, and two positions one bit apart in inches can land on the SAME
 * millimetre value: measured on `nist-ftc-06-inch.stp`, 4 triangles on face
 * 339, none of them degenerate before the ×25.4.
 *
 * ⚠ **Dimensionless, the spans: triangle INDICES, not lengths.** But dropping
 * triangles moves the indices after them, so each span is rebuilt from what
 * survives in its own range, and in order.
 */
function withoutCollapsed(
  positions: Vec3[],
  triangles: readonly (readonly [number, number, number])[],
  spans: readonly { readonly id: number; readonly from: number; readonly count: number }[],
): {
  mesh: { positions: Vec3[]; triangles: [number, number, number][] };
  faceSpans: { id: number; from: number; count: number }[];
} {
  const same = (i: number, j: number): boolean =>
    positions[i].x === positions[j].x &&
    positions[i].y === positions[j].y &&
    positions[i].z === positions[j].z;
  const keep = (t: readonly [number, number, number]): boolean =>
    !same(t[0], t[1]) && !same(t[1], t[2]) && !same(t[2], t[0]);
  const kept: [number, number, number][] = [];
  const faceSpans: { id: number; from: number; count: number }[] = [];
  let covered = 0;
  for (const span of spans) {
    for (let t = covered; t < span.from; t++) if (keep(triangles[t])) kept.push([...triangles[t]]);
    const from = kept.length;
    for (let t = span.from; t < span.from + span.count; t++) {
      if (keep(triangles[t])) kept.push([...triangles[t]]);
    }
    faceSpans.push({ id: span.id, from, count: kept.length - from });
    covered = span.from + span.count;
  }
  for (let t = covered; t < triangles.length; t++) if (keep(triangles[t])) kept.push([...triangles[t]]);
  return { mesh: { positions, triangles: kept }, faceSpans };
}
