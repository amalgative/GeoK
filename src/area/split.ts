import type { Tolerance } from "../core/tolerance";
import { v2, type Vec2 } from "../core/vec";
import { edgeEnd, edgeStart, type Area, type Edge, type Loop } from "./area";
import { intersectEdges } from "./intersect";

/**
 * Cutting boundaries at their crossings, and asking which side of an area a
 * point is on. The two questions every area boolean is made of.
 */

/** Where an angle falls along an arc, as a fraction of its signed sweep. */
function arcParamPublic(e: Extract<Edge, { kind: "arc" }>, angle: number, slack: number): number | null {
  const span = e.to - e.from;
  if (Math.abs(span) <= slack) return null;
  let d = (angle - e.from) % (2 * Math.PI);
  if (span > 0 && d < 0) d += 2 * Math.PI;
  if (span < 0 && d > 0) d -= 2 * Math.PI;
  const t = d / span;
  return t < -slack || t > 1 + slack ? null : Math.min(1, Math.max(0, t));
}

/** The point at parameter `t` along an edge, 0 at its start and 1 at its end. */
export function pointAt(e: Edge, t: number): Vec2 {
  if (e.kind === "line") {
    return v2(e.from.x + t * (e.to.x - e.from.x), e.from.y + t * (e.to.y - e.from.y));
  }
  const a = e.from + t * (e.to - e.from);
  return v2(e.centre.x + e.radius * Math.cos(a), e.centre.y + e.radius * Math.sin(a));
}

/** The piece of `e` between two parameters. Arcs keep their centre and radius. */
export function subEdge(e: Edge, t0: number, t1: number): Edge {
  if (e.kind === "line") return { kind: "line", from: pointAt(e, t0), to: pointAt(e, t1) };
  // ⚠ The new angles are interpolated along the SIGNED sweep, so a clockwise
  // arc stays clockwise. Recomputing them with `atan2` of the endpoints would
  // lose that — the same arc traversed the other way is a different edge, and
  // a boolean that loses direction stitches a loop inside out.
  return {
    kind: "arc",
    centre: e.centre,
    radius: e.radius,
    from: e.from + t0 * (e.to - e.from),
    to: e.from + t1 * (e.to - e.from),
  };
}

/** An edge traversed the other way. */
export function reverseEdge(e: Edge): Edge {
  return e.kind === "line"
    ? { kind: "line", from: e.to, to: e.from }
    : { kind: "arc", centre: e.centre, radius: e.radius, from: e.to, to: e.from };
}

/**
 * Every edge of `loop`, cut wherever anything in `against` crosses it.
 *
 * ⚠⚠ Cuts are collected for the WHOLE loop before any edge is divided. Cutting
 * as each crossing is found would renumber the edges underneath the search, and
 * the second crossing on an edge would be measured against a piece rather than
 * the original — parameters that no longer mean what they did when computed.
 */
export function splitLoop(loop: Loop, against: readonly Loop[], tol: Tolerance): Edge[] {
  const out: Edge[] = [];
  for (const e of loop.edges) {
    const cuts: number[] = [];
    for (const other of against) {
      for (const f of other.edges) {
        for (const c of intersectEdges(e, f, tol)) cuts.push(c.ta);
      }
    }
    // ⚠ A cut at 0 or 1 is where the edge already ends; splitting there makes a
    // zero-length piece, which is precisely what `normaliseLoop` exists to say
    // never enters a sweep.
    const rel = tol.modelling / Math.max(edgeLength(e), tol.modelling);
    const sorted = [...new Set(cuts.filter((t) => t > rel && t < 1 - rel))].sort((a, b) => a - b);
    let prev = 0;
    for (const t of sorted) {
      if (t - prev > rel) out.push(subEdge(e, prev, t));
      prev = t;
    }
    if (1 - prev > rel) out.push(subEdge(e, prev, 1));
  }
  return out;
}

export function edgeLength(e: Edge): number {
  if (e.kind === "line") {
    return Math.hypot(e.to.x - e.from.x, e.to.y - e.from.y);
  }
  return Math.abs(e.radius * (e.to - e.from));
}

