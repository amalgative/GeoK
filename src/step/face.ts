import { num, ok, refuse, type Result } from "../core/refusal";
import { dist, dot, scale as scale3, sub, v2, type Vec2, type Vec3 } from "../core/vec";
import type { Mesh } from "../mesh/mesh";
import { triangulate } from "../mesh/triangulate";
import type { Tolerance } from "../core/tolerance";
import type { StepContext } from "./context";
import {
  booleanAt,
  instance,
  isA,
  nameOf,
  recordNamed,
  refAt,
  refListAt,
  listAt,
} from "./model";
import {
  curveDomain,
  type CurveSample,
  curvePointAt,
  paramAtPoint,
  readCurve,
  readPoint,
  tessellateStepCurve,
  type StepCurve,
} from "./geometry";
import {
  readSurface,
  surfaceAt,
  surfacePeriods,
  surfaceScaleAt,
  type StepSurface,
} from "./surface";
import { uvAlongSurface, worstRoundTrip } from "./invert";
import { refineFace } from "./refineFace";
import { flipCoincidentEdges, flipInMetric, insertInMetric, secondFormOf, seedGrid, tabulated } from "./metricSeed";
import type { StepFile, StepInstance } from "./parse";

/**
 * Meshing one trimmed face — T6, and the part called tessellating at the door.
 *
 * ## The decision this file rests on
 *
 * ⚠⚠ **The trimming loops are read from the file's PCURVES, not recovered by
 * inverting the surface.** A STEP `SURFACE_CURVE` carries, beside its 3D
 * geometry, the same curve written in the parameter space of each surface it
 * lies on — and the exporter behind most fixtures writes them.
 *
 * ⚠⚠ **That sentence used to end "and every other preprocessor worth reading,
 * writes them", and it was FALSE.** Measured 2026-09-06 against NIST's published
 * STEP corpus: **`facesMeshed = 0` on every one of its 33 parts**, every face
 * refused `stepNoParameterCurve`. The two files this repository has seen contain
 * **zero** `PCURVE`, `SURFACE_CURVE` or `SEAM_CURVE` entities — `EDGE_CURVE`
 * points straight at a bare `CIRCLE`. **Pcurves are OPTIONAL in AP203**, and a
 * commercial exporter omitting them is writing a conformant file.
 *
 * ⚠ The claim was generalised from fifteen fixtures written by ONE producer.
 * Draft's session put it exactly: *a property of the corpus mistaken for a
 * property of the format* — the second defect of that shape found here in one
 * afternoon, after the exact weld. **The decision below is still defensible; the
 * evidence offered for it was not evidence.**
 * Using them removes the entire class of problem that makes B-rep meshing hard
 * for a kernel this size:
 *
 * - No surface inversion, so a `B_SPLINE_SURFACE` is no harder than a plane.
 * - **No seam ambiguity.** On a cylinder, `u = 0` and `u = 2π` are the same
 *   point in space and different points in parameter space; a reader that
 *   inverted positions would have to guess which branch each vertex meant, and
 *   would guess wrong exactly once per closed face.
 * - **No pole ambiguity.** At a sphere's pole every `u` maps to the same point,
 *   so inversion has no answer there at all.
 *
 * What it costs is a dependency on the file carrying them. A face whose curve
 * has no pcurve on this surface is REFUSED by name and counted in the
 * import report, rather than meshed by a fallback nobody tested.
 *
 * ⚠⚠ **And that cost is not hypothetical: it is EVERY FILE in NIST's published
 * corpus.** What deriving them would take, measured on the two held here (150
 * faces, and NOT generalised to the other 31):
 *
 *     surfaces   71 plane, 58 cylinder, 6 torus, 5 sphere, 4 cone   B_SPLINE: 0
 *     curves     LINE, CIRCLE, ELLIPSE                              all analytic
 *
 * ⚠ So the FIRST reason above — no B-spline inversion — **does not arise for
 * this corpus at all**; inverting these five surfaces is closed form. The other
 * two are the whole job: **73 of 144 faces sit on closed surfaces** where `u=0`
 * and `u=2π` are one point in space and two in parameter space, and **5 are
 * spherical** where a pole has no `u`. Both are resolvable by walking the loop
 * and choosing branches that keep it continuous — a real algorithm with real
 * failure modes, not a projection.
 *
 * ⚠⚠ **A wrong branch produces a plausible face with a hole in it**, so no such
 * fallback should ship without a watertightness check on these files. Reported
 * to Draft rather than built, because reversing this decision is days of work
 * and is not a call this session should make alone.
 *
 * ## What follows the loops
 *
 * Triangulate in parameter space, then map the interior back through the
 * surface. Boundary vertices keep the 3D points the EDGE tessellation produced
 * rather than being re-evaluated from their parameters — two faces meeting along
 * an edge must share the same points, and re-evaluating gives two answers that
 * agree to within a rounding error and leave a crack.
 */

/**
 * The most divisions an untrimmed closed surface is gridded into, per direction.
 *
 * A structural cap. A thousand divisions of a sphere is a million quads, past
 * anything a drawing can use, and it keeps the grid finite when a caller asks
 * for a chord tolerance far below the radius.
 */
const MAX_DOMAIN_DIVISIONS = 1000;

/**
 * ⚠⚠ **The largest mesh this reader will build for one face, predicted before
 * anything is allocated.**
 *
 * Measured on NIST's 144-face part, by counting what the construction WOULD
 * allocate rather than by running it:
 *
 *     τ = 0.05      34,536 triangles     worst face      3,024
 *     τ = 0.001  1,303,588               worst face    147,924
 *     τ = 1e-4  12,548,812               worst face  1,469,952
 *     τ = 1e-5  82,151,340               worst face 11,732,000   ⚠⚠ heap dead
 *
 * ⚠ The cost is `points × rows` and **both** grow as the tolerance falls — a
 * toroidal band's rim gains points and the band gains rows through the tube — so
 * it grows as `1/τ` rather than `1/√τ`.
 *
 * ⚠⚠ Same number and same reasoning as `fillet/mesh.ts`'s `MAX_MESH_TRIANGLES`,
 * which learned it the same way: *a refusal that arrives after a gigabyte of
 * allocation is a refusal that only works while the machine has room to spare.*
 * A crash is the one failure mode that cannot report itself.
 */
const MAX_FACE_TRIANGLES = 1_000_000;

export interface FaceMesh {
  readonly mesh: Mesh;
  /** The largest distance found between the surface and the mesh standing in for it. */
  readonly worstDeviation: number;
  /**
   * ⚠⚠ The largest distance found between this face's BOUNDARY POLYLINE and the
   * curves it stands for — a different question from `worstDeviation`, which
   * only ever asks about the surface. See `Ring.edgeDeviation`.
   */
  readonly worstEdgeDeviation: number;
  /**
   * Whether refinement stopped because there was nothing left it was allowed to
   * split, rather than because it had met the tolerance or run out of rounds.
   *
   * ⚠ This distinguishes two causes of the SAME symptom, and they need
   * different answers. A face over tolerance because refinement was
   * boundary-limited will not improve if the caller asks for a finer
   * tolerance — the boundary itself is too coarse. One over tolerance because
   * it hit the iteration cap will.
   */
  readonly boundaryLimited: boolean;
}

export interface Ring {
  /** Parameter-space vertices, in loop order. */
  readonly uv: Vec2[];
  /** The 3D point for each, from the edge tessellation. */
  readonly xyz: Vec3[];
  /**
   * ⚠⚠ **How far this edge's POLYLINE strays from the curve it stands for** —
   * measured, not inherited from the tessellator's promise.
   *
   * `worstDeviation` answers "are the triangles near the surface". It cannot
   * answer this: a boundary chord that cuts a corner stays close to the surface
   * while missing the true edge, so a face can meet its tolerance over an
   * outline that does not follow its own trim curve, and nothing would say so.
   *
   * ⚠ Not circular, because three things here are outside what `tessellate`
   * guarantees. **The endpoints are REPLACED by the file's stated vertices**
   * after tessellation, which moves the first and last chords off the curve the
   * bound was proved about. **The conic path is capped** at `MAX_CONIC_SAMPLES`
   * with no flag, so it can silently emit too few. And the ellipse's step comes
   * from an affine argument that had never been checked against a measurement.
   */
  readonly edgeDeviation: number;
  /**
   * ⚠⚠ **How far this ring's 3D points lie off the face's SURFACE**, measured by
   * putting each `(u, v)` back through `surfaceAt`, whichever route produced it.
   *
   * A different question from `edgeDeviation`: that one asks whether the
   * polyline follows its CURVE; this asks whether the curve lies on its
   * SURFACE. In a consistent file it is ~1e-15. In `linkrods.step` it is
   * 1.2e-2, accepted up to the tessellation budget (see `SURFACE_GAP` in
   * `invert.ts`). ⚠ It is folded into `FaceMesh.worstDeviation` in
   * `buildFace`, because boundary vertices that far off the surface are part of
   * the mesh that figure describes.
   *
   * ⚠ Invariant under everything done to a ring after it is read (a period
   * shift, a reversal, a reordering, a metric scaling of `(u, v)`): all of
   * those move parameters, never the 3D points or the surface.
   */
  readonly surfaceGap: number;
}

/**
 * The trimming rings of a face, in parameter space and in space.
 *
 * Exported because it is the strongest self-check this subsystem has: every
 * ring vertex carries BOTH the 3D point the edge tessellation produced and the
 * `(u, v)` the file's pcurve gave, and the surface should map one to the other.
 * When it does not, the disagreement is between this reader's understanding of
 * ISO 10303-42's parameterisation and the writer's — which is a class of bug no
 * amount of refinement fixes and no mesh looks obviously wrong for.
 * `test/step/parameterisation.test.ts` is that check.
 */
export function readFaceRings(
  file: StepFile,
  faceId: number,
  context: StepContext,
): Result<{ surface: StepSurface; rings: readonly Ring[] }> {
  const parts = faceParts(file, faceId, context);
  if (!parts.ok) return parts;
  return ok({ surface: parts.value.surface, rings: parts.value.rings.map((r) => r.ring) });
}

export function meshFace(file: StepFile, faceId: number, context: StepContext): Result<FaceMesh> {
  return buildFace(file, faceId, context);
}

/**
 * ⚠⚠ **A face measured to be outside the tolerance it was given, with
 * refinement free to split further, is REFUSED rather than returned.**
 *
 * *Never a best-effort answer presented as exact.* The band mesher was
 * producing faces **382× outside tolerance** and returning them, and the cost
 * was measured: with those faces meshing, **all 144 faces of NIST's part built
 * and the solid was LESS watertight than when six of them refused** — unshared
 * edges attributable to meshed faces went 51 → 342. A fallback that makes the
 * shell worse is not a partial success, and it is worse than the
 * `polygonHoleNotInside` it replaced, because **a refusal is counted in the
 * report and a wrong face is not.**
 *
 * ⚠⚠⚠ **This block used to justify refusing with "not boundary-limited and still
 * outside tolerance means the mesher had every opportunity and produced
 * something wrong." That premise is FALSE for a face that exhausted its triangle
 * budget** — it had neither every opportunity nor a wrong shape, and
 * `boundaryLimited` is `false` throughout, so nothing here separated the two.
 * The refusal now carries `triangles` and `budget` so it can say which; see
 * `checked` below. ⚠ The refusal itself is unchanged and still correct — a
 * refusal is preferred to a best-effort answer — it was the stated REASON that was
 * wrong, which is worse than a wrong behaviour because it misdirects whoever
 * reads it.
 *
 * ⚠ **No threshold is chosen anywhere.** The bound is the caller's own
 * tolerance, and `boundaryLimited` is the existing, principled escape:
 * refinement stopped because there was nothing left it was ALLOWED to split, and
 * such a face cannot be improved by trying harder — it is reported through
 * `facesBoundaryLimited` instead, which is what that field has always been for.
 * Not boundary-limited and still outside tolerance means the mesher had every
 * opportunity and produced something wrong.
 *
 * ⚠⚠ **Applied to the DERIVED paths only — the band and the apex cap — and the
 * first version applied it to every face.** That version was justified by
 * "measured safe: not one face on the pcurve path is outside tolerance", which
 * was **measured at ONE tolerance and false at another**: `h.step` at
 * τ = 0.0005 is the one import of 68 that misses its request, and the general
 * rule turned that documented, reported miss into a refusal. **A capability
 * regression on the corpus that already worked, from a rule introduced for a
 * different corpus.**
 *
 * ⚠ The narrowing is not a compromise, it is the correct scope: **the trimmed
 * path REPORTS a tolerance miss on purpose**, through `metRequestedTolerance`
 * and `worstSurfaceDeviation`, and that is a considered decision this rule has
 * no business overriding. What had escaped the refusal rule is the band, which returned a
 * face 382× out with no report entry at all.
 *
 * ⚠⚠ **Measured safe this time across every tolerance the full sweep uses**:
 * at τ = 0.5, 0.05, 0.005 and 0.0005, **not one face of the fixture corpus
 * takes the band path.** Verified at four operating points because the previous claim
 * was verified at one — see `outsideTolerance.test.ts`.
 */
function withinTolerance(
  face: Result<FaceMesh>,
  context: StepContext,
  faceId: number,
): Result<FaceMesh> {
  if (!face.ok) return face;
  return checked(face.value, context, faceId);
}

function checked(
  face: FaceMesh,
  context: StepContext,
  faceId: number,
): Result<FaceMesh> {
  if (face.boundaryLimited) return ok(face);
  if (face.worstDeviation <= context.tolerance.tessellation) return ok(face);
  /**
   * ⚠⚠ **The triangle count and the budget are carried so the refusal can say
   * WHY, because two very different causes reach this line and the message used
   * to describe only one of them.**
   *
   * A face can be over tolerance because the mesher had every opportunity and
   * produced something wrong, or because it **ran out of triangles** — and those
   * want opposite responses from a caller: fix the file, or raise
   * `StepContext.triangleBudget`. `boundaryLimited` distinguishes a THIRD cause
   * and is checked above, so nothing below it separated the other two.
   *
   * ⚠ Reading the two numbers is the test: `triangles` at or near `budget` is a
   * budget stop, and `triangles` far below it means the budget was never the
   * constraint. Measured on NIST at τ = 0.0005 — `#304` reported 198,137 against
   * a 100,000 budget, and `#351` reported 500,001 against 500,000.
   *
   * ⚠⚠ Carried as PARAMETERS on the existing key rather than as a new refusal
   * key, deliberately. A new key reaches Draft's `KERNEL_REFUSALS` unmapped and
   * falls through to `unknownKind` until somebody adds it — which is exactly
   * what `filletSolidHasNoEdge` did to Draft on 2026-09-16, silently, for nine
   * days. Extending a key a consumer already maps costs the consumer nothing.
   */
  return refuse("geometry.refuse.stepFaceOutsideTolerance", {
    id: num(faceId),
    deviation: num(face.worstDeviation),
    tolerance: num(context.tolerance.tessellation),
    triangles: num(face.mesh.triangles.length),
    budget: num(context.triangleBudget),
  });
}

