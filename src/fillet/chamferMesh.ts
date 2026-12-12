import { num, ok, refuse, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import { add, cross, dot, scale, sub, v2, v3, type Vec2, type Vec3 } from "../core/vec";
import type { Mesh } from "../mesh/mesh";
import type { FilletExtrusion, FilletSolid } from "./solid";

/**
 * ⚠⚠⚠ **A chamfered SOLID, as a mesh — the counterpart of `filletMesh` that
 * `chamfer.ts` never had.** Asked for by Draft on 2026-10-03 for its CHAMFER
 * command: the closed forms in `chamfer.ts` answer volume and area, and a
 * drafter cannot see a volume.
 *
 * ## The selection: one BASE face, two distances
 *
 * A two-distance chamfer only means something relative to a face: `dBase` is
 * measured on the base face and `dOther` on the edge's other face, both
 * perpendicular to the edge. So one call chamfers edges of ONE base face:
 * `{ base: "+z", edges: ["+x+z", "-y+z"] }` is two top edges of a box, and
 * `{ base: "+z", edges: "loop" }` all four. Edges on another face are another
 * call. `facesOfEdge` gives the two faces a Next option cycles between;
 * `edgesOfFace` gives a Loop; `taggedSolidMesh` tags every triangle with its
 * `FaceId` and every edge segment with its `EdgeId`, so a picker never has to
 * match geometry.
 *
 * ## Why a flat-faced body is EXACT here
 *
 * Every body below is a convex polytope, and a chamfer on a convex edge is a
 * half-space: the plane through the two setback lines. So the chamfered body is
 * the polytope CLIPPED by one plane per edge — exact, closed, and with no
 * tolerance question, which is why `withinTolerance` is `true` by construction.
 * ⚠ Where two chosen edges meet at a corner of the base face, the two planes
 * meet in a line and the corner needs no rule of its own: the clip IS the rule.
 *
 * ## Solids of revolution
 *
 * A cylinder, a cone and a revolution chamfer a RIM: a corner of the meridian
 * profile, cut straight and revolved (see `chamferRevolved`). Faces are `-z`,
 * `+z` and `side` (cylinder, cone) or `s{i}` (revolution segment `i → i+1`);
 * rims keep `edge.ts`'s names, `-z`/`+z` and `r{i}`. The polygon round the axis
 * is the only approximation, sized from the tolerance.
 *
 * ## What is refused, and why
 *
 * - a distance that is not a positive finite number;
 * - a base face or an edge face this body does not have, or an edge face that
 *   does not border the base;
 * - a cut that ERASES a face — any original face, or another chamfer's — which
 *   is where a distance stops describing a chamfer;
 * - a concave edge — an extrusion's inside corner, or a revolution's inside
 *   rim: a chamfer there ADDS material, a different construction, not built;
 * - any other kind (a sphere has no edge; a mesh body has no faces to name).
 */

/** One planar face of a convex body: its id, outward plane, and loop (CCW from outside). */
interface Face {
  readonly id: string;
  readonly normal: Vec3;
  readonly points: readonly Vec3[];
}

/** A convex body as faces, each a convex polygon. */
interface Body {
  readonly faces: readonly Face[];
}

export interface ChamferSelection {
  /** The face both distances are measured from — `dBase` lies on it. */
  readonly base: string;
  /** The chosen edges, each an `EdgeId` bordering `base`, or every edge of it. */
  readonly edges: readonly string[] | "loop";
}

/**
 * A body's triangles, each tagged with the face it belongs to, and its feature
 * edges as segments tagged with their `EdgeId`.
 *
 * ⚠⚠ **Tagged by the kernel so a picker never matches geometry.** Draft named a
 * face by its INDEX into a topology welded from its own tessellation, which is
 * stable for one entity and tolerance and means nothing to the kernel. With
 * these tags a hit on a triangle IS a `FaceId`, and a hit on a segment IS an
 * `EdgeId`. The ids do not depend on the tessellation tolerance: a flat-faced
 * body has one polygon per face whatever the tolerance.
 */
export interface TaggedMesh {
  readonly mesh: Mesh;
  /** `faceOf[t]` is the `FaceId` of `mesh.triangles[t]`. */
  readonly faceOf: readonly string[];
  /** Every segment where two faces meet, with the edge's id. */
  readonly edges: readonly { readonly id: string; readonly segment: readonly [number, number] }[];
}

export interface ChamferMesh extends TaggedMesh {
  /** `true` by construction: every face of a chamfered polytope is flat. */
  readonly withinTolerance: boolean;
}

/**
 * The `EdgeId` where two faces meet.
 *
 * ⚠ A box keeps the spelling `chamfer.ts` and `edge.ts` already use for it —
 * `-x+z` is the edge between the `-x` and `+z` faces, axes in x, y, z order —
 * so a box edge has ONE name across the kernel. Every other kind joins its two
 * face ids in sorted order with `|`. A chamfer's own face is `chamfer:<EdgeId>`.
 */
export function edgeIdOf(kind: string, a: string, b: string): string {
  if (kind === "box" && /^[+-][xyz]$/.test(a) && /^[+-][xyz]$/.test(b)) {
    return a[1] < b[1] ? `${a}${b}` : `${b}${a}`;
  }
  // ⚠ A cylinder's and a cone's rims are `-z` and `+z` in `edge.ts` — named by
  // the cap they bound — so a rim keeps that name here too.
  if (kind === "cylinder" || kind === "cone") {
    const cap = a === "side" ? b : b === "side" ? a : null;
    if (cap === "-z" || cap === "+z") return cap;
  }
  // ⚠ A revolution's rim is `r{corner}` in `edge.ts`: the corner between
  // segments `s{i-1}` and `s{i}` is corner `i`.
  if (kind === "revolution" && /^s\d+$/.test(a) && /^s\d+$/.test(b)) {
    const [i, j] = [Number(a.slice(1)), Number(b.slice(1))];
    return `r${Math.max(i, j) === Math.min(i, j) + 1 ? Math.max(i, j) : Math.min(i, j)}`;
  }
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(a.x, a.y, a.z);
  return v3(a.x / l, a.y / l, a.z / l);
};

const centroidOf = (pts: readonly Vec3[]): Vec3 =>
  scale(pts.reduce((s, p) => add(s, p), v3(0, 0, 0)), 1 / pts.length);

/** Faces from vertex loops, each oriented CCW as seen from outside a convex body. */
function bodyFrom(vertices: readonly Vec3[], loops: readonly { id: string; loop: readonly number[] }[]): Body {
  const centre = centroidOf(vertices);
  return {
    faces: loops.map(({ id, loop }) => {
      const pts = loop.map((i) => vertices[i]);
      let n = unit(cross(sub(pts[1], pts[0]), sub(pts[2], pts[0])));
      if (dot(n, sub(pts[0], centre)) < 0) return { id, normal: scale(n, -1), points: [...pts].reverse() };
      return { id, normal: n, points: pts };
    }),
  };
}

/**
 * The body each solid kind is, in the frame `filletMesh` uses for it, so a
 * chamfered and a filleted solid of the same parameters sit in the same place.
 */
function bodyOf(solid: FilletSolid, tol: Tolerance): Result<Body> {
  switch (solid.kind) {
    case "box": {
      const [hx, hy, h] = [solid.length / 2, solid.width / 2, solid.height];
      const V: Vec3[] = [];
      for (const z of [0, h]) for (const y of [-hy, hy]) for (const x of [-hx, hx]) V.push(v3(x, y, z));
      // Index = x + 2y + 4z over the sign bits.
      return ok(bodyFrom(V, [
        { id: "-x", loop: [0, 2, 6, 4] }, { id: "+x", loop: [1, 5, 7, 3] },
        { id: "-y", loop: [0, 4, 5, 1] }, { id: "+y", loop: [2, 3, 7, 6] },
        { id: "-z", loop: [0, 1, 3, 2] }, { id: "+z", loop: [4, 6, 7, 5] },
      ]));
    }
    case "wedge": {
      // ⚠ `filletMesh` builds a wedge as the extrusion of the right triangle
      // (0,0),(L,0),(0,H) through the width, then turns (x, y, z) → (x, z, y).
      // The same body directly: x in [0, L], y in [0, W], z in [0, H].
      const { length: L, width: W, height: H } = solid;
      const V = [v3(0, 0, 0), v3(L, 0, 0), v3(0, 0, H), v3(0, W, 0), v3(L, W, 0), v3(0, W, H)];
      return ok(bodyFrom(V, [
        { id: "-z", loop: [0, 1, 4, 3] },
        { id: "-x", loop: [0, 3, 5, 2] },
        { id: "slope", loop: [1, 2, 5, 4] },
        { id: "-y", loop: [0, 2, 1] },
        { id: "+y", loop: [3, 4, 5] },
      ]));
    }
    case "pyramid": {
      const N = solid.sides;
      const ring = (r: number, z: number): Vec3[] =>
        Array.from({ length: N }, (_, i) => {
          // ⚠ Starting at 90°, as Draft's `ringOf` and `pyramidPolytope` do.
          const a = Math.PI / 2 + (2 * Math.PI * i) / N;
          return v3(r * Math.cos(a), r * Math.sin(a), z);
        });
      const base = ring(solid.radius, 0);
      const tip = solid.topRadius <= tol.modelling;
      const V = [...base, ...(tip ? [v3(0, 0, solid.height)] : ring(solid.topRadius, solid.height))];
      const loops: { id: string; loop: number[] }[] = [{ id: "base", loop: base.map((_, i) => i) }];
      if (!tip) loops.push({ id: "top", loop: base.map((_, i) => N + i) });
      for (let i = 0; i < N; i++) {
        const j = (i + 1) % N;
        loops.push({ id: `s${i}`, loop: tip ? [i, j, N] : [i, j, N + j, N + i] });
      }
      return ok(bodyFrom(V, loops));
    }
    case "extrusion":
      return extrusionBody(solid, tol);
    default:
      return refuse("geometry.refuse.filletSolidNotPrimitive", { kind: `chamfered ${solid.kind}` });
  }
}

/**
 * ⚠ Faces `-z`, `+z`, and `s{i}` for the wall from profile corner `i` to `i+1`
 * — the corner numbering `extrusionEdgeId` already uses for uprights.
 */
function extrusionBody(solid: FilletExtrusion, tol: Tolerance): Result<Body> {
  if (solid.slide !== undefined || solid.taper !== undefined) {
    return refuse("geometry.refuse.filletSolidNotPrimitive", {
      kind: solid.taper !== undefined ? "tapered extrusion" : "sheared extrusion",
    });
  }
  const loop = solid.loop;
  const n = loop.length;
  let signed = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    signed += loop[i].x * loop[j].y - loop[j].x * loop[i].y;
  }
  const sense = signed < 0 ? -1 : 1;
  for (let i = 0; i < n; i++) {
    const a = loop[(i + n - 1) % n];
    const b = loop[i];
    const c = loop[(i + 1) % n];
    const turn = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    // ⚠ A straight corner (turn 0, to the modelling tolerance) is still convex.
    if (sense * turn < -tol.modelling * Math.hypot(c.x - a.x, c.y - a.y)) {
      return refuse("geometry.refuse.filletConcaveEdgeUnsupported", { corner: num(i) });
    }
  }
  const V = [...loop.map((p) => v3(p.x, p.y, 0)), ...loop.map((p) => v3(p.x, p.y, solid.height))];
  const loops: { id: string; loop: number[] }[] = [
    { id: "-z", loop: loop.map((_, i) => i) },
    { id: "+z", loop: loop.map((_, i) => n + i) },
  ];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    loops.push({ id: `s${i}`, loop: [i, j, n + j, n + i] });
  }
  return ok(bodyFrom(V, loops));
}