/**
 * Is `p` inside `area`?
 *
 * Ray casting: count how often a ray from `p` crosses the boundary. Odd is
 * inside. Holes need no special case — a hole's boundary is crossed too, and
 * that is exactly what flips the parity back.
 *
 * ⚠⚠ **The ray direction is CHOSEN, not fixed.** A horizontal ray through a
 * vertex counts that vertex twice or not at all depending on which way the two
 * edges leave it, and a ray tangent to an arc grazes it ambiguously. Both are
 * common rather than exotic: an axis-aligned rectangle has four vertices on two
 * horizontal lines. So several directions are tried and the first CLEAN one is
 * used — clean meaning no crossing landed near an edge's end and none was
 * tangential. Rotating the ray is exact; nudging the point would move the
 * question being asked.
 */
/**
 * ⚠⚠ How far `p` is from an area's boundary. The third answer that
 * `containsPoint` cannot give.
 *
 * A fragment lying exactly ALONG the other area's boundary is neither inside
 * nor outside it, and asking a ray-caster is asking a question with no answer:
 * the parity depends on which side of the line the floating-point error lands.
 * Shared edges are not exotic — two rooms sharing a wall, a hatch abutting its
 * own boundary — and two of the adversarial cases are exactly this.
 */
export function distanceToBoundary(area: Area, p: Vec2, tol: Tolerance): number {
  let best = Number.POSITIVE_INFINITY;
  for (const loop of [area.outer, ...area.holes]) {
    for (const e of loop.edges) {
      if (e.kind === "line") {
        const dx = e.to.x - e.from.x;
        const dy = e.to.y - e.from.y;
        const len2 = dx * dx + dy * dy;
        const t = len2 <= 0 ? 0 : Math.min(1, Math.max(0, ((p.x - e.from.x) * dx + (p.y - e.from.y) * dy) / len2));
        best = Math.min(best, Math.hypot(p.x - (e.from.x + t * dx), p.y - (e.from.y + t * dy)));
      } else {
        const d = Math.hypot(p.x - e.centre.x, p.y - e.centre.y);
        const ang = Math.atan2(p.y - e.centre.y, p.x - e.centre.x);
        // ⚠ Only if the foot of the perpendicular is ON the arc; otherwise the
        // nearest point is an end, and using the radial distance anyway would
        // report a point beyond the arc's end as lying on it.
        const onSweep = arcParamPublic(e, ang, tol.modelling / Math.max(e.radius, tol.modelling));
        if (onSweep !== null) best = Math.min(best, Math.abs(d - e.radius));
        for (const t of [0, 1]) {
          const q = pointAt(e, t);
          best = Math.min(best, Math.hypot(p.x - q.x, p.y - q.y));
        }
      }
    }
  }
  return best;
}

/** Inside, outside, or lying along the boundary. */
export type Side = "in" | "out" | "on";

export function classify(area: Area, p: Vec2, tol: Tolerance): Side {
  // ⚠ `on` is tested FIRST. A point on the boundary is also, to a ray-caster,
  // arbitrarily inside or outside; asking that question first would give a
  // confident answer to an ambiguous case.
  if (distanceToBoundary(area, p, tol) <= tol.modelling * 10) return "on";
  return containsPoint(area, p, tol) ? "in" : "out";
}

export function containsPoint(area: Area, p: Vec2, tol: Tolerance): boolean {
  const loops = [area.outer, ...area.holes];
  let reach = tol.modelling;
  for (const loop of loops) {
    for (const e of loop.edges) {
      const a = edgeStart(e);
      const b = edgeEnd(e);
      reach = Math.max(reach, Math.hypot(a.x - p.x, a.y - p.y), Math.hypot(b.x - p.x, b.y - p.y));
      if (e.kind === "arc") reach = Math.max(reach, Math.hypot(e.centre.x - p.x, e.centre.y - p.y) + e.radius);
    }
  }
  reach = reach * 2 + 1;

  // ⚠ Irrational-ish angles, so a ray is unlikely to run along an axis-aligned
  // edge or through a lattice of vertices. Fixed and ordered, because a random
  // direction would make a failing case unreproducible.
  const angles = [0.4636476, 1.1071487, 2.0344439, 2.6779450, 0.2449787, 1.8925469, 3.0172377];
  for (const angle of angles) {
    const ray: Edge = {
      kind: "line",
      from: p,
      to: v2(p.x + reach * Math.cos(angle), p.y + reach * Math.sin(angle)),
    };
    let crossings = 0;
    let clean = true;
    for (const loop of loops) {
      for (const e of loop.edges) {
        for (const c of intersectEdges(ray, e, tol)) {
          // ⚠ Ambiguous hits disqualify the whole DIRECTION rather than being
          // skipped. Skipping one is a silent miscount; trying again is not.
          // ⚠ The slack is the caller's tolerance as a fraction of the
          // edge it applies to, not a constant. A hit "at an end" means within
          // the modelling tolerance of one, and that is a length.
          const endSlack = tol.modelling / Math.max(edgeLength(e), tol.modelling);
          if (c.tangential || c.tb <= endSlack || c.tb >= 1 - endSlack || c.ta <= endSlack) {
            clean = false;
          }
          crossings++;
        }
      }
      if (!clean) break;
    }
    if (clean) return crossings % 2 === 1;
  }
  // ⚠ Every direction was ambiguous. Rather than guess, fall back to the
  // winding integral, which has no ray and therefore no vertex to hit.
  return windingContains(loops, p);
}

