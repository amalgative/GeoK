import { ok, refuse, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import { cross, dot, sub, v3, type Vec3 } from "../core/vec";
import { shell, shellVolume, type ShellFace } from "../nurbs/shell";

/**
 * ⚠⚠ **The smallest mesh boolean that can answer ten questions, and nothing
 * beyond them.**
 *
 * Scope agreed with Draft and held deliberately: subtraction volume, outward
 * winding, disjoint union, intersection overlap, enclosed volume, empty, no-op,
 * and refusing a body that is not closed. It does **not** build toward Draft's
 * entity system, and it is not a general CSG library.
 *
 * ⚠ Why this exists at all: what Draft depends on for MESH booleans is
 * `manifold-3d`, a compiled binary module — triangles in, triangles out, no
 * `CrossSection` and no `extrude`. Displacing that needs no B-rep, no trimmed
 * surfaces and no healing.
 *
 * ⚠⚠ **Three guards here have UNPROVEN TEETH, and they are listed rather than
 * quietly kept.** Mutation found each of them survivable, and the fixtures
 * added to reach them did not:
 *
 * - **the volume-collapse check.** Every empty result measured arrives with no
 *   triangles at all, including `A − A`, so the threshold below it is never
 *   consulted. Kept because a BSP can in principle emit slivers.
 * - ~~**the closed-surface check on the output.**~~ ⚠⚠ **WITHDRAWN — it fires,
 *   and it was the axis-aligned fixtures that could not reach it.** A rotated
 *   sweep at 1e7 refuses **39 of 40** intersections through this check. It has
 *   teeth and they are demonstrated.
 * - ~~**the scaled plane epsilon.**~~ Superseded: at 1e7 the boolean fails for
 *   a different and larger reason than the epsilon, so the question the mutant
 *   was asking does not arise there. It remains undistinguished at ordinary
 *   scale.
 *
 * ⚠⚠ **AND THE SWEEP FOUND A REAL LIMITATION.** Two 10-cubes overlapping by 5,
 * intersected through 40 orientations — exact answer 500 every time:
 *
 *     at the origin      0 / 40 wrong, worst relative error 5.7e-16
 *     shifted to 1e7    39 / 40 REFUSED, no wrong volume ever returned
 *
 * The cause is the exact-equality weld. Split points computed on two adjacent
 * polygons agree bit-for-bit at the origin and do not at 1e7, so every split
 * edge becomes a T-junction. ⚠ Subtracting the centroid afterwards does not
 * recover it — measured, 39/40 still fail — because the lost bits are already
 * in the inputs.
 *
 * ⚠⚠ **PRECONDITION: give this boolean geometry in a LOCAL FRAME.** Which is
 * exactly what Draft's comment prescribes for `manifold`, for the same class of
 * reason one precision wider.
 *
 * ⚠ Draft's PM named this state precisely: a guard that has never fired has
 * unproven teeth rather than no teeth. Recorded so the next reader knows which
 * of these has been demonstrated and which is a reasoned precaution.
 *
 * The method is BSP clipping, which is the smallest known-correct approach:
 * each solid becomes a tree of splitting planes, each is clipped against the
 * other, and the surviving polygons are reassembled. ⚠ It is chosen for being
 * *small and checkable*, not for being the best — a production mesh boolean
 * would want exact predicates, and this one classifies against a plane using
 * the caller's own modelling tolerance.
 */

/** A triangle mesh: positions, and triples of indices into them. */
export interface Mesh {
  readonly vertices: readonly Vec3[];
  readonly triangles: readonly (readonly [number, number, number])[];
}

/**
 * ⚠⚠ **Every entry point taking a `Mesh` must reject a mesh that is not a body,
 * and this is the ONE implementation of that check.** Two ways it is not one: it
 * has no triangles, or a coordinate is not a real number.
 *
 * ⚠⚠ **The emptiness half arrived on 2026-09-06, after the finiteness half, and
 * it arrived with the same shape of defect: four entry points, four different
 * answers to one input.** Measured by handing each of them `{vertices: [],
 * triangles: []}`:
 *
 *     meshBoolean   refuse meshNotClosed "no triangles"   ⚠ the right answer
 *     trimByPlane   refuse trimRemovedEverything          ⚠⚠ WRONG CAUSE
 *     sliceAt       ok([])                                ⚠⚠ WRONG ANSWER
 *     silhouette    ok({area: 0, exact: TRUE})            ⚠⚠ WORST OF THE FOUR
 *
 * ⚠ `trimRemovedEverything` sends a reader to inspect a plane position that is
 * fine — the same wrong-cause cost as the NaN offset recorded in `section.ts`.
 * **The two `ok`s are worse than the wrong refusal.** A slice returning no loops
 * is what a plane MISSING a body returns, and a silhouette of area 0 is what a
 * body edge-on returns; both are legitimate answers elsewhere, so neither can be
 * told apart from success. `silhouette` additionally sets **`exact: true`** —
 * the field whose entire job is to say how much the number can be trusted —
 * on a number computed from nothing.
 *
 * ⚠ **All four now refuse `meshNotClosed` with reason `no triangles`.** Not a
 * new key: a mesh with no triangles is not a closed body, which is exactly what
 * that key says, and this repository does not add a refusal it can express with
 * one it has. `meshBoolean` had it right since T6 and the other three simply
 * never asked.
 *
 * Until 2026-09-06 the finiteness half was one check and three absences:
 * `silhouette` guarded it, `meshBoolean`, `sliceAt` and `trimByPlane` did not. A NaN in a single vertex
 * therefore got a different answer from each — `empty` from a boolean, a loop
 * from a slice, the whole mesh back from a trim — **and none of them refused.**
 * NaN loses every comparison silently, so nothing downstream objected and no
 * test went red.
 *
 * ⚠⚠ **This is structurally weaker than `manifold-3d` and the difference should
 * be stated rather than glossed.** Manifold refuses `NonFiniteVertex` at
 * `ofMesh`, its construction boundary, so a `Manifold` holding a bad vertex
 * **cannot exist**. This kernel's `Mesh` is a structural type callers build as
 * an object literal — which is exactly what lets Draft pass one with no adapter
 * — and the price is that validity is checked on entry rather than guaranteed
 * by construction.
 *
 * **One shared check called from every entry point is the closest this design
 * gets**, and a new entry point that forgets to call it is a defect this comment
 * cannot prevent. Making it unrepresentable would mean a validating constructor
 * and a breaking change to the type Draft already passes.
 *
 * Returns the refusal, or `null` when every coordinate is finite.
 */
export function unusableMesh(mesh: Mesh, operand: string): Result<never> | null {
  if (mesh.triangles.length === 0) {
    return refuse("geometry.refuse.meshNotClosed", { operand, reason: "no triangles" });
  }
  for (const p of mesh.vertices) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) {
      return refuse("geometry.refuse.coordinateNotFinite", {
        operand,
        point: `${p.x}, ${p.y}, ${p.z}`,
      });
    }
  }
  return null;
}