/**
 * ⚠⚠ **The clip's epsilon is relative to the MODEL, as `csg.ts`'s is.** A flat
 * `tol.modelling` cannot classify a point against a plane once coordinates are
 * large: the signed distance itself carries a rounding error of about
 * `extent · EPSILON`, which passes 1e-9 near 4.5e6 (the boundary `csg.ts`
 * records). So it is the larger of the two, computed once from the body.
 */
function epsilonFor(body: Body, tol: Tolerance): number {
  let extent = 0;
  for (const f of body.faces) for (const p of f.points) extent = Math.max(extent, Math.abs(p.x), Math.abs(p.y), Math.abs(p.z));
  return Math.max(tol.modelling, extent * Number.EPSILON * 64);
}

/** The edge two faces share, as its two end points, or null if they share none. */
function sharedEdge(a: Face, b: Face, eps: number): [Vec3, Vec3] | null {
  const on: Vec3[] = [];
  for (const p of a.points) {
    if (b.points.some((q) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) <= eps)) on.push(p);
  }
  return on.length === 2 ? [on[0], on[1]] : null;
}

/** Canonical order for a segment, so both faces sharing it compute ONE intersection. */
const before = (p: Vec3, q: Vec3): boolean =>
  p.x !== q.x ? p.x < q.x : p.y !== q.y ? p.y < q.y : p.z < q.z;