function buildFace(file: StepFile, faceId: number, context: StepContext): Result<FaceMesh> {
  const parts = faceParts(file, faceId, context);
  if (!parts.ok) return parts;
  const { surface, rings, sameSense, degenerateOnly, apex } = parts.value;
  /**
   * ⚠ Attached HERE rather than inside each mesher, because every route below
   * builds its triangles from the same rings and the measurement is a property
   * of the boundary rather than of the triangulation that follows it. Four
   * meshers would otherwise each need the same line, and one of them would
   * eventually not have it.
   */
  const worstEdgeDeviation = rings.reduce((w, r) => Math.max(w, r.ring.edgeDeviation), 0);
  /**
   * ⚠⚠ The surface gap joins `worstDeviation` HERE, after each mesher's own
   * tolerance check. On the inverse route it is bounded by the tessellation
   * tolerance, because `invert.ts` refuses above it. On the pcurve route it is
   * NOT bounded by construction: the solve is held to the modelling tolerance
   * at the curve's own samples, but the gap is read at the SNAPPED vertices.
   * Measured instead, 2026-09-23: over all 22 fixture files and 31 corpus
   * files at two tessellation tolerances, `metRequestedTolerance` flipped in
   * **0 of 106** imports.
   *
   * ⚠⚠⚠ **Its first run found two defects**, both a ring whose `(u, v)` and
   * 3D points did not describe the same place: a gap of 30 on reversed lines
   * (`edgeRange`'s non-periodic `.F.` branch) and 6.5 on a closed circle
   * whose vertex is not at `t = 0`. Nothing checked that pairing before.
   */
  const worstGap = rings.reduce((w, r) => Math.max(w, r.ring.surfaceGap), 0);
  /**
   * ⚠⚠ **A triangle with two COINCIDENT corners is dropped, on every route.**
   * It has no area, and it counts the edge beside it twice, so an
   * exact-coordinate edge count read `nist-ftc-06-inch.stp` as 188 edges used
   * more than twice (200 such triangles, all on six torus band faces), while the
   * solid was closed. Dropping them removes two uses of the same edge in
   * opposite directions, so closure is untouched: measured 2026-09-23 over 53
   * files at 5e-2 and 5e-3, nothing else moves. ⚠ The unit conversion in
   * `import.ts` can collapse a few more by rounding, and removes those too.
   *
   * ⚠⚠⚠ **Coincident, NOT merely collinear.** A flat triangle with three
   * DISTINCT collinear corners stitches a T-junction: one side of a seam has
   * a vertex in the middle of the other side's edge. Dropping those as well was
   * measured and opened three SMD files, so those stay.
   */
  const collapsed = (m: FaceMesh["mesh"]): FaceMesh["mesh"] => {
    const P = m.positions;
    const same = (i: number, j: number): boolean =>
      P[i].x === P[j].x && P[i].y === P[j].y && P[i].z === P[j].z;
    return {
      positions: P,
      triangles: m.triangles.filter(([a, b, c]) => !same(a, b) && !same(b, c) && !same(c, a)),
    };
  };
  const withEdge = (r: Result<FaceMesh>): Result<FaceMesh> =>
    r.ok
      ? ok({
          ...r.value,
          mesh: collapsed(r.value.mesh),
          worstEdgeDeviation,
          worstDeviation: Math.max(r.value.worstDeviation, worstGap),
        })
      : r;

  if (degenerateOnly) return withEdge(meshWholeDomain(surface, context, sameSense));
  if (rings.length === 0) return refuse("geometry.refuse.stepFaceNotClosed", { id: num(faceId) });
  const band = bandLimits(rings, surface);
  if (band !== null) {
    return withEdge(
      withinTolerance(meshBand(band.low, band.high, surface, context, sameSense), context, faceId),
    );
  }
  const cap = apexCap(rings, surface, context.tolerance, apex, sameSense);
  if (cap !== null) {
    return withEdge(
      withinTolerance(meshApexCap(cap.rim, cap.apex, surface, context, sameSense), context, faceId),
    );
  }
  return withEdge(meshRings(rings, surface, context, sameSense, faceId));
}

interface FaceParts {
  readonly surface: StepSurface;
  readonly rings: readonly { ring: Ring; outer: boolean }[];
  readonly sameSense: boolean;
  readonly degenerateOnly: boolean;
  /**
   * The point a `VERTEX_LOOP` bound names, when the face has one.
   *
   * ⚠⚠ A `VERTEX_LOOP` is a boundary collapsed to a point — how a cone's APEX is
   * written, and how a whole sphere's non-boundary is written. It used to be
   * skipped outright; the sphere case needs nothing from it, but a cone from a
   * rim to an apex cannot be meshed without knowing where the apex is.
   *
   * ⚠ Read from the FILE rather than derived. A cone's apex is computable —
   * `v = −radius / tan(semiAngle)` — and computing it would place this face's
   * apex a few ulps from the one every neighbouring face uses, which is a crack.
   */
  readonly apex: Vec3 | null;
}

function faceParts(file: StepFile, faceId: number, context: StepContext): Result<FaceParts> {
  const found = instance(file, faceId);
  if (!found.ok) return found;
  const face = found.value;
  const record = recordNamed(face, "ADVANCED_FACE") ?? recordNamed(face, "FACE_SURFACE");
  if (record === null) {
    return refuse("geometry.refuse.stepUnsupportedTopology", {
      entity: nameOf(face),
      id: num(faceId),
    });
  }

  const surfaceId = refAt(face, record, 2);
  if (!surfaceId.ok) return surfaceId;
  const surface = readSurface(file, surfaceId.value, context);
  if (!surface.ok) return surface;

  const sameSense = booleanAt(face, record, 3);
  if (!sameSense.ok) return sameSense;

  const boundIds = refListAt(face, record, 1);
  if (!boundIds.ok) return boundIds;

  const rings: { ring: Ring; outer: boolean }[] = [];
  let apex: Vec3 | null = null;
  let degenerateOnly = boundIds.value.length > 0;
  for (const boundId of boundIds.value) {
    const bound = instance(file, boundId);
    if (!bound.ok) return bound;
    const boundRecord =
      recordNamed(bound.value, "FACE_OUTER_BOUND") ?? recordNamed(bound.value, "FACE_BOUND");
    if (boundRecord === null) {
      return refuse("geometry.refuse.stepUnsupportedTopology", {
        entity: nameOf(bound.value),
        id: num(boundId),
      });
    }
    const loopId = refAt(bound.value, boundRecord, 1);
    if (!loopId.ok) return loopId;
    const loop = instance(file, loopId.value);
    if (!loop.ok) return loop;

    // A VERTEX_LOOP is a boundary that has collapsed to a point — how a whole
    // sphere is written, as one face whose "trimming" says nothing, and how a
    // cone's APEX is written. It carries no ring; what it carries is a place.
    if (isA(loop.value, "VERTEX_LOOP")) {
      const vertexRecord = recordNamed(loop.value, "VERTEX_LOOP");
      if (vertexRecord !== null) {
        const vertexId = refAt(loop.value, vertexRecord, 1);
        if (vertexId.ok) {
          const point = vertexPoint(file, vertexId.value);
          if (point.ok) apex = point.value;
        }
      }
      continue;
    }
    degenerateOnly = false;

    const orientation = booleanAt(bound.value, boundRecord, 2);
    if (!orientation.ok) return orientation;

    const ring = readLoop(file, loop.value, surface.value, context, orientation.value);
    if (!ring.ok) return ring;
    rings.push({ ring: ring.value, outer: boundRecord.name === "FACE_OUTER_BOUND" });
  }

  return ok({
    surface: surface.value,
    rings: alignRings(rings, surface.value),
    sameSense: sameSense.value,
    degenerateOnly,
    apex,
  });
}

/**
 * Every ring of a face moved into the OUTER ring's period window.
 *
 * ⚠⚠ **Each ring is already continuous within itself — `continueFrom` walks
 * edge to edge — and until 2026-09-06 nothing put two rings of one face into
 * the same window.** With pcurves nothing had to: the fixtures' exporter writes
 * every loop of a face into one window, measured at **0 of 129 rings needing a shift**. The
 * inverse gives each ring whatever branch its first `atan2` happened to land
 * on, and a hole genuinely inside its outer loop in space then lands outside it
 * in parameter space, by exactly one period.
 *
 * Measured on NIST's 144-face part before this existed:
 *
 *     face #283 cylinder   loop0 u=[-2.5133, 3.1416]   loop1 u=[3.0163, 9.2995]
 *     face #302 cone       loop0 u=[ 0.7854, 6.2832]   loop1 u=[-6.2832, -0.8976]
 *
 * — which the triangulator reported as `polygonHoleNotInside` and
 * `polygonNotSimple`, both of them true statements about the parameters and
 * false ones about the geometry.
 *
 * ⚠ The move is by WHOLE PERIODS only, so it cannot change a ring's shape or
 * its area — on a periodic surface a loop translated by a period is the same
 * loop. **A shift is either right or the surface is not periodic**, and there is
 * no threshold and nothing to tune.
 *
 * ⚠⚠ Aligned on the MIDPOINT of each ring's extent, not on its first point. A
 * hole's first vertex is wherever its loop happens to start and can sit near
 * either edge of the outer ring's span; its midpoint is where the hole actually
 * is. Measured: aligning on the first point leaves `polygonHoleNotInside` on
 * faces whose hole straddles the outer ring's start.
 */
function alignRings(
  rings: readonly { ring: Ring; outer: boolean }[],
  surface: StepSurface,
): { ring: Ring; outer: boolean }[] {
  const period = surfacePeriods(surface);
  if (rings.length < 2 || (period.u === null && period.v === null)) return [...rings];

  const midpoint = (r: Ring): Vec2 => {
    let lowU = Infinity;
    let highU = -Infinity;
    let lowV = Infinity;
    let highV = -Infinity;
    for (const p of r.uv) {
      if (p.x < lowU) lowU = p.x;
      if (p.x > highU) highU = p.x;
      if (p.y < lowV) lowV = p.y;
      if (p.y > highV) highV = p.y;
    }
    return v2((lowU + highU) / 2, (lowV + highV) / 2);
  };

  // ⚠ The outer ring is the reference and is never moved. A face with no
  // `FACE_OUTER_BOUND` — legal, and how some writers spell a face whose bounds
  // are all equal — takes the first ring instead, which is a choice of origin
  // rather than of geometry: every ring still ends up in ONE window.
  const referenceIndex = Math.max(rings.findIndex((r) => r.outer), 0);
  const reference = midpoint(rings[referenceIndex].ring);

  return rings.map((entry, i) => {
    if (i === referenceIndex || entry.ring.uv.length === 0) return entry;
    const mid = midpoint(entry.ring);
    const shift = (value: number, target: number, span: number | null): number =>
      span === null ? 0 : Math.round((target - value) / span) * span;
    const du = shift(mid.x, reference.x, period.u);
    const dv = shift(mid.y, reference.y, period.v);
    if (du === 0 && dv === 0) return entry;
    return {
      outer: entry.outer,
      ring: { uv: entry.ring.uv.map((q) => v2(q.x + du, q.y + dv)), xyz: entry.ring.xyz, edgeDeviation: entry.ring.edgeDeviation, surfaceGap: entry.ring.surfaceGap },
    };
  });
}

/**
 * The ring for one `EDGE_LOOP`, in parameter space and in space.
 *
 * Each `ORIENTED_EDGE` contributes its tessellation, with the LAST point
 * dropped: the next edge starts where this one ended, and keeping both would
 * put a zero-length segment into the polygon that the ear-clipper would then
 * have to survive.
 */
function readLoop(
  file: StepFile,
  loop: StepInstance,
  surface: StepSurface,
  context: StepContext,
  boundOrientation: boolean,
): Result<Ring> {
  const record = recordNamed(loop, "EDGE_LOOP");
  if (record === null) {
    return refuse("geometry.refuse.stepUnsupportedTopology", {
      entity: nameOf(loop),
      id: num(loop.id),
    });
  }
  const edgeIds = refListAt(loop, record, 1);
  if (!edgeIds.ok) return edgeIds;

  const period = surfacePeriods(surface);
  const uv: Vec2[] = [];
  const xyz: Vec3[] = [];
  let edgeDeviation = 0;
  let surfaceGap = 0;
  /** The previous piece's dropped last point. */
  let tail: { readonly uv: Vec2; readonly xyz: Vec3 } | null = null;
  for (const edgeId of edgeIds.value) {
    const piece = readOrientedEdge(file, edgeId, surface, context);
    if (!piece.ok) return piece;
    edgeDeviation = Math.max(edgeDeviation, piece.value.edgeDeviation);
    surfaceGap = Math.max(surfaceGap, piece.value.surfaceGap);

    // See `continueFrom`: each edge is read on its own, and on a closed surface
    // that lets consecutive pieces of one loop arrive on different branches of
    // the same parameter.
    const shifted = continueFrom(piece.value, uv[uv.length - 1], period);
    // ⚠ The previous piece's last point was dropped in favour of this one's
    // first. At a POLE that loses a parameter the ring needs: see `atPole`.
    if (tail !== null && atPole(tail.uv, shifted.uv, surface, context.tolerance.modelling)) {
      uv.push(tail.uv);
      xyz.push(tail.xyz);
    }
    for (let i = 0; i + 1 < shifted.uv.length; i++) {
      uv.push(shifted.uv[i]);
      xyz.push(shifted.xyz[i]);
    }
    const last = shifted.uv.length - 1;
    tail = last > 0 ? { uv: shifted.uv[last], xyz: shifted.xyz[last] } : null;
  }
  // And the same where the loop closes, the last piece's end against the first
  // piece's start.
  if (tail !== null && uv.length > 1 && atPole(tail.uv, uv, surface, context.tolerance.modelling)) {
    uv.push(tail.uv);
    xyz.push(tail.xyz);
  }
  if (uv.length < 3) {
    return refuse("geometry.refuse.polygonTooSmall", { vertices: num(uv.length) });
  }

  if (!boundOrientation) {
    uv.reverse();
    xyz.reverse();
  }
  return ok({ uv, xyz, edgeDeviation, surfaceGap });
}

/**
 * Whether `tail`, the last point of one ring piece, and `next[0]`, the first
 * point of the piece after it, are the same POLE reached at two different
 * parameters — in which case the ring must keep both.
 *
 * ⚠⚠ `readLoop` drops each piece's last point because the next piece starts
 * where it ended. Where two edges meet at a sphere's (or a revolved circle's)
 * pole, they meet at ONE point in space and at TWO in parameter space —
 * `(π/2, π/2)` and `(0, π/2)` on `SOT23.stp` face 1787 — and dropping the
 * first turned the boundary into a uv DIAGONAL across the face, from the last
 * point before the pole to the pole's other spelling. A boundary edge is never
 * split (`refineFace`), and on a swept surface the diagonal's triangle is
 * measured through its uv, which put a false 3.5× on every round.
 *
 * ⚠ The test has no threshold of its own, only the modelling tolerance. A
 * pole is where the parameter segment between the two spellings COLLAPSES to
 * the vertex — its ends and its midpoint are one point on the surface — while
 * half the same step taken one row away, at `next[1]`, moves the surface by
 * more than the modelling tolerance. The second is what separates a pole from
 * two roundings of one parameter, which collapse too. HALF the step, because
 * a loop that goes once round a revolution closes on its pole a whole period
 * from where it started (`rev_touch_axis.step`, from `(−2π, 0)` to `(0, 0)`),
 * and a whole period moves nothing anywhere. The midpoint is what
 * separates it from a SEAM, a loop closing a whole period from its start on a
 * cylinder, cone or torus: both ends are one point and the shifted row moves,
 * and only the midpoint, half a turn away, says it is not a pole. Measured
 * 2026-09-23 over the fixtures, `all.txt` and Draft's 13 at 5e-2 and 5e-3:
 * 336 junctions rejected by the midpoint alone, all in `nist-ftc-06-inch` and
 * `nist-ftc-11-mm`, and 14,443 roundings rejected by the row. ⚠ `i.step` face
 * 17, a B-spline closed in `u`, was the seam case when this was written; now
 * that a closed B-spline has a period, `continueFrom` unwraps it and it never
 * reaches here. A parameter curve that disagrees with its neighbour moves the
 * vertex itself, and is left as it was.
 */
