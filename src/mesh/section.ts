import { num, ok, refuse, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import { dot, v2, v3, type Vec2, type Vec3 } from "../core/vec";
import { edgeFromBulge } from "../area/bulge";
import type { Loop } from "../area/area";
import { unusableMesh, weldMesh, type Mesh } from "./csg";

/**
 * ⚠⚠ **A plane against a mesh: the section it cuts, and the solid it leaves.**
 *
 * These are two of the four operations Draft calls `manifold` for. Neither is a boolean of two bodies, which is
 * why the mesh boolean did not already cover them.
 *
 * ⚠ **`sliceAt` returns LOOPS IN THE PLANE, not a mesh**, on Draft's design
 * note: they call `body.slice(z)` and hand the result to `planOf`, which reads
 * `toPolygons()`. A cross-section is 2D output from 3D input, and shaping it as
 * a degenerate mesh would push the conversion onto every caller.
 */

/** A plane, as an outward normal and a signed offset along it. */
export interface Plane {
  readonly normal: Vec3;
  readonly offset: number;
}

/**
 * The loops where a plane cuts a mesh, in the plane's own 2D frame.
 *
 * ⚠⚠ **Chained on EXACT equality, which requires the crossing points to be
 * computed identically by both triangles that share an edge — and that has to
 * be ARRANGED, not assumed.** See the canonical-direction note below: the first
 * version assumed it and every section failed to close.
 */
function sectionLoops3D(mesh: Mesh, unit: Vec3, w: number): Result<Vec3[][]> {


  /**
   * The crossing segments, one per triangle that spans the plane.
   *
   * ⚠ A triangle lying IN the plane contributes nothing. Its three vertices are
   * all `on`, so it has no crossing segment — and the loops that bound it come
   * from its neighbours, which do span. Including it would emit three segments
   * that double every edge of the section.
   */
  /**
   * ⚠⚠ **Crossing points are interpolated along a CANONICAL edge direction, and
   * the first version of this was wrong for a reason worth keeping.**
   *
   * The comment here claimed that two triangles sharing an edge compute the
   * same crossing bit for bit, as the tessellation seam and the BSP weld do.
   * They do not: they traverse that edge in OPPOSITE directions, so one
   * computes `p + (q − p)·t` and the other `q + (p − q)·t′`. Those are equal in
   * exact arithmetic and not in doubles — measured, every section of a
   * tessellated sphere failed to close.
   *
   * Interpolating always from the lower vertex INDEX to the higher makes the
   * two agree by construction, which is what the seam and the weld get for free
   * from evaluating the same expression.
   */
  const segments: { readonly a: Vec3; readonly b: Vec3 }[] = [];
  const crossing = (i: number, j: number, di: number, dj: number): Vec3 => {
    const [lo, hi, dlo, dhi] = i < j ? [i, j, di, dj] : [j, i, dj, di];
    const a = mesh.vertices[lo];
    const b = mesh.vertices[hi];
    const t = dlo / (dlo - dhi);
    return v3(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t);
  };
  for (const [ia, ib, ic] of mesh.triangles) {
    const ids = [ia, ib, ic];
    const tri = [mesh.vertices[ia], mesh.vertices[ib], mesh.vertices[ic]];
    const d = tri.map((p) => dot(unit, p) - w);
    // ⚠ `> 0` and `< 0` with no epsilon: a vertex exactly on the plane belongs
    // to neither side, and treating it as one would emit a segment of zero
    // length that then has to be filtered. The `crossings` count below is what
    // decides, and an on-plane vertex simply appears in both edges that use it.
    /**
     * ⚠⚠ **A vertex exactly ON the plane is counted with the FRONT side, and
     * one consistent choice is what makes a plane through vertices work.**
     *
     * The first version treated `d === 0` as its own case and pushed the vertex
     * directly. That fails on the commonest slice there is: a sphere's equator
     * ring sits exactly at `z = 0`, every triangle there has an on-plane vertex
     * and none of them "spans", so the section came back **empty** — measured,
     * 0 loops where the answer is a circle of area 78.54.
     *
     * With `d >= 0` as one side the same triangles straddle, and the crossing
     * for an on-plane vertex interpolates at `t = 0`, returning that vertex
     * exactly. No special case, and no epsilon.
     *
     * ⚠ **Also not load-bearing on its own.** Mutating it back to `> 0`
     * survives, because dropping zero-length segments fixes the equator
     * independently. The two were applied an hour apart as fixes for the same
     * symptom, and either suffices — which is worth knowing before someone
     * "simplifies" one of them away believing the other is redundant.
     */
    const front = d.map((x) => x >= 0);
    const hits: Vec3[] = [];
    for (let i = 0; i < 3; i++) {
      const j = (i + 1) % 3;
      if (front[i] !== front[j]) hits.push(crossing(ids[i], ids[j], d[i], d[j]));
    }
    if (hits.length !== 2) continue;
    /**
     * ⚠⚠ **Zero-length and duplicate segments must both go, and finding out
     * why cost a limitation I had already written down as unfixable.**
     *
     * A plane through a ring of vertices produces, for the sphere's equator:
     * **64 segments, 32 of them zero-length, and every endpoint of degree 4**
     * where a closed chain needs degree 2. Each real equator edge is found
     * TWICE — once from the triangle above it and once from below — and each
     * triangle with two on-plane vertices also emits a segment from a point to
     * itself.
     *
     * ⚠ Slicing with `+z` chained successfully anyway, by luck of the order the
     * duplicates happened to be visited; `−z` did not. I recorded that as an
     * asymmetry in the chaining and Draft's PM guessed it was an ordering or
     * orientation convention. **It was neither.** The segments were wrong in
     * both directions and one of them got away with it.
     */
    const [a, b] = hits;
    /**
     * ⚠ Exact, and it can be: `a` and `b` are two crossings of ONE triangle,
     * each from the same interpolation expression. When the triangle has two
     * vertices on the plane both crossings evaluate at `t = 0` on the same
     * vertex, so they agree bit for bit.
     */
    if (a.x === b.x && a.y === b.y && a.z === b.z) continue;
    segments.push({ a, b });
    // ⚠⚠ MEASURED: this single line is what fixes the equator. Mutation says
    // the dedup below and the `>= 0` convention above are BOTH survivable —
    // with zero-length segments dropped, either alternative works alone. The
    // explanation above credits three mechanisms and only one is load-bearing.
  }

  /**
   * One segment per undirected edge, deduped on exact coordinates — sound for
   * the same reason the chaining is, since both triangles computed this
   * crossing through the canonical helper.
   *
   * ⚠ **Not load-bearing for any fixture here.** Removing it survives every
   * test: with zero-length segments already dropped, the chain closes with the
   * duplicates present. Kept because an endpoint of degree 4 is a chain that
   * closes by luck of visiting order, which is exactly what the `+z` case was
   * doing before — but recorded as a precaution rather than a fix.
   */
  const seen = new Set<string>();
  const unique: { readonly a: Vec3; readonly b: Vec3 }[] = [];
  for (const s of segments) {
    const [x, y] = [`${s.a.x},${s.a.y},${s.a.z}`, `${s.b.x},${s.b.y},${s.b.z}`].sort();
    const k = `${x}|${y}`;
    if (seen.has(k)) continue;
    seen.add(k);
    unique.push(s);
  }
  segments.length = 0;
  segments.push(...unique);

  if (segments.length === 0) return ok([]);

  /**
   * Chain the segments end to end into closed loops.
   *
   * ⚠⚠ **Chaining on exact bits is what makes `sectionDidNotClose` mean
   * something.** Every endpoint here was copied from the crossing that produced
   * it, and two triangles sharing an edge cross it at the identical point
   * because they interpolate the identical pair of vertices — so a chain that
   * fails to close means the SURFACE has a gap, never that the arithmetic
   * drifted. A tolerant key would blur those two causes together and the
   * refusal would stop naming one.
   */
  const key = (p: Vec3) => `${p.x},${p.y},${p.z}`;
  const from = new Map<string, { a: Vec3; b: Vec3 }[]>();
  for (const s of segments) {
    for (const [x, y] of [[s.a, s.b], [s.b, s.a]] as const) {
      const k = key(x);
      const list = from.get(k) ?? [];
      list.push({ a: x, b: y });
      from.set(k, list);
    }
  }

  const used = new Set<string>();
  const edgeKey = (s: { a: Vec3; b: Vec3 }) => {
    const [x, y] = [key(s.a), key(s.b)].sort();
    return `${x}|${y}`;
  };

  const loops: Vec3[][] = [];
  for (const seed of segments) {
    if (used.has(edgeKey(seed))) continue;
    const points: Vec3[] = [seed.a];
    let current = seed;
    used.add(edgeKey(seed));
    for (let guard = 0; guard < segments.length + 1; guard++) {
      points.push(current.b);
      const next = (from.get(key(current.b)) ?? []).find((s) => !used.has(edgeKey(s)));
      if (next === undefined) break;
      used.add(edgeKey(next));
      current = next;
      if (key(current.b) === key(seed.a)) {
        points.push(current.b);
        break;
      }
    }
    /**
     * ⚠⚠ An OPEN chain means the section did not close, and that is refused
     * rather than returned. A section of a closed solid is always a set of
     * closed loops; an open one means the mesh was not closed, or the chaining
     * lost a segment. Either way the loops downstream would be a footprint with
     * a gap in it, which every consumer would treat as a boundary.
     */
    if (points.length < 4 || key(points[0]) !== key(points[points.length - 1])) {
      return refuse("geometry.refuse.sectionDidNotClose", {
        points: num(points.length),
        segments: num(segments.length),
      });
    }
    loops.push(points.slice(0, -1));
  }
  return ok(loops);
}

/**
 * The loops where a plane cuts a mesh, in the plane's own 2D frame.
 *
 * ⚠ One implementation of the crossing and chaining, shared with `trimByPlane`
 * — which needs the same loops in 3D to cap the hole it makes. Two copies of
 * that walk would be two places for a segment to go missing.
 */
export function sliceAt(meshIn: Mesh, plane: Plane, tol: Tolerance): Result<readonly Loop[]> {
  /**
   * ⚠⚠ **A non-finite coordinate or offset is refused BEFORE anything is
   * computed**, because without this both functions answered.
   *
   * Measured 2026-09-06 by triggering rather than reading: a NaN in one mesh
   * vertex gave `sliceAt` a loop and `trimByPlane` the whole mesh back, and a
   * NaN in the plane's OFFSET made `trimByPlane` refuse
   * `trimRemovedEverything` — **a wrong diagnosis, which sends the reader to
   * inspect a plane position that is fine.** A refusal naming the wrong cause
   * costs more than no refusal, because it is specific and it is trusted.
   *
   * ⚠ The normal was already guarded; the offset and the mesh were not. Three
   * of this kernel's four mesh entry points were missing this, and only
   * `silhouette` had it — see `unusableMesh`.
   *
   * ⚠⚠ **That same call now also refuses a mesh with NO TRIANGLES**, which this
   * function used to answer rather than refuse — see `unusableMesh` for what
   * each of the four entry points said before they were made to agree.
   */
  if (!Number.isFinite(plane.offset)) {
    return refuse("geometry.refuse.coordinateNotFinite", {
      operand: "plane offset",
      point: `${plane.offset}`,
    });
  }
  const bad = unusableMesh(meshIn, "mesh");
  if (bad !== null) return bad;

  /**
   * ⚠⚠ **Welded, for the same reason `meshBoolean` and `silhouette` are.** A
   * mesh built face by face — every producer in this package builds one — has a
   * shared corner at several indices, so the segments this function chains are
   * keyed on positions that are equal while their indices are not. See
   * `weldToSolidMesh`.
   *
   * ⚠ After the finiteness guard: the weld sorts, and a NaN makes the
   * comparator non-transitive.
   */
  const mesh = weldMesh(meshIn);

  const n = plane.normal;
  const len = Math.hypot(n.x, n.y, n.z);
  if (!(len > 0)) {
    return refuse("geometry.refuse.sectionPlaneDegenerate", { normal: `${n.x}, ${n.y}, ${n.z}` });
  }
  const unit = v3(n.x / len, n.y / len, n.z / len);
  const w = plane.offset / len;
  /**
   * ⚠ A 2D frame in the plane, built from whichever axis is least aligned with
   * the normal. Choosing the *most* aligned one gives a near-zero cross product
   * and a frame that degenerates exactly where the plane is axis-aligned —
   * which is the commonest case a caller will hand over.
   */
  const away =
    Math.abs(unit.x) <= Math.abs(unit.y) && Math.abs(unit.x) <= Math.abs(unit.z)
      ? v3(1, 0, 0)
      : Math.abs(unit.y) <= Math.abs(unit.z)
        ? v3(0, 1, 0)
        : v3(0, 0, 1);
  const ux = { x: away.y * unit.z - away.z * unit.y, y: away.z * unit.x - away.x * unit.z, z: away.x * unit.y - away.y * unit.x };
  const uxl = Math.hypot(ux.x, ux.y, ux.z);
  const e1 = v3(ux.x / uxl, ux.y / uxl, ux.z / uxl);
  const e2 = v3(
    unit.y * e1.z - unit.z * e1.y,
    unit.z * e1.x - unit.x * e1.z,
    unit.x * e1.y - unit.y * e1.x,
  );
  const flatten = (p: Vec3): Vec2 => v2(dot(p, e1), dot(p, e2));
  const loops3d = sectionLoops3D(mesh, unit, w);
  if (!loops3d.ok) return loops3d;
  return ok(
    loops3d.value.map((points) => {
      const flat = points.map(flatten);
      return {
        edges: flat.map((p, i) =>
          edgeFromBulge(p, flat[(i + 1) % flat.length], 0 as never, tol.modelling),
        ),
      };
    }),
  );
}

/**
 * Keep the part of a mesh on the BACK of a plane, capping the opening.
 *
 * ⚠⚠ **The cap is the section**, which is why `sliceAt` is built first: cutting
 * a solid leaves a hole exactly where the plane crossed it, and the loops that
 * bound that hole are the section. A trim that clipped without capping would
 * return an open surface — a body that shades like a solid and encloses
 * nothing, which is the failure `meshBoolean` refuses on its own output.
 *
 * ⚠ Draft's `trimByPlane([nx,ny,nz], offset)` keeps the side the normal points
 * AWAY from, and that convention is followed here rather than invented.
 *
 * ⚠ Takes NO tolerance. Like `shell()`, it decides nothing about what counts as
 * the same point: every classification is a sign test against the plane, and
 * every new vertex is an exact interpolation of two existing ones. A parameter
 * would advertise a judgement this function does not make.
 */
export function trimByPlane(meshIn: Mesh, plane: Plane): Result<Mesh> {
  /**
   * ⚠⚠ **A non-finite coordinate or offset is refused BEFORE anything is
   * computed**, because without this both functions answered.
   *
   * Measured 2026-09-06 by triggering rather than reading: a NaN in one mesh
   * vertex gave `sliceAt` a loop and `trimByPlane` the whole mesh back, and a
   * NaN in the plane's OFFSET made `trimByPlane` refuse
   * `trimRemovedEverything` — **a wrong diagnosis, which sends the reader to
   * inspect a plane position that is fine.** A refusal naming the wrong cause
   * costs more than no refusal, because it is specific and it is trusted.
   *
   * ⚠ The normal was already guarded; the offset and the mesh were not. Three
   * of this kernel's four mesh entry points were missing this, and only
   * `silhouette` had it — see `unusableMesh`.
   *
   * ⚠⚠ **That same call now also refuses a mesh with NO TRIANGLES**, which this
   * function used to answer rather than refuse — see `unusableMesh` for what
   * each of the four entry points said before they were made to agree.
   */
  if (!Number.isFinite(plane.offset)) {
    return refuse("geometry.refuse.coordinateNotFinite", {
      operand: "plane offset",
      point: `${plane.offset}`,
    });
  }
  const bad = unusableMesh(meshIn, "mesh");
  if (bad !== null) return bad;

  /**
   * ⚠⚠ **Welded, for the same reason `meshBoolean` and `silhouette` are.** A
   * mesh built face by face — every producer in this package builds one — has a
   * shared corner at several indices, so the segments this function chains are
   * keyed on positions that are equal while their indices are not. See
   * `weldToSolidMesh`.
   *
   * ⚠ After the finiteness guard: the weld sorts, and a NaN makes the
   * comparator non-transitive.
   */
  const mesh = weldMesh(meshIn);

  const n = plane.normal;
  const len = Math.hypot(n.x, n.y, n.z);
  if (!(len > 0)) {
    return refuse("geometry.refuse.sectionPlaneDegenerate", { normal: `${n.x}, ${n.y}, ${n.z}` });
  }
  const unit = v3(n.x / len, n.y / len, n.z / len);
  const w = plane.offset / len;
  const side = (p: Vec3): number => dot(unit, p) - w;

  const vertices: Vec3[] = [];
  const index = new Map<string, number>();
  const idOf = (p: Vec3): number => {
    /**
     * ⚠ Exact bits again — kept vertices are the input mesh's own objects, and
     * cut vertices are one `crossing()` call each, which is why that helper is
     * shared with the section rather than inlined. An earlier version computed
     * the crossing inline along the triangle's own edge direction and the rim
     * and the cap landed on different last bits: `shellEdgeNotShared` at every
     * height tried.
     */
    const k = `${p.x},${p.y},${p.z}`;
    const found = index.get(k);
    if (found !== undefined) return found;
    const id = vertices.length;
    vertices.push(p);
    index.set(k, id);
    return id;
  };
  const triangles: [number, number, number][] = [];

  const crossing = (i: number, j: number, di: number, dj: number): Vec3 => {
    const [lo, hi, dlo, dhi] = i < j ? [i, j, di, dj] : [j, i, dj, di];
    const a = mesh.vertices[lo];
    const b = mesh.vertices[hi];
    const t = dlo / (dlo - dhi);
    return v3(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t);
  };
  for (const [ia, ib, ic] of mesh.triangles) {
    const ids = [ia, ib, ic];
    const tri = [mesh.vertices[ia], mesh.vertices[ib], mesh.vertices[ic]];
    const d = tri.map(side);
    const front = d.map((x) => x >= 0);
    // Wholly on the kept side.
    if (d.every((x) => x < 0)) {
      triangles.push([idOf(tri[0]), idOf(tri[1]), idOf(tri[2])]);
      continue;
    }
    if (front.every((f) => f)) continue; // wholly removed

    /**
     * ⚠⚠ Spanning: keep the back polygon. The crossing MUST come from the same
     * canonical helper the section uses — an earlier version computed it inline
     * along the triangle's own edge direction, so the clipped rim and the cap
     * landed on points that differed in their last bits and the trimmed body
     * came back `shellEdgeNotShared` at every height tried.
     */
    const kept: Vec3[] = [];
    for (let i = 0; i < 3; i++) {
      const j = (i + 1) % 3;
      if (d[i] < 0) kept.push(tri[i]);
      if (front[i] !== front[j]) kept.push(crossing(ids[i], ids[j], d[i], d[j]));
    }
    /**
     * ⚠ Consecutive duplicates are dropped before fanning. A vertex lying
     * exactly ON the plane is both kept (as itself) and produced again by the
     * crossing at `t = 0`, so the polygon carries it twice and the fan emits a
     * triangle with a repeated corner — which `shell()` rightly refuses as
     * degenerate. Measured on a sphere sliced at its equator, where a whole
     * ring of vertices sits on the plane.
     */
    const ring: Vec3[] = [];
    for (const p of kept) {
      const last = ring[ring.length - 1];
      /**
       * ⚠ Compared COORDINATE-WISE, not by object identity, and exactly. The
       * duplicate is a kept vertex and a crossing at `t = 0`, which evaluates
       * `a + (b − a) · 0` — a NEW object holding `a`'s bits. `===` on the
       * objects would miss it; `===` on the numbers cannot.
       */
      if (last === undefined || last.x !== p.x || last.y !== p.y || last.z !== p.z) ring.push(p);
    }
    while (
      ring.length > 1 &&
      ring[0].x === ring[ring.length - 1].x &&
      ring[0].y === ring[ring.length - 1].y &&
      ring[0].z === ring[ring.length - 1].z
    ) {
      ring.pop();
    }
    for (let i = 1; i + 1 < ring.length; i++) {
      triangles.push([idOf(ring[0]), idOf(ring[i]), idOf(ring[i + 1])]);
    }
  }

  if (triangles.length === 0) {
    return refuse("geometry.refuse.trimRemovedEverything", { offset: num(plane.offset) });
  }

  /**
   * ⚠⚠ **The cap is the section, built in 3D from the same walk.** Cutting a
   * solid leaves a hole exactly where the plane crossed it, and the loops
   * bounding that hole are the cross-section. A trim that clipped without
   * capping returns an open surface — a body that shades like a solid and
   * encloses nothing, which `meshBoolean` refuses on its own output for the
   * same reason.
   */
  const loops = sectionLoops3D(mesh, unit, w);
  if (!loops.ok) return loops;
  for (const points of loops.value) {
    if (points.length < 3) continue;
    /**
     * ⚠ Wound so the cap's normal points ALONG the plane normal — outward,
     * because the kept side is the one the normal points away from. The walk
     * produces loops in whichever direction the segments chained, so the
     * winding is checked and reversed rather than assumed.
     */
    let twice = 0;
    for (let i = 0; i < points.length; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      twice += dot(unit, v3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x));
    }
    const wound = twice < 0 ? [...points].reverse() : points;
    for (let i = 1; i + 1 < wound.length; i++) {
      const [a, b, c] = [idOf(wound[0]), idOf(wound[i]), idOf(wound[i + 1])];
      if (a !== b && b !== c && c !== a) triangles.push([a, b, c]);
    }
  }

  return ok({ vertices, triangles });
}