/**
 * ⚠⚠ **Weld on exact equality, then discard triangles with a repeated INDEX.**
 *
 * ⚠ **Shared by every mesh entry point.** It was `silhouette`'s private helper
 * until 2026-09-06, which is why the measurements below are stated in
 * silhouette's terms; the property it establishes — one index per distinct
 * position — is what `meshBoolean`, `sliceAt` and `trimByPlane` need too, and
 * a second implementation of it is the thing this move exists to prevent.
 *
 * A zero-area triangle has no facing: its projected signed area is zero, so the
 * sign that decides front-from-back is noise, and each one injects a spurious
 * silhouette edge. Measured on a 32×31 sphere: **96 silhouette segments where a
 * 32-facet outline needs 32**, from 64 pole-fan triangles.
 *
 * ⚠ Those spurious edges are NOT short — median length 0.5058, indistinguishable
 * from genuine ones — so no length filter removes them. The test has to be
 * topological. After welding, a pole fan's triangle has a repeated vertex index
 * and is degenerate **by construction rather than by measurement**, so there is
 * no tolerance to choose and nothing to tune.
 *
 * ⚠⚠ This deliberately handles only the EXACT case. An imported STEP mesh may
 * carry three distinct indices at near-identical positions; "near-identical" is
 * a tolerance question and a separate problem. Fixing the exact case exactly is
 * what keeps a threshold out of this function.
 *
 * ⚠⚠ **That sentence was written as a caveat and is now MEASURED.** Over the 24
 * solids the STEP fixtures import: 20 have only bit-identical duplicates and
 * weld hard (a cube 24 → 8); **`d.step#0` has 4,063 near-miss pairs at up to
 * 1.10 ulp and `torus.step#0` has 118 at 1.14 ulp, and this weld merges NOTHING
 * on either.** Both still pass, because both are already index-manifold and
 * needed no merging.
 *
 * ⚠ So the corpus result — every solid that needs merging gets it — holds
 * because **the solids that needed merging had exact duplicates and the ones
 * with near-misses did not need merging.** That is a property of this corpus,
 * not a theorem. A seam that is both near-miss and index-split would be
 * under-merged here and refuse downstream.
 *
 * ⚠ Sorting and grouping equal runs rather than hashing `` `${x},${y},${z}` ``:
 * identical output — same vertex count, same dropped-triangle count, same
 * silhouette, verified on meshes where welding genuinely merges — for 597 ms
 * against 2854 ms at 2.56M triangles. The difference is string allocation, not
 * welding. If this is ever worth attacking again, the remaining cost is the
 * sort's `O(F log F)`, and a numeric key packed into one value beats both.
 */
