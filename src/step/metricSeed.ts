import type { Tolerance } from "../core/tolerance";
import { add, cross, dot, scale, sub, v2, type Vec2, type Vec3 } from "../core/vec";
import { curveDomain, curvePointAt, type StepCurve } from "./geometry";
import { derivativesAtUnchecked } from "../nurbs/evaluate";
import type { StepSurface } from "./surface";

/**
 * Interior points for an analytic face, placed by the surface's CURVATURE in
 * each direction, and a Delaunay insertion that respects the same metric.
 *
 * ⚠⚠⚠ **Why.** `meshRings` ear-clips a ring that has points only on its
 * boundary, and refinement bisects what it's given, so a sphere face came out
 * in slivers: `Schenkel.stp` face 9292 took 14,644 triangles at 5e-3 where
 * ~2,200 would do. Isotropic fixes were measured and rejected (a triangular
 * lattice helped spheres and hurt everything else), because a cylinder's
 * optimal triangle IS long and thin: it curves only one way.
 *
 * **The metric.** A chord with parameter-space direction `d` sags
 * `|II(d, d)| / 8`, where `II = L du² + N dv²` is the second fundamental form
 * (`M = 0` for every kind here, in its natural parameters). Edges of metric
 * length `ℓ = √(8kτ)` then sag `kτ`.
 *
 * Measured over 22 fixture files and 31 corpus files, 2026-09-23: 0.878× the
 * triangles at 5e-2 and 0.719× at 5e-3; face 9292 14,644 → ~3,100; no file
 * changes its tolerance verdict, refusals or closure, and a 45-point exact
 * check finds no face over tolerance at either level. Prototyped by an agent,
 * rewritten here.
 */

/** `|II|` in a surface's natural `(u, v)`: `L(v) du² + N(v) dv²`, with `M = 0`. */
export interface DiagonalMetric {
  /** `|L|` at `v`. Never negative. */
  readonly L: (v: number) => number;
  /** `|N|` at `v`. Never negative. */
  readonly N: (v: number) => number;
  /**
   * `N ≡ 0`: the surface is straight along `v` (cylinder, cone, a revolved
   * line in the axis plane), and long strips along `v` are the optimum.
   */
  readonly straight: boolean;
}

/**
 * The second fundamental form of an analytic surface, as a diagonal metric.
 * Null for kinds this does not cover (plane, B-spline, swept): they keep the
 * boundary-only triangulation.
 *
 * ⚠ ABSOLUTE values: on a torus's inner half `L < 0` (a saddle), and the sag
 * of a chord depends on the size of the curvature, not its sign.
 */
export function secondFormOf(surface: StepSurface, tol: Tolerance): DiagonalMetric | null {
  switch (surface.kind) {
    case "sphere": {
      const r = surface.radius;
      return { L: (v) => Math.abs(r * Math.cos(v) ** 2), N: () => r, straight: false };
    }
    case "torus": {
      const R = surface.major;
      const r = surface.minor;
      return { L: (v) => Math.abs((R + r * Math.cos(v)) * Math.cos(v)), N: () => r, straight: false };
    }
    case "cylinder": {
      const r = surface.radius;
      return { L: () => r, N: () => 0, straight: true };
    }
    case "cone": {
      const R = surface.radius;
      const slope = Math.tan(surface.semiAngle);
      const c = Math.cos(surface.semiAngle);
      return { L: (v) => Math.abs((R + v * slope) * c), N: () => 0, straight: true };
    }
    case "revolution":
      return revolutionForm(surface, tol);
    default:
      return null;
  }
}

/**
 * The second fundamental form of a surface of revolution, `u` the angle and
 * `v` the profile's parameter (the way `surfaceAt` has it).
 *
 * In the plane through the axis that holds the profile, write its point as
 * signed radius `ρ(t)` and height `z(t)`. Then, with `g = √(ρ′² + z′²)`:
 *
 *     L = −ρ z′ / g,    M = 0,    N = (ρ″ z′ − z″ ρ′) / g
 *
 * `M = 0` because meridians and parallels are lines of curvature. ⚠ That
 * holds only for a profile IN a plane through the axis: a skew profile
 * revolves into a surface whose parameter lines are not lines of curvature.
 * Checked at sample points against the modelling tolerance; null (no
 * seeding) when it fails. Derivatives are central differences at the step
 * `surfaceScaleAt` derives, so no length is chosen here.
 *
 * Measured 2026-09-23: surfaces of revolution were 17.8% of all triangles
 * across the corpus at 5e-3, the largest unseeded share.
 */