/**
 * Clip a convex polygon to `normal · x <= offset`.
 *
 * ⚠⚠ **The crossing point is computed with the segment's ends in a CANONICAL
 * order**, so the two faces that share an edge — and walk it in opposite
 * directions — get the bit-identical point. Without that the body is closed in
 * exact arithmetic and cracked in floating point.
 */
function clipPolygon(points: readonly Vec3[], normal: Vec3, offset: number, eps: number): { kept: Vec3[]; cut: Vec3[] } {
  const kept: Vec3[] = [];
  const cut: Vec3[] = [];
  const side = (p: Vec3): number => dot(normal, p) - offset;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    const dp = side(p);
    const dq = side(q);
    if (dp <= eps) kept.push(p);
    if (Math.abs(dp) <= eps) cut.push(p);
    if ((dp > eps && dq < -eps) || (dp < -eps && dq > eps)) {
      const [a, b] = before(p, q) ? [p, q] : [q, p];
      const da = side(a);
      const db = side(b);
      const x = add(a, scale(sub(b, a), da / (da - db)));
      kept.push(x);
      cut.push(x);
    }
  }
  return { kept, cut };
}

const keyOf = (p: Vec3): string => `${p.x},${p.y},${p.z}`;

function dedupe(points: readonly Vec3[]): Vec3[] {
  const seen = new Set<string>();
  const out: Vec3[] = [];
  for (const p of points) {
    const k = keyOf(p);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(p);
    }
  }
  return out;
}