function atPole(tail: Vec2, next: readonly Vec2[], surface: StepSurface, modelling: number): boolean {
  if (next.length < 2) return false;
  const head = next[0];
  const du = tail.x - head.x;
  const dv = tail.y - head.y;
  if (du === 0 && dv === 0) return false;
  const vertex = surfaceAt(surface, tail.x, tail.y);
  if (dist(vertex, surfaceAt(surface, head.x, head.y)) > modelling) return false;
  if (dist(vertex, surfaceAt(surface, head.x + du / 2, head.y + dv / 2)) > modelling) return false;
  const row = next[1];
  return dist(surfaceAt(surface, row.x + du / 2, row.y + dv / 2), surfaceAt(surface, row.x, row.y)) > modelling;
}

/**
 * The same ring piece, moved by whole periods so that it starts where the
 * previous one ended.
 *
 * ⚠⚠ **On a closed surface every point has infinitely many spellings** — `u`,
 * `u ± 2π`, and so on — and each edge of a loop is read independently, so the
 * pieces can arrive on different branches even though they meet in space. A
 * surface of revolution came back as: the bottom circle running `u` 0 → 2π,
 * then the seam at `u = 0`, then the top circle running 2π → 0, then the seam
 * at `u = 2π`. Every piece correct on its own, the polygon a bow tie, and the
 * triangulator refusing it as not simple.
 *
 * ⚠ Choosing the branch from the edge's traversal flags was the earlier
 * attempt, and it is a heuristic: right on a cylinder, wrong here. Continuity
 * is not a heuristic. The loop is connected in space, so consecutive pieces
 * must be adjacent in parameter, and exactly one branch of each piece makes
 * that true.
 *
 * Unchanged when there is no previous vertex, or when the surface has no period
 * in that direction — an open surface has one spelling per point and nothing to
 * choose between.
 */
function continueFrom(
  piece: Ring,
  previous: Vec2 | undefined,
  period: { readonly u: number | null; readonly v: number | null },
): Ring {
  if (previous === undefined || piece.uv.length === 0) return piece;
  const shift = (value: number, reference: number, span: number | null): number =>
    span === null ? 0 : Math.round((reference - value) / span) * span;
  const du = shift(piece.uv[0].x, previous.x, period.u);
  const dv = shift(piece.uv[0].y, previous.y, period.v);
  if (du === 0 && dv === 0) return piece;
  return { uv: piece.uv.map((q) => v2(q.x + du, q.y + dv)), xyz: piece.xyz, edgeDeviation: piece.edgeDeviation, surfaceGap: piece.surfaceGap };
}

/** One `ORIENTED_EDGE`, tessellated in the direction the loop traverses it. */
function readOrientedEdge(
  file: StepFile,
  orientedId: number,
  surface: StepSurface,
  context: StepContext,
): Result<Ring> {
  const oriented = instance(file, orientedId);
  if (!oriented.ok) return oriented;
  const orientedRecord = recordNamed(oriented.value, "ORIENTED_EDGE");
  if (orientedRecord === null) {
    return refuse("geometry.refuse.stepUnsupportedTopology", {
      entity: nameOf(oriented.value),
      id: num(orientedId),
    });
  }
  const edgeId = refAt(oriented.value, orientedRecord, 3);
  if (!edgeId.ok) return edgeId;
  const forward = booleanAt(oriented.value, orientedRecord, 4);
  if (!forward.ok) return forward;

  const edge = instance(file, edgeId.value);
  if (!edge.ok) return edge;
  const edgeRecord = recordNamed(edge.value, "EDGE_CURVE");
  if (edgeRecord === null) {
    return refuse("geometry.refuse.stepUnsupportedTopology", {
      entity: nameOf(edge.value),
      id: num(edgeId.value),
    });
  }

  const geometryId = refAt(edge.value, edgeRecord, 3);
  if (!geometryId.ok) return geometryId;
  const curve = readCurve(file, geometryId.value, context);
  if (!curve.ok) return curve;
  const sameSense = booleanAt(edge.value, edgeRecord, 4);
  if (!sameSense.ok) return sameSense;

  const range = edgeRange(file, edge.value, curve.value, context, sameSense.value);
  if (!range.ok) return range;
  const ends = edgeVertices(file, edge.value);
  if (!ends.ok) return ends;

  const [domainLo, domainHi] = curveDomain(curve.value);
  const span = domainHi - domainLo;
  /** The curve at `t`, reading a wrapped range's parameters past the closure. */
  const along = (t: number): Vec3 =>
    curvePointAt(curve.value, range.value.wrap && t > domainHi ? t - span : t);
  const samples: Result<CurveSample[]> = range.value.wrap
    ? ((): Result<CurveSample[]> => {
        const first = tessellateStepCurve(curve.value, range.value.range[0], domainHi, context.tolerance);
        if (!first.ok) return first;
        const second = tessellateStepCurve(
          curve.value,
          domainLo,
          range.value.range[1] - span,
          context.tolerance,
        );
        if (!second.ok) return second;
        // The second piece's first sample IS the first piece's last point, the
        // closure; its parameters are carried on past `hi` so they stay
        // continuous for everything that interpolates between samples.
        return ok([...first.value, ...second.value.slice(1).map((q) => ({ t: q.t + span, p: q.p }))]);
      })()
    : tessellateStepCurve(curve.value, range.value.range[0], range.value.range[1], context.tolerance);
  if (!samples.ok) return samples;

  // ⚠⚠ **The ends come from the file's VERTICES, not from evaluating the
  // curve**, and this is what makes the mesh watertight.
  //
  // Two faces meeting at an edge share its endpoint, but they reach it along
  // DIFFERENT curves — and two curves through the same point do not compute it
  // to the same bits. On the cylinder fixture the seam vertex is `(8, 0, 25)`
  // by the top circle's reckoning (`8·sin 0`) and `(8, -1.96e-15, 25)` by the
  // seam line's, because the line carries the coordinate the file wrote. Two
  // triangles then meet at two points 2e-15 apart, and the solid has a crack in
  // it that no tolerance closes and no picture shows.
  //
  // STEP states where a vertex is. Using that, rather than a curve's opinion of
  // it, makes every face that touches a vertex agree about it exactly.
  // `test/step/watertight.test.ts` is the measurement.
  const fixed = [...samples.value];
  if (fixed.length >= 2) {
    /**
     * ⚠⚠⚠ **Which sample is the START is `edgeRange`'s answer, `from`.**
     *
     * Every interval ascends in the curve's parameter, so a `.F.` edge's first
     * sample sits at its END vertex. ⚠ This line used to re-derive that from
     * `same_sense`, which matched only while `edgeRange` kept that contract on
     * every branch, and on the non-periodic one it did not.
     *
     * ⚠⚠ Substituting them the other way round does not move the edge, it
     * SWAPS its two ends: the boundary then leaves from where it should
     * arrive. Measured on a foreign dome, the ring came back with the pole at
     * the head of a run that ascends toward it, and a duplicated equator point
     * where the pole should have been.
     *
     * ⚠⚠⚠ **This was introduced by the `same_sense` fix above and not caught
     * by the independent comparison that validated it.** That harness scores arc
     * LENGTH, and swapping the two endpoints of an arc leaves its length
     * exactly unchanged — 1,125 edges correct, every one of them possibly
     * back-to-front. An oracle answers the question asked of it.
     */
    const head = range.value.from === "start" ? ends.value.start : ends.value.end;
    const tail = range.value.from === "start" ? ends.value.end : ends.value.start;
    fixed[0] = { t: fixed[0].t, p: head };
    fixed[fixed.length - 1] = { t: fixed[fixed.length - 1].t, p: tail };
  }

  /**
   * ⚠⚠ **Measured against the CURVE, on the points the face will actually
   * emit** — after the endpoint substitution above, which is one of the reasons
   * this cannot be inherited from the tessellator.
   *
   * ⚠ A SAMPLED measure, and deliberately so: a handful of interior parameters
   * per chord, distance to the chord as a segment. That makes it a LOWER bound
   * on the true deviation, which is the safe direction for a tripwire — **it
   * can miss a violation, it cannot invent one.** A figure that fires is real.
   */
  const edgeDeviation = ((): number => {
    let worst = 0;
    for (let i = 0; i + 1 < fixed.length; i++) {
      const a = fixed[i];
      const b = fixed[i + 1];
      const ex = b.p.x - a.p.x;
      const ey = b.p.y - a.p.y;
      const ez = b.p.z - a.p.z;
      const len = ex * ex + ey * ey + ez * ez;
      for (const f of [0.25, 0.5, 0.75]) {
        const p = along(a.t + (b.t - a.t) * f);
        let t = len > 0 ? ((p.x - a.p.x) * ex + (p.y - a.p.y) * ey + (p.z - a.p.z) * ez) / len : 0;
        t = Math.max(0, Math.min(1, t));
        const d = Math.hypot(p.x - (a.p.x + t * ex), p.y - (a.p.y + t * ey), p.z - (a.p.z + t * ez));
        if (d > worst) worst = d;
      }
    }
    return worst;
  })();

  // ⚠⚠ **A seam is traversed twice, once on each branch.** See
  // `findParameterCurve`: which of the two the loop wants here is decided by
  // the direction this edge is walked in, so the flag has to travel with it.
  const alongCurve = forward.value === sameSense.value;

  /**
   * ⚠⚠ **Two routes to the same `Vec2[]`, and the file decides which.**
   *
   * The pcurve route is the one this file was designed around and is still
   * preferred: it is what the producer wrote, it needs no branch reasoning, and
   * it works for surfaces this reader cannot invert. The inverse route exists
   * because **pcurves are OPTIONAL in AP203** and NIST's entire published
   * corpus omits them — see `invert.ts`.
   *
   * ⚠ `alwaysInvert` takes the second route on files that have the first, which
   * is the only strong test available for the inverse: the file states the
   * answer and the inverse must reproduce it.
   */
  const uvFromInverse = (): Result<Vec2[]> =>
    // ⚠ The SNAPPED points, unlike the pcurve route below. There is no solve to
    // seed, so the vertex positions the face will actually emit are exactly the
    // ones to place — which is what makes two faces agree at a shared vertex.
    uvAlongSurface(surface, fixed.map((s) => s.p), context.tolerance);

  let uv: Vec2[];
  if (context.loops === "alwaysInvert") {
    const derived = uvFromInverse();
    if (!derived.ok) return derived;
    uv = derived.value;
  } else {
    const parameterCurve = findParameterCurve(
      file,
      geometryId.value,
      surface,
      context,
      alongCurve,
    );
    if (!parameterCurve.ok) {
      // ⚠⚠ Only `stepNoParameterCurve` falls through. A pcurve that is present
      // and unreadable is a different event from one that is absent, and
      // meshing past a file that contradicts itself is what the refusal rule
      // forbids.
      if (
        context.loops === "fromFileOnly" ||
        parameterCurve.refusal.key !== "geometry.refuse.stepNoParameterCurve"
      ) {
        return parameterCurve;
      }
      const derived = uvFromInverse();
      if (!derived.ok) return derived;
      uv = derived.value;
    } else {
      const mapped = parametersAlong(
        parameterCurve.value,
        surface,
        // ⚠ The correspondence is solved against the CURVE's own points, not
        // the snapped ones: a vertex moved by 2e-15 is still on the curve, but
        // asking the solver to land on a point that is not exactly on the
        // pcurve's image costs it iterations for nothing.
        samples.value,
        context.tolerance,
      );
      if (!mapped.ok) {
        /**
         * ⚠⚠⚠ A pcurve that is PRESENT and DISAGREES is a third case, and
         * until `"fromFileUnlessUnusable"` there were only two.
         *
         * The note above says *"a pcurve that is present and unreadable is a
         * different event from one that is absent, and meshing past a file
         * that contradicts itself is what the refusal rule forbids."* That is
         * right about
         * `stepPointNotOnCurve` and the rest. It is not right about a pcurve
         * the file simply got wrong: the 3D curve is still there, the surface
         * is still there, and the loop can be derived from them without
         * meshing past anything. Refusing the face discards geometry we can
         * still compute correctly.
         *
         * ⚠ Measured across 31 files from four writers: this is the broadest
         * refusal there is — **39 faces in 11 files**, more than half of all
         * refusals — and per file, deriving wins 10, ties 2 and loses 1.
         *
         * ⚠⚠ Only `stepParameterCurveDisagrees` falls through, and only under
         * this mode. Every other failure of `parametersAlong` still refuses:
         * a pcurve that cannot be read at all is the case the refusal rule is
         * about.
         *
         * ⚠⚠⚠ **The key test is REDUNDANT TODAY and is kept deliberately.** A
         * mutant deleting it survives, and that is a true statement about the
         * design rather than a gap in the tests: `parametersAlong` calls only
         * `solveParameter`, whose single refusal is this key, so there is no
         * other failure for the test to discriminate. Checked, not assumed.
         *
         * It stays because the redundancy is one-directional. If
         * `parametersAlong` ever grows a second refusal — a domain check, a
         * degenerate-surface guard — a bare `if (mode)` would silently derive
         * past it, and the file would mesh through something it contradicts
         * itself about. ⚠ Do not delete this as dead: it is a guard against a
         * change to a function elsewhere, and no test here can pin it until
         * that change exists.
         */
        if (
          context.loops !== "fromFileUnlessUnusable" ||
          mapped.refusal.key !== "geometry.refuse.stepParameterCurveDisagrees"
        ) {
          return mapped;
        }
        const derived = uvFromInverse();
        if (!derived.ok) return derived;
        uv = derived.value;
      } else {
        uv = mapped.value;
      }
    }
  }
  const xyz = fixed.map((s) => s.p);
  const surfaceGap = worstRoundTrip(surface, xyz, uv);

  // Two flags compose: the edge may run against its own curve, and the loop may
  // run against the edge. Applying one and not the other is the classic way to
  // get a face whose boundary is right and whose winding is inside out.
  if (alongCurve) return ok({ uv, xyz, edgeDeviation, surfaceGap });
  return ok({ uv: uv.reverse(), xyz: xyz.reverse(), edgeDeviation, surfaceGap });
}