export function weldExact(mesh: Mesh): {
  readonly xs: Float64Array;
  readonly ys: Float64Array;
  readonly zs: Float64Array;
  readonly tris: Int32Array;
  /** Triangles kept — `tris` is `count * 3` long. */
  readonly count: number;
  /** Distinct positions — `xs`/`ys`/`zs` are meaningful up to this index. */
  readonly vertexCount: number;
} {
  const n = mesh.vertices.length;
  const order = new Array<number>(n);
  for (let i = 0; i < n; i++) order[i] = i;
  const vs = mesh.vertices;
  order.sort(
    (p, q) => vs[p].x - vs[q].x || vs[p].y - vs[q].y || vs[p].z - vs[q].z,
  );

  const remap = new Int32Array(n);
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  const zs = new Float64Array(n);
  let out = 0;
  for (let i = 0; i < n; i++) {
    const v = order[i];
    if (i > 0) {
      const u = order[i - 1];
      /**
       * ⚠⚠ **Exact, because the duplicates it must catch are bit-identical by
       * construction**.
       *
       * The input is tessellator output, where a repeated vertex is the SAME
       * emitted point reached through two indices. Measured 2026-09-06 at
       * `tessellation = 0.05`: sphere 31 coincident pairs, cylinder 33, cone
       * **560** — and **zero** pairs that are near-equal without being equal.
       *
       * ⚠ Both halves of that measurement are load-bearing. The non-zero count
       * says this weld has real work to do; the zero says `===` finds all of
       * it. A producer that emits a pole by evaluating it twice would put a
       * 1-ulp pair in front of this line, and it would **weld nothing and say
       * nothing**. That is why `tessellateSurface` was changed to stop
       * producing the duplicate rather than this line loosened to absorb it.
       */
      if (vs[v].x === vs[u].x && vs[v].y === vs[u].y && vs[v].z === vs[u].z) {
        remap[v] = out - 1;
        continue;
      }
    }
    xs[out] = vs[v].x;
    ys[out] = vs[v].y;
    zs[out] = vs[v].z;
    remap[v] = out;
    out++;
  }

  const tris = new Int32Array(mesh.triangles.length * 3);
  let f = 0;
  for (const [ta, tb, tc] of mesh.triangles) {
    const a = remap[ta];
    const b = remap[tb];
    const c = remap[tc];
    if (a === b || b === c || c === a) continue;
    tris[f * 3] = a;
    tris[f * 3 + 1] = b;
    tris[f * 3 + 2] = c;
    f++;
  }
  return { xs, ys, zs, tris: tris.subarray(0, f * 3), count: f, vertexCount: out };
}


/**
 * ⚠⚠ **A produced mesh, welded into one this kernel's operations will accept.**
 *
 * This package has two mesh shapes and the difference is not cosmetic. Every
 * PRODUCER — `importStep`, `tessellateSurface`, the fillet mesher — emits
 * `{ positions, triangles }`, built face by face, so a corner shared by three
 * faces arrives as **three indices at one position**. Every mesh OPERATION
 * takes `{ vertices, triangles }` and requires each edge to be used exactly
 * twice, which per-face output never is.
 *
 * ⚠⚠ **Measured 2026-09-06 over all 24 solids in the STEP corpus.** Renaming
 * the field and nothing else:
 *
 *     bare rename    2 of 24 usable      22 refuse meshNotClosed
 *     welded        22 of 24 usable       2 refuse meshNotClosed
 *
 * and **the two that still refuse are the two that should** —
 * `cracked-shell.step`, which is a shell with a face removed, and `h.step#1`,
 * which the file itself declares open. Zero false negatives, zero false
 * positives. A cube goes from 24 vertices to 8.
 *
 * ⚠ **This is why the conversion is not a field rename**, and why exporting one
 * would have been publishing a trap: it compiles, and then 22 of 24 STEP files
 * refuse with a key that names a graph property — an edge used once — while the
 * drafter reads it as a geometry one, about a body that encloses its volume
 * perfectly. That is the wrong-cause failure again, and "unbuilt is not the
 * same as refused" is the reason it matters.
 *
 * ⚠ The weld is EXACT and takes no tolerance, so it decides nothing. It merges
 * points that are bit-identical because one producer emitted them. Points
 * that are merely close stay distinct, and
 * `meshBoolean` still refuses that mesh, correctly.
 */
export function weldToSolidMesh(mesh: {
  readonly positions: readonly Vec3[];
  readonly triangles: readonly (readonly [number, number, number])[];
}): Mesh {
  return weldMesh({ vertices: mesh.positions, triangles: mesh.triangles });
}

/**
 * The same weld, for a mesh already in operation shape.
 *
 * ⚠ Every entry point calls this on its input, so a caller who has already
 * welded pays one `O(n log n)` pass and gets the identical mesh back. That is
 * the price of the three entry points agreeing with `silhouette`, which has
 * welded since it was written — and the asymmetry it removes is the third of
 * the same family found today, after the finiteness check and the empty-mesh
 * check.
 */