const areaOf = (pts: readonly Vec3[], normal: Vec3): number => {
  let s = v3(0, 0, 0);
  for (let i = 0; i < pts.length; i++) s = add(s, cross(pts[i], pts[(i + 1) % pts.length]));
  return 0.5 * dot(s, normal);
};

/** Clip a whole convex body by one half-space, adding the cap face it exposes. */
function clipBody(body: Body, id: string, normal: Vec3, offset: number, eps: number): Body {
  const faces: Face[] = [];
  const capPoints: Vec3[] = [];
  for (const f of body.faces) {
    const { kept, cut } = clipPolygon(f.points, normal, offset, eps);
    capPoints.push(...cut);
    const loop = dedupe(kept);
    if (loop.length >= 3) faces.push({ id: f.id, normal: f.normal, points: loop });
  }
  const cap = dedupe(capPoints);
  if (cap.length >= 3) {
    // Order the cap around its centroid, counter-clockwise seen from outside.
    const c = centroidOf(cap);
    const u = unit(sub(cap[0], c));
    const w = cross(normal, u);
    const angle = (p: Vec3): number => Math.atan2(dot(sub(p, c), w), dot(sub(p, c), u));
    faces.push({ id, normal, points: [...cap].sort((a, b) => angle(a) - angle(b)) });
  }
  return { faces };
}

// ── Solids of revolution: a cylinder, a cone, a revolution ───────────────────

/**
 * ⚠⚠⚠ **A rim is a CORNER of the meridian profile, so its chamfer is a straight
 * cut across that corner, revolved.** On the profile, `dBase` runs along the
 * base face's generator and `dOther` along the other's — and a generator is
 * perpendicular to the rim it ends at, so those ARE the distances perpendicular
 * to the edge, as on a flat face. Every face stays a surface of revolution
 * (disc, cylinder, cone), and the only approximation is the polygon around the
 * axis, whose count comes from the tolerance.
 *
 * The profile is a closed polygon in `(ρ, z)`; a segment lying ON the axis is
 * not a face, and a corner on the axis (an apex or pole) is not an edge.
 */
interface Profile {
  readonly points: readonly Vec2[];
  /** The face each segment `i → i+1` sweeps, or null for a segment on the axis. */
  readonly faces: readonly (string | null)[];
}

function profileOf(solid: FilletSolid, eps: number): Result<Profile> {
  switch (solid.kind) {
    case "cylinder":
      return ok({
        points: [v2(0, 0), v2(solid.radius, 0), v2(solid.radius, solid.height), v2(0, solid.height)],
        faces: ["-z", "side", "+z", null],
      });
    case "cone":
      return ok(
        solid.topRadius <= eps
          ? { points: [v2(0, 0), v2(solid.radius, 0), v2(0, solid.height)], faces: ["-z", "side", null] }
          : {
              points: [v2(0, 0), v2(solid.radius, 0), v2(solid.topRadius, solid.height), v2(0, solid.height)],
              faces: ["-z", "side", "+z", null],
            },
      );
    case "revolution": {
      const points = solid.section.map((p) => v2(p.rho, p.z));
      const n = points.length;
      return ok({
        points,
        faces: points.map((p, i) => {
          const q = points[(i + 1) % n];
          return p.x <= eps && q.x <= eps ? null : `s${i}`;
        }),
      });
    }
    default:
      return refuse("geometry.refuse.filletSolidNotPrimitive", { kind: `chamfered ${solid.kind}` });
  }
}