function revolutionForm(
  surface: Extract<StepSurface, { kind: "revolution" }>,
  tol: Tolerance,
): DiagonalMetric | null {
  const [lo, hi] = curveDomain(surface.curve);
  const [a, b] = Number.isFinite(lo) && Number.isFinite(hi) ? [lo, hi] : [-1, 1];
  const offset = (t: number): Vec3 => sub(curvePointAt(surface.curve, t), surface.origin);
  const axis = surface.axis;
  // The meridian plane: the axis and the first sample's reach across it.
  let normal: Vec3 | null = null;
  for (let k = 0; k <= MERIDIAN_SAMPLES && normal === null; k++) {
    const q = offset(a + ((b - a) * k) / MERIDIAN_SAMPLES);
    const n = cross(axis, q);
    const length = Math.hypot(n.x, n.y, n.z);
    if (length > tol.modelling) normal = scale(n, 1 / length);
  }
  if (normal === null) return null;
  for (let k = 0; k <= MERIDIAN_SAMPLES; k++) {
    if (Math.abs(dot(offset(a + ((b - a) * k) / MERIDIAN_SAMPLES), normal)) > tol.modelling) return null;
  }
  const radial = cross(normal, axis);
  const rho = (t: number): number => dot(offset(t), radial);
  const derivatives = (t: number) => {
    // ⚠⚠ The profile's OWN derivatives, never differences of its points.
    // Differencing was tried: far from the origin every coordinate carries
    // absolute rounding (~1.2e-7 at 1e9), a second difference divides that by
    // h², and `N` came out wrong by order one. `h.step` translated to 1e9
    // then seeded a different mesh and failed `invariance.test.ts`.
    const [first, second] = curveDerivatives(surface.curve, t);
    return {
      rho: rho(t),
      r1: dot(first, radial),
      z1: dot(first, axis),
      r2: dot(second, radial),
      z2: dot(second, axis),
    };
  };
  const L = (t: number): number => {
    const d = derivatives(t);
    const g = Math.hypot(d.r1, d.z1);
    return g > 0 ? Math.abs((d.rho * d.z1) / g) : 0;
  };
  const N = (t: number): number => {
    const d = derivatives(t);
    const g = Math.hypot(d.r1, d.z1);
    return g > 0 ? Math.abs((d.r2 * d.z1 - d.z2 * d.r1) / g) : 0;
  };
  // A revolved LINE is straight along `v`: the cone or cylinder case.
  return { L, N, straight: surface.curve.kind === "line" };
}

/**
 * `metric` with `L` and `N` read from a table over `[lo, hi]`, linearly
 * interpolated, instead of evaluated at every call.
 *
 * ⚠ For a surface of revolution, whose `L` and `N` come from B-spline
 * derivatives: the flips in `insertInMetric` evaluated them at every in-circle
 * test, and on `h.step` face 32 at 5e-4 that was 13% of the time. The metric
 * only CHOOSES between two diagonals; `refineFace` judges the tolerance
 * afterwards, so a table faithful to a few parts in a thousand changes no
 * verdict, only which of two valid meshes is built.
 */
export function tabulated(metric: DiagonalMetric, lo: number, hi: number): DiagonalMetric {
  if (!(hi > lo)) return metric;
  const Ls: number[] = [];
  const Ns: number[] = [];
  for (let k = 0; k <= METRIC_TABLE; k++) {
    const v = lo + ((hi - lo) * k) / METRIC_TABLE;
    Ls.push(metric.L(v));
    Ns.push(metric.N(v));
  }
  const read = (table: readonly number[]) => (v: number): number => {
    const x = Math.min(METRIC_TABLE, Math.max(0, ((v - lo) / (hi - lo)) * METRIC_TABLE));
    const i = Math.min(METRIC_TABLE - 1, Math.floor(x));
    return table[i] + (table[i + 1] - table[i]) * (x - i);
  };
  return { L: read(Ls), N: read(Ns), straight: metric.straight };
}

/** Intervals in a tabulated metric: a count. */
const METRIC_TABLE = 256;

/** Samples along a revolution's profile checking it lies in one axis plane. */
const MERIDIAN_SAMPLES = 16;