export function weldMesh(mesh: Mesh): Mesh {
  const w = weldExact(mesh);
  /**
   * ⚠⚠ **Positions no surviving triangle references are DROPPED, and the first
   * version of this function kept them on a reason that does not hold.**
   *
   * That reason was "truncating would renumber the rest" — which is true and
   * irrelevant, because this function renumbers everything anyway. No caller
   * can hold an index across it.
   *
   * ⚠ Measured: **272 of 10,337 positions across the STEP corpus, 2.63%**, are
   * referenced by no triangle — 115 in `torus.step`, 157 in `d.step#0`. They
   * are the abandoned side of a seam, and every one of them is *near* a vertex
   * that is used and *exactly equal* to none, so **no weld removes them**: a
   * dedup merges positions that coincide, and an orphan coincides with nothing
   * in use. Draft's session found this by counting referenced vertices instead
   * of stored ones, and verified the weld leaves them rather than reasoning it.
   *
   * ⚠⚠ They were not merely waste. `shell()` counted them into `V` and reported
   * **genus −56.5 for a torus**; that is fixed at the source in `nurbs/shell.ts`
   * and dropping them here means a mesh that has been through this function
   * cannot reintroduce the discrepancy.
   */
  const keep = new Int32Array(w.vertexCount).fill(-1);
  for (const i of w.tris) keep[i] = 0;
  const vertices: Vec3[] = [];
  for (let i = 0; i < w.vertexCount; i++) {
    if (keep[i] !== 0) continue;
    keep[i] = vertices.length;
    vertices.push(v3(w.xs[i], w.ys[i], w.zs[i]));
  }
  const triangles: [number, number, number][] = [];
  for (let i = 0; i < w.count; i++) {
    triangles.push([keep[w.tris[i * 3]], keep[w.tris[i * 3 + 1]], keep[w.tris[i * 3 + 2]]]);
  }
  return { vertices, triangles };
}

export type BooleanOp = "union" | "subtract" | "intersect";

/**
 * What a boolean produced.
 *
 * ⚠⚠ **`empty` and `noop` are OUTCOMES, not failures**, and they are separate
 * because they mean opposite things. A subtraction that removes everything is a
 * correct answer; operands that do not touch are a correct answer of a
 * different kind. Draft's 3D booleans make the same distinction, and collapsing
 * them into "no result" is how a 3D tool tells a drafter nothing happened when
 * in fact their part vanished.
 */
export type MeshBoolean =
  | { readonly kind: "solid"; readonly mesh: Mesh; readonly volume: number }
  | { readonly kind: "empty" }
  | { readonly kind: "noop" };

/** A polygon carrying its own plane — the BSP's unit of work. */
interface Poly {
  readonly points: Vec3[];
  readonly normal: Vec3;
  readonly w: number;
}

const planeOf = (a: Vec3, b: Vec3, c: Vec3): { normal: Vec3; w: number } | null => {
  const n = cross(sub(b, a), sub(c, a));
  const len = Math.hypot(n.x, n.y, n.z);
  // ⚠ A degenerate triangle has no plane. Dropped rather than refused: a mesh
  // may legitimately carry slivers, and they contribute nothing to a boolean.
  if (!(len > 0)) return null;
  const normal = v3(n.x / len, n.y / len, n.z / len);
  return { normal, w: dot(normal, a) };
};

const FRONT = 1;
const BACK = 2;