/** The rims: corner `i` between segment `i-1` and `i`, both faces, off the axis. */
function rimsOf(kind: string, pr: Profile, eps: number): { corner: number; id: string; a: string; b: string }[] {
  const n = pr.points.length;
  const out: { corner: number; id: string; a: string; b: string }[] = [];
  for (let i = 0; i < n; i++) {
    const a = pr.faces[(i + n - 1) % n];
    const b = pr.faces[i];
    if (a === null || b === null || pr.points[i].x <= eps) continue;
    out.push({ corner: i, id: edgeIdOf(kind, a, b), a, b });
  }
  return out;
}

/** Signed area of the profile, about its own first point (see `orientedProfile`). */
function profileSense(points: readonly Vec2[]): number {
  const o = points[0];
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    area += (p.x - o.x) * (q.y - o.y) - (q.x - o.x) * (p.y - o.y);
  }
  return Math.sign(area);
}

/** How many sectors around the axis keep a chord's sag within the tolerance. */
function sectorsFor(rMax: number, tol: Tolerance): { n: number; met: boolean } {
  if (!(rMax > tol.tessellation)) return { n: 8, met: true };
  const n = Math.ceil(Math.PI / Math.acos(1 - tol.tessellation / rMax));
  return n <= MAX_SECTORS ? { n: Math.max(8, n), met: true } : { n: MAX_SECTORS, met: false };
}

/** A count cap on sectors around the axis, as `filletMesh` caps its segments. */
const MAX_SECTORS = 4096;

/**
 * Revolve a tagged profile into a closed mesh. Points on the axis become ONE
 * vertex, so a segment touching the axis sweeps a fan, and the whole body is
 * oriented outward by its signed volume.
 */
function revolve(pr: Profile, rimIds: ReadonlyMap<number, string>, sectors: number, eps: number): TaggedMesh {
  const positions: Vec3[] = [];
  const index = new Map<string, number>();
  const at = (i: number, k: number): number => {
    const p = pr.points[i];
    const key = p.x <= eps ? `axis:${p.y}` : `${i}:${k % sectors}`;
    let id = index.get(key);
    if (id === undefined) {
      id = positions.length;
      index.set(key, id);
      const t = (2 * Math.PI * (k % sectors)) / sectors;
      positions.push(p.x <= eps ? v3(0, 0, p.y) : v3(p.x * Math.cos(t), p.x * Math.sin(t), p.y));
    }
    return id;
  };
  const n = pr.points.length;
  const triangles: [number, number, number][] = [];
  const faceOf: string[] = [];
  for (let i = 0; i < n; i++) {
    const face = pr.faces[i];
    if (face === null) continue;
    const j = (i + 1) % n;
    for (let k = 0; k < sectors; k++) {
      const [a, b, c, d] = [at(i, k), at(j, k), at(j, k + 1), at(i, k + 1)];
      if (b !== c) {
        triangles.push([a, b, c]);
        faceOf.push(face);
      }
      if (a !== d) {
        triangles.push([a, c, d]);
        faceOf.push(face);
      }
    }
  }
  const mesh = { positions, triangles };
  if (signedVolume(mesh) < 0) for (const t of triangles) [t[1], t[2]] = [t[2], t[1]];
  const edges: { id: string; segment: readonly [number, number] }[] = [];
  for (const [corner, id] of rimIds) {
    for (let k = 0; k < sectors; k++) edges.push({ id, segment: [at(corner, k), at(corner, k + 1)] });
  }
  return { mesh, faceOf, edges };
}

function signedVolume(m: Mesh): number {
  let v = 0;
  for (const [a, b, c] of m.triangles) v += dot(m.positions[a], cross(m.positions[b], m.positions[c]));
  return v / 6;
}

