import { num, ok, refuse, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import { add, cross, dot, scale, sub, v2, v3, type Vec2, type Vec3 } from "../core/vec";
import type { Mesh } from "../mesh/mesh";
import { filletSolid, wedgeAsExtrusion } from "./fillet";
import { meridianPoint, orientedProfile, roundMeridian, type Meridian } from "./revolve";
import { triangulate } from "../mesh/triangulate";

import type { FilletSolid } from "./solid";

/**
 * Triangles for a filleted primitive — the half of T3 that can be SEEN.
 *
 * ⚠⚠ **Watertight by CONSTRUCTION, not by welding.** A filleted box is 6 planes,
 * 12 quarter-cylinders and 8 sphere octants, and those pieces have to share
 * their boundary vertices exactly or the mesh has cracks. T6 learned this the
 * expensive way: five of its seven fixtures leaked, and the cause was two faces
 * computing the same point by two different routes and landing 2e-15 apart.
 * Welding afterwards needs a distance threshold and merges things that are
 * merely close, so the shared points here are computed ONCE and indexed.
 *
 * ⚠⚠ **The parameterisation is what makes that possible, and it is not the
 * obvious one.** Sweeping a quarter-cylinder at uniform ANGLE and a sphere
 * octant at uniform latitude/longitude gives two boundary arcs that are both
 * quarter circles and do not share a single interior point — the octant's
 * boundary is spaced differently from the cylinder's. So both use the
 * SPHERIFIED-CUBE map instead:
 *
 *     arc(i)      = normalise((N − i)·e₁ + i·e₂)
 *     octant(i,j) = normalise(i·e₁ + j·e₂ + k·e₃),  i + j + k = N
 *
 * An octant's boundary at `k = 0` is `normalise(i·e₁ + j·e₂)`, which is the
 * cylinder's arc, point for point and bit for bit. The two pieces cannot
 * disagree because they evaluate the same expression.
 *
 * ⚠ The cost is that the points are not evenly spaced in angle — the
 * spherified cube bunches toward the corners — so a subdivision count derived
 * from the even-spacing formula is optimistic. `test/fillet/mesh.test.ts`
 * measures the deviation that actually results rather than trusting the count.
 */

/**
 * The most triangles a filleted solid may be meshed into.
 *
 * ⚠⚠ **A cap, because without one this exhausts the heap.** Measured: a
 * filleted cylinder at τ=1e-5 produced 4,878,080 triangles in 35 seconds, and
 * at 1e-6 node died with `FATAL ERROR: Ineffective mark-compacts near heap
 * limit`. A process that dies is the one failure a caller cannot handle, log,
 * or explain — the rule wants a refusal, and there is no refusal after an OOM.
 *
 * ⚠⚠⚠ **This used to say "matched to `refineFace`'s MAX_TRIANGLES so that the
 * two mesh paths fail at the same size". That was never true** — not drift.
 * `refineFace`'s `MAX_TRIANGLES` has been **100_000** since `f567482`
 * (2026-09-03) and has never been anything else; this claim was written the day
 * AFTER, in `5d37252`, on a constant defined as 1_000_000. A tenfold
 * disagreement, asserted as a match, from the moment of writing.
 *
 * ⚠ The constant it actually matches is `step/face.ts`'s **`MAX_FACE_TRIANGLES`**,
 * also 1_000_000, which cites this one back correctly: *same number, same
 * reasoning* — both are **OOM guards on a PREDICTED size**, refusing before
 * allocating rather than after. `faceTriangleCaps.test.ts` now holds that
 * relationship so it cannot quietly stop being true.
 *
 * ⚠⚠ `refineFace`'s 100_000 is deliberately **a different kind of limit** and
 * should not be reconciled with these: it is a refinement BUDGET spent
 * iteratively on one face, not a guard against an allocation. ⚠ And it is
 * currently known to cut off faces that would otherwise converge — NIST's
 * spherical cap meets every tolerance it is given at 400_000, and the comment on
 * `MAX_TRIANGLES` carries the measurements. So "make them the same number" would
 * be the wrong repair in either direction.
 */
const MAX_MESH_TRIANGLES = 1_000_000;

/** The most segments one 90° arc may be cut into. */
const MAX_SEGMENTS = 256;

const norm = (p: Vec3): Vec3 => {
  const m = Math.hypot(p.x, p.y, p.z);
  return v3(p.x / m, p.y / m, p.z / m);
};

/**
 * How far a flat triangle with all three corners on the unit sphere falls
 * inside it — the distance from the centre to the nearest point of the
 * triangle, subtracted from 1.
 *
 * ⚠ The nearest point may be inside the triangle or on one of its edges, and
 * which it is changes the answer. Taking the edge midpoints alone underestimates
 * a big triangle, and taking the centroid alone underestimates a thin one.
 */
function sagOf(a: Vec3, b: Vec3, c: Vec3): number {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const n = cross(ab, ac);
  const nn = dot(n, n);
  if (nn === 0) return 0;
  // The foot of the perpendicular from the origin, in barycentric terms.
  const d = dot(n, a) / nn;
  const foot = scale(n, d);
  const v = sub(foot, a);
  const d00 = dot(ab, ab);
  const d01 = dot(ab, ac);
  const d11 = dot(ac, ac);
  const den = d00 * d11 - d01 * d01;
  const u = (dot(v, ab) * d11 - dot(v, ac) * d01) / den;
  const w = (dot(v, ac) * d00 - dot(v, ab) * d01) / den;
  if (u >= 0 && w >= 0 && u + w <= 1) return 1 - Math.hypot(foot.x, foot.y, foot.z);

  // Outside: the nearest point is on an edge, so take the best of the three.
  let best = 0;
  for (const [p, q] of [[a, b], [b, c], [c, a]] as const) {
    const pq = sub(q, p);
    const t = Math.max(0, Math.min(1, -dot(p, pq) / dot(pq, pq)));
    const on = add(p, scale(pq, t));
    best = Math.max(best, 1 - Math.hypot(on.x, on.y, on.z));
  }
  return best;
}

/**
 * The worst sag of the spherified-cube octant at `n` segments, on a unit
 * sphere. Multiply by `r` for a sphere of radius `r`.
 *
 * ⚠⚠ **Computed, not estimated.** The first version of this file derived `n`
 * from the textbook chord formula `r(1 − cos(Δ/2))` with a 1.18 fudge factor
 * for the spherified map's uneven spacing. Measured against independently
 * built filleted faces, it reported **0.09891 against a requested 0.05**, close to twice over, on seven of eight cases.
 *
 * Two things the estimate missed. The map's widest step is in the MIDDLE of
 * the arc, not at its ends, and is about 1.23× the average rather than 1.18.
 * And the corner octants sag more than the arcs bounding them, because the
 * deepest point of a flat triangle inscribed in a sphere is inside the
 * triangle, not on an edge — the very same mistake as sampling a triangle at
 * its centroid in T6, arrived at from the other direction.
 *
 * So this measures the triangulation it is actually going to emit. Cheap: `n`
 * is under 40 in practice and the result is cached.
 */
const sagCache = new Map<number, number>();
function octantSag(n: number): number {
  const cached = sagCache.get(n);
  if (cached !== undefined) return cached;
  const dir = (i: number, j: number): Vec3 => norm(v3(i, j, n - i - j));
  let worst = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; i + j < n; j++) {
      worst = Math.max(worst, sagOf(dir(i, j), dir(i + 1, j), dir(i, j + 1)));
      if (i + j + 2 <= n) {
        worst = Math.max(worst, sagOf(dir(i + 1, j), dir(i + 1, j + 1), dir(i, j + 1)));
      }
    }
  }
  sagCache.set(n, worst);
  return worst;
}

/**
 * Segments per quarter turn for a radius `r` at chord tolerance `τ` — the
 * smallest `n` whose emitted triangulation actually stays inside `τ`.
 *
 * ⚠ Exported for `test/fillet/mesh.test.ts`, which groups its box matrix by the
 * `n` each configuration reaches so it need not build one mesh per
 * configuration. It must call THIS function and not a copy of the loop: a
 * private copy would agree with it right up until one of them changed.
 */