/**
 * The `(u, v)` of each 3D sample of an edge, on this face's surface.
 *
 * ⚠⚠ **A pcurve does NOT share the parameterisation of the 3D curve it
 * accompanies, and assuming it does is the subtlest bug in this subsystem.**
 * This reader assumed it, and the assumption held on every plane, cylinder,
 * sphere and B-spline surface in the fixture set — agreeing to 1e-12 — and
 * failed on exactly one: a cone. There the 3D seam is a unit-speed line along
 * the SLANT and its pcurve is a unit-speed line along the AXIS, so the two
 * parameters differ by `cos(semi_angle)` — 21.19 against 20 on a cone 20 tall.
 * The mesh that came out was wrong by 1.26 units and looked entirely plausible.
 *
 * STEP says so itself: `surface_curve.master_representation` names which of the
 * three representations governs the parameterisation, and its existence is the
 * standard admitting they can disagree. Every one of these fixtures says
 * `.PCURVE_S1.`, not `.CURVE_3D.`
 *
 * **So the correspondence is SOLVED rather than assumed.** For each 3D sample,
 * find the pcurve parameter whose surface point is that sample, by Newton on
 * the distance, marching along the edge so each solve starts from the last
 * answer.
 *
 * ⚠ Marching is not an optimisation. A closed seam runs a full turn around a
 * cylinder, where the distance function has a minimum every `2π`; a solve
 * seeded independently would pick whichever branch it landed nearest and put a
 * fold in the face. Continuity from the previous sample is what makes the
 * branch unambiguous — the same reason the pcurves are worth using at all.
 *
 * **The 3D points stay the ones the EDGE produced.** Two faces meeting at an
 * edge tessellate the same 3D curve to the same tolerance and get the same
 * points; deriving each face's points from its own pcurve instead would put
 * both polylines on the true edge, at different places along it, and leave a
 * crack between them of up to twice the tolerance.
 */
function parametersAlong(
  parameterCurve: StepCurve,
  surface: StepSurface,
  samples: readonly { readonly t: number; readonly p: Vec3 }[],
  tol: Tolerance,
): Result<Vec2[]> {
  const at = (s: number): Vec3 => {
    const uv = curvePointAt(parameterCurve, s);
    return surfaceAt(surface, uv.x, uv.y);
  };

  const out: Vec2[] = [];
  let s = samples[0]?.t ?? 0;
  let ratio = 1;
  let previousT = samples[0]?.t ?? 0;

  /**
   * ⚠⚠⚠ **The seed carried from the 3D curve can lie OUTSIDE a bounded pcurve.**
   * Seeding from `sample.t` assumes the two parameterisations roughly agree,
   * and the ratio above corrects their rate but not their OFFSET. On
   * `linkrods.step` a circle edge's interval starts at 2π while its B-spline
   * pcurve runs over `[−0.2085, 0.2085]`. Newton from 6.28 settled at 7.677,
   * off the end of the pcurve, on a point that happens to map to the right 3D
   * spot because the surface, extended, wraps back round. `surfaceGap` read
   * 1.9e-9 and the face's corner sat at `u = −8.22` where it belongs at
   * −0.208. Eleven faces stalled at 0.24–0.25 under every tolerance.
   *
   * So on a B-spline pcurve, the seed is clamped into its domain, and an
   * answer outside the domain is kept if the nearer end still reaches the
   * point. Only an answer that is genuinely wrong restarts, from a sweep along
   * the pcurve. Diagnosed by an agent,
   * 2026-09-23.
   *
   * ⚠⚠ **Clamp before restarting, and break sweep ties by nearness.** The first
   * version restarted on any answer outside the domain, however slightly, and
   * took the sweep's first-best sample. On a CLOSED pcurve (domain `[0, 2π]`,
   * both ends at one 3D point) an answer 1e-15 past `2π` restarted, tied `0`
   * with `2π`, and took `0`: the wrong end, a ring jumping a full period, and
   * `screw.step` cracked at deviation 3.73. The tail agent had flagged exactly
   * this end ambiguity on closed splines that morning, reached another way.
   */
  const [domainLo, domainHi] = curveDomain(parameterCurve);
  const bounded =
    parameterCurve.kind === "bspline" && Number.isFinite(domainLo) && Number.isFinite(domainHi);
  const clamp = (x: number): number =>
    bounded ? Math.min(domainHi, Math.max(domainLo, x)) : x;
  /** The sweep sample nearest `p`; among samples as near, the one nearest `hint`. */
  const swept = (p: Vec3, hint: number): number => {
    const d: number[] = [];
    for (let k = 0; k <= PCURVE_SWEEP; k++) {
      d.push(dist(at(domainLo + ((domainHi - domainLo) * k) / PCURVE_SWEEP), p));
    }
    const best = Math.min(...d);
    let pick = domainLo;
    for (let k = 0; k <= PCURVE_SWEEP; k++) {
      const x = domainLo + ((domainHi - domainLo) * k) / PCURVE_SWEEP;
      if (d[k] <= best + tol.modelling && Math.abs(x - hint) < Math.abs(pick - hint)) pick = x;
    }
    return pick;
  };

  for (const sample of samples) {
    s += (sample.t - previousT) * ratio;
    /**
     * ⚠ ALWAYS clamped. A seed inside the domain is always a legitimate start.
     * Sparing seeds "a few bits outside" by comparing `at(s)` with the end's
     * point was tried and broke `CAP_50SGV_8_10.stp` (2.04 off): a B-spline
     * EXTRAPOLATES outside its domain, so a far-out seed can land near the end
     * and look immaterial. The cost of always clamping is `c.step`'s triangle
     * ties breaking differently: deviation 0.04875 → 0.04896, still inside
     * tolerance.
     */
    const seed = clamp(s);
    let solved = solveParameter(at, sample.p, seed, tol);
    let restarted = false;
    /**
     * ⚠ An answer a hair past an end whose END still reaches the point is left
     * exactly as solved. Clamping it and resetting the rate moved later answers
     * in their last bits, the triangulator broke ties differently, and
     * `c.step`'s deviation crossed its pin (0.04875 → 0.04896)
     * with no geometry wrong. Only an answer the end cannot stand in for is
     * treated as wrong.
     */
    if (
      solved.ok &&
      clamp(solved.value) !== solved.value &&
      !(dist(at(clamp(solved.value)), sample.p) <= tol.modelling)
    ) {
      const again = solveParameter(at, sample.p, swept(sample.p, clamp(seed)), tol);
      if (again.ok && clamp(again.value) === again.value) {
        solved = again;
        restarted = true;
      }
    }
    if (!solved.ok) return solved;
    if (restarted) {
      // The carried offset was the thing that was wrong; start the rate afresh.
      ratio = 1;
      s = solved.value;
    }
    // The local ratio between the two parameterisations, carried forward as the
    // next step's guess. On the cone that converges to cos(semi_angle) after one
    // sample and every later solve starts on the answer.
    if (sample.t !== previousT) ratio = (solved.value - s + (sample.t - previousT) * ratio) / (sample.t - previousT);
    previousT = sample.t;
    s = solved.value;
    const uv = curvePointAt(parameterCurve, s);
    out.push(v2(uv.x, uv.y));
  }
  return ok(out);
}

/** Samples along a bounded pcurve that choose a restart seed. */
const PCURVE_SWEEP = 64;

/** How many Newton steps a single parameter correspondence may take. */
const MAX_CORRESPONDENCE_STEPS = 40;

/**
 * The parameter `s` at which `at(s)` is `target`, from a nearby `seed`.
 *
 * Newton on `f(s) = (at(s) − target) · at'(s)`, the stationary condition for
 * distance — the same shape as `projectOntoNurbs` in `geometry.ts`, over a
 * composition this file cannot differentiate analytically. The derivative is a
 * central difference at a step scaled to the parameter, which is enough because
 * the solution is a ZERO of the distance rather than a minimum of it: the
 * target lies on the curve, so the iteration is refining an exact answer rather
 * than searching for an approximate one.
 */
function solveParameter(
  at: (s: number) => Vec3,
  target: Vec3,
  seed: number,
  tol: Tolerance,
): Result<number> {
  const scale = Math.max(Math.abs(seed), 1);
  // Cube root of the machine epsilon, scaled to the parameter: the step at
  // which a central difference's truncation and rounding errors balance. Same
  // derivation as `surfaceScaleAt`.
  const h = scale * Math.cbrt(Number.EPSILON);
  let s = seed;
  let residual = dist(at(s), target);

  for (let i = 0; i < MAX_CORRESPONDENCE_STEPS && residual > 0; i++) {
    const error = sub(at(s), target);
    const derivative = scale3(sub(at(s + h), at(s - h)), 1 / (2 * h));
    const denominator = dot(derivative, derivative);
    if (denominator === 0) break;
    let step = dot(error, derivative) / denominator;
    if (step === 0 || !Number.isFinite(step)) break;

    // ⚠⚠ **Backtracking, and it is not caution — it is the pole.** At a
    // degenerate point of a surface the derivative of this composition very
    // nearly vanishes: on a sphere every `u` maps to the same pole, so moving
    // along the pcurve barely moves the point. Newton's step is
    // `error·d / d·d`, which at a near-zero `d` is enormous, and one such step
    // walks the answer off the pole and down the meridian.
    //
    // Measured, on a filleted box's spherical corner: the meridian edge's first
    // sample came back at `v = −1.178` where the pole is at `−1.571`, so the
    // face's parameter-space boundary had a 0.39 gap in it and the triangles
    // spanning that gap missed the surface by 0.28 against a tolerance of 0.05.
    // Nothing about the mesh looked broken; it was simply the wrong shape near
    // every corner.
    //
    // Halving until the residual actually falls is the same safeguard
    // `length.ts` puts around its length inversion, for the same reason: a step
    // derived from a derivative is only as good as the derivative.
    let accepted = false;
    for (let back = 0; back < 24; back++) {
      const candidate = s - step;
      const next = dist(at(candidate), target);
      if (next < residual) {
        s = candidate;
        residual = next;
        accepted = true;
        break;
      }
      step /= 2;
    }
    if (!accepted) break;
    if (residual <= 0) break;
  }

  if (residual > tol.modelling) {
    return refuse("geometry.refuse.stepParameterCurveDisagrees", {
      residual: num(residual),
      tolerance: num(tol.modelling),
    });
  }
  return ok(s);
}

/**
 * The parameter range an `EDGE_CURVE` occupies on its own curve.
 *
 * STEP states an edge's ends as VERTICES — positions — so the range is
 * recovered by projecting them back onto the curve. The two cases that need
 * care are both about closure: an edge whose two vertices are the same instance
 * is the whole of a closed curve, and an edge on a conic that runs through the
 * parameter origin comes back with `t1 < t0` and needs a period added rather
 * than a swap, which would reverse it.
 */