/**
 * The fallback: total turning of the boundary as seen from `p`.
 *
 * ⚠ Non-zero winding means inside. This never hits a vertex ambiguously —
 * every edge contributes a continuous angle — but it costs more and loses
 * exactness near the boundary, which is why it is second rather than first.
 */
/**
 * ⚠⚠ **Exported ONLY so it can be tested, and that is a statement about its
 * reachability rather than a convenience.**
 *
 * `containsPoint` falls through to this when a ray is unclean, and it tries
 * SEVEN fixed irrational-ish angles first. A point where all seven hit a vertex
 * is essentially unconstructible — which is the design working, and which means
 * this branch cannot be reached from the public path to test it.
 *
 * ⚠ A mutant proved that: breaking this function killed **nothing**, because
 * `containsPoint` never gets here in the suite. The first version of
 * `winding.test.ts` tested a REIMPLEMENTATION of the rule and would have gone
 * on passing while the real one was wrong — the same "a test that exercises a
 * different guard" shape found in the fillet cap earlier this week.
 */
export function windingContains(loops: readonly Loop[], p: Vec2): boolean {
  /**
   * ⚠⚠ **Counted PER LOOP and combined by parity, not summed across all of
   * them — because summing makes the answer depend on hole WINDING and the
   * ray-casting path above does not.**
   *
   * The previous version added the turning of every loop into one total and
   * asked `|total| > π`. For a point inside a hole wound the SAME way as its
   * outer boundary that is `2π + 2π = 4π` — **inside, and wrong.** Measured:
   *
   *     counter-wound hole   total 0.00π   -> outside   (right)
   *     co-wound hole        total 4.00π   -> INSIDE    (wrong)
   *
   * ⚠ Nothing required holes to be counter-wound. `areaOf` takes both loops
   * with `Math.abs`, the ray-casting path is pure even-odd, and the Draft
   * adapter preserves whatever winding a drafter's region happens to carry. So
   * one rarely-taken branch imposed a convention no other part of the system
   * knew about — and it is reached exactly when a ray hits a vertex, which is
   * not correlated with anything a caller can see.
   *
   * ⚠⚠ Found by auditing Draft's side of the seam for correspondence errors.
   * **The defect was on this side**, and it was invisible from Draft because
   * Draft is self-consistent and invisible from here because the common path
   * is right.
   */
  let inside = 0;
  for (const loop of loops) {
    let total = 0;
    for (const e of loop.edges) {
      // Arcs are summed in a few steps; a straight chord between them would
      // misjudge a point close to a strongly curved edge.
      const steps = e.kind === "line" ? 1 : Math.max(2, Math.ceil(Math.abs(e.to - e.from) / 0.4));
      for (let i = 0; i < steps; i++) {
        const a = pointAt(e, i / steps);
        const b = pointAt(e, (i + 1) / steps);
        let d = Math.atan2(b.y - p.y, b.x - p.x) - Math.atan2(a.y - p.y, a.x - p.x);
        while (d > Math.PI) d -= 2 * Math.PI;
        while (d < -Math.PI) d += 2 * Math.PI;
        total += d;
      }
    }
    if (Math.abs(total) > Math.PI) inside++;
  }
  // ⚠ Even-odd across loops, which is what the ray-casting path computes: a
  // point inside the outer and inside one hole is in TWO loops, so out.
  return inside % 2 === 1;
}