export function segmentsFor(r: number, tol: Tolerance): number {
  if (tol.tessellation >= r) return 1;
  for (let n = 1; n < MAX_SEGMENTS; n++) {
    if (octantSag(n) * r <= tol.tessellation) return n;
  }
  return MAX_SEGMENTS;
}

/**
 * Whether `segmentsFor` could actually reach the tolerance, or ran into the cap.
 *
 * ⚠⚠ Measured: a filleted box at τ=1e-6 comes back with 530,444 triangles —
 * the SAME count as at τ=1e-5, because `MAX_SEGMENTS` bound both — and before
 * this the caller was told nothing. Two different requests, one answer, no
 * signal that the finer one was not honoured.
 */
/**
 * How many triangles `boxMesh` emits for `n` segments per quarter turn.
 *
 * ⚠ Exact, and independent of the box's dimensions: eight corner octants and
 * twelve edge runs scale with `n`, and the six flat faces are single quads
 * however large. Verified at n = 15, 45, 142 and 256.
 */
const boxTriangles = (n: number): number => 8 * n * n + 24 * n + 12;

function segmentsSuffice(r: number, tol: Tolerance): boolean {
  if (tol.tessellation >= r) return true;
  return octantSag(MAX_SEGMENTS - 1) * r <= tol.tessellation;
}

/** A grid of vertex indices, and the triangles that follow from it. */
class Builder {
  readonly positions: Vec3[] = [];
  readonly triangles: [number, number, number][] = [];
  /** ⚠ Shared points are looked up, not recomputed — see the note above. */
  private readonly index = new Map<string, number>();

  vertex(p: Vec3): number {
    /**
     * ⚠⚠ Keyed on the exact bits. Two pieces that agree only approximately must
     * NOT be merged here; **they must be made to agree, which is the point** —
     * the pieces are built to SHARE a tangent point rather than to arrive near
     * one, and this key is the assertion that they did. A tolerant key would
     * accept pieces that missed and hide the miss.
     */
    const key = `${p.x},${p.y},${p.z}`;
    const found = this.index.get(key);
    if (found !== undefined) return found;
    this.positions.push(p);
    this.index.set(key, this.positions.length - 1);
    return this.positions.length - 1;
  }

  /**
   * One triangle, wound so that it faces `outward`.
   *
   * ⚠⚠ **The winding is DERIVED from the surface normal, not reasoned out from
   * the sign of the patch's axes.** Both were tried. Working out by hand which
   * of `(u, v, a)` is right-handed for each of six faces, twelve edges and
   * eight corners produced a mesh that was perfectly watertight and 53% wrong
   * by volume — some patches faced inward, so their signed contribution
   * subtracted. It did not converge, which is what says a defect is orientation
   * and not tessellation: a mesh that is merely coarse gets better when the
   * tolerance falls, and this stayed at 53% when it fell tenfold.
   *
   * Every point here is on a surface whose outward normal is already known —
   * `norm(d)` on the rounded parts, the face normal on the flats — so the
   * question is answered by asking rather than by deducing.
   */
  facet(a: number, b: number, c: number, outward: Vec3): void {
    if (a === b || b === c || c === a) return; // a collapsed corner, not a triangle
    const p = this.positions[a];
    const face = cross(sub(this.positions[b], p), sub(this.positions[c], p));
    this.triangles.push(dot(face, outward) >= 0 ? [a, b, c] : [a, c, b]);
  }

  /** A quadrilateral patch from a grid of indices, each facet faced outward. */
  quads(grid: number[][], outward: (i: number, j: number) => Vec3): void {
    for (let i = 0; i + 1 < grid.length; i++) {
      for (let j = 0; j + 1 < grid[i].length; j++) {
        const n = outward(i, j);
        this.facet(grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], n);
        this.facet(grid[i][j], grid[i + 1][j + 1], grid[i][j + 1], n);
      }
    }
  }

  mesh(): Mesh {
    return { positions: [...this.positions], triangles: this.triangles.map((t) => [...t] as [number, number, number]) };
  }
}

/**
 * A filleted solid's mesh, and whether it is the mesh that was asked for.
 *
 * ⚠⚠ **`withinTolerance` exists because there was no way to ask.** Draft's
 * session found this from the outside and put it exactly: their fillet path
 * reads `.ok`, `.refusal` and the mesh, and *there is no tolerance signal on
 * that path to ignore*. Not an unread flag — an absent one. Draft asked for a
 * mesh at a tolerance and could not learn whether it got one.
 *
 * It can genuinely fall short. `segmentsFor` stops at `MAX_SEGMENTS`, and a
 * filleted box at τ=1e-6 comes back capped at 530,444 triangles — the same
 * count as τ=1e-5, because the cap bound both — while the caller is told
 * nothing. The revolve path has its own limit of eight passes and used to
 * `return ok(mesh!)` on the way out of the loop, which reads as success.
 *
 * ⚠ A FLAG, not a refusal, and the distinction is the one T6 settled: a
 * refusal asserts the answer is unusable, where a coarse fillet is perfectly
 * drawable and merely coarser than requested. The flag says only that the
 * bound was not verified, and that is the claim the evidence supports.
 */
export interface FilletMesh {
  readonly mesh: Mesh;
  /**
   * False when the mesh is coarser than `tol.tessellation` asked for.
   *
   * ⚠⚠ **It does NOT cover a pyramid's VERTEX PATCHES, and that limit is
   * documented rather than fixed because the flag reports on the segment count
   * the arcs were built from.** It was `true` throughout a sweep in which the
   * mesh volume converged to 0.048% below the closed form and then stopped
   * improving — the patches were fanned from their centre and refined only
   * around the rim. **The flag was not lying; it was honest about the arcs and
   * silent about the patch.**
   *
   * ⚠ The patches are radially subdivided now, so the residual falls again. But
   * a tolerance that reports on PART of a construction is indistinguishable
   * from one that reports on all of it, and the part it does not cover is
   * exactly the part nobody thought to cover. **Read `true` as "the arcs met
   * it", and check a new construction by refining and watching the residual
   * rather than by asking this.**
   */
  readonly withinTolerance: boolean;
}

/**
 * Wrap a mesh built by a segment-count path, refusing if it is oversized.
 *
 * ⚠ The size check lives HERE rather than in each mesher so that every path
 * fails at the same count. Two caps written separately is how one path OOMs
 * while the other refuses.
 */
function capped(mesh: Mesh, withinTolerance: boolean): Result<FilletMesh> {
  /**
   * ⚠⚠ **The size check that stood here is GONE, and its absence is measured
   * rather than assumed.**
   *
   * It checked `mesh.triangles.length` after the mesh was built, which is the
   * wrong place — building it is what exhausts the heap. The extrusion path now
   * predicts the count from `steps` and `rim` and refuses before allocating.
   * The box path cannot reach the limit at all: `MAX_SEGMENTS` bounds it, and
   * across 36 combinations of size, fillet fraction and tolerance the largest
   * box mesh is **530,444** triangles against a cap of 1,000,000.
   *
   * ⚠ So this check could no longer fire, and this repository deletes what
   * nobody can trigger — the rule that removed `areaBooleanNotBuilt` and the
   * two duplicated guards in `filletExtrusion`. A mutation survivor is what
   * said so: with the pre-build estimate in place, removing this line changed
   * nothing that any test could see, because nothing could reach it.
   */
  return ok({ mesh, withinTolerance });
}


/**
 * A convex polyhedron: vertices, and faces as loops into them.
 *
 * ⚠⚠ **Loop ORIENTATION is deliberately not part of this.** Every triangle the
 * offset mesher emits is wound from the outward direction it already knows
 * analytically — see `offsetPolytopeMesh` — so a loop given clockwise builds
 * exactly the same mesh as one given anticlockwise. That removes the whole
 * class of bug where one face of a builder is wound the other way and the
 * solid renders with a hole in it.
 */
interface Polytope {
  readonly vertices: readonly Vec3[];
  readonly faces: readonly { readonly loop: readonly number[]; readonly normal: Vec3 }[];
}