function edgeRange(
  file: StepFile,
  edge: StepInstance,
  curve: StepCurve,
  context: StepContext,
  sameSense: boolean,
): Result<EdgeInterval> {
  const record = recordNamed(edge, "EDGE_CURVE")!;
  const startId = refAt(edge, record, 1);
  if (!startId.ok) return startId;
  const endId = refAt(edge, record, 2);
  if (!endId.ok) return endId;

  const periodic = curve.kind === "circle" || curve.kind === "ellipse";
  const [domainLo, domainHi] = curveDomain(curve);

  if (startId.value === endId.value) {
    // One vertex at both ends, so `from` is the same point either way.
    if (periodic) {
      /**
       * ⚠⚠⚠ **A closed circle starts at its VERTEX, which need not be `t = 0`.**
       * Until 2026-09-23 this returned `[0, 2π]` unconditionally, and the
       * endpoint substitution then moved the ring's first and last samples
       * onto the vertex, wherever it was. On `CAP_50SGV_8_10.stp` edge #4932
       * the vertex sits at `t = π`, so both ends of the ring were dragged
       * **6.5, the full diameter**, across the face. Found by
       * `Ring.surfaceGap`; the body was withheld for other refusals, so no
       * user received it.
       *
       * ⚠ `[0, 2π]` is kept when the vertex IS the `t = 0` point, by the
       * modelling tolerance, because that is exactly the question it answers.
       * Every fixture here is that case, and their parameters do not move.
       */
      const at = vertexPoint(file, startId.value);
      if (!at.ok) return at;
      if (dist(curvePointAt(curve, 0), at.value) <= context.tolerance.modelling) {
        return ok({ range: [0, 2 * Math.PI], from: "start" });
      }
      const t = paramAtPoint(curve, at.value, context.tolerance);
      if (!t.ok) return t;
      return ok({ range: [t.value, t.value + 2 * Math.PI], from: "start" });
    }
    if (Number.isFinite(domainLo) && Number.isFinite(domainHi)) {
      /**
       * ⚠⚠⚠ **A closed spline's ONE edge starts at its vertex, which need not
       * be the spline's own start.** The same defect as the closed circle
       * above, on a curve with no period to add: `[lo, hi]` walked from the
       * spline's start and the endpoint substitution then dragged both ends
       * of the ring onto the vertex, 8√2 across a radius-8 cap on the fixture
       * that found it (an agent's, 2026-09-23; no corpus file does this).
       *
       * So the interval runs from the vertex round to itself,
       * `[t_v, t_v + span]`, and `wrap` tells the reader that parameters past
       * `hi` mean `t − span`: it tessellates the two pieces and evaluates
       * through the closure. Only on a genuinely closed spline (ends meet,
       * middle does not), and only when the vertex is not already the start.
       */
      const at = vertexPoint(file, startId.value);
      if (!at.ok) return at;
      const m = context.tolerance.modelling;
      const P = (x: number): Vec3 => curvePointAt(curve, x);
      if (
        curve.kind === "bspline" &&
        dist(P(domainLo), at.value) > m &&
        dist(P(domainLo), P(domainHi)) <= m &&
        dist(P(domainLo), P((domainLo + domainHi) / 2)) > m
      ) {
        const t = paramAtPoint(curve, at.value, context.tolerance);
        if (!t.ok) return t;
        return ok({ range: [t.value, t.value + (domainHi - domainLo)], from: "start", wrap: true });
      }
      return ok({ range: [domainLo, domainHi], from: "start" });
    }
    return refuse("geometry.refuse.stepUnsupportedTopology", {
      entity: "closed edge on an unbounded curve",
      id: num(edge.id),
    });
  }

  const start = vertexPoint(file, startId.value);
  if (!start.ok) return start;
  const end = vertexPoint(file, endId.value);
  if (!end.ok) return end;

  const t0 = paramAtPoint(curve, start.value, context.tolerance);
  if (!t0.ok) return t0;
  const t1 = paramAtPoint(curve, end.value, context.tolerance);
  if (!t1.ok) return t1;

  /**
   * ⚠⚠⚠ **Ascending in the CURVE's parameter, like the periodic branch below.**
   * A `.F.` edge runs against its curve, so its interval is `[t(end),
   * t(start)]` and the walk starts at the END vertex.
   *
   * ⚠⚠ Until 2026-09-23 this returned `[t(start), t(end)]` whatever
   * `same_sense` said. That interval DESCENDS on a `.F.` edge, and
   * `tessellateStepCurve` walks a descending interval as given (measured:
   * `[30, 0]` on a line yields `30, 0`). So the samples ran in the EDGE's
   * direction, where `readOrientedEdge`'s `alongCurve` expects the CURVE's,
   * and the endpoint substitution (taught by `882c6c7` that `.F.` starts at
   * the END) swapped the two ends back. **On a two-point line the two errors
   * cancel exactly**; on a B-spline, sampled densely, the ends came back
   * reversed round an interior run and the face REFUSED. Measured on the
   * re-encoded fixtures: `e.step` meshed 2 of 6 faces, `h.step` 3 of 5.
   * **325 edges, all in `Schenkel.stp`** (320 lines, 5 B-splines). Found by `Ring.surfaceGap`, which read the
   * gap as the whole length of an edge. ⚠ `reversedSense.test.ts` could not
   * see it: its box has only lines, where the errors cancel.
   */
  if (!periodic) {
    /**
     * ⚠⚠⚠ **On a CLOSED spline, `lo` and `hi` are one point, and
     * `paramAtPoint` answers only one of them** (the nearer, `lo` on a tie).
     * A vertex at the closure is then the right point with possibly the wrong
     * parameter: an edge ending there came back `[π, 0]` where it is
     * `[π, 2π]`, so it was walked back over its neighbour's arc and the face
     * refused `polygonNotSimple`.
     *
     * An ascending interval cannot START at `hi` or END at `lo`, so on a
     * genuinely closed spline (ends meet, middle does not) those two answers
     * are read as the other end. Every other answer is left exactly as solved.
     * Found by an agent's constructed fixture, 2026-09-23; it fires on no file
     * in the corpus. ⚠ Not handled: a closed spline whose ONE edge has its
     * vertex away from the closure, which a single interval cannot express.
     */
    let [low, high] = sameSense ? [t0.value, t1.value] : [t1.value, t0.value];
    const m = context.tolerance.modelling;
    if (
      curve.kind === "bspline" &&
      (low === domainHi || high === domainLo) &&
      dist(curvePointAt(curve, domainLo), curvePointAt(curve, domainHi)) <= m &&
      dist(curvePointAt(curve, domainLo), curvePointAt(curve, (domainLo + domainHi) / 2)) > m
    ) {
      if (low === domainHi) low = domainLo;
      if (high === domainLo) high = domainHi;
    }
    return ok({ range: [low, high], from: sameSense ? "start" : "end" });
  }
  /**
   * ⚠⚠⚠ **`same_sense` decides WHICH ARC, not merely which direction.**
   *
   * The period rule above is right for an edge running WITH its curve. When
   * `EDGE_CURVE`'s fourth field is `.F.` the parameter DECREASES from start to
   * end, so `t1 < t0` is the ordinary case rather than a wrap, and adding a
   * period there takes the **complementary** arc.
   *
   * ⚠⚠ Measured against an independent implementation over **1,125 edges** of
   * three foreign files. Circles with `.F.` were wrong **47 times out of 49**, at a
   * length ratio of ~3.0: a 270° arc where the edge is 90°. Lines and
   * B-splines are not periodic and never reach here; they were right in all
   * 933 cases. With this rule: **47 fixed, 0 broken**, 1072 → 1119 of 1125.
   *
   * ⚠ `same_sense` was already read, and spent only on reversing the sample
   * list afterwards. The direction came out right and the arc was the wrong
   * three quarters of the circle — so the meshes that did build were built on
   * boundaries three times too long, silently. **17 of the 47 were on faces
   * that meshed successfully**, which is why this is a correctness fix and not
   * a refusal-count one.
   *
   * ⚠⚠⚠ It survived because **not one of this repository's 557 fixture edges
   * is `.F.`** — every fixture was written by one exporter or by hand, and this branch
   * had never once been taken. `test/step/edgeSense.test.ts` pins that.
   *
   * The interval returned is always low-to-high; the caller reverses it with
   * `alongCurve` when the traversal runs the other way.
   */
  const turn = 2 * Math.PI;
  const [lo, hi] = sameSense
    ? [t0.value, t1.value <= t0.value ? t1.value + turn : t1.value]
    : [t1.value >= t0.value ? t1.value - turn : t1.value, t0.value];
  /**
   * ⚠⚠⚠ **Lift the interval to the same BRANCH either spelling would use.**
   *
   * The two forms above give the same ARC and can place it a period apart:
   * a quarter of a circle written `.T.` comes out `[4.7124, 6.2832]` and the
   * identical quarter written `.F.` comes out `[-1.5708, 0]`. Same length,
   * same 3D points, parameters 2π apart — and that difference is **not**
   * harmless downstream, because `parametersAlong` seeds its correspondence
   * solve from these values and a `Line2d` pcurve maps its parameter affinely
   * onto `(u, v)`. A 2π shift in `s` becomes a 2π shift in `v`.
   *
   * ⚠⚠ Measured on `c.step`'s spherical faces: the negative branch drove `v`
   * to **−5π/2**, far outside a sphere's `[−π/2, π/2]`, which dragged
   * `surfaceScaleAt` from `√3` to `1` so the ring was scaled wrongly and
   * refinement never converged — 54 triangles became ~550 and the deviation
   * went from 0.047 to 1.835 against a 0.05 tolerance.
   *
   * ⚠ Invisible to the independent comparison, which scores arc LENGTH: both branches
   * measure π/2 exactly. Caught by re-encoding a fixture into the reversed
   * spelling and requiring the same solid back — `test/step/reversedSense.test.ts`.
   */
  const from = sameSense ? "start" : "end";
  return lo < 0 ? ok({ range: [lo + turn, hi + turn], from }) : ok({ range: [lo, hi], from });
}

/**
 * The interval an edge covers on its curve, and **which of its two vertices the
 * interval's FIRST parameter is.**
 *
 * ⚠⚠ `from` is returned rather than re-derived by the caller because the
 * caller re-derived it, from `same_sense`, and got it wrong on one branch of
 * two. The only code that knows which end the walk starts at is the code that
 * built the interval.
 */
interface EdgeInterval {
  readonly range: [number, number];
  readonly from: "start" | "end";
  /**
   * The range crosses a closed spline's closure: a parameter past the
   * domain's end means `t − span`. See the closed-edge branch of `edgeRange`.
   */
  readonly wrap?: boolean;
}

/** The two vertices an `EDGE_CURVE` runs between, as the file states them. */
function edgeVertices(
  file: StepFile,
  edge: StepInstance,
): Result<{ start: Vec3; end: Vec3 }> {
  const record = recordNamed(edge, "EDGE_CURVE")!;
  const startId = refAt(edge, record, 1);
  if (!startId.ok) return startId;
  const endId = refAt(edge, record, 2);
  if (!endId.ok) return endId;
  const start = vertexPoint(file, startId.value);
  if (!start.ok) return start;
  const end = vertexPoint(file, endId.value);
  if (!end.ok) return end;
  return ok({ start: start.value, end: end.value });
}

function vertexPoint(file: StepFile, id: number): Result<Vec3> {
  const vertex = instance(file, id);
  if (!vertex.ok) return vertex;
  const record = recordNamed(vertex.value, "VERTEX_POINT");
  if (record === null) {
    return refuse("geometry.refuse.stepUnsupportedTopology", {
      entity: nameOf(vertex.value),
      id: num(id),
    });
  }
  const pointId = refAt(vertex.value, record, 1);
  if (!pointId.ok) return pointId;
  return readPoint(file, pointId.value);
}

/**
 * The curve in `surface`'s parameter space that accompanies this 3D curve.
 *
 * A `SURFACE_CURVE`'s `associated_geometry` holds one `PCURVE` per surface the
 * curve lies on — two for an ordinary edge, since an edge belongs to two faces.
 * The right one is chosen by matching the `basis_surface` to this face's
 * surface, which is why the surface's entity id is carried around in
 * `StepSurface`.
 */
function findParameterCurve(
  file: StepFile,
  curveId: number,
  surface: StepSurface,
  context: StepContext,
  alongCurve: boolean,
): Result<StepCurve> {
  const found = instance(file, curveId);
  if (!found.ok) return found;

  const wrapper =
    recordNamed(found.value, "SURFACE_CURVE") ?? recordNamed(found.value, "SEAM_CURVE");
  if (wrapper === null) {
    return refuse("geometry.refuse.stepNoParameterCurve", {
      id: num(curveId),
      surface: num(surface.id),
    });
  }
  const associated = listAt(found.value, wrapper, 2);
  if (!associated.ok) return associated;

  const onThisSurface: number[] = [];
  for (const item of associated.value) {
    if (item.kind !== "ref") continue;
    const pcurve = instance(file, item.id);
    if (!pcurve.ok) return pcurve;
    const record = recordNamed(pcurve.value, "PCURVE");
    if (record === null) continue;
    const basisId = refAt(pcurve.value, record, 1);
    if (!basisId.ok) return basisId;
    if (basisId.value === surface.id) onThisSurface.push(item.id);
  }

  if (onThisSurface.length === 0) {
    return refuse("geometry.refuse.stepNoParameterCurve", {
      id: num(curveId),
      surface: num(surface.id),
    });
  }

  // ⚠⚠ **Two pcurves on the SAME surface means a seam, and the choice between
  // them is the whole of why a cylinder meshes or does not.**
  //
  // A closed surface has a seam where its parameter space wraps: on a cylinder
  // `u = 0` and `u = 2π` are one line in space and two lines in parameter
  // space. The side face's loop walks that line twice — down one branch and up
  // the other — and STEP writes both, as the two pcurves of a `SEAM_CURVE`, in
  // traversal order: the first for the edge walked ALONG its curve, the second
  // for the edge walked against it.
  //
  // Taking the first both times looks harmless and produces a "rectangle" with
  // two coincident sides — zero width, no interior, and a triangulation that
  // then fails or folds. It is what this reader did first: the cylinder came
  // back with 4044 triangles and a worst deviation of 10.7 on a radius of 8,
  // which is the shape of a face turned inside out rather than of one that is
  // merely coarse.
  // ⚠ **Superseded, and kept deliberately.** When this was written, taking
  // branch 0 both times turned the cylinder's side face into 4044 triangles at
  // a deviation of 10.7 — it was justified by measurement. It no longer is:
  // `parametersAlong` now SOLVES for the parameter rather than trusting the
  // pcurve's own, and that search recovers the correct branch whichever one it
  // is handed. The parameter-space rings are identical either way on every
  // seam-bearing face in the fixture set.
  //
  // Kept because the equivalence rests on the solve being able to reach the
  // target from the wrong branch, which holds when the two branches are 2π
  // apart and is not guaranteed for a file whose pcurves are parameterised
  // differently — and there the failure would be a refusal rather than a wrong
  // mesh only if the wrong branch is far enough away. `tools/mutate.mjs`
  // carries this as a proven-equivalent mutant, so if it ever becomes killable
  // again the pass reports it.
  const chosen = onThisSurface.length > 1 && !alongCurve ? onThisSurface[1] : onThisSurface[0];

  const pcurve = instance(file, chosen);
  if (!pcurve.ok) return pcurve;
  const record = recordNamed(pcurve.value, "PCURVE")!;
  const definitionId = refAt(pcurve.value, record, 2);
  if (!definitionId.ok) return definitionId;
  const definition = instance(file, definitionId.value);
  if (!definition.ok) return definition;
  const definitionRecord = recordNamed(definition.value, "DEFINITIONAL_REPRESENTATION");
  if (definitionRecord === null) {
    return refuse("geometry.refuse.stepNoParameterCurve", {
      id: num(curveId),
      surface: num(surface.id),
    });
  }
  const items = refListAt(definition.value, definitionRecord, 1);
  if (!items.ok) return items;
  if (items.value.length === 0) {
    return refuse("geometry.refuse.stepNoParameterCurve", {
      id: num(curveId),
      surface: num(surface.id),
    });
  }
  return readCurve(file, items.value[0], context);
}

// ── From rings to triangles ─────────────────────────────────────────────────

function meshRings(
  rings: readonly { ring: Ring; outer: boolean }[],
  surface: StepSurface,
  context: StepContext,
  sameSense: boolean,
  faceId: number,
): Result<FaceMesh> {
  // A file that marks no bound as outer is legal; the outer one is then the
  // ring enclosing the largest area in parameter space, which is what "outer"
  // means when nobody says.
  let outerAt = rings.findIndex((r) => r.outer);
  if (outerAt < 0) {
    let best = -1;
    rings.forEach((r, i) => {
      const area = Math.abs(ringArea(r.ring.uv));
      if (area > best) {
        best = area;
        outerAt = i;
      }
    });
  }
  if (outerAt < 0) return refuse("geometry.refuse.stepFaceNotClosed", { id: num(faceId) });

  const outer = rings[outerAt].ring;
  const holes = rings.filter((_, i) => i !== outerAt).map((r) => r.ring);

  const positions: Vec3[] = [...outer.xyz];
  const parameters: Vec2[] = [...outer.uv];
  for (const hole of holes) {
    // ⚠ Loops for the same reason as `concatMeshes` — see mesh.ts.
    for (const p of hole.xyz) positions.push(p);
    for (const p of hole.uv) parameters.push(p);
  }

  // ⚠ Triangulated in SCALED parameter space, and the scaling is the whole of
  // why the triangles come out shaped like the face rather than like its
  // parameterisation. See `surfaceScaleAt`. Scaling by two positive factors
  // leaves every containment test and every winding unchanged, so this is a
  // change of units and not of geometry — the unscaled `parameters` are what
  // the surface is evaluated at afterwards.
  const centre = meanOf(outer.uv);
  const metric = surfaceScaleAt(surface, centre.x, centre.y);
  const scaled = (ring: readonly Vec2[]): Vec2[] =>
    ring.map((p) => v2(p.x * metric.u, p.y * metric.v));

  const triangles = triangulate(
    scaled(outer.uv),
    holes.map((h) => scaled(h.uv)),
  );
  if (!triangles.ok) return triangles;

  // ⚠ Which edges the refinement may NOT touch. A ring's consecutive pairs are
  // the face's boundary, and that boundary is shared vertex-for-vertex with the
  // faces across it — both sides tessellated the same 3D curve to the same
  // tolerance. Splitting one here would split it on one side only, and every
  // such vertex is a crack. See `refineFace`.
  const boundary = new Set<string>();
  let at = 0;
  for (const ring of [outer, ...holes]) {
    for (let i = 0; i < ring.uv.length; i++) {
      const a = at + i;
      const b = at + ((i + 1) % ring.uv.length);
      boundary.add(a < b ? `${a},${b}` : `${b},${a}`);
    }
    at += ring.uv.length;
  }

  /**
   * ⚠⚠ **Interior points placed by the surface's curvature, before
   * refinement.** Without them the ear clip's boundary-only slivers are what
   * refinement bisects: a quarter sphere took 14,644 triangles at 5e-3 where
   * ~2,200 would do. Spheres and tori are seeded on a metric-graded grid;
   * cylinders and cones, straight along their axis, are only flipped in the
   * metric. See `metricSeed.ts`.
   */
  let seeded: [number, number, number][] = triangles.value;
  const exact = secondFormOf(surface, context.tolerance);
  // ⚠ A revolution's metric costs B-spline derivatives per call: tabulate it
  // over this face's `v` range. The analytic kinds are closed-form already.
  const vs = [...outer.uv, ...holes.flatMap((h) => h.uv)].map((p) => p.y);
  const curvature =
    exact !== null && surface.kind === "revolution"
      ? tabulated(exact, Math.min(...vs), Math.max(...vs))
      : exact;
  if (curvature !== null) {
    // ⚠ Each seed makes about two triangles, so half the budget is the most
    // seeds a face can take and still be refined.
    const seeds = seedGrid(
      [outer.uv, ...holes.map((h) => h.uv)],
      curvature,
      context.tolerance.tessellation,
      context.triangleBudget / 2,
    );
    if (seeds.length > 0) {
      seeded = insertInMetric(parameters, seeded, boundary, seeds, curvature, (p, host) => {
        // ⚠ The parameters are pushed by `insertInMetric`; the position is
        // pushed here, in step, and only for a point that is a new point.
        const x = surfaceAt(surface, p.x, p.y);
        if (!host.every((i) => dist(positions[i], x) > context.tolerance.modelling)) return false;
        positions.push(x);
        return true;
      });
    } else if (curvature.straight) {
      seeded = flipInMetric(parameters, seeded, boundary, curvature, meanOf(outer.uv).y);
    }
    // ⚠⚠ In 3D, not in the metric: a flip above can make a seam's two copies
    // an edge of a real triangle, which duplicates the seam's own edge. A
    // horn torus's pinch did, and cracked the shell. See the function.
    seeded = flipCoincidentEdges(parameters, positions, seeded, boundary);
  }

  // ⚠ `true`: these rings are one continuous chart (`continueFrom`), so no
  // midpoint may wrap. See `refineFace`'s `oneChart`.
  const refined = refineFace(
    positions,
    parameters,
    seeded,
    boundary,
    surface,
    context.tolerance,
    context.triangleBudget,
    true,
  );
  return ok({
    mesh: {
      positions: refined.mesh.positions,
      triangles: refined.mesh.triangles.map((t) => orient(t, sameSense)),
    },
    worstDeviation: refined.worstDeviation,
    boundaryLimited: refined.boundaryLimited,
    // ⚠ Filled in by `buildFace`, which is the one place that has the rings.
    worstEdgeDeviation: 0,
  });
}