/**
 * The fraction of the tolerance an edge's midpoint may sag: the seed spacing
 * is `ℓ = √(8kτ)`. Measured, not derived: triangle counts were flat from 0.55
 * to 0.70 (0.771, 0.770, 0.770 of the old count at 5e-3) and worse at 0.75
 * (0.787), where a triangle's centroid sits at the limit and refinement bisects
 * the seeds. 0.65 is mid-plateau.
 */
const SAG_FRACTION = 0.65;
/** No seed nearer a ring edge than this many metric edge lengths. */
const CLEARANCE = 0.5;
/**
 * At least this many points per full turn along `u`, however small `L` gets.
 * Where `L → 0` (a sphere's pole row, a torus's `cos v = 0` row) the metric
 * allows any step, and a row of seeds a half-turn apart would span the face.
 */
const MIN_POINTS_PER_TURN = 13;
/** More rows than this and the face is left to refinement: it's a count cap. */
const MAX_ROWS = 20_000;

/**
 * Seed points for the face bounded by `rings` (its `(u, v)` rings, one chart).
 *
 * Rows `ℓ·√3/2` apart in the metric with odd rows shifted half a step, so the
 * seeds form equilateral triangles IN THE METRIC (the design's first draft
 * spaced rows a full `ℓ`: 0.793 against 0.770 of the old count). Along a row
 * the step is `ℓ / √L(v)`. Points are kept only strictly inside the face and
 * at least `CLEARANCE·ℓ` from every ring edge, measured at the point's own
 * metric scale, which is what stops seeds making slivers against the ring.
 *
 * Empty when `N = 0` (cylinder, cone): no rows, because the surface is
 * straight along `v` and long strips are the optimum there. Empty, too, when
 * it would exceed `maxSeeds`.
 */
export function seedGrid(
  rings: readonly (readonly Vec2[])[],
  metric: DiagonalMetric,
  tau: number,
  maxSeeds: number,
): Vec2[] {
  if (metric.straight) return [];
  const ell = Math.sqrt(8 * SAG_FRACTION * tau);
  let vLo = Infinity;
  let vHi = -Infinity;
  for (const ring of rings) {
    for (const p of ring) {
      vLo = Math.min(vLo, p.y);
      vHi = Math.max(vHi, p.y);
    }
  }
  const span = vHi - vLo;
  if (!(span > 0)) return [];
  // ⚠ Rows are MARCHED, each the local metric spacing after the last,
  // because `N` varies along a revolved profile. Where `N` vanishes locally
  // (a profile's inflection) the metric allows any spacing, and the step is
  // the rest of the span.
  const rowStep = (v: number): number => {
    const sy = Math.sqrt(metric.N(v));
    return sy > 0 ? (ell * Math.sqrt(3)) / 2 / sy : span;
  };
  const marched: number[] = [];
  for (let v = vLo; v <= vHi; v += rowStep(v)) {
    marched.push(v);
    if (marched.length > MAX_ROWS) return [];
  }
  // ⚠ Then CENTRED: shifted so the leftover is split between the two ends.
  // Marching from one end left it all at the other, the clearance rule then
  // dropped a row there, and sphere faces took 10–18% more triangles.
  const shift = (vHi - marched[marched.length - 1]) / 2;
  const rowsV = marched.map((v) => v + shift);
  const maxDu = (2 * Math.PI) / MIN_POINTS_PER_TURN;

  const edges: { a: Vec2; b: Vec2; lo: number; hi: number }[] = [];
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      edges.push({ a, b, lo: Math.min(a.y, b.y), hi: Math.max(a.y, b.y) });
    }
  }
  edges.sort((x, y) => x.lo - y.lo);

  const out: Vec2[] = [];
  for (let j = 0; j < rowsV.length; j++) {
    const v = rowsV[j];
    const sy = Math.sqrt(metric.N(v));
    const clearV = sy > 0 ? (CLEARANCE * ell) / sy : 0;
    if (v - vLo < clearV || vHi - v < clearV) continue;
    const sx = Math.sqrt(metric.L(v));
    const du = sx > 0 ? Math.min(ell / sx, maxDu) : maxDu;
    // Where the row crosses the rings (half-open, so a vertex counts once),
    // and the edges near enough to matter for the clearance.
    const crossings: number[] = [];
    const near: { a: Vec2; b: Vec2 }[] = [];
    for (const e of edges) {
      if (e.lo > v + clearV) break;
      if (e.hi < v - clearV) continue;
      near.push(e);
      if (e.a.y > v !== e.b.y > v) crossings.push(e.a.x + ((v - e.a.y) / (e.b.y - e.a.y)) * (e.b.x - e.a.x));
    }
    crossings.sort((x, y) => x - y);
    const phase = j % 2 === 0 ? 0 : 0.5;
    const need = CLEARANCE * ell;
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      const lo = crossings[i];
      const hi = crossings[i + 1];
      const centre = (lo + hi) / 2;
      const steps = Math.floor((hi - lo) / 2 / du) + 1;
      for (let q = -steps; q <= steps; q++) {
        const u = centre + (q + phase) * du;
        if (u <= lo || u >= hi) continue;
        if (near.every((e) => metricDistance(u, v, e.a, e.b, sx, sy) >= need)) out.push(v2(u, v));
        // ⚠ Past the caller's budget the face is left unseeded rather than
        // part-seeded: `refineFace` and the size guards then decide it as
        // before. At τ = 1e-5 an uncapped grid overflowed a Map, which is
        // what `meshSize.test.ts` guards against.
        if (out.length > maxSeeds) return [];
      }
    }
  }
  return out;
}