const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(a.x, a.y, a.z);
  return { x: a.x / l, y: a.y / l, z: a.z / l };
};

/** A point on a great circle between two unit vectors. */
function slerp(a: Vec3, b: Vec3, t: number): Vec3 {
  const d = Math.max(-1, Math.min(1, dot(a, b)));
  const angle = Math.acos(d);
  const s = Math.sin(angle);
  /**
   * ⚠ Parallel normals have no great circle between them and the division
   * below would be 0/0 — but they also need no arc, because the patch between
   * them has no width.
   *
   * ⚠⚠ Guarded on `sin` being positive rather than on the angle being below
   * some small number. The discipline check is right to refuse an inline
   * tolerance here and the check does not need one: this is a DEGENERACY, not a proximity. `!(s > 0)`
   * also catches a NaN, which a `<` comparison would wave through.
   */
  if (!(s > 0)) return a;
  return add(scale(a, Math.sin((1 - t) * angle) / s), scale(b, Math.sin(t * angle) / s));
}

/** The undirected edges of a polytope, each with the two faces that share it. */
function polytopeEdges(poly: Polytope): { a: number; b: number; fi: number; fj: number }[] {
  const found = new Map<string, { a: number; b: number; fi: number; fj: number }>();
  poly.faces.forEach((f, fi) => {
    for (let i = 0; i < f.loop.length; i++) {
      const a = f.loop[i];
      const b = f.loop[(i + 1) % f.loop.length];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const hit = found.get(key);
      if (hit === undefined) found.set(key, { a, b, fi, fj: -1 });
      else hit.fj = fi;
    }
  });
  return [...found.values()].filter((e) => e.fj >= 0);
}

/**
 * The faces meeting at each vertex, in cyclic order around it.
 *
 * ⚠ Sorted by AZIMUTH about the mean normal rather than chained through the
 * face loops. For a convex vertex the incident normals lie in a convex cone, so
 * the azimuthal order IS the cyclic order, and consecutive pairs are exactly
 * the pairs that share an edge — which is what makes the vertex patch's arcs
 * the same arcs the edge strips use, and so the seams weld.
 */
function facesAtVertices(poly: Polytope): Map<number, Vec3[]> {
  const at = new Map<number, number[]>();
  poly.faces.forEach((f, fi) => {
    for (const v of f.loop) {
      const list = at.get(v);
      if (list === undefined) at.set(v, [fi]);
      else if (!list.includes(fi)) list.push(fi);
    }
  });
  const out = new Map<number, Vec3[]>();
  for (const [v, fs] of at) {
    const ns = fs.map((fi) => poly.faces[fi].normal);
    const c = unit(ns.reduce((sum, n) => add(sum, n), v3(0, 0, 0)));
    // Any frame perpendicular to `c` will do; the order it produces is cyclic
    // either way, and the mesher does not care which way round that is.
    const seed = Math.abs(c.z) < 0.9 ? v3(0, 0, 1) : v3(1, 0, 0);
    const e1 = unit(cross(c, seed));
    const e2 = cross(c, e1);
    out.set(
      v,
      [...ns].sort((p, q) => Math.atan2(dot(p, e2), dot(p, e1)) - Math.atan2(dot(q, e2), dot(q, e1))),
    );
  }
  return out;
}

/** How many segments an arc of this angle needs to hold the tolerance. */
const patchSteps = (angle: number, whole: number): number =>
  Math.max(1, Math.ceil((whole * angle) / (2 * Math.PI)));

/**
 * The triangle count `offsetPolytopeMesh` will produce, WITHOUT building it.
 *
 * ⚠ Counted rather than bounded, and counted first: the box path's comment
 * already records what happens when a mesher discovers its size by allocating
 * it. Every term here is the loop that emits it.
 */
function offsetMeshSize(poly: Polytope, whole: number): number {
  let n = poly.faces.reduce((sum, f) => sum + Math.max(0, f.loop.length - 2), 0);
  for (const e of polytopeEdges(poly)) {
    const a = poly.faces[e.fi].normal;
    const b = poly.faces[e.fj].normal;
    n += 2 * patchSteps(Math.acos(Math.max(-1, Math.min(1, dot(a, b)))), whole);
  }
  for (const ns of facesAtVertices(poly).values()) {
    // ⚠⚠ The SAME per-vertex radial count the mesher uses. Derived here rather
    // than passed, because two expressions that must agree and are written
    // twice are two expressions that will disagree — but `mesh.test.ts` pins
    // the prediction against the built mesh, so a drift is a failure and not a
    // surprise.
    const radial = Math.max(
      ...ns.map((p, i) =>
        patchSteps(
          Math.acos(Math.max(-1, Math.min(1, dot(p, ns[(i + 1) % ns.length])))),
          whole,
        ),
      ),
    );
    for (let i = 0; i < ns.length; i++) {
      const p = ns[i];
      const q = ns[(i + 1) % ns.length];
      // ⚠ A fan of `steps` over the first band, then `2·steps` per band after
      // it: `steps · (2·radial − 1)`.
      const steps = patchSteps(Math.acos(Math.max(-1, Math.min(1, dot(p, q)))), whole);
      n += steps * (2 * radial - 1);
    }
  }
  return n;
}

/**
 * ⚠⚠ **The offset of a convex polyhedron — `Q ⊕ rB` — as a mesh.**
 *
 * The same body the arithmetic in `fillet.ts` measures, drawn rather than
 * integrated. Its boundary has exactly three kinds of piece and this builds one
 * loop for each: every FACE translated out by `r` along its normal, every EDGE
 * grown into a cylinder patch, every VERTEX into a sphere patch.
 *
 * ⚠⚠ **Winding comes from the outward direction, which is KNOWN here rather
 * than inferred.** Every point of the offset surface is `v + r·d` for a unit
 * `d`, and `d` IS the outward normal there — that is what an offset by a ball
 * means. So each triangle is emitted with the direction it should face and
 * reversed if its geometric normal disagrees, instead of being wound from loop
 * order and hoped for.
 *
 * ⚠ That matters more than it sounds: 3N cylinder patches and 2N sphere patches
 * with seams between them is exactly where a winding goes wrong quietly, and a
 * mesh wound inside out renders as a shape rather than as an error. Volume and
 * area are invariant under a reflection; a picture is not.
 *
 * ⚠ Seams weld because the two sides subdivide the SAME arc: the strip along an
 * edge sweeps `n_i → n_j`, and each end vertex's patch has that identical pair
 * as one of its boundary arcs. Positions are keyed by coordinate, so the shared
 * points are one point and not two.
 */