/**
 * The unit tangent of the boundary edge nearest `p`, or `null` if none is
 * within tolerance.
 *
 * ⚠⚠ This is what decides a shared wall. Two areas whose boundaries coincide
 * along a stretch are in one of two completely different situations, and the
 * geometry alone cannot tell them apart: if the boundaries run the SAME way the
 * interiors are on the same side and the areas overlap; if they run OPPOSITE
 * the areas abut, meeting along the wall and lying on either side of it.
 *
 * Union of overlapping areas keeps the wall; union of abutting areas must DROP
 * it, because it is interior to the result. Same edge, same coordinates,
 * opposite answer. Nothing but direction distinguishes them.
 */
export function boundaryTangentAt(area: Area, p: Vec2, tol: Tolerance): Vec2 | null {
  let best = tol.modelling * 10;
  let tangent: Vec2 | null = null;
  for (const loop of [area.outer, ...area.holes]) {
    for (const e of loop.edges) {
      /**
       * ⚠⚠ The NEAREST POINT on the edge, not the nearest of a few samples.
       *
       * The first version sampled a line at its two endpoints only, so a point
       * halfway along a coincident wall was 5 units from every sample and the
       * lookup returned null. The caller then fell back to "assume overlapping",
       * kept a wall that should have been dropped, and every shared-edge case
       * came back as an unclosable chain — a wrong answer arriving as a refusal,
       * which is the only reason it was not silently wrong instead.
       */
      let t: number;
      if (e.kind === "line") {
        const dx = e.to.x - e.from.x;
        const dy = e.to.y - e.from.y;
        const len2 = dx * dx + dy * dy;
        t = len2 <= 0 ? 0 : Math.min(1, Math.max(0, ((p.x - e.from.x) * dx + (p.y - e.from.y) * dy) / len2));
      } else {
        const ang = Math.atan2(p.y - e.centre.y, p.x - e.centre.x);
        const on = arcParamPublic(e, ang, tol.modelling / Math.max(e.radius, tol.modelling));
        // Outside the sweep the nearest point is whichever end is closer.
        t = on ?? (Math.hypot(p.x - pointAt(e, 0).x, p.y - pointAt(e, 0).y)
                 <= Math.hypot(p.x - pointAt(e, 1).x, p.y - pointAt(e, 1).y) ? 0 : 1);
      }
      const q = pointAt(e, t);
      const d = Math.hypot(q.x - p.x, q.y - p.y);
      if (d >= best) continue;
      best = d;
      tangent = tangentOf(e, t);
    }
  }
  return tangent;
}

/** The unit tangent of an edge at parameter `t`. */
export function tangentOf(e: Edge, t: number, step = 1 / 1024): Vec2 | null {
  // ⚠ A FRACTION of the edge, not an absolute parameter step: 1e-6 of a
  // 10-metre edge and of a 1-micron edge are different questions, and the
  // second one lands inside floating-point noise.
  const a = pointAt(e, Math.max(0, t - step));
  const b = pointAt(e, Math.min(1, t + step));
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  return len > 0 ? v2((b.x - a.x) / len, (b.y - a.y) / len) : null;
}

/** An edge moved by `d`. Radius and angles are unchanged; only position moves. */
export function shiftEdge(e: Edge, dx: number, dy: number): Edge {
  return e.kind === "line"
    ? { kind: "line", from: v2(e.from.x + dx, e.from.y + dy), to: v2(e.to.x + dx, e.to.y + dy) }
    : { kind: "arc", centre: v2(e.centre.x + dx, e.centre.y + dy), radius: e.radius, from: e.from, to: e.to };
}

/**
 * The corner of the box containing everything, or `null` for an empty input.
 *
 * ⚠ The BOX corner rather than a centroid: it is exact, needs no division, and
 * two operands sharing it get identical shifts. A centroid would differ in the
 * last bits between the two calls that must agree.
 */
export function boundsOf(areas: readonly Area[]): { x: number; y: number } | null {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let any = false;
  for (const a of areas) {
    for (const loop of [a.outer, ...a.holes]) {
      for (const e of loop.edges) {
        any = true;
        for (const p of [edgeStart(e), edgeEnd(e)]) {
          minX = Math.min(minX, p.x);
          minY = Math.min(minY, p.y);
        }
        if (e.kind === "arc") {
          minX = Math.min(minX, e.centre.x - e.radius);
          minY = Math.min(minY, e.centre.y - e.radius);
        }
      }
    }
  }
  return any && Number.isFinite(minX) && Number.isFinite(minY) ? { x: minX, y: minY } : null;
}