/** Distance from `(u, v)` to the segment `a–b`, with `u` scaled by `sx` and `v` by `sy`. */
function metricDistance(u: number, v: number, a: Vec2, b: Vec2, sx: number, sy: number): number {
  const ax = (a.x - u) * sx;
  const ay = (a.y - v) * sy;
  const ex = (b.x - a.x) * sx;
  const ey = (b.y - a.y) * sy;
  const length2 = ex * ex + ey * ey;
  const t = length2 > 0 ? Math.min(1, Math.max(0, -(ax * ex + ay * ey) / length2)) : 0;
  return Math.hypot(ax + t * ex, ay + t * ey);
}

type Triangle = [number, number, number];

const turn = (o: Vec2, p: Vec2, q: Vec2): number => (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);

/**
 * Is `d` strictly inside the circumcircle of the counter-clockwise `a, b, c`,
 * with `u` scaled by `sx` and `v` by `sy`?
 *
 * ⚠⚠ "Strictly" is decided by the determinant's ROUNDING ERROR, not by a
 * chosen epsilon: Shewchuk's static bound for this in-circle determinant is
 * `(10 + 96ε)ε` times its permanent. Below that the sign is not known, and a
 * quad that is cocircular to rounding is left alone. Without a margin, square
 * quads flipped back and forth until a cap (4,800 flips on one face).
 */
function inCircle(P: readonly Vec2[], a: number, b: number, c: number, d: number, sx: number, sy: number): boolean {
  const X = (i: number): number => (P[i].x - P[d].x) * sx;
  const Y = (i: number): number => (P[i].y - P[d].y) * sy;
  const [ax, ay, bx, by, cx, cy] = [X(a), Y(a), X(b), Y(b), X(c), Y(c)];
  const t1 = (ax * ax + ay * ay) * (bx * cy - cx * by);
  const t2 = (bx * bx + by * by) * (ax * cy - cx * ay);
  const t3 = (cx * cx + cy * cy) * (ax * by - bx * ay);
  const bound = (10 + 96 * Number.EPSILON) * Number.EPSILON * (Math.abs(t1) + Math.abs(t2) + Math.abs(t3));
  return t1 - t2 + t3 > bound;
}

/**
 * A triangulation with half-edge lookup, for insertion and flips.
 *
 * ⚠ Directed edges are keyed `a * KEY + b`, exact while vertex indices stay
 * below `KEY`; the constructor refuses more (a face that large is already
 * past `MAX_FACE_TRIANGLES`).
 */
class Mesh2 {
  static readonly KEY = 2 ** 26;
  readonly tris: Triangle[];
  private readonly half = new Map<number, number>();

  constructor(
    readonly points: Vec2[],
    triangles: readonly (readonly [number, number, number])[],
    private readonly constrained: ReadonlySet<string>,
  ) {
    if (points.length >= Mesh2.KEY) throw new Error("metricSeed: too many vertices to key");
    // Counter-clockwise in raw `(u, v)`, which a positive diagonal scale keeps.
    this.tris = triangles.map((t) =>
      turn(points[t[0]], points[t[1]], points[t[2]]) < 0 ? [t[0], t[2], t[1]] : [t[0], t[1], t[2]],
    );
    this.tris.forEach((_, i) => this.put(i));
  }