function offsetPolytopeMesh(poly: Polytope, r: number, whole: number): Mesh {
  const positions: Vec3[] = [];
  const seen = new Map<string, number>();
  const at = (base: Vec3, dir: Vec3): number => {
    const p = add(base, scale(dir, r));
    const key = `${p.x.toFixed(9)},${p.y.toFixed(9)},${p.z.toFixed(9)}`;
    const hit = seen.get(key);
    if (hit !== undefined) return hit;
    positions.push(p);
    seen.set(key, positions.length - 1);
    return positions.length - 1;
  };
  const triangles: (readonly [number, number, number])[] = [];
  const emit = (i: number, j: number, k: number, outward: Vec3): void => {
    const a = positions[i];
    const n = cross(sub(positions[j], a), sub(positions[k], a));
    if (dot(n, n) === 0) return; // a degenerate sliver covers nothing
    triangles.push(dot(n, outward) >= 0 ? [i, j, k] : [i, k, j]);
  };

  for (const f of poly.faces) {
    const ids = f.loop.map((vi) => at(poly.vertices[vi], f.normal));
    for (let i = 1; i + 1 < ids.length; i++) emit(ids[0], ids[i], ids[i + 1], f.normal);
  }

  for (const e of polytopeEdges(poly)) {
    const ni = poly.faces[e.fi].normal;
    const nj = poly.faces[e.fj].normal;
    const steps = patchSteps(Math.acos(Math.max(-1, Math.min(1, dot(ni, nj)))), whole);
    const A = poly.vertices[e.a];
    const B = poly.vertices[e.b];
    let pa = at(A, ni);
    let pb = at(B, ni);
    for (let t = 1; t <= steps; t++) {
      const d = slerp(ni, nj, t / steps);
      const mid = slerp(ni, nj, (t - 0.5) / steps);
      const ca = at(A, d);
      const cb = at(B, d);
      emit(pa, pb, cb, mid);
      emit(pa, cb, ca, mid);
      pa = ca;
      pb = cb;
    }
  }

  /**
   * ⚠⚠ **Vertex patches are subdivided RADIALLY as well as along their
   * boundary, and the first version was not.**
   *
   * A single fan from the patch's centre refines only around the rim: the
   * chords from centre to boundary stay one segment long however fine the
   * tolerance gets. Measured, before this — the mesh volume converged and then
   * **stopped**, plateauing 0.048% below the closed form no matter how far the
   * tolerance was tightened:
   *
   *     tol 0.05 -> 1.143%   0.01 -> 0.261%   0.002 -> 0.104%
   *     tol 0.0005 -> 0.060%   0.0001 -> 0.048%   ⚠ no longer improving
   *
   * ⚠ A residual that stops falling is the signature of a piece of the surface
   * nothing refines, and it made `withinTolerance: true` a claim the mesh did
   * not meet — the flag was honest about the arcs and silent about the patch.
   *
   * ⚠⚠ The rows are built with `slerp` from the centre outward, so the LAST row
   * is `slerp(p, q, j/n)` exactly — the same points the edge strip along that
   * arc emits. The seam still welds; a barycentric grid would land on the same
   * arc at different parameters and quietly split it.
   */
  for (const [v, ns] of facesAtVertices(poly)) {
    if (ns.length < 3) continue;
    const V = poly.vertices[v];
    const c = unit(ns.reduce((sum, n) => add(sum, n), v3(0, 0, 0)));
    /**
     * ⚠⚠⚠ **ONE RADIAL ROW COUNT FOR THE WHOLE VERTEX, and that is the fix for
     * a mesh that was not watertight.**
     *
     * The patches at a vertex SHARE their radial arcs: patch `i` runs out along
     * `c → ns[i]`, and so does patch `i − 1`. The previous version built each
     * patch as a triangular grid whose row count WAS its own outer-arc step
     * count — so two neighbours subdivided the arc between them into different
     * numbers of pieces and the seam split along its whole length.
     *
     * ⚠ Measured before this, open edges on a hexagonal frustum: 72 at
     * τ = 0.05 and 192 at τ = 0.005 — `2N` per row, growing with refinement,
     * because every row of every shared radial arc was a separate crack.
     *
     * ⚠⚠ **A prism was not exempt.** The square case looked clean and is the
     * reason the first diagnosis said "welds a prism, leaks a taper" — that was
     * wrong. At a vertex of an `N`-gon the two arcs are `360/N` and 90°, and
     * `patchSteps` rounds them alike only sometimes:
     *
     *     N=4    90/90   equal always              clean
     *     N=6    60/90   equal only while whole<16 clean coarse, leaks fine
     *     N=3   120/90   never equal               leaks
     *
     * The square agreed because 90 and 90 round alike, not because it was a
     * prism. **A hexagonal prism leaked at seven of eight tolerances.**
     */
    const radial = Math.max(
      ...ns.map((p, i) =>
        patchSteps(
          Math.acos(Math.max(-1, Math.min(1, dot(p, ns[(i + 1) % ns.length])))),
          whole,
        ),
      ),
    );
    for (let i = 0; i < ns.length; i++) {
      const p = ns[i];
      const q = ns[(i + 1) % ns.length];
      const n = patchSteps(Math.acos(Math.max(-1, Math.min(1, dot(p, q)))), whole);
      /**
       * ⚠⚠ **Two counts, and each is pinned by a different neighbour.** `radial`
       * is shared with the patch next door; `n` is shared with the EDGE STRIP
       * along this arc. Tying them together is what broke, and the reason the
       * fix is a grid rather than a one-line change: every row now carries
       * `n + 1` points, so the outer row is `slerp(p, q, j / n)` exactly — the
       * points the strip emits — while the sides step `c → p` and `c → q` in
       * `radial` pieces that every patch at this vertex agrees on.
       *
       * ⚠ It costs triangles: `n · (2·radial − 1)` against the old `n²`, so
       * about double when the two counts coincide. `offsetMeshSize` counts the
       * same expression, and `filletMeshTooLarge` still bounds it.
       */
      const rows: number[][] = [];
      const dirs: Vec3[][] = [];
      for (let row = 0; row <= radial; row++) {
        const a = slerp(c, p, row / radial);
        const b = slerp(c, q, row / radial);
        const ds = row === 0 ? [c] : Array.from({ length: n + 1 }, (_, j) => slerp(a, b, j / n));
        dirs.push(ds);
        rows.push(ds.map((d) => at(V, d)));
      }
      // ⚠ Row 0 is the single centre point, so the first band is a FAN and
      // every band after it is quads. Splitting the loop says which is which
      // rather than indexing `lo` past its end.
      for (let j = 0; j < n; j++) {
        emit(rows[0][0], rows[1][j], rows[1][j + 1], unit(add(add(dirs[0][0], dirs[1][j]), dirs[1][j + 1])));
      }
      for (let row = 2; row <= radial; row++) {
        const lo = rows[row - 1];
        const hi = rows[row];
        const dl = dirs[row - 1];
        const dh = dirs[row];
        for (let j = 0; j < n; j++) {
          emit(lo[j], hi[j], hi[j + 1], unit(add(add(dl[j], dh[j]), dh[j + 1])));
          emit(lo[j], hi[j + 1], lo[j + 1], unit(add(add(dl[j], dh[j + 1]), dl[j + 1])));
        }
      }
    }
  }

  return { positions, triangles };
}

/**
 * The eroded pyramid or frustum, as a polytope.
 *
 * ⚠ Built at the same apothems `fillet.ts` derives, so the mesh and the
 * arithmetic describe one body rather than two that agree. `test/fillet/
 * pyramid.test.ts` measures the mesh's volume against the closed form to say so.
 */
function pyramidPolytope(
  sides: number,
  baseApothem: number,
  topApothem: number,
  h: number,
  zb: number,
  tip: boolean,
): Polytope {
  const N = sides;
  const c = Math.cos(Math.PI / N);
  const ring = (a: number, z: number): Vec3[] =>
    Array.from({ length: N }, (_, i) => {
      // ⚠ Starting at 90°, as Draft's `ringOf` does — a hexagon of radius 10
      // has a VERTEX on +Y, not a flat.
      const angle = Math.PI / 2 + (2 * Math.PI * i) / N;
      return v3((a / c) * Math.cos(angle), (a / c) * Math.sin(angle), z);
    });
  const base = ring(baseApothem, zb);
  const vertices: Vec3[] = [...base];
  const faces: { loop: number[]; normal: Vec3 }[] = [];
  const centroid = v3(0, 0, zb + h / 3);

  if (tip) {
    vertices.push(v3(0, 0, zb + h));
    faces.push({ loop: base.map((_, i) => i), normal: v3(0, 0, -1) });
    for (let i = 0; i < N; i++) faces.push({ loop: [i, (i + 1) % N, N], normal: v3(0, 0, 0) });
  } else {
    vertices.push(...ring(topApothem, zb + h));
    faces.push({ loop: base.map((_, i) => i), normal: v3(0, 0, -1) });
    faces.push({ loop: base.map((_, i) => N + i), normal: v3(0, 0, 1) });
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N;
      faces.push({ loop: [i, j, N + j, N + i], normal: v3(0, 0, 0) });
    }
  }
  // ⚠ Side normals from the geometry and oriented away from an interior point,
  // rather than written down per case. The body is convex, so "away from
  // inside" is unambiguous, and one rule covers the tip and the frustum alike.
  return {
    vertices,
    faces: faces.map((f) => {
      if (f.normal.x !== 0 || f.normal.y !== 0 || f.normal.z !== 0) return f;
      const a = vertices[f.loop[0]];
      const n = unit(cross(sub(vertices[f.loop[1]], a), sub(vertices[f.loop[2]], a)));
      return { loop: f.loop, normal: dot(n, sub(a, centroid)) >= 0 ? n : scale(n, -1) };
    }),
  };
}