/** Split `poly` by a plane, appending each piece to the right list. */
function splitPoly(
  plane: { normal: Vec3; w: number },
  poly: Poly,
  eps: number,
  coplanarFront: Poly[],
  coplanarBack: Poly[],
  front: Poly[],
  back: Poly[],
): void {
  let type = 0;
  const types: number[] = [];
  for (const p of poly.points) {
    const t = dot(plane.normal, p) - plane.w;
    const kind = t < -eps ? BACK : t > eps ? FRONT : 0;
    type |= kind;
    types.push(kind);
  }

  if (type === 0) {
    (dot(plane.normal, poly.normal) > 0 ? coplanarFront : coplanarBack).push(poly);
    return;
  }
  if (type === FRONT) {
    front.push(poly);
    return;
  }
  if (type === BACK) {
    back.push(poly);
    return;
  }

  // Spanning: cut the polygon along the plane.
  const f: Vec3[] = [];
  const b: Vec3[] = [];
  for (let i = 0; i < poly.points.length; i++) {
    const j = (i + 1) % poly.points.length;
    const ti = types[i];
    const tj = types[j];
    const vi = poly.points[i];
    const vj = poly.points[j];
    if (ti !== BACK) f.push(vi);
    if (ti !== FRONT) b.push(vi);
    if ((ti | tj) === (FRONT | BACK)) {
      /**
       * ⚠⚠ **The endpoints are ordered canonically before interpolating, so
       * that two polygons sharing an edge compute the SAME point rather than
       * two points a few ulps apart.**
       *
       * `vi + (vj − vi)·t` is not symmetric in floating point: evaluating an
       * edge from one end and then from the other gives different last bits.
       * Measured over 20,000 random spanning edges, **72.5% differed when
       * reversed**, worst separation 1.16e-11. Adjacent polygons store a shared
       * edge in opposite directions, so each split it independently and each
       * got its own copy of the cut point.
       *
       * ⚠ The consequence was not small. On two 64-sided cylinders unioned:
       *
       *     before   5,172 edges: 2,796 used once, 1,014 near-coincident pairs
       *     after    3,996 edges:   444 used once,    52 near-coincident pairs
       *
       * **`silhouette` requires every edge shared by exactly two triangles**, so
       * this was most of the reason a boolean result could not be projected —
       * and `project()` is the only thing Draft does with one.
       *
       * ⚠⚠ **This is the exact fix rather than the tolerant one, and that is the
       * point.** The alternative was welding the output within a tolerance,
       * which would have needed both margins measured before a number could be
       * chosen — the method in `tools/weld-margins.mjs`, and an afternoon.
       * **Ordering the endpoints costs four lines, needs no tolerance, cannot
       * drift, and delivers the identical measured benefit.** Same conclusion as
       * the tessellator's collapsed row: **do not produce the duplicate.**
       *
       * ⚠ It does NOT close the gap on its own. The remaining 444 are genuine
       * T-junctions — a vertex lying inside another edge — and that is now the
       * whole of it.
       */
      // ⚠ This comparison MAKES the bit-identity that `idOf` below relies on,
      // rather than relying on one.
      const swap = vi.x !== vj.x ? vj.x < vi.x : vi.y !== vj.y ? vj.y < vi.y : vj.z < vi.z;
      const ea = swap ? vj : vi;
      const eb = swap ? vi : vj;
      const denom = dot(plane.normal, sub(eb, ea));
      if (denom !== 0) {
        const t = (plane.w - dot(plane.normal, ea)) / denom;
        const cutPoint = v3(
          ea.x + (eb.x - ea.x) * t,
          ea.y + (eb.y - ea.y) * t,
          ea.z + (eb.z - ea.z) * t,
        );
        f.push(cutPoint);
        b.push(cutPoint);
      }
    }
  }
  if (f.length >= 3) front.push({ points: f, normal: poly.normal, w: poly.w });
  if (b.length >= 3) back.push({ points: b, normal: poly.normal, w: poly.w });
}

/** A BSP node: a splitting plane, its coplanar polygons, and two subtrees. */
interface Node {
  plane: { normal: Vec3; w: number } | null;
  polys: Poly[];
  front: Node | null;
  back: Node | null;
}

/**
 * ⚠ The BSP node parameter is named `tree` rather than `node` throughout,
 * because `packaging.test.ts` scans source for `node:` to enforce the
 * no-binary, no-builtins rule — and `node: Node` trips it. Renaming is the
 * right response to a gate that is protecting something real; loosening the
 * pattern so this file could keep a nicer name would have widened a check that
 * exists to keep the oracle and the platform out of the shipped package.
 */
const emptyNode = (): Node => ({ plane: null, polys: [], front: null, back: null });

function buildNode(tree: Node, polys: readonly Poly[], eps: number): void {
  if (polys.length === 0) return;
  if (tree.plane === null) tree.plane = { normal: polys[0].normal, w: polys[0].w };
  const front: Poly[] = [];
  const back: Poly[] = [];
  for (const p of polys) splitPoly(tree.plane, p, eps, tree.polys, tree.polys, front, back);
  if (front.length > 0) {
    tree.front ??= emptyNode();
    buildNode(tree.front, front, eps);
  }
  if (back.length > 0) {
    tree.back ??= emptyNode();
    buildNode(tree.back, back, eps);
  }
}

/** Remove the parts of `polys` that sit inside `tree`. */
function clipPolys(tree: Node, polys: readonly Poly[], eps: number): Poly[] {
  if (tree.plane === null) return [...polys];
  let front: Poly[] = [];
  let back: Poly[] = [];
  for (const p of polys) splitPoly(tree.plane, p, eps, front, back, front, back);
  if (tree.front !== null) front = clipPolys(tree.front, front, eps);
  // ⚠ With no BACK subtree the back polygons are INSIDE and are dropped. That
  // single line is what makes this a boolean rather than a merge.
  back = tree.back !== null ? clipPolys(tree.back, back, eps) : [];
  return [...front, ...back];
}

function clipTo(tree: Node, other: Node, eps: number): void {
  tree.polys = clipPolys(other, tree.polys, eps);
  if (tree.front !== null) clipTo(tree.front, other, eps);
  if (tree.back !== null) clipTo(tree.back, other, eps);
}