  put(i: number): void {
    const [a, b, c] = this.tris[i];
    this.half.set(a * Mesh2.KEY + b, i);
    this.half.set(b * Mesh2.KEY + c, i);
    this.half.set(c * Mesh2.KEY + a, i);
  }

  drop(i: number): void {
    const [a, b, c] = this.tris[i];
    this.half.delete(a * Mesh2.KEY + b);
    this.half.delete(b * Mesh2.KEY + c);
    this.half.delete(c * Mesh2.KEY + a);
  }

  /** The triangle holding directed edge `a → b`. */
  across(a: number, b: number): number | undefined {
    return this.half.get(a * Mesh2.KEY + b);
  }

  isConstrained(a: number, b: number): boolean {
    return this.constrained.has(a < b ? `${a},${b}` : `${b},${a}`);
  }

  /**
   * Flip edge `x–y`, shared by `(x, y, p)` and its neighbour, if the
   * neighbour's far vertex is inside the circle in the metric and both new
   * triangles stay counter-clockwise. Returns the neighbour's far vertex when
   * it flipped. `scale` null skips the in-circle test: see
   * `flipCoincidentEdges`.
   */
  flip(
    ti: number,
    x: number,
    y: number,
    p: number,
    scale: ((vMean: number) => [number, number]) | null,
  ): number | null {
    if (this.isConstrained(x, y)) return null;
    const tj = this.across(y, x);
    if (tj === undefined) return null;
    const [q0, q1, q2] = this.tris[tj];
    const q = q0 !== x && q0 !== y ? q0 : q1 !== x && q1 !== y ? q1 : q2;
    const P = this.points;
    if (scale !== null) {
      const [sx, sy] = scale((P[x].y + P[y].y + P[p].y + P[q].y) / 4);
      if (!inCircle(P, x, y, p, q, sx, sy)) return null;
    }
    if (!(turn(P[x], P[q], P[p]) > 0 && turn(P[q], P[y], P[p]) > 0)) return null;
    this.drop(ti);
    this.drop(tj);
    this.tris[ti] = [x, q, p];
    this.tris[tj] = [q, y, p];
    this.put(ti);
    this.put(tj);
    return q;
  }
}

/**
 * The metric's local stretch at `v`: `u` by `√L(v)`, `v` by `√N(v)`, or by
 * `√axial` where the caller fixes it (a surface straight along `v`).
 */
const stretch =
  (metric: DiagonalMetric, axial?: number) =>
  (v: number): [number, number] =>
    [Math.sqrt(metric.L(v)), Math.sqrt(axial ?? metric.N(v))];

/**
 * Insert `candidates` into the triangulation one at a time, restoring the
 * Delaunay property IN THE METRIC after each with Lawson flips. The in-circle
 * test uses the metric at each quad's own mean `v`, a per-quad stretch,
 * because the metric varies across a face (a sphere's `L` falls as `cos² v`).
 * Orientation is tested in raw `(u, v)`, which a positive diagonal scale
 * cannot change. Ring edges are never flipped.
 *
 * `accept` sees each candidate and its host before it is inserted, and may
 * refuse it (the caller adds its 3D position when it accepts). A candidate
 * with no strictly-containing triangle is skipped.
 */
export function insertInMetric(
  points: Vec2[],
  triangles: readonly (readonly [number, number, number])[],
  constrained: ReadonlySet<string>,
  candidates: readonly Vec2[],
  metric: DiagonalMetric,
  accept: (p: Vec2, host: readonly [number, number, number]) => boolean,
): Triangle[] {
  const mesh = new Mesh2(points, triangles, constrained);
  const scale = stretch(metric);
  const P = mesh.points;
  const strictlyIn = (t: Triangle, p: Vec2): boolean =>
    turn(P[t[0]], P[t[1]], p) > 0 && turn(P[t[1]], P[t[2]], p) > 0 && turn(P[t[2]], P[t[0]], p) > 0;
  let flipsLeft = FLIPS_PER_ELEMENT * (candidates.length + mesh.tris.length);
  let last = 0;

  for (const p of candidates) {
    const host = locate(mesh, p, last, strictlyIn);
    if (host < 0) continue;
    const [a, b, c] = mesh.tris[host];
    if (!accept(p, mesh.tris[host])) continue;
    const n = P.length;
    P.push(p);
    mesh.drop(host);
    mesh.tris[host] = [a, b, n];
    const next = mesh.tris.length;
    mesh.tris.push([b, c, n], [c, a, n]);
    mesh.put(host);
    mesh.put(next);
    mesh.put(next + 1);
    last = host;
    // Lawson: each edge opposite the new point, flipped outward while it
    // fails the metric in-circle test.
    const stack: [number, number][] = [
      [a, b],
      [b, c],
      [c, a],
    ];
    while (stack.length > 0 && flipsLeft > 0) {
      const [x, y] = stack.pop()!;
      const ti = mesh.across(x, y);
      if (ti === undefined || !mesh.tris[ti].includes(n)) continue;
      const q = mesh.flip(ti, x, y, n, scale);
      if (q === null) continue;
      flipsLeft--;
      stack.push([x, q], [q, y]);
    }
  }
  return mesh.tris;
}