export function filletMesh(
  solid: FilletSolid,
  radius: number,
  tol: Tolerance,
): Result<FilletMesh> {
  // ⚠ Validated through `filletSolid` rather than again here, so that a radius
  // this kernel will not fillet is also a radius it will not DRAW. Two guards
  // that can disagree is how a mesh appears for a solid that was refused.
  const check = filletSolid(solid, radius, tol);
  if (!check.ok) return check;

  switch (solid.kind) {
    case "box":
    {
      /**
       * ⚠⚠ **The box path predicts its size before building, like the other
       * two — and until now it was the only one that did not.**
       *
       * Its check was deleted as unreachable, on the measurement that the
       * largest box mesh is 530,444 against a cap of 1,000,000. That was true,
       * **and only because `MAX_SEGMENTS` is 256.** Sweeping it:
       *
       *     MAX_SEGMENTS   largest box mesh
       *            256         530,444
       *            512       2,109,452   ⚠ over the cap, nothing refused
       *
       * ⚠⚠ Worse than "over the cap": at 512 a 1000³ box at τ=1e-3 returns
       * **1,616,396 triangles with `withinTolerance: true`** — 60% over, not
       * refused, and reported as having met the request. **And the flag is not
       * lying**; the segment count genuinely sufficed. Nothing in the result
       * described size, because the thing that described it was gone.
       *
       * So one constant's value was load-bearing for another constant's
       * ABSENCE, with nothing at either site to read. That is closed here
       * rather than by arguing about 256.
       *
       * ⚠ The count is EXACT and depends only on `n`, not on the box's
       * dimensions — the flat faces are single quads however large they are.
       * Fitted against the construction and verified at four segment counts:
       *
       *     n=15 -> 2,172    n=45 -> 17,292    n=142 -> 164,732    n=256 -> 530,444
       *
       * all four satisfying `8n² + 24n + 12` to the triangle.
       * `test/fillet/mesh.test.ts` pins that, so a change to the construction
       * that invalidates the formula fails rather than silently mispredicting.
       */
      const n = segmentsFor(radius, tol);
      const predicted = boxTriangles(n);
      if (predicted > MAX_MESH_TRIANGLES) {
        return refuse("geometry.refuse.filletMeshTooLarge", {
          triangles: num(predicted),
          limit: num(MAX_MESH_TRIANGLES),
        });
      }
      return capped(
        boxMesh(solid.length, solid.width, solid.height, radius, tol),
        segmentsSuffice(radius, tol),
      );
    }
    case "cylinder":
      return revolveMesh(
        [v2(0, 0), v2(solid.radius, 0), v2(solid.radius, solid.height), v2(0, solid.height)],
        [false, true, true, false],
        radius,
        tol,
      );
    case "cone": {
      const apex = solid.topRadius <= tol.modelling;
      return revolveMesh(
        apex
          ? [v2(0, 0), v2(solid.radius, 0), v2(0, solid.height)]
          : [
              v2(0, 0),
              v2(solid.radius, 0),
              v2(solid.topRadius, solid.height),
              v2(0, solid.height),
            ],
        apex ? [false, true, false] : [false, true, true, false],
        radius,
        tol,
      );
    }
    case "extrusion":
    {
      const built = extrusionMesh(solid.loop, solid.height, radius, tol);
      if (!built.ok) return built;
      return capped(built.value, segmentsSuffice(radius, tol));
    }
    /**
     * ⚠⚠ **Delegated like the volume — and then TURNED BACK, which the volume
     * did not have to be.**
     *
     * `wedgeAsExtrusion` lays the triangle in the profile plane and pushes it
     * along the width, because that is the only plane an extrusion has. Volume
     * and area are invariant under that, so `filletSolid` could stop there. **A
     * MESH is not invariant**: the frame this returns is the frame Draft draws
     * in, and handing back a wedge lying on its side would be a silently wrong
     * picture of a right answer.
     *
     * ⚠ Swapping `y` and `z` is a REFLECTION, not a rotation — its determinant
     * is −1 — so every triangle's winding inverts with it. `triangles` is
     * documented counter-clockwise seen from OUTSIDE, so each one is reversed
     * to put the normals back out. Missing that would light the solid inside
     * out, which renders as a shape rather than as an error.
     */
    case "wedge": {
      const built = extrusionMesh(wedgeAsExtrusion(solid).loop, solid.width, radius, tol);
      if (!built.ok) return built;
      const turned: Mesh = {
        positions: built.value.positions.map((p) => ({ x: p.x, y: p.z, z: p.y })),
        triangles: built.value.triangles.map(([a, b, c]) => [a, c, b] as const),
      };
      return capped(turned, segmentsSuffice(radius, tol));
    }
    /**
     * ⚠⚠ **The same eroded body the arithmetic measures, drawn.** `fillet.ts`
     * integrates `Q ⊕ rB` by Steiner; this builds its surface. They are one
     * derivation with two outputs rather than two implementations that agree,
     * which is why `pyramid.test.ts` can check the mesh's own volume against
     * the closed form and have that mean something.
     */
    case "pyramid": {
      const N = solid.sides;
      const [wide, narrow] =
        solid.radius >= solid.topRadius
          ? [solid.radius, solid.topRadius]
          : [solid.topRadius, solid.radius];
      const c = Math.cos(Math.PI / N);
      const a0 = wide * c;
      const a1 = narrow * c;
      const s = (a0 - a1) / solid.height;
      const k = Math.hypot(1, s);
      const ab = a0 - radius * (k + s);
      let at = a1 - radius * (k - s);
      let h = solid.height - 2 * radius;
      let tip = false;
      if (at <= 0) {
        at = 0;
        h = ab / s;
        tip = true;
      }
      const poly = pyramidPolytope(N, ab, at, h, radius, tip);
      const whole = segmentsFor(radius, tol);
      // ⚠ Counted before it is built. The box path's comment records what
      // happens to a mesher that learns its size by allocating it.
      const predicted = offsetMeshSize(poly, whole);
      if (predicted > MAX_MESH_TRIANGLES) {
        return refuse("geometry.refuse.filletMeshTooLarge", {
          triangles: num(predicted),
          limit: num(MAX_MESH_TRIANGLES),
        });
      }
      return capped(offsetPolytopeMesh(poly, radius, whole), segmentsSuffice(radius, tol));
    }
    case "revolution": {
      const points = orientedProfile(solid.section);
      return revolveMesh(points, points.map((p) => p.x > tol.modelling), radius, tol);
    }
  }
  // ⚠ No `default`. Every kind `FilletSolid` names is handled above, and the
  // exhaustiveness is the point: a solid kind added to the union without a mesh
  // is a COMPILE error here, not a runtime refusal. An unrecognised kind
  // arriving from Draft is a different question, answered in `draftSolid.ts`.
}

/**
 * A filleted box: 6 planes, 12 quarter-cylinders, 8 sphere octants.
 *
 * Every point is `inner + r·n` for an inner-box point and a unit normal, which
 * is the Minkowski sum written out. The box sits with its base at z = 0 and is
 * centred in x and y, matching Draft's convention that a prism's base point is
 * the centre of its BASE.
 */