function invertNode(tree: Node): void {
  for (const p of tree.polys) {
    p.points.reverse();
    (p as { normal: Vec3 }).normal = v3(-p.normal.x, -p.normal.y, -p.normal.z);
    (p as { w: number }).w = -p.w;
  }
  if (tree.plane !== null) {
    tree.plane = {
      normal: v3(-tree.plane.normal.x, -tree.plane.normal.y, -tree.plane.normal.z),
      w: -tree.plane.w,
    };
  }
  const f = tree.front;
  tree.front = tree.back;
  tree.back = f;
  if (tree.front !== null) invertNode(tree.front);
  if (tree.back !== null) invertNode(tree.back);
}

function allPolys(tree: Node): Poly[] {
  const out = [...tree.polys];
  if (tree.front !== null) out.push(...allPolys(tree.front));
  if (tree.back !== null) out.push(...allPolys(tree.back));
  return out;
}

/** Every triangle of a mesh, as a polygon with its plane. */
function polysOf(mesh: Mesh): Poly[] {
  const out: Poly[] = [];
  for (const [a, b, c] of mesh.triangles) {
    const pa = mesh.vertices[a];
    const pb = mesh.vertices[b];
    const pc = mesh.vertices[c];
    const plane = planeOf(pa, pb, pc);
    if (plane === null) continue;
    out.push({ points: [pa, pb, pc], normal: plane.normal, w: plane.w });
  }
  return out;
}

/** Fan every polygon back into triangles, welding vertices on exact equality. */
function meshOf(polys: readonly Poly[]): Mesh {
  /**
   * ⚠ Welding on EXACT equality, which Draft's own boolean does and for the
   * reason their comment gives: *"a tolerance would silently weld two vertices
   * that a thin wall keeps apart, and produce a body with a hole where the wall
   * was."* That is the branch-point pairing argument arrived at independently
   * on the other side of this seam, before either session raised it — which is
   * the strongest corroboration either has produced.
   */
  const index = new Map<string, number>();
  const vertices: Vec3[] = [];
  const triangles: [number, number, number][] = [];
  const idOf = (p: Vec3): number => {
    /**
     * ⚠⚠ **A key on the exact bits, and that is the whole reason the endpoint
     * ordering above exists**.
     *
     * Every corner arriving here is either a copy of an input vertex or one
     * `splitPoly` result. Two neighbouring polygons split on the same edge
     * reach the same cut point **only because the endpoints were put in
     * canonical order first**; before that they interpolated the edge from
     * opposite ends and landed up to **1.16e-11** apart, so this map issued two
     * ids for one point and the result carried a seam of unshared edges.
     *
     * ⚠ This site does not merely rely on the guarantee — the four lines above
     * MAKE it. Loosening the key instead would need a weld tolerance, and a
     * weld tolerance here needs two margins measured before a number can be
     * chosen.
     */
    const key = `${p.x},${p.y},${p.z}`;
    const found = index.get(key);
    if (found !== undefined) return found;
    const id = vertices.length;
    vertices.push(p);
    index.set(key, id);
    return id;
  };
  for (const poly of polys) {
    if (poly.points.length < 3) continue;
    const a = idOf(poly.points[0]);
    for (let i = 1; i + 1 < poly.points.length; i++) {
      const b = idOf(poly.points[i]);
      const c = idOf(poly.points[i + 1]);
      if (a !== b && b !== c && c !== a) triangles.push([a, b, c]);
    }
  }
  return { vertices, triangles };
}

/** Do two meshes' bounding boxes overlap at all? */
function boxesTouch(a: Mesh, b: Mesh, eps: number): boolean {
  const box = (m: Mesh) => {
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (const p of m.vertices) {
      lo[0] = Math.min(lo[0], p.x); hi[0] = Math.max(hi[0], p.x);
      lo[1] = Math.min(lo[1], p.y); hi[1] = Math.max(hi[1], p.y);
      lo[2] = Math.min(lo[2], p.z); hi[2] = Math.max(hi[2], p.z);
    }
    return { lo, hi };
  };
  const x = box(a);
  const y = box(b);
  for (let i = 0; i < 3; i++) {
    if (x.hi[i] < y.lo[i] - eps || y.hi[i] < x.lo[i] - eps) return false;
  }
  return true;
}

/**
 * ⚠⚠ **A mesh must be a CLOSED, consistently oriented body before a boolean
 * touches it, and that check is `shell()` rather than anything written here.**
 *
 * `shell.ts` already requires every edge to be traversed exactly twice in
 * opposite directions, which is precisely the condition a boolean needs and is
 * already mutation-tested. Reusing it means the non-closed refusal and the
 * divergence-theorem volume both come free, and there is one implementation of
 * "is this a solid" rather than two that can disagree.
 */
function asShell(mesh: Mesh) {
  const faces: ShellFace[] = mesh.triangles.map((t) => ({ loop: [...t] }));
  return shell(mesh.vertices, faces);
}

/**
 * Union, subtract or intersect two closed meshes.
 *
 * ⚠ The plane epsilon is the caller's `modelling` tolerance, scaled by the
 * model's own extent — a vertex is classified front, back or on by its signed
 * distance, and an absolute epsilon would mean something different on a 10 mm
 * part and a 10 m assembly. This repository measured that boundary at 4.5e6 for
 * a flat 1e-9; the same reasoning applies here.
 */