/**
 * Global Lawson flips in the metric, for a face that gets no seeds.
 *
 * ⚠ For a cylinder or cone `N = 0`: the metric says length along the axis is
 * free, so the in-circle test would be degenerate. It is taken with the axis
 * weighted `AXIAL_WEIGHT` of the circumference instead, which breaks the ties
 * towards the shortest reach around the surface. Measured: 1e-6, 1e-4 and
 * 1e-2 gave the same or nearly the same triangles; this cut the corpus's
 * cylinder and cone faces from 40,295 to 8,995 triangles at 5e-3.
 */
export function flipInMetric(
  points: Vec2[],
  triangles: readonly (readonly [number, number, number])[],
  constrained: ReadonlySet<string>,
  metric: DiagonalMetric,
  vMean: number,
): Triangle[] {
  const mesh = new Mesh2(points, triangles, constrained);
  const scale = metric.straight ? stretch(metric, AXIAL_WEIGHT * metric.L(vMean)) : stretch(metric);
  for (let pass = 0; pass < MAX_FLIP_PASSES; pass++) {
    let flipped = false;
    for (let ti = 0; ti < mesh.tris.length; ti++) {
      for (let e = 0; e < 3; e++) {
        const t = mesh.tris[ti];
        if (mesh.flip(ti, t[e], t[(e + 1) % 3], t[(e + 2) % 3], scale) !== null) {
          flipped = true;
          break;
        }
      }
    }
    if (!flipped) break;
  }
  return mesh.tris;
}

/**
 * ⚠⚠⚠ Flip away every interior edge that is, in 3D, an edge the face already
 * uses twice: the 3D edge would otherwise be used three or four times, and a
 * closed shell is cracked (`unsharedEdgeCount` counts it).
 *
 * **How it arises.** Found on a whole horn torus (major = minor) at 5e-3,
 * 2026-09-24. The row `v = π` is one 3D point, so the ear clip joins the two
 * seam copies there with triangles that are COLLAPSED in 3D: `(0, v)` and
 * `(2π, v)` are one point. Harmless while collapsed. Then a Lawson flip of
 * such a zero-length diagonal, correct in the metric, turned one of them into
 * a real triangle on the diagonal from `(2π, π − δ)` to `(0, π + δ)`, and
 * that diagonal is the seam's own edge in 3D. No metric flip removes it: at
 * the pinch the metric prefers it (it IS the shorter chord, 0.44 against
 * 0.62), and on the symmetric quads here the mean `v` is exactly `π`, where
 * `L = 0` and every in-circle test is a tie.
 *
 * ⚠ So this is judged in 3D, not in the metric: `positions` are the vertices'
 * 3D points, keyed EXACTLY, as `unsharedEdgeCount` keys them. A triangle
 * whose corners are not three distinct points is collapsed and uses no edge.
 * An over-used edge that is on the ring is never flipped; the interior one is,
 * whenever both new triangles stay counter-clockwise in `(u, v)`, with no
 * in-circle test. `refineFace` judges the tolerance afterwards.
 *
 * Returns `triangles` itself, untouched, when no edge is over-used. Measured
 * 2026-09-24: across the 131-file gate at 5e-2 and 5e-3 it changed no face at
 * all; the horn torus at 5e-3 gains 2 triangles (14,828 → 14,830).
 */