function boxMesh(length: number, width: number, height: number, r: number, tol: Tolerance): Mesh {
  const b = new Builder();
  const n = segmentsFor(r, tol);
  // Inner box half-extents, and its centre — the body Minkowski-summed with a ball.
  const h = [length / 2 - r, width / 2 - r, height / 2 - r];
  const centre = v3(0, 0, height / 2);

  /** The inner-box corner for a sign triple, in world coordinates. */
  const corner = (s: readonly number[]): Vec3 =>
    add(centre, v3(s[0] * h[0], s[1] * h[1], s[2] * h[2]));

  /** A point on the rounded surface: an inner point pushed out along `d`. */
  const on = (inner: Vec3, d: Vec3): Vec3 => add(inner, scale(norm(d), r));

  const AXES: Vec3[] = [v3(1, 0, 0), v3(0, 1, 0), v3(0, 0, 1)];
  const SIGNS = [-1, 1];

  // ── 6 planar faces ────────────────────────────────────────────────────────
  for (let a = 0; a < 3; a++) {
    for (const s of SIGNS) {
      const u = (a + 1) % 3;
      const v = (a + 2) % 3;
      const outward = scale(AXES[a], s);
      const quad: number[][] = [];
      for (const su of SIGNS) {
        const row: number[] = [];
        for (const sv of SIGNS) {
          const sign = [0, 0, 0];
          sign[a] = s;
          sign[u] = su;
          sign[v] = sv;
          row.push(b.vertex(on(corner(sign), outward)));
        }
        quad.push(row);
      }
      b.quads(quad, () => outward);
    }
  }

  // ── 12 quarter-cylinders, one per inner edge ──────────────────────────────
  for (let a = 0; a < 3; a++) {
    const u = (a + 1) % 3;
    const v = (a + 2) % 3;
    for (const su of SIGNS) {
      for (const sv of SIGNS) {
        // The arc turns from the `u` face's normal to the `v` face's.
        const e1 = scale(AXES[u], su);
        const e2 = scale(AXES[v], sv);
        const grid: number[][] = [];
        for (const sa of SIGNS) {
          const sign = [0, 0, 0];
          sign[a] = sa;
          sign[u] = su;
          sign[v] = sv;
          const inner = corner(sign);
          const row: number[] = [];
          for (let i = 0; i <= n; i++) {
            row.push(b.vertex(on(inner, add(scale(e1, n - i), scale(e2, i)))));
          }
          grid.push(row);
        }
        b.quads(grid, (_i, j) => norm(add(scale(e1, n - j), scale(e2, j))));
      }
    }
  }

  // ── 8 sphere octants, one per inner corner ────────────────────────────────
  for (const sx of SIGNS) {
    for (const sy of SIGNS) {
      for (const sz of SIGNS) {
        const inner = corner([sx, sy, sz]);
        const e = [scale(AXES[0], sx), scale(AXES[1], sy), scale(AXES[2], sz)];
        // A triangular grid over i + j + k = n, which is the octant of a cube
        // corner pushed onto the sphere.
        // ⚠⚠ **The RAW vector, normalised exactly once.** `dir` used to return
        // `norm(...)` and `on` normalises what it is given, so an octant point
        // was `inner + r·norm(norm(v))` while the cylinder beside it computed
        // `inner + r·norm(v)`. Normalising a unit vector again is not a no-op
        // in floating point: the two landed 4.4e-16 apart in z, the shared
        // vertex became two, and the box leaked along 32 edges — invisibly,
        // because the volume was right to four decimal places. This is the
        // same defect T6 hit, where one point was computed by two different
        // curves and missed by 2e-15.
        const raw = (i: number, j: number): Vec3 =>
          add(add(scale(e[0], i), scale(e[1], j)), scale(e[2], n - i - j));
        const dir = (i: number, j: number): Vec3 => norm(raw(i, j));
        const at = (i: number, j: number): number => b.vertex(on(inner, raw(i, j)));
        for (let i = 0; i < n; i++) {
          for (let j = 0; i + j < n; j++) {
            b.facet(at(i, j), at(i + 1, j), at(i, j + 1), dir(i, j));
            if (i + j + 2 <= n) {
              b.facet(at(i + 1, j), at(i + 1, j + 1), at(i, j + 1), dir(i + 1, j + 1));
            }
          }
        }
      }
    }
  }

  return b.mesh();
}

/**
 * Any filleted solid of revolution: the meridian, swept.
 *
 * ⚠⚠ **This replaced a hand-built cylinder mesher, and it is the same
 * unification the volume got.** That version placed two caps, a side and two
 * quarter tori by name, and there was no way to extend it to a cone whose rims
 * meet the slant obliquely without writing all four pieces again. Sweeping the
 * meridian has no piece names in it at all: whatever the profile is, the mesh
 * is the profile turned.
 *
 * ⚠ **Watertight for a structural reason, not a numerical one.** The meridian
 * is flattened into ONE polyline before anything is swept, so two adjacent
 * pieces do not each produce their own copy of the point they share — there is
 * only one point, and every ring is built from it by the same expression.
 * Nothing here can land 4.4e-16 apart, because nothing is computed twice.
 */
function revolveMesh(
  points: readonly Vec2[],
  round: readonly boolean[],
  r: number,
  tol: Tolerance,
): Result<FilletMesh> {
  const meridian = roundMeridian(points, round, r, tol);
  if (!meridian.ok) return meridian;

  /**
   * ⚠⚠ **Two chord bounds, one per direction, do not bound the surface.**
   *
   * A quad on a doubly-curved patch sags in the meridian direction AND around
   * the axis, and at its centre the two ADD. Subdividing each direction to `τ`
   * therefore lands near `2τ`: measured against independently built faces, the
   * first version of this reached **0.084–0.092 against a requested 0.05** on
   * every revolved case, while each direction was individually inside budget.
   *
   * The fix is not a factor of two — that is the same fudge factor that put the
   * box at 0.099 — it is to MEASURE what was emitted. `offMeridian` gives the
   * exact distance from any point to the surface, because a surface of
   * revolution's distance question is a 2D one, so the mesh can be built,
   * measured, and rebuilt finer until it really is inside `τ`. It converges in
   * one or two passes because sag falls as the square of the count.
   */
  let target = tol.tessellation;
  let mesh: Mesh | null = null;
  for (let pass = 0; pass < 8; pass++) {
    /**
     * ⚠⚠ **Checked BEFORE the sweep is built, not after.**
     *
     * The first version measured `mesh.triangles.length` once the mesh existed,
     * which cannot work for the same reason it could not work on the extrusion
     * path: **building it is what exhausts the heap.** I fixed that there and
     * left it here — the sibling asymmetry this repository has now found four
     * times, once in Draft, twice in another kernel, and here in my own repair.
     *
     * Measured before this, on a filleted cone:
     *
     *     τ=1e-5   refused — after reaching a 535 MB heap
     *     τ=5e-6   refused — after reaching 1007 MB
     *     τ=1e-6   ⚠⚠ dead: Ineffective mark-compacts near heap limit
     *
     * A refusal that arrives after a gigabyte of allocation is a refusal that
     * only works while the machine has room to spare.
     */
    const plan = sweepPlan(meridian.value, target);
    const predicted = sweepTriangles(plan);
    if (predicted > MAX_MESH_TRIANGLES) {
      return refuse("geometry.refuse.filletMeshTooLarge", {
        triangles: num(predicted),
        limit: num(MAX_MESH_TRIANGLES),
      });
    }
    mesh = sweep(meridian.value, target);
    const worst = worstOffSurface(mesh, meridian.value);
    if (worst <= tol.tessellation) return ok({ mesh, withinTolerance: true });
    // Sag falls as the square of the subdivision, so this is the step that
    // should land — and it is checked rather than assumed, next time round.
    target *= Math.max(0.4, Math.sqrt(tol.tessellation / worst) * 0.9);
  }
  /**
   * ⚠⚠ Eight passes and still outside τ. This used to `return ok(mesh!)`, which
   * is indistinguishable at the call site from having converged on the first
   * pass. The mesh is still drawable, so it is returned — but it is returned
   * SAYING SO.
   */
  return ok({ mesh: mesh!, withinTolerance: false });
}

/** One sweep of the meridian at a given target sag. */
/**
 * The profile and the ring count a sweep will use — everything that decides its
 * SIZE, computed without building anything.
 *
 * ⚠⚠ **Extracted so that the size check and the sweep cannot disagree.** The
 * obvious fix was to predict the count with a second copy of this arithmetic,
 * and a second copy is how a guard starts guarding a number the code no longer
 * produces. This repository has spent a day on faults of exactly that shape.
 */