function taggedRevolved(solid: FilletSolid, tol: Tolerance): Result<TaggedMesh> {
  const pr = profileOf(solid, tol.modelling);
  if (!pr.ok) return pr;
  const rMax = Math.max(...pr.value.points.map((p) => p.x));
  const rims = new Map(rimsOf(solid.kind, pr.value, tol.modelling).map((r) => [r.corner, r.id]));
  return ok(revolve(pr.value, rims, sectorsFor(rMax, tol).n, tol.modelling));
}

function chamferRevolved(
  solid: FilletSolid,
  selection: ChamferSelection,
  dBase: number,
  dOther: number,
  tol: Tolerance,
): Result<ChamferMesh> {
  const eps = tol.modelling;
  const built = profileOf(solid, eps);
  if (!built.ok) return built;
  const pr = built.value;
  if (!pr.faces.includes(selection.base)) {
    return refuse("geometry.refuse.filletEdgeNotFound", { edge: selection.base });
  }
  const rims = rimsOf(solid.kind, pr, eps);
  const bordering = rims.filter((r) => r.a === selection.base || r.b === selection.base);
  const chosen = selection.edges === "loop" ? bordering.map((r) => r.id) : selection.edges;
  if (chosen.length === 0) return refuse("geometry.refuse.filletEdgeNotSelected", { count: num(0) });
  if (new Set(chosen).size !== chosen.length) {
    return refuse("geometry.refuse.filletEdgeNotFound", { edge: chosen.join(",") });
  }

  const n = pr.points.length;
  const sense = profileSense(pr.points);
  /** Per corner: the two points replacing it, and the chamfer's id. */
  const cuts = new Map<number, { before: Vec2; after: Vec2; id: string }>();
  /** How much of each segment the cuts consume, from its two ends. */
  const used = new Array<number>(n).fill(0);
  for (const id of chosen) {
    const rim = bordering.find((r) => r.id === id);
    if (rim === undefined) return refuse("geometry.refuse.filletEdgeNotFound", { edge: id });
    const i = rim.corner;
    const p = pr.points[i];
    const prev = pr.points[(i + n - 1) % n];
    const next = pr.points[(i + 1) % n];
    // ⚠ Convex in the material, or the cut would ADD material.
    const turn = (p.x - prev.x) * (next.y - p.y) - (p.y - prev.y) * (next.x - p.x);
    if (sense * turn <= 0) return refuse("geometry.refuse.filletConcaveEdgeUnsupported", { corner: num(i) });
    // Segment i-1 arrives at the corner; segment i leaves it.
    const [dIn, dOut] = rim.a === selection.base ? [dBase, dOther] : [dOther, dBase];
    const lenIn = Math.hypot(p.x - prev.x, p.y - prev.y);
    const lenOut = Math.hypot(next.x - p.x, next.y - p.y);
    used[(i + n - 1) % n] += dIn;
    used[i] += dOut;
    cuts.set(i, {
      before: v2(p.x + ((prev.x - p.x) * dIn) / lenIn, p.y + ((prev.y - p.y) * dIn) / lenIn),
      after: v2(p.x + ((next.x - p.x) * dOut) / lenOut, p.y + ((next.y - p.y) * dOut) / lenOut),
      id: `chamfer:${id}`,
    });
  }
  /**
   * ⚠⚠ **A segment the cuts consume entirely is a face that vanished** — a
   * setback past the whole face, or two cuts meeting across it.
   */
  for (let i = 0; i < n; i++) {
    const q = pr.points[(i + 1) % n];
    const length = Math.hypot(q.x - pr.points[i].x, q.y - pr.points[i].y);
    if (used[i] > 0 && used[i] >= length - eps) {
      return refuse("geometry.refuse.filletWouldSelfIntersect", {
        radius: num(Math.max(dBase, dOther)), gap: num(length),
      });
    }
  }

  // The cut profile, its faces, and where each rim now sits.
  const points: Vec2[] = [];
  const faces: (string | null)[] = [];
  const rimAt = new Map<number, string>();
  const keep = new Map(rims.map((r) => [r.corner, r.id]));
  for (let i = 0; i < n; i++) {
    const cut = cuts.get(i);
    if (cut === undefined) {
      const id = keep.get(i);
      if (id !== undefined) rimAt.set(points.length, id);
      points.push(pr.points[i]);
      faces.push(pr.faces[i]);
    } else {
      // ⚠ The two new rims are the chamfer face meeting its two neighbours.
      const prevFace = pr.faces[(i + n - 1) % n] ?? "axis";
      rimAt.set(points.length, edgeIdOf(solid.kind, prevFace, cut.id));
      points.push(cut.before);
      faces.push(cut.id);
      rimAt.set(points.length, edgeIdOf(solid.kind, cut.id, pr.faces[i] ?? "axis"));
      points.push(cut.after);
      faces.push(pr.faces[i]);
    }
  }
  const rMax = Math.max(...points.map((p) => p.x));
  const { n: sectors, met } = sectorsFor(rMax, tol);
  return ok({ ...revolve({ points, faces }, rimAt, sectors, eps), withinTolerance: met });
}