const meanOf = (ring: readonly Vec2[]): Vec2 =>
  v2(
    ring.reduce((n, p) => n + p.x, 0) / ring.length,
    ring.reduce((n, p) => n + p.y, 0) / ring.length,
  );

const ringArea = (ring: readonly Vec2[]): number => {
  let total = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    total += (ring[j].x - ring[i].x) * (ring[j].y + ring[i].y);
  }
  return total;
};

/**
 * A whole surface, meshed over its own parameter domain.
 *
 * Only for the surfaces whose natural domain is BOUNDED — a sphere and a torus
 * close on themselves in both directions, so "the whole surface" is a finite
 * thing to mesh. A cylinder or a plane with no trimming loop is unbounded in at
 * least one direction and there is nothing to mesh; refusing says so.
 */
/**
 * Is this face a BAND — a strip of a closed surface bounded by its rims, rather
 * than a region bounded by a loop that encloses area in parameter space?
 *
 * ⚠⚠ **36 of the 40 faces NIST's 144-face part could not mesh are this shape**,
 * measured 2026-09-06 by classifying every one of them. Each ring is a full turn
 * at constant `v` — a LINE in parameter space, not a boundary — so the rings do
 * not bound the face at all: **they are its `v` limits, and `u` runs the whole
 * period between them.** Handing them to an ear-clipper asks it to find the
 * interior of a shape with no interior, which it reports as `polygonNotSimple`
 * or `polygonHoleNotInside` depending on the accident of which ring came first.
 * One cause wearing two names.
 *
 * ⚠ This does not arise with pcurves, because a producer that writes them
 * writes the seam edges too: the fixtures' exporter spells the same cylinder
 * as a loop that walks down one branch and up the other, which IS a closed
 * region in parameter space. The rims-only spelling is legal and is what AP203 geometry-only files
 * contain.
 *
 * ⚠⚠ **A band's edges need not be FLAT, and the first version of this required
 * that they were.** It asked for two rings at constant `v`, which is a property
 * of the 36 faces it was written from and not of a band. `#283` and its three
 * twins have a rim at constant `v` and a **four-edge** far boundary that also
 * goes all the way round while varying by 1.0 — a band whose top edge is not a
 * circle. They were censused as "structurally distinct" and are not; the rule
 * was inferred from the cases that motivated it, which is the pcurve assumption
 * one level down.
 *
 * ⚠ What defines a band is that BOTH rings wrap. A genuine hole does not, which
 * is what keeps an outer-boundary-with-a-hole out of this path.
 */
function bandLimits(
  rings: readonly { ring: Ring; outer: boolean }[],
  surface: StepSurface,
): { low: Ring; high: Ring } | null {
  const period = surfacePeriods(surface);
  // ⚠ Only `u`-periodic surfaces, and only the `v`-bounded direction. A torus
  // is periodic in both, and a band in `v` would be the same argument with the
  // axes exchanged — not built, because the corpus contains none and building
  // for a case nobody has is how the pcurve assumption got here.
  const turn = period.u;
  if (turn === null || rings.length !== 2) return null;
  // ⚠⚠ Not a closed B-spline, which has had a period only since 2026-09-23.
  // A band on one is legal and would mesh here, but nothing in either corpus
  // has one to measure against, and `meshBand` adds interior rows only for
  // the analytic kinds whose curvature in `v` it knows.
  if (surface.kind === "nurbs") return null;

  /**
   * ⚠⚠ **Does this ring go all the way round, and where in `v` does it sit?**
   *
   * The ring is closed, so the only stretch of `u` its samples do not cover is
   * the closing segment, whose extent is at most the largest step observed.
   * `span ≥ turn − maxStep` is therefore exact rather than tuned.
   *
   * ⚠ Two earlier formulations were both wrong at a boundary. "Span plus one
   * median step equals the period" holds for a ring of ONE closed edge, where
   * `readLoop` drops the single last point — and fails for a FOUR-edge loop
   * whose joins are all present, whose span is already the full period, so
   * adding a step overshoots by exactly one.
   */
  const asWrappingRing = (r: Ring): { v: number } | null => {
    if (r.uv.length < 3) return null;
    const us = r.uv.map((p) => p.x);
    const vs = r.uv.map((p) => p.y);
    const steps = us.slice(1).map((x, i) => Math.abs(x - us[i]));
    const maxStep = Math.max(...steps);
    const span = Math.max(...us) - Math.min(...us);
    if (span < turn - maxStep - turn * Number.EPSILON * 8) return null;
    // ⚠ The MEAN, because the ring need not be flat — see below. For a rim it
    // is the rim's own `v`; for an uneven edge it is where that edge sits on
    // average, which is all that is needed to say which side of the band it is.
    return { v: vs.reduce((t, x) => t + x, 0) / vs.length };
  };

  const a = asWrappingRing(rings[0].ring);
  const b = asWrappingRing(rings[1].ring);
  if (a === null || b === null || a.v === b.v) return null;
  return a.v < b.v
    ? { low: rings[0].ring, high: rings[1].ring }
    : { low: rings[1].ring, high: rings[0].ring };
}

/**
 * The strip between two rims, using the rims' OWN points on its boundary.
 *
 * ⚠⚠ **The boundary points are the rings', never re-evaluated from the
 * surface.** Two faces meeting along a rim must share the same points exactly;
 * re-evaluating gives two answers a few ulps apart and leaves a crack no
 * tolerance closes — the same rule the trimmed path follows and for the same
 * measured reason.
 *
 * ⚠ The two rims may carry different numbers of points, so the strip is walked
 * as two contours rather than gridded: at each step whichever contour is
 * further behind in FRACTIONAL progress advances. Matching on progress rather
 * than on `u` is what keeps it stable when the rims are sampled at different
 * densities, which they are — 10 points against 12 on the same face.
 */
function meshBand(
  low: Ring,
  high: Ring,
  surface: StepSurface,
  context: StepContext,
  sameSense: boolean,
): Result<FaceMesh> {
  /**
   * ⚠ Both rims walked in the same direction round the axis. A face's outer and
   * inner bounds are traversed oppositely by convention, so one of the two
   * arrives reversed; strip-walking them as given would produce a twisted band.
   */
  const rising = (r: Ring): Ring =>
    r.uv[r.uv.length - 1].x >= r.uv[0].x
      ? r
      : { uv: [...r.uv].reverse(), xyz: [...r.xyz].reverse(), edgeDeviation: r.edgeDeviation, surfaceGap: r.surfaceGap };
  const a = rising(low);
  /**
   * ⚠⚠ **Both rims indexed by ANGULAR PROGRESS from the low rim's start, rather
   * than rotated into alignment.** This replaced a rotation, and the rotation is
   * worth recording because its failure was subtle and expensive.
   *
   * The walk pairs the rims by `u`, which is only the right pairing if they
   * begin at the same place around the axis; they do not, since each loop starts
   * wherever its first edge starts. Rotating the high rim to begin beside the
   * low one is correct **as a cycle and wrong as an ARRAY**: the points moved
   * from the front then belong to the next turn, so the sequence ran
   * `−5.934 … 0.000` and dropped back to `−6.283`. The merge assumes monotonic
   * `u`, so at that discontinuity it paired a point near `0` with one near
   * `−2π` — **diametrically opposite on the cylinder.**
   *
   * ⚠ Measured: every failing band deviated by **0.85 to 0.97 times its own
   * radius**. The BIMODALITY identified it — a face was either at tolerance or
   * off by its whole radius, never in between, which is a topology fault and not
   * a sampling one. **The refusal said `stepFaceOutsideTolerance` and the
   * tolerance was never the cause**, exactly as Draft's session warned after
   * watching three sessions take a diagnosis from a refusing branch's message.
   *
   * ⚠⚠ Adding the period to the wrapped points fixed four cylinders and **broke
   * two cones**, which is what said the rotation was the wrong mechanism rather
   * than a mechanism with a bug. A progress key needs no array to be monotonic
   * and no points to be moved: `(u − u₀) mod 2π` is a position on the turn, and
   * sorting by it is what "start where the other one starts, going the same way"
   * actually means.
   *
   * ⚠ The surface's own period, which is `2π` for every analytic kind and
   * `hi − lo` for a closed B-spline — see `nurbsPeriods`. `bandLimits` only
   * sends a surface here once it has one.
   */
  const turn = surfacePeriods(surface).u ?? 2 * Math.PI;
  const progress = (u: number): number => {
    const d = (u - a.uv[0].x) % turn;
    return d < 0 ? d + turn : d;
  };
  const raw = rising(high);
  const order = raw.uv
    .map((p, i) => ({ i, at: progress(p.x) }))
    .sort((x, y) => x.at - y.at);
  const b: Ring = {
    uv: order.map((o) => raw.uv[o.i]),
    xyz: order.map((o) => raw.xyz[o.i]),
    // ⚠ Reordering a ring's vertices does not change how far its chords lie
    // from the curve — the same chords, listed from a different start.
    edgeDeviation: raw.edgeDeviation,
    surfaceGap: raw.surfaceGap,
  };

  /**
   * ⚠⚠ **Rows THROUGH the band, and only where the surface curves in `v`.**
   *
   * A cylinder and a cone are RULED: the straight line from a point on one rim
   * to the point opposite lies in the surface, so a two-row strip is exact and
   * an interior row would be triangles bought for nothing. **A torus is not.**
   * The same line cuts through the tube, and the error is the sagitta of the
   * minor circle over the whole `v` span — which refinement cannot reach,
   * because both rims are locked and until a row exists there is nothing
   * interior to split.
   *
   * ⚠ The count comes from the same chord bound the conic tessellator uses, on
   * the radius the surface turns through as `v` advances: the tube's minor
   * radius for a torus, the sphere's own radius for a sphere. Nothing is chosen
   * — a ruled surface gets one row because `radiusInV` is null for it.
   *
   * ⚠⚠ Interior rows are only added when **both rims are at constant `v`**. A
   * band whose far edge steps — `#283`'s shoulder cut — has no single `v` for a
   * row to sit at, and inventing one would be a surface this file made up. Those
   * are cylinders here and ruled, so it costs nothing today; a curved band with
   * an uneven edge would refuse on tolerance, correctly and by name.
   */
  const radiusInV =
    surface.kind === "torus" ? surface.minor : surface.kind === "sphere" ? surface.radius : null;
  const vOf = (r: Ring): number => r.uv.reduce((t, p) => t + p.y, 0) / r.uv.length;
  /**
   * ⚠ "At constant `v`" is a DISTANCE question, so it is asked in millimetres
   * and converted — the same way `bandLimits` asks it, and for the same
   * reason. The first version compared against a bare `1e-12` and the discipline
   * test caught it.
   */
  const flat = (r: Ring): boolean => {
    const vs = r.uv.map((p) => p.y);
    const scale = surfaceScaleAt(surface, r.uv[0].x, r.uv[0].y);
    const bound = scale.v > 0 ? context.tolerance.modelling / scale.v : 0;
    return Math.max(...vs) - Math.min(...vs) <= bound;
  };
  const vLow = vOf(a);
  const vHigh = vOf(b);
  let rows = 1;
  if (radiusInV !== null && radiusInV > 0 && flat(a) && flat(b)) {
    const ratio = Math.max(-1, 1 - Math.min(context.tolerance.tessellation, radiusInV) / radiusInV);
    const step = Math.acos(ratio);
    rows = Math.max(1, Math.min(MAX_DOMAIN_DIVISIONS, Math.ceil(Math.abs(vHigh - vLow) / step)));
  }

  /**
   * ⚠ Interior rows are sampled at the MERGED `u` of both rims, so a row lines
   * up with every column the strip already has and no new column is invented.
   */
  /**
   * ⚠ Predicted from the construction below — `2 · (m + n) · (rows − 1) + m + n`
   * strips — and checked before a single vertex is allocated.
   */
  const predicted = 2 * (a.uv.length + b.uv.length) * Math.max(1, rows - 1) + a.uv.length + b.uv.length;
  if (predicted > MAX_FACE_TRIANGLES) {
    return refuse("geometry.refuse.stepMeshTooLarge", {
      triangles: num(predicted),
      limit: num(MAX_FACE_TRIANGLES),
    });
  }

  const merged = [...a.uv.map((p) => p.x), ...b.uv.map((p) => p.x)]
    .map((u) => ({ u, at: progress(u) }))
    .sort((x, y) => x.at - y.at);

  const positions: Vec3[] = [...a.xyz];
  const parameters: Vec2[] = [...a.uv];
  const m = a.xyz.length;
  const interiorBase: number[] = [];
  const interiorUv: Vec2[] = merged.map((x) => v2(x.u, 0));
  for (let r = 1; r < rows; r++) {
    const v = vLow + ((vHigh - vLow) * r) / rows;
    interiorBase.push(positions.length);
    for (const x of merged) {
      parameters.push(v2(x.u, v));
      positions.push(surfaceAt(surface, x.u, v));
    }
  }
  const bBase = positions.length;
  positions.push(...b.xyz);
  parameters.push(...b.uv);
  const n = b.xyz.length;
  const A = (i: number): number => i % m;
  const B = (j: number): number => bBase + (j % n);

  /**
   * ⚠⚠ **`m + n` steps, which is the count that closes the band exactly.**
   * Each step advances one contour by one point, and the walk finishes when
   * both have gone all the way round — so every segment of both rims is used
   * exactly once and the strip has no gap and no overlap. A loop bounded by
   * `i < m && j < n` stops early and leaves a wedge open.
   */
  /**
   * ⚠⚠ **Paired by `u`, not by fractional progress along each rim.**
   *
   * A band's ruling runs at constant `u` — on a cylinder that is the axial line,
   * on a cone the slant, on a torus the tube's cross-section — so the point on
   * one rim that belongs beside a point on the other is **the one at the same
   * `u`**. Progress pairing assumes the two rims distribute their samples the
   * same way along the turn, and they do not: `#283`'s rim is one closed circle
   * of 10 uniform points and its far boundary is FOUR edges whose points bunch
   * at the joins. Measured with progress pairing: **435× the tolerance**, on
   * faces that meshed and looked plausible.
   *
   * ⚠ Progress pairing was right for the 34 flat-rim bands only because two
   * circles of a full turn distribute the same way. Another rule that held for
   * the cases it was written from.
   */
  // ⚠ Compared on PROGRESS round the turn, so neither array has to be
  // monotonic in `u` and neither has to start where the other does.
  /**
   * ⚠⚠ **Progress UNWRAPPED along the row, not taken point by point.** `%`
   * maps a point at exactly the start's angle to `0`, which is right for the
   * start and wrong for a point that closes the turn back onto it: `#283`'s
   * rim ends with a vertical step at the angle it began at, so its last point
   * was keyed `0` — before every other point of the row — instead of `2π`.
   * A drop of more than half a turn along the row is the row going round, so
   * it is a full turn added, never a step backwards. `b` and the interior
   * rows are sorted on progress and never drop; `a` is walked as given.
   */
  const keysOf = (arr: readonly Vec2[]): number[] => {
    const keys: number[] = [];
    for (const p of arr) {
      const at = progress(p.x);
      keys.push(keys.length > 0 && at < keys[keys.length - 1] - turn / 2 ? at + turn : at);
    }
    return keys;
  };
  const uAt = (keys: readonly number[], k: number): number =>
    keys[k % keys.length] + (k >= keys.length ? turn : 0);
  const triangles: [number, number, number][] = [];
  /**
   * One strip between two closed rows, each given as its own `uv` list and a
   * function from index to vertex id. ⚠ `low.length + high.length` steps is the
   * count that closes it exactly: every segment of both rows is used once, so
   * the strip has no gap and no overlap. A loop bounded by `i < m && j < n`
   * stops early and leaves a wedge open.
   */
  const strip = (
    lowUv: readonly Vec2[],
    lowAt: (i: number) => number,
    highUv: readonly Vec2[],
    highAt: (j: number) => number,
  ): void => {
    const p = lowUv.length;
    const q = highUv.length;
    const lowKey = keysOf(lowUv);
    const highKey = keysOf(highUv);
    let i = 0;
    let j = 0;
    /**
     * ⚠⚠ **Pairing by `u` is only a preference; a triangle wound BACKWARDS is
     * never taken while the other advance gives one wound forwards.**
     *
     * A rim that STEPS — two consecutive points at the same `u` — has no `u`
     * order between them, and the merge then puts the other row's apex on
     * whichever side it was already on. For a step TOWARD the other row that
     * is the right side; for a step AWAY from it, the wrong one. `#283`'s rim
     * runs at `v = 1` to `u = 0.12533`, drops to `v = 0` there, and the merge
     * joined that drop to the apex at `u = 0.06684`: a triangle wound
     * backwards, lying over the region below `v = 1` that is not in the face.
     * Measured on NIST's `ftc-06`: one per face on `#283`, `#295`, `#297`,
     * `#299`, **0.48% of each face's area inside out**.
     *
     * ⚠ Every strip triangle is anticlockwise in (progress, `v`), because the
     * low row is below the high one and both are walked forwards. Only a
     * STRICTLY backward choice is overridden, and only by a strictly forward
     * one: a flat triangle stays as the merge made it (see `collapsed`, where
     * a T-junction's flat triangle is what keeps a seam stitched).
     */
    const corner = (keys: readonly number[], at: (k: number) => number, k: number): Vec2 =>
      v2(uAt(keys, k), parameters[at(k)].y);
    const turning = (x: Vec2, y: Vec2, z: Vec2): number =>
      (y.x - x.x) * (z.y - x.y) - (y.y - x.y) * (z.x - x.x);
    for (let k = 0; k < p + q; k++) {
      let takeLow = j >= q || (i < p && uAt(lowKey, i + 1) <= uAt(highKey, j + 1));
      if (i < p && j < q) {
        const l0 = corner(lowKey, lowAt, i);
        const h0 = corner(highKey, highAt, j);
        const byLow = turning(l0, corner(lowKey, lowAt, i + 1), h0);
        const byHigh = turning(l0, corner(highKey, highAt, j + 1), h0);
        if (takeLow ? byLow < 0 && byHigh > 0 : byHigh < 0 && byLow > 0) takeLow = !takeLow;
      }
      if (takeLow) {
        triangles.push([lowAt(i), lowAt(i + 1), highAt(j)]);
        i++;
      } else {
        triangles.push([lowAt(i), highAt(j + 1), highAt(j)]);
        j++;
      }
    }
  };

  if (rows === 1) {
    strip(a.uv, A, b.uv, B);
  } else {
    const row = (r: number) => (k: number) => interiorBase[r] + (k % interiorUv.length);
    strip(a.uv, A, interiorUv, row(0));
    for (let r = 0; r + 1 < interiorBase.length; r++) {
      strip(interiorUv, row(r), interiorUv, row(r + 1));
    }
    strip(interiorUv, row(interiorBase.length - 1), b.uv, B);
  }

  /**
   * ⚠⚠ **Every rim segment is a boundary edge and refinement must not split
   * one.** Both rims are shared vertex-for-vertex with the faces across them —
   * the same 3D curve, tessellated once — so splitting a rim segment here
   * splits it on ONE side only, and every such vertex is a crack.
   *
   * ⚠ The first version of this function passed `new Set(triangles.flatMap(() =>
   * []))`, which is an empty set written to look like a computation. It was a
   * placeholder, it was left in, and it cost **425 unshared edges** on NIST's
   * 144-face part — a shell far more cracked than the one it replaced. The face
   * count went up and the only number that matters went the wrong way.
   */
  const boundary = new Set<string>();
  for (let i = 0; i < m; i++) {
    const x = A(i);
    const y = A(i + 1);
    boundary.add(x < y ? `${x},${y}` : `${y},${x}`);
  }
  for (let j = 0; j < n; j++) {
    const x = B(j);
    const y = B(j + 1);
    boundary.add(x < y ? `${x},${y}` : `${y},${x}`);
  }

  const refined = refineFace(positions, parameters, triangles, boundary, surface, context.tolerance, context.triangleBudget);
  return ok({
    mesh: {
      positions: refined.mesh.positions,
      triangles: refined.mesh.triangles.map((t) => orient(t, sameSense)),
    },
    worstDeviation: refined.worstDeviation,
    boundaryLimited: refined.boundaryLimited,
    // ⚠ Filled in by `buildFace`, which is the one place that has the rings.
    worstEdgeDeviation: 0,
  });
}