function sweepPlan(meridian: readonly Meridian[], target: number): { profile: Vec2[]; around: number } {
  const profile: Vec2[] = [];
  const push = (p: Vec2): void => {
    const last = profile[profile.length - 1];
    // ⚠ Consecutive duplicates are where two pieces meet. Dropped, not merged
    // by distance: they are the SAME number, having come from one tangent point
    // — one `meridianPoint` call each, not two paths converging on a value.
    if (last === undefined || last.x !== p.x || last.y !== p.y) profile.push(p);
  };
  for (const m of meridian) {
    const steps = m.kind === "line" ? 1 : arcSteps(m, target);
    for (let i = 0; i <= steps; i++) push(meridianPoint(m, i / steps));
  }
  // The meridian is closed: its last point is its first.
  if (profile.length > 1) {
    const first = profile[0];
    const last = profile[profile.length - 1];
    if (first.x === last.x && first.y === last.y) profile.pop();
  }
  const widest = profile.reduce((m, p) => Math.max(m, p.x), 0);
  return { profile, around: ringSegments(widest, target) };
}

/** Two triangles per quad, one quad per profile point per ring segment. */
const sweepTriangles = (plan: { profile: Vec2[]; around: number }): number =>
  2 * plan.profile.length * plan.around;

function sweep(meridian: readonly Meridian[], target: number): Mesh {
  const { profile, around } = sweepPlan(meridian, target);

  const b = new Builder();
  const ring = (p: Vec2): number[] => {
    const out: number[] = [];
    for (let k = 0; k < around; k++) {
      const a = (2 * Math.PI * k) / around;
      // ⚠ On the axis every angle gives the same point, and `vertex` returns
      // one index for all of them — so a pole is a pole, not a ring of
      // coincident vertices, and the triangles there collapse and are dropped.
      out.push(b.vertex(p.x === 0 ? v3(0, 0, p.y) : v3(p.x * Math.cos(a), p.x * Math.sin(a), p.y)));
    }
    out.push(out[0]);
    return out;
  };

  const rings = profile.map(ring);
  for (let i = 0; i < profile.length; i++) {
    const j = (i + 1) % profile.length;
    const here = profile[i];
    const next = profile[j];
    // ⚠ The outward normal of a counter-clockwise meridian: rotate its tangent
    // by −90° in the (ρ, z) plane, then turn it about the axis.
    const dr = next.x - here.x;
    const dz = next.y - here.y;
    const len = Math.hypot(dr, dz) || 1;
    b.quads([rings[i], rings[j]], (_row, k) => {
      const a = (2 * Math.PI * k) / around;
      return v3((dz / len) * Math.cos(a), (dz / len) * Math.sin(a), -dr / len);
    });
  }

  return b.mesh();
}

/**
 * A filleted prism: the rounded profile, eroded as it climbs each rim.
 *
 * ⚠⚠ **The cross-section is the same outline at every height, only eroded**, and
 * an outline of lines and arcs erodes exactly: a line moves inward along its
 * own normal, an arc keeps its centre and changes radius — SHRINKING at a convex
 * corner and GROWING at a concave one. So every ring is the same list of pieces
 * sampled at the same parameters, which is what makes the rings correspond
 * vertex for vertex and the mesh watertight without any welding.
 *
 * ⚠ A convex arc's radius reaches zero at `d = r`, on the flat faces. Its
 * sample points all collapse onto the centre, the vertex table returns one
 * index for them, and the degenerate triangles are dropped — so a corner that
 * has rounded away is a point, not a fan of coincident vertices.
 */