/** Every pair of faces sharing an edge, with the two end points. */
function adjacency(body: Body, eps: number): { a: Face; b: Face; ends: [Vec3, Vec3] }[] {
  const out: { a: Face; b: Face; ends: [Vec3, Vec3] }[] = [];
  for (let i = 0; i < body.faces.length; i++) {
    for (let j = i + 1; j < body.faces.length; j++) {
      const ends = sharedEdge(body.faces[i], body.faces[j], eps);
      if (ends !== null) out.push({ a: body.faces[i], b: body.faces[j], ends });
    }
  }
  return out;
}

function tagged(kind: string, body: Body, eps: number): TaggedMesh {
  const index = new Map<string, number>();
  const positions: Vec3[] = [];
  const at = (p: Vec3): number => {
    const k = keyOf(p);
    let i = index.get(k);
    if (i === undefined) {
      i = positions.length;
      index.set(k, i);
      positions.push(p);
    }
    return i;
  };
  const triangles: [number, number, number][] = [];
  const faceOf: string[] = [];
  for (const f of body.faces) {
    const loop = f.points.map(at);
    for (let i = 1; i + 1 < loop.length; i++) {
      triangles.push([loop[0], loop[i], loop[i + 1]]);
      faceOf.push(f.id);
    }
  }
  const edges = adjacency(body, eps).map(({ a, b, ends }) => ({
    id: edgeIdOf(kind, a.id, b.id),
    segment: [at(ends[0]), at(ends[1])] as const,
  }));
  return { mesh: { positions, triangles }, faceOf, edges };
}

/**
 * The solid itself, tagged — what a picker shows BEFORE anything is chamfered.
 *
 * ⚠ Refuses a kind with no ids yet (cylinder, cone, revolution, sphere, …)
 * rather than returning an untagged approximation, as Draft asked.
 */
const REVOLVED = new Set(["cylinder", "cone", "revolution"]);

export function taggedSolidMesh(solid: FilletSolid, tol: Tolerance): Result<TaggedMesh> {
  if (REVOLVED.has(solid.kind)) return taggedRevolved(solid, tol);
  const built = bodyOf(solid, tol);
  if (!built.ok) return built;
  return ok(tagged(solid.kind, built.value, epsilonFor(built.value, tol)));
}

/** Every `FaceId` of a solid, in a fixed order. */
export function facesOfSolid(solid: FilletSolid, tol: Tolerance): Result<string[]> {
  if (REVOLVED.has(solid.kind)) {
    const pr = profileOf(solid, tol.modelling);
    if (!pr.ok) return pr;
    return ok(pr.value.faces.filter((f): f is string => f !== null));
  }
  const built = bodyOf(solid, tol);
  if (!built.ok) return built;
  return ok(built.value.faces.map((f) => f.id));
}

/** The `EdgeId`s bordering one face — what a Loop selection picks. */
export function edgesOfFace(solid: FilletSolid, face: string, tol: Tolerance): Result<string[]> {
  if (REVOLVED.has(solid.kind)) {
    const pr = profileOf(solid, tol.modelling);
    if (!pr.ok) return pr;
    if (!pr.value.faces.includes(face)) return refuse("geometry.refuse.filletEdgeNotFound", { edge: face });
    return ok(rimsOf(solid.kind, pr.value, tol.modelling).filter((r) => r.a === face || r.b === face).map((r) => r.id));
  }
  const built = bodyOf(solid, tol);
  if (!built.ok) return built;
  if (!built.value.faces.some((f) => f.id === face)) {
    return refuse("geometry.refuse.filletEdgeNotFound", { edge: face });
  }
  return ok(
    adjacency(built.value, epsilonFor(built.value, tol))
      .filter(({ a, b }) => a.id === face || b.id === face)
      .map(({ a, b }) => edgeIdOf(solid.kind, a.id, b.id)),
  );
}