/**
 * Is this face a rim closing on a single POINT — a cone from its base circle to
 * its apex?
 *
 * ⚠⚠ **Two of the six faces that hold NIST's part open are this**, and they were
 * queued last because they were the smallest count. Measuring the floor — **424
 * of 475 unshared edges are the six refused faces' own boundaries** — showed the
 * six are the blocker rather than the remainder. A refused face leaves every one
 * of its boundary edges used once, by the neighbour that did mesh, so the shell
 * cannot close until they do. "Smallest count last" was exactly backwards.
 *
 * ⚠ One `EDGE_LOOP` carrying a full turn, and one `VERTEX_LOOP` carrying the
 * apex. The rim is a LINE in parameter space, so an ear-clipper reports
 * `polygonNotSimple` — the same true-about-the-parameters, false-about-the-
 * geometry answer the band case gives.
 */
/**
 * ⚠⚠ **Which pole a spherical cap closes on, DERIVED — not measured from the
 * cases in front of it, which is how it was wrong before.**
 *
 * ISO 10303-42: an outer bound is traversed so that the topological normal `n`
 * and the loop tangent `t` satisfy **`n × t` pointing toward the face's
 * INTERIOR**. Composing the three facts this surface supplies:
 *
 * - `∂u × ∂v = R² cos v · r̂`, outward for all `|v| < π/2` — **asserted as a
 *   test, not assumed**, because it rests on the placement frame being
 *   right-handed (`capDirection.test.ts`).
 * - so `n = sameSense ? r̂ : −r̂`, and `t = rising ? +û : −û`.
 * - `(û, v̂, r̂)` is right-handed, so `r̂ × û = v̂`.
 *
 * | `sameSense` | traversal | `n × t` | interior |
 * | --- | --- | --- | --- |
 * | `.T.` | rising | `r̂ × û = v̂` | `+v` |
 * | `.T.` | falling | `−v̂` | `−v` |
 * | `.F.` | rising | `−v̂` | `−v` |
 * | `.F.` | falling | `+v̂` | `+v` |
 *
 * which collapses to **`sameSense === rising`**.
 *
 * ⚠⚠ **The rule this replaced was `rising → −π/2` and consulted `sameSense` not
 * at all** — wrong in the mapping AND missing a factor. It put both of NIST's
 * caps on the wrong pole: 130° undercut faces meshed as 50° domes buried inside
 * their own stems, 316 of 421 vertices inside the solid's material.
 *
 * ⚠ **It does not depend on the rim's latitude**, which is the point: an
 * equatorial rim makes both candidate regions hemispheres, so every
 * proximity- or size-based heuristic is undefined there while this one is not.
 * Draft's PM raised that case; `capDirection.test.ts` pins it on a built fixture
 * because the corpus has no constant-`v` great-circle rim.
 *
 * ⚠ Written in ONE place on purpose. The rule it replaced was spelled out twice
 * — once for the apex's POSITION and once for its PARAMETER — so correcting one
 * site would have put the point at one pole and its parameter at the other.
 */
export function spherePoleV(rimU: readonly number[], sameSense: boolean): number {
  const rising = rimU[rimU.length - 1] >= rimU[0];
  return sameSense === rising ? Math.PI / 2 : -Math.PI / 2;
}

function apexCap(
  rings: readonly { ring: Ring; outer: boolean }[],
  surface: StepSurface,
  tol: Tolerance,
  apex: Vec3 | null,
  sameSense: boolean,
): { rim: Ring; apex: Vec3 } | null {
  if (rings.length !== 1) return null;
  const rim = rings[0].ring;
  if (rim.uv.length < 3) return null;
  const turn = surfacePeriods(surface).u;
  if (turn === null) return null;
  // ⚠ Not a closed B-spline — see `bandLimits`, for the same reason: the cap
  // routes know a cone's apex and a sphere's pole, not a spline's.
  if (surface.kind === "nurbs") return null;

  const vs = rim.uv.map((p) => p.y);
  const us = rim.uv.map((p) => p.x);
  const scale = surfaceScaleAt(surface, us[0], vs[0]);
  const flat = scale.v > 0 ? tol.modelling / scale.v : 0;
  if (Math.max(...vs) - Math.min(...vs) > flat) return null;
  // ⚠ Travel is the span PLUS one step, because `readLoop` drops each edge's
  // last point — see `bandLimits`, where getting this wrong classified every
  // rim in the file as a partial arc.
  const steps = us.slice(1).map((x, i) => Math.abs(x - us[i])).sort((a, b) => a - b);
  const median = steps[Math.floor(steps.length / 2)];
  const travel = Math.max(...us) - Math.min(...us) + median;
  if (Math.abs(travel - turn) > median / 2) return null;
  if (apex !== null) return { rim, apex };

  /**
   * ⚠⚠ **A sphere's POLE is computed, and the cone's apex is not — the
   * difference is whether anything else has an opinion about the point.**
   *
   * A cone's apex is written in the file as a `VERTEX_LOOP`, and the faces
   * meeting there use that vertex; computing it instead would land a few ulps
   * away and leave a crack. **`#304` and `#353` of NIST's part have a single
   * `FACE_OUTER_BOUND` and no `VERTEX_LOOP` at all** — the cap closes on itself,
   * nothing else touches the pole, and there is no other opinion to disagree
   * with. So it is derived, exactly, from the surface's own equation.
   *
   * ⚠⚠⚠ **THE POLE RULE BELOW IS WRONG, AND IT IS WRONG ON BOTH CAPS IN THE
   * CORPUS. Do not read the sign as load-bearing — it is a pinned defect.**
   * `test/step/cone.test.ts` → *"the meshed cap is buried in the stem"* holds the
   * witness. Fixing it needs the seam
   * fault below fixed FIRST, or both faces refuse.
   *
   * The rule was `rising → −π/2`, chosen because the other way deviated
   * **6.12e-1 against a radius of 0.625** and the small cap passed. Both halves
   * of that reasoning were wrong:
   *
   * ⚠⚠ **The witness was never missing.** This comment used to say only one
   * traversal direction was witnessed and a second file was needed. The
   * discriminator is in the NEIGHBOURS: `#304`'s rim is an inner bound of fillet
   * torus `#367`, below which sits cylinder `#305` of radius 0.450. The profile
   * in (radius, y) is a **ball on a stem** — stem 0.450 up to y = 2.01847,
   * fillet out to 0.47917 at y = 2.09872, then the sphere must keep RISING to
   * its equator at 0.625 and on to its far pole. 130°, past the equator, an
   * undercut. This rule turns back DOWN instead and fans to the near pole, and
   * **316 of the 421 resulting vertices sit inside the stem's own material.**
   * The tube centre is at |CQ| = 0.750000000 = R + r, so the fillet is tangent
   * EXTERNALLY; the two faces leave the shared rim on the same side
   * (`dot = 1.000000`), which no manifold shell can do.
   *
   * ⚠⚠ **And the tolerance guard rewards the wrong answer, so the 6.12e-1 was
   * never evidence.** `worstDeviation` measures distance from the triangles to
   * the SURFACE, and the wrong region lies exactly on the surface — it passes at
   * 1.7986e-3 against 1.9685e-3. **A measure of how far from the surface says
   * nothing about WHICH PART of the surface.** The correct region refuses only
   * because the cap path has a separate seam fault: its refinement joins
   * near-equator vertices **1.236 apart on a ball of radius 0.625**, the same
   * across-the-seam pairing already fixed once in `meshBand`, and invisible here
   * until a cap was big enough to need many rings. Swept: 5.69e-1, 6.10e-1,
   * 6.18e-1, then **3.05e-5** at τ = 0.0005 — a four-order collapse, which is a
   * topology fault papered over by refinement, not coarseness.
   *
   * ⚠⚠ **What this cost:** `units.test.ts`'s headline *"imports WHOLE — all 144
   * faces"* is 142 once the region is right, and the shell's watertightness,
   * whole-number genus and positive volume were all measured on a solid with two
   * domes buried in their own stems. **The topology oracles cannot see it** — a
   * wrong cap still closes its rim, so it is a disc either way.
   *
   * ⚠ Proximity was dismissed as "right for a small cap and wrong for one past
   * the equator, with no signal when it is wrong." On this corpus proximity
   * would have been RIGHT, and the rule that replaced it had no signal either.
   *
   * ⚠⚠ Before this, those two faces went to the ear-clipper — a rim is a LINE in
   * parameter space, so it found some interior in a shape with none — and
   * meshed at **0.34 of the sphere's own radius.** They did not refuse: the
   * tolerance rule guards the DERIVED paths, and a face reaching the polygon
   * path is not on one. The same bimodal signature as the cylinders, a third of
   * a radius rather than a multiple of a tolerance.
   */
  if (surface.kind !== "sphere") return null;
  const poleV = spherePoleV(us, sameSense);
  return { rim, apex: surfaceAt(surface, us[0], poleV) };
}

