import type { Vec2 } from "../core/vec";

/**
 * Closed areas bounded by lines and circular ARCS — T7.
 *
 * ⚠⚠ **Arcs, never a polygon approximation.** Draft spent a week making circles
 * arriving through DXF stay circles; a boolean that tessellates undoes that
 * PERMANENTLY, because the loss lands in the geometry rather than in the loss
 * channel and travels back out through the DXF to whoever the drawing was sent
 * to. Arc–line and arc–arc intersection are closed form; the hard part of an
 * area boolean is degeneracy, and that is identical either way.
 */

/** One piece of a loop: a straight run, or an arc of a circle. */
export type Edge =
  | { readonly kind: "line"; readonly from: Vec2; readonly to: Vec2 }
  | {
      readonly kind: "arc";
      readonly centre: Vec2;
      readonly radius: number;
      /** Signed: counter-clockwise is increasing, and the sign carries the direction. */
      readonly from: number;
      readonly to: number;
    };

/**
 * A closed chain of edges, each starting where the last ended.
 *
 * ⚠ The chain is closed by ADJACENCY, not by a flag: the last edge's end is the
 * first edge's start. A loop that does not close is not a loop, and saying so
 * is a refusal rather than something to repair.
 */
export interface Loop {
  readonly edges: readonly Edge[];
}

/**
 * An outer boundary and the holes inside it.
 *
 * ⚠ Draft's shape, not this package's preference: Draft's REGION is an area
 * with holes, and the boolean has to return the same thing it takes or the
 * result cannot be fed back in.
 */
export interface Area {
  readonly outer: Loop;
  readonly holes: readonly Loop[];
}

export const AREA_OPS = ["union", "subtract", "intersect"] as const;
export type AreaOp = (typeof AREA_OPS)[number];

/** Where an edge starts and ends, whichever kind it is. */
export const edgeStart = (e: Edge): Vec2 =>
  e.kind === "line"
    ? e.from
    : { x: e.centre.x + e.radius * Math.cos(e.from), y: e.centre.y + e.radius * Math.sin(e.from) };

export const edgeEnd = (e: Edge): Vec2 =>
  e.kind === "line"
    ? e.to
    : { x: e.centre.x + e.radius * Math.cos(e.to), y: e.centre.y + e.radius * Math.sin(e.to) };

/**
 * The signed area a loop encloses — Green's theorem, exact for both kinds.
 *
 * ⚠ Positive counter-clockwise. Used to orient loops and to check a result's
 * area; a hole is the same integral with the other sign, so
 * nothing here needs to know which a loop is meant to be.
 */
export function loopArea(loop: Loop): number {
  if (loop.edges.length === 0) return 0;

  /**
   * ⚠⚠ **Measured about the loop's OWN first point, not about the origin.**
   *
   * Green's theorem is translation-invariant in exact arithmetic and is not in
   * doubles. The shoelace term multiplies two coordinates together: at 1e6
   * those products are ~1e12, and for a shape a millimetre across the answer
   * is the difference between two nearly equal huge numbers. Everything
   * cancels.
   *
   * Measured, after Draft's session swept distance from the origin — an axis
   * this repository had never tested:
   *
   *     a 1e-3 square at 1e6      ->  area 0.000, from a CORRECT 8-edge loop
   *     a 1     square at 1e9     ->  area 0.000
   *
   * ⚠ The boolean that produced those loops was right. The topology was right.
   * This function reported zero for a shape that was entirely present, which
   * made a correct union look like an empty one — and an empty result is a
   * legitimate answer elsewhere, so it could not be told apart from success.
   *
   * ⚠ A site plan on a survey grid puts every coordinate near 1e6 as a matter
   * of course. This is not an exotic input.
   */
  const o = edgeStart(loop.edges[0]);
  let total = 0;
  for (const e of loop.edges) {
    if (e.kind === "line") {
      const ax = e.from.x - o.x, ay = e.from.y - o.y;
      const bx = e.to.x - o.x, by = e.to.y - o.y;
      total += (ax * by - bx * ay) / 2;
    } else {
      const cx = e.centre.x - o.x;
      const cy = e.centre.y - o.y;
      const r = e.radius;
      const term = (a: number): number =>
        (r * (cx * Math.sin(a) - cy * Math.cos(a)) + r * r * a) / 2;
      total += term(e.to) - term(e.from);
    }
  }
  return total;
}

/** An area's own area: its outer loop less its holes, both taken positively. */
export const areaOf = (a: Area): number =>
  Math.abs(loopArea(a.outer)) - a.holes.reduce((s, h) => s + Math.abs(loopArea(h)), 0);

/**
 * A loop with its ZERO-LENGTH edges removed.
 *
 * ⚠⚠ **In Draft's real drawings 149 of 377 raw hatch-loop edges are
 * zero-length — 39%, measured by Draft's session on a real architectural drawing.** They are
 * not an edge case in this corpus; they are two-fifths of the input, and a
 * boolean handed them would be asking a sweep to order edges that have no
 * direction.
 *
 * ⚠ Dropping them is NOT an approximation and the distinction matters here,
 * because the refusal rule would otherwise require one. An edge from a point to
 * itself contributes nothing to the boundary and nothing to Green's theorem;
 * removing it changes no geometry at all. That is normalisation. Tessellating
 * an arc, by contrast, changes the shape — which is why one is done silently
 * and the other is refused.
 *
 * ⚠⚠ It is deliberately NOT a weld. Two DISTINCT points a hair apart stay two
 * points: merging those needs a distance threshold and would silently move
 * geometry, which is the thing T6 spent a week learning not to do. Only an edge
 * whose own ends coincide is dropped.
 */