export function flipCoincidentEdges(
  points: Vec2[],
  positions: readonly Vec3[],
  triangles: Triangle[],
  constrained: ReadonlySet<string>,
): Triangle[] {
  const ids = new Map<string, number>();
  const id = positions.map((p) => {
    const k = `${p.x},${p.y},${p.z}`;
    let n = ids.get(k);
    if (n === undefined) {
      n = ids.size;
      ids.set(k, n);
    }
    return n;
  });
  // No two vertices at one point: no edge can coincide with another.
  if (ids.size === positions.length) return triangles;
  const pair = (a: number, b: number): number =>
    id[a] < id[b] ? id[a] * Mesh2.KEY + id[b] : id[b] * Mesh2.KEY + id[a];
  const collapsed = (t: readonly number[]): boolean =>
    id[t[0]] === id[t[1]] || id[t[1]] === id[t[2]] || id[t[2]] === id[t[0]];
  const overUsed = (tris: readonly (readonly number[])[]): Set<number> => {
    const uses = new Map<number, number>();
    for (const t of tris) {
      if (collapsed(t)) continue;
      for (let e = 0; e < 3; e++) {
        const k = pair(t[e], t[(e + 1) % 3]);
        uses.set(k, (uses.get(k) ?? 0) + 1);
      }
    }
    return new Set([...uses].filter(([, n]) => n > 2).map(([k]) => k));
  };
  if (overUsed(triangles).size === 0) return triangles;

  const mesh = new Mesh2(points, triangles, constrained);
  for (let pass = 0; pass < MAX_FLIP_PASSES; pass++) {
    const over = overUsed(mesh.tris);
    let flipped = false;
    for (let ti = 0; ti < mesh.tris.length; ti++) {
      const t = mesh.tris[ti];
      if (collapsed(t)) continue;
      for (let e = 0; e < 3; e++) {
        const k = pair(t[e], t[(e + 1) % 3]);
        if (!over.has(k)) continue;
        if (mesh.flip(ti, t[e], t[(e + 1) % 3], t[(e + 2) % 3], null) !== null) {
          // One flip per 3D edge per pass: the counts are stale after it.
          over.delete(k);
          flipped = true;
          break;
        }
      }
    }
    if (!flipped) break;
  }
  return mesh.tris;
}

/** The weight on the axis for a surface straight along it. See `flipInMetric`. */
const AXIAL_WEIGHT = 1e-4;
/** Flips allowed per point and triangle during insertion: a count cap. */
const FLIPS_PER_ELEMENT = 50;
/** Global flip passes for a seedless face: a count cap. */
const MAX_FLIP_PASSES = 100;

/**
 * The triangle strictly containing `p`: a visibility walk from `start`, and a
 * scan of every triangle if the walk leaves the mesh (a face with holes).
 * −1 when none strictly contains it.
 */
function locate(mesh: Mesh2, p: Vec2, start: number, strictlyIn: (t: Triangle, p: Vec2) => boolean): number {
  const P = mesh.points;
  let at = start < mesh.tris.length ? start : 0;
  for (let step = 0; step < 4 * mesh.tris.length + 10; step++) {
    const t = mesh.tris[at];
    let next: number | undefined;
    let outside = false;
    for (let e = 0; e < 3; e++) {
      const a = t[e];
      const b = t[(e + 1) % 3];
      if (turn(P[a], P[b], p) < 0) {
        next = mesh.across(b, a);
        outside = next === undefined;
        break;
      }
    }
    if (outside) break;
    if (next === undefined) return strictlyIn(t, p) ? at : -1;
    at = next;
  }
  return mesh.tris.findIndex((t) => strictlyIn(t, p));
}

/** The first and second derivatives of a curve with respect to its parameter. */
function curveDerivatives(curve: StepCurve, t: number): [Vec3, Vec3] {
  switch (curve.kind) {
    case "line":
      return [curve.direction, scale(curve.direction, 0)];
    case "circle":
    case "ellipse": {
      const p = curve.placement;
      const a = curve.kind === "circle" ? curve.radius : curve.major;
      const b = curve.kind === "circle" ? curve.radius : curve.minor;
      const [c, s] = [Math.cos(t), Math.sin(t)];
      return [
        add(scale(p.x, -a * s), scale(p.y, b * c)),
        add(scale(p.x, -a * c), scale(p.y, -b * s)),
      ];
    }
    case "bspline": {
      const jet = derivativesAtUnchecked(curve.curve, t);
      return [jet.first, jet.second];
    }
  }
}