function extrusionMesh(
  loop: readonly Vec2[],
  height: number,
  r: number,
  tol: Tolerance,
): Result<Mesh> {
  let signed = 0;
  for (let i = 0; i < loop.length; i++) {
    const j = (i + 1) % loop.length;
    signed += loop[i].x * loop[j].y - loop[j].x * loop[i].y;
  }
  const points = signed < 0 ? [...loop].reverse() : [...loop];
  const rounded = roundMeridian(points, points.map(() => true), r, tol);
  if (!rounded.ok) return rounded;

  /**
   * ⚠⚠ **The sag along the outline and the sag around the rim ADD**, and
   * bounding each to `τ` on its own lands near `2τ`. Measured, the first version
   * reached **0.0967 for a requested 0.05** on all four extruded
   * cases while every direction was individually inside budget — the same
   * mistake the revolved path made, and the same one the box made before that.
   * Three surfaces, three times, which is how a lesson gets learned.
   *
   * Here both terms are exact rather than measured: a quad's sag along the
   * outline is `ρ(1 − cos(Δθ/2))` for an arc of eroded radius `ρ` and nothing
   * for a straight run, and around the rim it is `r(1 − cos(Δφ/2))`. ⚠ The
   * worst `ρ` is `2r`, not `r` — a CONCAVE corner's arc GROWS as the section
   * erodes, and a bigger radius sags more for the same angular step, so the
   * binding case is the one a convex-only intuition never looks at.
   */
  const worstSag = (steps: readonly number[], rim: number): number => {
    let outline = 0;
    rounded.value.forEach((m, i) => {
      if (m.kind !== "arc") return;
      // Convex arcs shrink to 0 and concave ones grow to 2r as `d` runs to `r`.
      const widest = m.to >= m.from ? m.radius : m.radius + r;
      const step = Math.abs(m.to - m.from) / steps[i];
      outline = Math.max(outline, widest * (1 - Math.cos(step / 2)));
    });
    const around = r * (1 - Math.cos(Math.PI / 2 / rim / 2));
    return outline + around;
  };

  // Sample counts, fixed once so every level samples the same parameters.
  let target = tol.tessellation;
  let steps = rounded.value.map(() => 1);
  let rim = 2;
  for (let pass = 0; pass < 12; pass++) {
    steps = rounded.value.map((m) => (m.kind === "line" ? 1 : Math.max(1, arcSteps(m, target))));
    rim = Math.max(2, arcSteps({ kind: "arc", centre: v2(0, 0), radius: r, from: 0, to: Math.PI / 2 }, target));
    const sag = worstSag(steps, rim);
    if (sag <= tol.tessellation) break;
    target *= Math.max(0.4, Math.sqrt(tol.tessellation / sag) * 0.9);
  }

  /**
   * ⚠⚠ **The size check has to happen HERE, before anything is allocated.**
   *
   * The first version of this cap measured `mesh.triangles.length` after the
   * mesh was built, which cannot work: building it is what exhausts the heap,
   * and a check downstream of the allocation it exists to prevent runs after
   * the process is already dead. Measured — a 1024-gon extrusion at τ=1e-4
   * refused correctly, and a 4096-gon killed node outright, past the same cap.
   *
   * ⚠ The mutation pass is what exposed this. The cap's test used a CYLINDER,
   * which takes the revolve path and its own separate check, so the mutant that
   * removed this one survived. A guard with a test that exercises a different
   * guard is a guard with no test.
   *
   * The count is predictable once `steps` and `rim` are settled: each section
   * holds one point per step plus one per piece, there are `2(rim + 1)` levels,
   * and the sides contribute two triangles per quad.
   *
   * ⚠ It is an UPPER BOUND, not the count — measured against what is actually
   * emitted it runs 2.4% high at 16 sides and 9.6% high at 128, because the
   * caps triangulate to `perSection - 2` rather than `perSection` and the
   * index dedupe drops collapsed corners. That is the right direction for a
   * guard: it refuses slightly early rather than slightly late, and slightly
   * late here means the process is gone. The refusal says "about" for the same
   * reason — quoting a bound as though it were a measurement is the habit this
   * repository keeps finding in its own instruments.
   */
  {
    const perSection = steps.reduce((t, n) => t + n + 1, 0);
    const levelCount = 2 * (rim + 1);
    const estimate = 2 * perSection * (levelCount - 1) + 2 * perSection;
    if (estimate > MAX_MESH_TRIANGLES) {
      return refuse("geometry.refuse.filletMeshTooLarge", {
        triangles: num(estimate),
        limit: num(MAX_MESH_TRIANGLES),
      });
    }
  }


  /** The outline eroded by `d`, sampled — and its 2D outward normals. */
  const sectionAt = (d: number): { xy: Vec2[]; out: Vec2[] } => {
    const xy: Vec2[] = [];
    const out: Vec2[] = [];
    rounded.value.forEach((m, i) => {
      if (m.kind === "line") {
        const dx = m.to.x - m.from.x;
        const dy = m.to.y - m.from.y;
        const len = Math.hypot(dx, dy) || 1;
        // ⚠ Counter-clockwise, so the interior is to the LEFT and the outward
        // normal is (dy, −dx). Eroding moves the line the other way.
        const nx = dy / len;
        const ny = -dx / len;
        for (let k = 0; k <= steps[i]; k++) {
          const t = k / steps[i];
          xy.push(v2(m.from.x + dx * t - nx * d, m.from.y + dy * t - ny * d));
          out.push(v2(nx, ny));
        }
      } else {
        // A convex corner turns counter-clockwise (positive span) and its arc
        // shrinks; a concave one turns the other way and grows.
        const radius = m.to >= m.from ? m.radius - d : m.radius + d;
        for (let k = 0; k <= steps[i]; k++) {
          const a = m.from + (m.to - m.from) * (k / steps[i]);
          const sign = m.to >= m.from ? 1 : -1;
          xy.push(v2(m.centre.x + radius * Math.cos(a), m.centre.y + radius * Math.sin(a)));
          out.push(v2(sign * Math.cos(a), sign * Math.sin(a)));
        }
      }
    });
    return { xy, out };
  };

  // ── the levels: a rounded rim, the straight side, a rounded rim ───────────
  const levels: { z: number; d: number; phi: number; top: boolean }[] = [];
  for (let k = 0; k <= rim; k++) {
    const phi = (Math.PI / 2) * (k / rim);
    levels.push({ z: r * (1 - Math.cos(phi)), d: r * (1 - Math.sin(phi)), phi, top: false });
  }
  for (let k = rim; k >= 0; k--) {
    const phi = (Math.PI / 2) * (k / rim);
    levels.push({ z: height - r * (1 - Math.cos(phi)), d: r * (1 - Math.sin(phi)), phi, top: true });
  }

  const b = new Builder();
  const rings = levels.map((l) => {
    const sec = sectionAt(l.d);
    return sec.xy.map((p) => b.vertex(v3(p.x, p.y, l.z)));
  });
  const normals = levels.map((l) => sectionAt(l.d).out);

  for (let i = 0; i + 1 < levels.length; i++) {
    const a = levels[i];
    const c = levels[i + 1];
    const ring = [rings[i], rings[i + 1]];
    b.quads(
      ring.map((row) => [...row, row[0]]),
      (_row, k) => {
        // Between two rim levels the normal tilts with φ; along the straight
        // side both are vertical and it is horizontal throughout.
        const phi = (a.phi + c.phi) / 2;
        const n = normals[i][Math.min(k, normals[i].length - 1)];
        const up = a.top || c.top ? 1 : -1;
        const flat = a.d === 0 && c.d === 0;
        return flat
          ? v3(n.x, n.y, 0)
          : v3(n.x * Math.sin(phi), n.y * Math.sin(phi), up * Math.cos(phi));
      },
    );
  }

  // ── the two flat faces, at `d = r` ────────────────────────────────────────
  for (const [level, up] of [[0, false], [levels.length - 1, true]] as const) {
    const l = levels[level];
    const sec = sectionAt(l.d);
    /**
     * ⚠⚠ **Deduplicated by vertex INDEX, never by distance.**
     *
     * The first version dropped samples closer than the modelling tolerance,
     * which is the obvious thing and left the flat faces cracked along twelve
     * edges. A collapsed corner's centre comes out at `4.000000000000001`
     * where the line beside it reaches exactly `4` — the corner point computed
     * by two routes, one through the fillet's centre and one through the
     * tangent distance, differing by 1e-15. The side rings do not care, because
     * every ring holds both points and the quads stitch either way. A cap that
     * merged them held one vertex fewer than the ring beneath it, and the
     * boundary edge between them belonged to one triangle instead of two.
     *
     * Indices are the shared truth: two samples are the same vertex when the
     * builder gave them the same index, and a pair 1e-15 apart are two vertices
     * — awkward for the ear clipper, and awkward is better than absent. This is
     * the `norm(norm(v))` lesson from the box, arriving through a different door.
     */
    const poly: Vec2[] = [];
    const index: number[] = [];
    sec.xy.forEach((p, k) => {
      const id = rings[level][k];
      if (index[index.length - 1] === id) return;
      poly.push(p);
      index.push(id);
    });
    while (index.length > 1 && index[0] === index[index.length - 1]) {
      poly.pop();
      index.pop();
    }
    if (poly.length < 3) continue;
    const fan = triangulate(poly, []);
    if (!fan.ok) return fan;
    const outward = v3(0, 0, up ? 1 : -1);
    for (const [x, y, z] of fan.value) b.facet(index[x], index[y], index[z], outward);
  }

  return ok(b.mesh());
}

/** Segments for one arc of the meridian, at a target sag. */
function arcSteps(m: Meridian & { kind: "arc" }, target: number): number {
  if (target >= m.radius) return 1;
  const step = 2 * Math.acos(1 - target / m.radius);
  return Math.max(1, Math.ceil(Math.abs(m.to - m.from) / step));
}

/** Segments around the axis, from the widest point of the meridian. */
function ringSegments(widest: number, target: number): number {
  if (widest <= 0 || target >= widest) return 3;
  return Math.max(3, Math.ceil(Math.PI / Math.acos(1 - target / widest)));
}

/**
 * How far `(ρ, z)` lies from the meridian — and therefore how far the 3D point
 * lies from the surface it revolves into.
 *
 * ⚠ Exact, not sampled. A surface of revolution's distance question reduces to
 * a 2D one, because rotating a point about the axis does not change either
 * coordinate that matters.
 */
function offMeridian(meridian: readonly Meridian[], rho: number, z: number): number {
  let best = Number.POSITIVE_INFINITY;
  for (const m of meridian) {
    if (m.kind === "line") {
      const dx = m.to.x - m.from.x;
      const dy = m.to.y - m.from.y;
      const len2 = dx * dx + dy * dy;
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((rho - m.from.x) * dx + (z - m.from.y) * dy) / len2));
      best = Math.min(best, Math.hypot(rho - (m.from.x + dx * t), z - (m.from.y + dy * t)));
    } else {
      let a = Math.atan2(z - m.centre.y, rho - m.centre.x);
      const lo = Math.min(m.from, m.to);
      const hi = Math.max(m.from, m.to);
      while (a < lo) a += 2 * Math.PI;
      while (a > hi + 2 * Math.PI) a -= 2 * Math.PI;
      if (a >= lo && a <= hi) {
        best = Math.min(best, Math.abs(Math.hypot(rho - m.centre.x, z - m.centre.y) - m.radius));
      } else {
        for (const end of [m.from, m.to]) {
          best = Math.min(
            best,
            Math.hypot(rho - (m.centre.x + m.radius * Math.cos(end)), z - (m.centre.y + m.radius * Math.sin(end))),
          );
        }
      }
    }
  }
  return best;
}

/**
 * The worst distance from the mesh's facets to the surface they approximate.
 *
 * ⚠ Sampled at edge midpoints and centroids, and NOT at vertices, which lie on
 * the surface by construction and would report zero — the sampling mistake T6
 * made and this file made again on the box.
 */
function worstOffSurface(mesh: Mesh, meridian: readonly Meridian[]): number {
  let worst = 0;
  const at = (p: Vec3): number => offMeridian(meridian, Math.hypot(p.x, p.y), p.z);
  for (const [a, b, c] of mesh.triangles) {
    const p = mesh.positions[a];
    const q = mesh.positions[b];
    const r = mesh.positions[c];
    worst = Math.max(worst, at(v3((p.x + q.x + r.x) / 3, (p.y + q.y + r.y) / 3, (p.z + q.z + r.z) / 3)));
    for (const [u, v] of [[p, q], [q, r], [r, p]] as const) {
      worst = Math.max(worst, at(v3((u.x + v.x) / 2, (u.y + v.y) / 2, (u.z + v.z) / 2)));
    }
  }
  return worst;
}