export function normaliseLoop(loop: Loop, modelling: number): Loop {
  return {
    edges: loop.edges.filter((e) => {
      const a = edgeStart(e);
      const b = edgeEnd(e);
      if (e.kind === "arc") {
        // ⚠ A full circle starts and ends at the same point and is NOT empty.
        return e.radius > modelling && Math.abs(e.to - e.from) > modelling;
      }
      return Math.hypot(b.x - a.x, b.y - a.y) > modelling;
    }),
  };
}


/**
 * The index of the first edge carrying a coordinate that is not a real number,
 * or `null` if every edge is finite.
 *
 * ⚠⚠ **Checked FIRST, before anything measures.** NaN loses every comparison it
 * takes part in, so a single bad coordinate does not propagate as NaN — it
 * propagates as a WRONG ANSWER from whichever test runs first. Measured, before
 * this existed:
 *
 *     a NaN x in an area loop        -> "areaLoopNotClosed"      (gap was NaN)
 *     an Infinity y in an area loop  -> "areaLoopSelfIntersects"
 *     a NaN in an extrusion profile  -> "profileSelfIntersects"
 *
 * Every one of those refuses, so no wrong number escapes — and every one names
 * the wrong cause. The whole claim of a refusal is that the reason a refusal gives is what
 * it is worth, and "your boundary crosses itself" sends someone to redraw a
 * boundary that is fine.
 *
 * ⚠ The curve path has refused `coordinateNotFinite` since T0. This is the same
 * check, arriving late to the two paths built after it — which is what an
 * inconsistency between siblings looks like from the inside: not a decision,
 * just the older one having been written first.
 *
 * ⚠ Found by Draft's session reporting the identical mis-naming in their AREA
 * command, on a code path with no shared lineage with this one.
 */
/**
 * The index of the first edge that puts this loop beyond what the arithmetic
 * can decide — or `null` when every edge is measurable.
 *
 * ⚠⚠ **A companion to `nonFiniteEdge`, and it exists because that check cannot
 * reach this.** `nonFiniteEdge` asks whether the INPUTS are real numbers.
 * Everything here passes it: every coordinate is finite, every comparison is
 * sound. The overflow happens inside the arithmetic that runs afterwards —
 * the shoelace *multiplies* two coordinates, and the self-intersection test
 * multiplies differences of them, so both work in `extent²`.
 *
 * Measured on a plain square, with a validated instrument:
 *
 *     side 1e150   0 crossings   area 9.999999999999999e+299
 *     side 1e154   0 crossings   area 1e+308
 *     side 1e160   3 crossings   area Infinity          ⚠⚠ both wrong at once
 *
 * ⚠ Both failures begin at the same place, and it is derivable rather than
 * chosen: `extent²` stops being representable above `√Number.MAX_VALUE`, about
 * 1.34e154. So the test is simply whether `extent * extent` is finite.
 *
 * ⚠⚠ Without this the loop was refused as `areaLoopSelfIntersects`, because the
 * overflowing self-intersection test reported three crossings on a square. That
 * is a cause the geometry does not have: a drafter would go hunting a topology
 * error in a shape that is perfectly well formed. Draft hit the same defect in
 * their own area code on the same day, from the same root — a guard validated
 * on exact NaN and exact Infinity and never at the operating point, which is
 * finite arithmetic that overflows.
 */
export function unmeasurableEdge(loop: Loop): number | null {
  if (loop.edges.length === 0) return null;
  // Measured about the loop's own first point, exactly as `loopArea` does, so
  // this bounds the products that function actually forms.
  const o = edgeStart(loop.edges[0]);
  let extent = 0;
  for (let i = 0; i < loop.edges.length; i++) {
    const e = loop.edges[i];
    const reach =
      e.kind === "line"
        ? Math.max(
            Math.abs(e.from.x - o.x),
            Math.abs(e.from.y - o.y),
            Math.abs(e.to.x - o.x),
            Math.abs(e.to.y - o.y),
          )
        : Math.max(Math.abs(e.centre.x - o.x), Math.abs(e.centre.y - o.y)) + Math.abs(e.radius);
    extent = Math.max(extent, reach);
    if (!Number.isFinite(extent * extent)) return i;
  }
  return null;
}

export function nonFiniteEdge(loop: Loop): number | null {
  for (let i = 0; i < loop.edges.length; i++) {
    const e = loop.edges[i];
    const values =
      e.kind === "line"
        ? [e.from.x, e.from.y, e.to.x, e.to.y]
        : [e.centre.x, e.centre.y, e.radius, e.from, e.to];
    if (values.some((v) => !Number.isFinite(v))) return i;
  }
  return null;
}