/**
 * A fan from the apex to every point of the rim.
 *
 * ⚠⚠ **The apex is the FILE's point and the rim is the RIM's points**, neither
 * re-evaluated. Every face meeting at that apex uses the same vertex the file
 * names; a fan built to a computed apex would sit a few ulps away and leave a
 * hole no tolerance closes. That is the rule the whole trimmed path follows.
 *
 * ⚠ Exact for a cone with no refinement in `v`: a cone is RULED, so the straight
 * line from the apex to a rim point lies in the surface. All the deviation there
 * can be is the rim's own chord error, which the edge tessellator already bounded.
 */
function meshApexCap(
  rim: Ring,
  apex: Vec3,
  surface: StepSurface,
  context: StepContext,
  sameSense: boolean,
): Result<FaceMesh> {
  /**
   * ⚠ The apex's parameters take `u` from the rim point they fan to, not a
   * single arbitrary value. At an apex every `u` maps to the same place, so any
   * choice is right in space — but `refineFace` measures in parameter space,
   * and one fixed `u` makes every fan triangle look like it spans the whole
   * turn.
   */
  const apexV = (() => {
    const scale = surfaceScaleAt(surface, rim.uv[0].x, rim.uv[0].y);
    void scale;
    // The apex sits where the surface's radius vanishes; on a cone that is
    // `v = −radius / tan(semiAngle)`. Used ONLY as a parameter, never as a
    // position — the position is the file's.
    if (surface.kind === "cone") return -surface.radius / Math.tan(surface.semiAngle);
    // ⚠ A sphere's pole is at ±π/2 in `v`, on the side the rim's direction says.
    if (surface.kind === "sphere") {
      return spherePoleV(
        rim.uv.map((p) => p.x),
        sameSense,
      );
    }
    return rim.uv[0].y;
  })();

  /**
   * ⚠⚠ **Rings between the rim and the point, and only where the surface curves
   * on the way.**
   *
   * A cone is RULED: the straight line from the apex to a rim point lies in the
   * surface, so a bare fan is exact and an interior ring would be triangles
   * bought for nothing. **A sphere is not.** The chord from rim to pole cuts
   * through the ball, and the error is the sagitta over the whole `v` span —
   * which refinement cannot reach, because the rim is locked and until a ring
   * exists there is nothing interior to split. Same argument as the toroidal
   * band, one dimension down.
   */
  const curvedTo = surface.kind === "sphere" ? surface.radius : null;
  const rimV = rim.uv.reduce((t, p) => t + p.y, 0) / rim.uv.length;
  let rings = 1;
  if (curvedTo !== null && curvedTo > 0) {
    const ratio = Math.max(-1, 1 - Math.min(context.tolerance.tessellation, curvedTo) / curvedTo);
    const step = Math.acos(ratio);
    rings = Math.max(1, Math.min(MAX_DOMAIN_DIVISIONS, Math.ceil(Math.abs(apexV - rimV) / step)));
  }

  // ⚠ `n · (2·rings − 1)` — one lattice per ring gap, plus the closing fan.
  const predictedCap = rim.uv.length * Math.max(1, 2 * rings - 1);
  if (predictedCap > MAX_FACE_TRIANGLES) {
    return refuse("geometry.refuse.stepMeshTooLarge", {
      triangles: num(predictedCap),
      limit: num(MAX_FACE_TRIANGLES),
    });
  }

  const positions: Vec3[] = [...rim.xyz];
  const n0 = rim.xyz.length;
  const ringBase: number[] = [];
  for (let r = 1; r < rings; r++) {
    const v = rimV + ((apexV - rimV) * r) / rings;
    ringBase.push(positions.length);
    for (const p of rim.uv) positions.push(surfaceAt(surface, p.x, v));
  }
  positions.push(apex);
  const apexIndex = positions.length - 1;
  const parameters: Vec2[] = [...rim.uv];
  for (let r = 1; r < rings; r++) {
    const v = rimV + ((apexV - rimV) * r) / rings;
    for (const p of rim.uv) parameters.push(v2(p.x, v));
  }
  parameters.push(v2(rim.uv[0].x, apexV));

  const n = n0;
  const triangles: [number, number, number][] = [];
  // ⚠ Every ring carries the rim's own `u` values, so consecutive rings are a
  // lattice and need no contour walk — the fan is only the last step.
  const at = (r: number, i: number): number => (r === 0 ? i % n : ringBase[r - 1] + (i % n));
  /**
   * ⚠⚠ **The winding follows INCREASING `v`, and a cone's apex is BELOW its
   * rim while a sphere's pole is above.**
   *
   * `meshWholeDomain` builds its grid in (increasing `u`, increasing `v`) and
   * then applies `sameSense`; a fan built straight from the rim order matches
   * that only when the point it closes on is at larger `v`. A cone's apex sits
   * at `v = −radius / tan(semiAngle)` — below — so its fan came out reversed.
   *
   * ⚠ Measured, and it is why this was invisible: **36 directed edges traversed
   * the same way twice, every one of them between an apex-cap CONE and its
   * neighbouring cylinder**, and none involving the two spherical caps, whose
   * poles are above their rims. `unsharedEdgeCount` reported **zero**, because
   * it counts how many times an edge is USED and not which way it is walked.
   * The surface was closed as a graph and not consistently oriented, so
   * `shell()` refused `shellFacesDisagree` while the import report said there
   * were no cracks.
   */
  /**
   * ⚠⚠ **BOTH directions, because a fan's handedness is the PRODUCT of them.**
   * The rule here was `apexV < rimV` — the `v` direction alone — and it was
   * right only because the corpus correlated the two: NIST's cone rims run
   * rising (steps of +0.3491) and its sphere rims falling (−0.1795), so one
   * factor stood in for both. Correcting the cap direction broke the
   * correlation: the sphere's apex moved below its rim, the `v` factor changed
   * sign, the `u` factor did not, and **70 directed edges — 2 caps × 35 rim
   * points — were suddenly walked the same way as the fillet across them.**
   *
   * The target convention is `meshWholeDomain`'s: a lattice in increasing `u`
   * and increasing `v`, with `sameSense` applied after. A fan traverses `u` in
   * its rim's own order and `v` from rim toward apex, so it matches that
   * convention when the two signs multiply to `+1` and is inside out when they
   * multiply to `−1`.
   *
   * | | rim `u` | apex `v` | product | flip |
   * | --- | --- | --- | --- | --- |
   * | cone `#368`, `#370` | rising | below | `−1` | yes |
   * | sphere `#304`, `#353` | falling | below | `+1` | no |
   *
   * ⚠ Which is why the cone fix landed cleanly and left the spheres alone: with
   * the wrong pole they were `falling` × `above` = `−1`, needing a flip the old
   * rule did not apply — and nothing noticed, because a wrong-region cap was
   * being measured for edge CONSISTENCY, which it had, rather than for
   * orientation, which it did not.
   */
  const rimRising = rim.uv[rim.uv.length - 1].x >= rim.uv[0].x;
  const flip = rimRising !== apexV > rimV;
  const tri = (a: number, b: number, c: number): void => {
    triangles.push(flip ? [b, a, c] : [a, b, c]);
  };
  for (let r = 0; r + 1 < rings; r++) {
    for (let i = 0; i < n; i++) {
      tri(at(r, i), at(r, i + 1), at(r + 1, i + 1));
      tri(at(r, i), at(r + 1, i + 1), at(r + 1, i));
    }
  }
  for (let i = 0; i < n; i++) {
    tri(at(rings - 1, i), at(rings - 1, i + 1), apexIndex);
  }

  // ⚠ The rim is shared with the face across it and must not be split.
  const boundary = new Set<string>();
  for (let i = 0; i < n; i++) {
    const x = i;
    const y = (i + 1) % n;
    boundary.add(x < y ? `${x},${y}` : `${y},${x}`);
  }

  const refined = refineFace(positions, parameters, triangles, boundary, surface, context.tolerance, context.triangleBudget);
  return ok({
    mesh: {
      positions: refined.mesh.positions,
      triangles: refined.mesh.triangles.map((t) => orient(t, sameSense)),
    },
    worstDeviation: refined.worstDeviation,
    boundaryLimited: refined.boundaryLimited,
    // ⚠ Filled in by `buildFace`, which is the one place that has the rings.
    worstEdgeDeviation: 0,
  });
}

function meshWholeDomain(
  surface: StepSurface,
  context: StepContext,
  sameSense: boolean,
): Result<FaceMesh> {
  let uRange: [number, number];
  let vRange: [number, number];
  if (surface.kind === "sphere") {
    uRange = [0, 2 * Math.PI];
    vRange = [-Math.PI / 2, Math.PI / 2];
  } else if (surface.kind === "torus") {
    uRange = [0, 2 * Math.PI];
    vRange = [0, 2 * Math.PI];
  } else {
    return refuse("geometry.refuse.stepUnsupportedTopology", {
      entity: `untrimmed ${surface.kind}`,
      id: num(surface.id),
    });
  }

  // The step comes from the same sagitta bound the conic tessellator uses, on
  // the largest radius the surface reaches, so the grid is as fine as an edge
  // of the same curvature would be.
  const radius =
    surface.kind === "sphere" ? surface.radius : surface.major + surface.minor;
  const ratio = Math.max(-1, 1 - Math.min(context.tolerance.tessellation, radius) / radius);
  // Halved against the chord bound: that bound is the sagitta at the MIDPOINT
  // of an edge, and a triangle's worst point is its interior, which on a grid
  // cell is further out. Measured on a sphere of radius 10 at a tolerance of
  // 0.05, the un-halved step came back at 0.072.
  const step = Math.acos(ratio);
  // Bounded by a COUNT rather than by a floor on the step. A floor would be a
  // magnitude with no argument behind it; a count says what it means - this is
  // how many divisions of a closed surface anyone can use - and it is the same
  // kind of structural cap as MAX_REFINEMENT.
  const divisions = (span: number): number =>
    Math.min(MAX_DOMAIN_DIVISIONS, Math.max(4, Math.ceil(span / step)));
  const nu = divisions(uRange[1] - uRange[0]);
  const nv = Math.max(3, divisions(vRange[1] - vRange[0]));

  const positions: Vec3[] = [];
  const parameters: Vec2[] = [];
  for (let i = 0; i <= nu; i++) {
    const u = uRange[0] + ((uRange[1] - uRange[0]) * i) / nu;
    for (let j = 0; j <= nv; j++) {
      const v = vRange[0] + ((vRange[1] - vRange[0]) * j) / nv;
      parameters.push(v2(u, v));
      positions.push(surfaceAt(surface, u, v));
    }
  }
  // ⚠⚠ **The grid has to close on itself, or the solid has a seam crack.**
  // Column `nu` is the same meridian as column 0 — `u` and `u + 2π` are one
  // place — but evaluating both gives two points a few ulps apart, and two
  // triangles meeting at two points is a hole. The same happens at a POLE,
  // where an entire row collapses to one place and the grid holds `nu + 1`
  // nearly-equal copies of it.
  //
  // Both are fixed by INDEXING rather than by welding afterwards: the wrap
  // column reuses column 0's vertices, and a collapsed row is one vertex.
  //
  // ⚠⚠ **Which rows collapse is STATED by the surface, not measured.** Only a
  // sphere and a torus reach here, and a sphere's degenerate rows are its two
  // poles — the ends of `vRange` — while a torus has none. There is nothing to
  // compare and no threshold to choose.
  //
  // ⚠ This replaced a test that asked whether a row's points all sat within
  // `tolerance.modelling` of each other, under a comment claiming it "merges
  // only what the parameterisation says is the same point". **The
  // parameterisation chose which rows were candidates — genuinely better than
  // all-pairs proximity welding — but the verdict was a distance threshold,
  // which is what that sentence disclaimed.** Structure from the
  // parameterisation, verdict from a threshold, and a comment describing only
  // the first half.
  //
  // ⚠ It was never reachable in practice: a non-pole row collapses spuriously
  // only if its whole ring spans less than the modelling tolerance, which at
  // the minimum four divisions needs a sphere of radius under about 7e-10 at a
  // 1e-9 tolerance. **Closed because it is not urgent** — a wrong comment above
  // a correct-enough implementation is the worse of the two failure modes, and
  // a reader who sees no comment may look where one who sees a wrong one will
  // not. The same argument `tessellateSurface` settled on the general path,
  // where the control net states it instead.
  const degenerateRow = Array.from(
    { length: nv + 1 },
    (_, j) => surface.kind === "sphere" && (j === 0 || j === nv),
  );

  // ⚠⚠ **`v` wraps too, and only on a torus.** `u` has always been closed by
  // `i % nu`; `v` was not, and a torus's `v = 0` and `v = 2π` are the same ring.
  // Evaluating both gave vertices up to **0.28 ulp** apart — near-identical,
  // never bit-identical — so the seam was neither closed by indexing nor
  // closable by an exact weld, and an untrimmed torus imported with **114 edges
  // used once while being reported `closed: true`**.
  //
  // ⚠ A sphere must NOT wrap here: its `v` runs `-π/2 … π/2` and the ends are
  // the poles, which the degenerate-row branch above already collapses. Which
  // directions close is stated by the surface kind, like everything else in
  // this function.
  const closesInV = surface.kind === "torus";
  const index = (i: number, j: number): number =>
    degenerateRow[j] ? j : (i % nu) * (nv + 1) + (closesInV ? j % nv : j);
  const triangles: [number, number, number][] = [];
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      // The poles of a sphere are a whole row collapsed to one point, so the
      // triangle on that side has zero area and is dropped rather than emitted
      // as a degenerate the consumer has to filter.
      const a = index(i, j);
      const b = index(i + 1, j);
      const c = index(i + 1, j + 1);
      const d = index(i, j + 1);
      if (dist(positions[a], positions[b]) > 0) triangles.push([a, b, c]);
      if (dist(positions[c], positions[d]) > 0) triangles.push([a, c, d]);
    }
  }
  // ⚠ Measured through the same path as a trimmed face, not assumed to be zero.
  // A grid is a mesh like any other and deviates from the sphere it stands in
  // for; reporting a flat zero here would have put a number in the
  // degradation report that nothing computed.
  // ⚠ No boundary at all: a sphere or a torus meshed over its own domain has no
  // trimming loop, so every edge is interior and the refinement may split any
  // of them. The grid is already inside tolerance on these fixtures; passing it
  // through the same path is what makes the deviation it reports a measurement
  // rather than an assumption.
  const refined = refineFace(positions, parameters, triangles, new Set(), surface, context.tolerance, context.triangleBudget);
  return ok({
    mesh: {
      positions: refined.mesh.positions,
      triangles: refined.mesh.triangles.map((t) => orient(t, sameSense)),
    },
    worstDeviation: refined.worstDeviation,
    boundaryLimited: refined.boundaryLimited,
    // ⚠ Filled in by `buildFace`, which is the one place that has the rings.
    worstEdgeDeviation: 0,
  });
}

const orient = (
  t: readonly [number, number, number],
  sameSense: boolean,
): [number, number, number] => (sameSense ? [t[0], t[1], t[2]] : [t[0], t[2], t[1]]);

