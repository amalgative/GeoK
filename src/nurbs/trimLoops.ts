import { num, ok, refuse, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import { v2, type Vec2 } from "../core/vec";
import { loopArea, type Edge, type Loop } from "../area/area";
import { surfaceDomain, type NurbsSurface } from "./surface";

/**
 * The two regions a curve cuts a patch's domain into.
 *
 * ⚠⚠ **Both, and the caller chooses — because "which side is kept" is not
 * visible here.** A section curve divides a patch into two faces, and which one
 * is solid depends on the boolean being performed, not on the geometry. Deciding
 * it in this function would put a face on the wrong side of a cut silently,
 * which is the failure a refusal exists to prevent; the same reasoning that makes
 * `adjoiningEdges` report every match rather than pick one.
 *
 * ⚠ Their parameter areas must sum to the domain rectangle's — an exact
 * invariant, and the test this file is really written against.
 */
export interface TrimLoops {
  readonly loops: readonly [Loop, Loop];
  /** `|area|` in PARAMETER space, which is not an area on the surface. */
  readonly areas: readonly [number, number];
}

type Side = "vLo" | "uHi" | "vHi" | "uLo";

interface Rect {
  readonly uLo: number;
  readonly uHi: number;
  readonly vLo: number;
  readonly vHi: number;
}

/**
 * Which side of the domain rectangle a parameter lies on, by EXACT equality.
 *
 * ⚠⚠⚠ **No tolerance, and that is not an optimisation.** `trimmed.ts` is
 * emphatic that a `(u,v)` distance is not a distance on the surface — on a
 * cylinder `u` is radians and `v` is millimetres — so a parameter-space
 * tolerance is not the caller's and must never be treated as one. Every test
 * here has to be exact or combinatorial.
 *
 * ⚠ It can be exact because the tracer clamps: measured on a cone patch, a
 * `patchBoundary` end returns `v === domain.v[1]` as **bit-true**, not close.
 * Verified before this function was written, because had it been merely close
 * the whole approach would have needed a tolerance nobody could justify.
 *
 * ⚠ A corner lies on two sides. The order below decides, deterministically, and
 * the walk is correct either way — a corner is where two sides meet, so starting
 * the walk from either gives the same perimeter position.
 */
function sideOf(p: Vec2, r: Rect): Side | null {
  if (p.y === r.vLo && p.x >= r.uLo && p.x <= r.uHi) return "vLo";
  if (p.x === r.uHi && p.y >= r.vLo && p.y <= r.vHi) return "uHi";
  if (p.y === r.vHi && p.x >= r.uLo && p.x <= r.uHi) return "vHi";
  if (p.x === r.uLo && p.y >= r.vLo && p.y <= r.vHi) return "uLo";
  return null;
}

/**
 * How far around the rectangle a boundary point sits, counter-clockwise from
 * `(uLo, vLo)`.
 *
 * ⚠ Counter-clockwise in PARAMETER space, which need not be counter-clockwise on
 * the surface — a patch may be parameterised either way round, and whether the
 * loops come out positively or negatively oriented is the caller's to fix with
 * `sameSense`. `TrimLoops` reports `|area|` for that reason.
 */
function perimeterAt(p: Vec2, side: Side, r: Rect): number {
  const du = r.uHi - r.uLo;
  const dv = r.vHi - r.vLo;
  switch (side) {
    case "vLo":
      return p.x - r.uLo;
    case "uHi":
      return du + (p.y - r.vLo);
    case "vHi":
      return du + dv + (r.uHi - p.x);
    case "uLo":
      return 2 * du + dv + (r.vHi - p.y);
  }
}

/** The point at a perimeter position. */
function pointAtPerimeter(s: number, r: Rect): Vec2 {
  const du = r.uHi - r.uLo;
  const dv = r.vHi - r.vLo;
  if (s <= du) return v2(r.uLo + s, r.vLo);
  if (s <= du + dv) return v2(r.uHi, r.vLo + (s - du));
  if (s <= 2 * du + dv) return v2(r.uHi - (s - du - dv), r.vHi);
  return v2(r.uLo, r.vHi - (s - 2 * du - dv));
}

/**
 * The line edges of the counter-clockwise walk along the domain boundary from
 * one point to another, passing through whatever corners lie between.
 *
 * ⚠ Corners are emitted as vertices rather than skipped, because a `Loop` is
 * closed by ADJACENCY: an edge from one side to another that cut the corner
 * would be a chord across the domain and not a boundary at all.
 */
function boundaryWalk(from: Vec2, to: Vec2, r: Rect): Edge[] {
  const du = r.uHi - r.uLo;
  const dv = r.vHi - r.vLo;
  const perimeter = 2 * (du + dv);
  const sideFrom = sideOf(from, r);
  const sideTo = sideOf(to, r);
  if (sideFrom === null || sideTo === null) return [];
  const s0 = perimeterAt(from, sideFrom, r);
  const s1 = perimeterAt(to, sideTo, r);
  const span = (s1 - s0 + perimeter) % perimeter;

  const corners: { readonly along: number; readonly at: Vec2 }[] = [];
  for (const c of [0, du, du + dv, 2 * du + dv]) {
    const along = (c - s0 + perimeter) % perimeter;
    // ⚠ Strictly between: a corner AT either end is already a vertex of the
    // loop, and emitting it twice would put a zero-length edge in the chain.
    if (along > 0 && along < span) corners.push({ along, at: pointAtPerimeter(c, r) });
  }
  const ordered = corners.sort((a, b) => a.along - b.along).map((c) => c.at);

  const edges: Edge[] = [];
  let at = from;
  for (const corner of ordered) {
    edges.push({ kind: "line", from: at, to: corner });
    at = corner;
  }
  edges.push({ kind: "line", from: at, to });
  return edges;
}

/** A polyline as line edges, in order. */
const polyline = (pts: readonly Vec2[]): Edge[] => {
  const edges: Edge[] = [];
  for (let i = 0; i + 1 < pts.length; i++) edges.push({ kind: "line", from: pts[i], to: pts[i + 1] });
  return edges;
};

/**
 * The two trim loops a boundary-to-boundary curve cuts a patch into.
 *
 * ⚠⚠ Both ends must lie ON the domain boundary, which is what a `patchBoundary`
 * stop means. A curve that ends inside the patch does not divide it, and a
 * closed curve is a hole rather than a cut — both are refused here rather than
 * handled wrongly.
 */
export function trimLoopsFromCurve(
  patch: NurbsSurface,
  curve: readonly Vec2[],
  _tol: Tolerance,
): Result<TrimLoops> {
  if (curve.length < 2) {
    return refuse("geometry.refuse.tooFewControlPoints", { count: num(curve.length) });
  }
  const d = surfaceDomain(patch);
  const r: Rect = { uLo: d.u[0], uHi: d.u[1], vLo: d.v[0], vHi: d.v[1] };
  const start = curve[0];
  const end = curve[curve.length - 1];
  if (sideOf(start, r) === null || sideOf(end, r) === null) {
    return refuse("geometry.refuse.parameterOutsideDomain", {
      u: num(sideOf(start, r) === null ? start.x : end.x),
      v: num(sideOf(start, r) === null ? start.y : end.y),
    });
  }

  const forward = polyline(curve);
  const backward = polyline([...curve].reverse());
  const loopA: Loop = { edges: [...forward, ...boundaryWalk(end, start, r)] };
  const loopB: Loop = { edges: [...backward, ...boundaryWalk(start, end, r)] };
  return ok({
    loops: [loopA, loopB],
    areas: [Math.abs(loopArea(loopA)), Math.abs(loopArea(loopB))],
  });
}