/** The two `FaceId`s an edge separates — what a Next option cycles between. */
export function facesOfEdge(solid: FilletSolid, edge: string, tol: Tolerance): Result<[string, string]> {
  if (REVOLVED.has(solid.kind)) {
    const pr = profileOf(solid, tol.modelling);
    if (!pr.ok) return pr;
    const rim = rimsOf(solid.kind, pr.value, tol.modelling).find((r) => r.id === edge);
    if (rim === undefined) return refuse("geometry.refuse.filletEdgeNotFound", { edge });
    return ok([rim.a, rim.b]);
  }
  const built = bodyOf(solid, tol);
  if (!built.ok) return built;
  const found = adjacency(built.value, epsilonFor(built.value, tol)).find(
    ({ a, b }) => edgeIdOf(solid.kind, a.id, b.id) === edge,
  );
  if (found === undefined) return refuse("geometry.refuse.filletEdgeNotFound", { edge });
  return ok([found.a.id, found.b.id]);
}

export function chamferMesh(
  solid: FilletSolid,
  selection: ChamferSelection,
  dBase: number,
  dOther: number,
  tol: Tolerance,
): Result<ChamferMesh> {
  for (const d of [dBase, dOther]) {
    if (!Number.isFinite(d) || d <= 0) {
      return refuse("geometry.refuse.filletRadiusNotPositive", { radius: num(d) });
    }
  }
  if (REVOLVED.has(solid.kind)) return chamferRevolved(solid, selection, dBase, dOther, tol);
  const built = bodyOf(solid, tol);
  if (!built.ok) return built;
  let body = built.value;
  const eps = epsilonFor(body, tol);

  const base = body.faces.find((f) => f.id === selection.base);
  if (base === undefined) {
    return refuse("geometry.refuse.filletEdgeNotFound", { edge: selection.base });
  }
  const bordering = adjacency(body, eps).filter(({ a, b }) => a === base || b === base);
  const chosen =
    selection.edges === "loop" ? bordering.map(({ a, b }) => edgeIdOf(solid.kind, a.id, b.id)) : selection.edges;
  if (chosen.length === 0) return refuse("geometry.refuse.filletEdgeNotSelected", { count: num(0) });
  if (new Set(chosen).size !== chosen.length) {
    return refuse("geometry.refuse.filletEdgeNotFound", { edge: chosen.join(",") });
  }

  // Every plane is taken from the ORIGINAL body, so the order of edges does not matter.
  const planes: { id: string; normal: Vec3; offset: number }[] = [];
  for (const id of chosen) {
    const found = bordering.find(({ a, b }) => edgeIdOf(solid.kind, a.id, b.id) === id);
    if (found === undefined) {
      // ⚠ Unknown, or real but not on the base face: either way not in this call.
      return refuse("geometry.refuse.filletEdgeNotFound", { edge: id });
    }
    const other = found.a === base ? found.b : found.a;
    const [p, q] = found.ends;
    const t = unit(sub(q, p));
    /** The direction across `face`, perpendicular to the edge and into the face. */
    const inward = (face: Face): Vec3 => {
      const m = unit(cross(face.normal, t));
      return dot(m, sub(centroidOf(face.points), p)) >= 0 ? m : scale(m, -1);
    };
    const a = add(p, scale(inward(base), dBase));
    const b = add(p, scale(inward(other), dOther));
    let n = unit(cross(t, sub(b, a)));
    if (dot(n, add(base.normal, other.normal)) < 0) n = scale(n, -1);
    planes.push({ id: `chamfer:${id}`, normal: n, offset: dot(n, a) });
  }

  const original = body.faces.map((f) => f.id);
  for (const plane of planes) body = clipBody(body, plane.id, plane.normal, plane.offset, eps);

  /**
   * ⚠⚠ **A face that vanished is a distance that stopped being a chamfer.** An
   * original face clipped away means a setback reached past it; a chamfer face
   * that is missing or has no area means another chamfer swallowed it. Both are
   * refused rather than returned as some other solid.
   */
  for (const id of [...original, ...planes.map((p) => p.id)]) {
    const f = body.faces.find((g) => g.id === id);
    if (f === undefined || areaOf(f.points, f.normal) <= eps * eps) {
      return refuse("geometry.refuse.filletWouldSelfIntersect", {
        radius: num(Math.max(dBase, dOther)), gap: num(0),
      });
    }
  }
  return ok({ ...tagged(solid.kind, body, eps), withinTolerance: true });
}