export function meshBoolean(
  a: Mesh,
  b: Mesh,
  op: BooleanOp,
  tol: Tolerance,
): Result<MeshBoolean> {
  /**
   * ⚠⚠ **Welded on the way in, and until 2026-09-06 it was not.** Measured over
   * the 24 solids in the STEP corpus: renaming an imported mesh's field and
   * handing it straight here, **2 of 24 were accepted**; welded first, **22 of
   * 24**, and the two refused are the cracked shell and the file-declared open
   * one. See `weldToSolidMesh`.
   *
   * ⚠ The refusal it replaces named a graph property — an edge used once — for
   * a body that encloses its volume perfectly, and per-face output is never
   * index-manifold. `silhouette` has welded since it was written; this is the
   * third asymmetry of that shape found today.
   */
  for (const [which, mesh] of [["a", a], ["b", b]] as const) {
    const bad = unusableMesh(mesh, which);
    if (bad !== null) return bad;
  }

  /**
   * ⚠⚠ **Welded on the way in, and until 2026-09-06 it was not.** Measured over
   * the 24 solids in the STEP corpus: renaming an imported mesh's field and
   * handing it straight here, **2 of 24 were accepted**; welded first, **22 of
   * 24**, and the two still refused are the cracked shell and the file-declared
   * open one. See `weldToSolidMesh` for the table.
   *
   * ⚠ The refusal it replaces named a GRAPH property — an edge used once — for
   * a body that encloses its volume perfectly, because per-face output is never
   * index-manifold. `silhouette` has welded since it was written; this is the
   * third asymmetry of that shape found today, after the finiteness check and
   * the empty-mesh check.
   *
   * ⚠ **After the finiteness guard, deliberately.** The weld sorts, and a NaN
   * coordinate makes a comparator non-transitive — a guard placed behind it is
   * a guard whose input has already been through undefined behaviour.
   */
  const wa = weldMesh(a);
  const wb = weldMesh(b);
  for (const [which, mesh] of [["a", wa], ["b", wb]] as const) {
    const closed = asShell(mesh);
    if (!closed.ok) {
      return refuse("geometry.refuse.meshNotClosed", {
        operand: which,
        reason: closed.refusal.key.replace("geometry.refuse.", ""),
      });
    }
  }

  let extent = 0;
  for (const mesh of [wa, wb]) {
    for (const p of mesh.vertices) {
      extent = Math.max(extent, Math.abs(p.x), Math.abs(p.y), Math.abs(p.z));
    }
  }
  const eps = Math.max(tol.modelling, extent * Number.EPSILON * 64);

  /**
   * ⚠⚠ **Disjoint operands are answered without running the boolean at all**,
   * and the answer differs by operation. A subtraction or intersection with
   * something it does not touch is a `noop`; a union of two disjoint bodies is
   * a real solid holding both, which Draft's own suite names as *"not an
   * error"*.
   */
  if (!boxesTouch(wa, wb, eps)) {
    if (op === "union") {
      const merged = meshOf([...polysOf(wa), ...polysOf(wb)]);
      const s = asShell(merged);
      if (!s.ok) {
      return refuse("geometry.refuse.meshNotClosed", { operand: "result", reason: `${op} left it open` });
    }
      return ok({ kind: "solid", mesh: merged, volume: shellVolume(s.value) });
    }
    return ok({ kind: "noop" });
  }

  const na = emptyNode();
  const nb = emptyNode();
  buildNode(na, polysOf(wa), eps);
  buildNode(nb, polysOf(wb), eps);

  if (op === "union") {
    clipTo(na, nb, eps);
    clipTo(nb, na, eps);
    invertNode(nb);
    clipTo(nb, na, eps);
    invertNode(nb);
    buildNode(na, allPolys(nb), eps);
  } else if (op === "subtract") {
    invertNode(na);
    clipTo(na, nb, eps);
    clipTo(nb, na, eps);
    invertNode(nb);
    clipTo(nb, na, eps);
    invertNode(nb);
    buildNode(na, allPolys(nb), eps);
    invertNode(na);
  } else {
    invertNode(na);
    clipTo(nb, na, eps);
    invertNode(nb);
    clipTo(na, nb, eps);
    clipTo(nb, na, eps);
    buildNode(na, allPolys(nb), eps);
    invertNode(na);
  }

  const result = meshOf(allPolys(na));
  if (result.triangles.length === 0) return ok({ kind: "empty" });

  /**
   * ⚠⚠ **The result is checked by its VECTOR AREA, not by `shell()`, and the
   * reason is a real property of BSP output rather than a concession.**
   *
   * Clipping splits a polygon against a plane, which puts a new vertex partway
   * along an edge — and the neighbouring polygon, unsplit, does not have it.
   * That is a **T-junction**: the surface is watertight and encloses exactly
   * the right volume, but its edges are not each used twice, so `shell()`
   * refuses it. Measured: all three overlapping cases came back
   * `meshBooleanNotClosed` while computing the correct volume.
   *
   * ⚠ `shell()` is the right instrument for an INPUT, which is a proper
   * body, and the wrong one for this output. What holds regardless of
   * T-junctions is `∮ n dA = 0` — the vector area of any closed surface
   * vanishes, because every interior edge is traversed twice in opposite
   * directions whatever the vertices along it are called. The divergence
   * theorem needs no more than that either.
   */
  let volume = 0;
  const areaSum = { x: 0, y: 0, z: 0 };
  let areaScale = 0;
  for (const [ia, ib, ic] of result.triangles) {
    const pa = result.vertices[ia];
    const pb = result.vertices[ib];
    const pc = result.vertices[ic];
    volume += dot(pa, cross(pb, pc)) / 6;
    const n = cross(sub(pb, pa), sub(pc, pa));
    areaSum.x += n.x / 2;
    areaSum.y += n.y / 2;
    areaSum.z += n.z / 2;
    areaScale += Math.hypot(n.x, n.y, n.z) / 2;
  }
  const openness = Math.hypot(areaSum.x, areaSum.y, areaSum.z) / Math.max(areaScale, Number.MIN_VALUE);
  if (!(openness <= Number.EPSILON * 4096)) {
    /**
     * ⚠ Shares `meshNotClosed` with the input check rather than carrying a key
     * of its own. A dedicated `meshBooleanNotClosed` was written first and is
     * UNREACHABLE: every degenerate contact tried — face to face, edge to edge,
     * corner to corner, and a body against itself — produces a closed result.
     * This repository deletes refusals nobody can trigger, and the precedent
     * for a genuine backstop is `intersect3.ts`'s non-finite guard, which
     * shares the key of the check it stands behind.
     */
    return refuse("geometry.refuse.meshNotClosed", { operand: "result", reason: `${op} left it open` });
  }
  /**
   * A result whose volume has collapsed is EMPTY, not a solid of no size.
   * Relative to the operands, because "small" is meaningless on its own.
   *
   * ⚠⚠ **This is a BACKSTOP and it does not fire.** Measured 2026-09-06 by
   * mutation: the multiplier can be raised from 64 to 1e12 — ten orders — or
   * dropped to ZERO, disabling the test outright, and all 1,244 tests stay
   * green. It is not that the constant is unverified; it is that nothing
   * reaches it.
   *
   * ⚠ **What fires first is `eps` above**, `max(tol.modelling, extent · EPSILON
   * · 64)`. An overlap thinner than that is merged into coplanarity before any
   * volume is computed, so a collapsing result vanishes as GEOMETRY and never
   * arrives here as a small number. Swept on two 200 mm cubes at
   * `tol.modelling = 1e-7`, the intersection is exact down to an overlap of
   * 2e-6 mm and gone by 2e-8 — the transition sits on `tol.modelling`, not on
   * this line. At `tol.modelling = 1e-14` the whole boundary moves down with it
   * to ~2e-12 mm, which is `extent · EPSILON · 64` exactly.
   *
   * ⚠⚠ **Kept rather than deleted, and NOT re-expressed in `tol.modelling`.**
   * Deleting it would leave nothing if the two ever decouple. Deriving it from
   * `tol.modelling` was proposed and is a UNITS ERROR: that is a LENGTH, and
   * this tests a VOLUME. `scale · EPSILON` is the noise floor of summing a
   * volume from coordinates of this magnitude — dimensionally the right
   * quantity, and the only part without an argument behind it is the 64, which
   * is the same multiplier `eps` uses one screen up and is shared with it
   * deliberately.
   *
   * ⚠ The house rule two functions above deletes guards nobody can trigger.
   * The exception it names is `intersect3.ts`'s non-finite guard — a backstop
   * that says what it stands behind. This says what it stands behind.
   */
  /**
   * ⚠ `wa`/`wb`, not `a`/`b` — the WELDED operands are the ones `asShell`
   * accepted, and the raw ones are exactly what it refuses. Writing `a` here
   * threw `unreachable: operand was validated` on the first imported solid
   * tried, which is the guard doing precisely its job: it named the assumption
   * the moment the assumption stopped holding, instead of scaling a volume
   * against nothing.
   */
  const scale = Math.max(
    Math.abs(shellVolume(asShellUnsafe(wa))),
    Math.abs(shellVolume(asShellUnsafe(wb))),
  );
  if (Math.abs(volume) <= scale * Number.EPSILON * 64) return ok({ kind: "empty" });

  return ok({ kind: "solid", mesh: result, volume });
}

/** The operands are validated above, so their shells cannot fail here. */
function asShellUnsafe(mesh: Mesh) {
  const s = asShell(mesh);
  if (!s.ok) throw new Error("unreachable: operand was validated");
  return s.value;
}
