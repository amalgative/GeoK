import { v2, type Vec2 } from "../core/vec";
import type { Edge } from "./area";

/**
 * The seam with Draft's REGION. A polyline vertex carries a **bulge**,
 * and this is the only place in the kernel that knows what one is.
 *
 * ⚠⚠ **`Bulge` is branded, and the marker names the CONVENTION rather than the
 * concept.** Draft's session made this point and it is the whole value of the
 * type: a marker reading `"bulge"` would happily accept a `tan(θ/2)` value from
 * anyone else who also called theirs a bulge — type-checked and numerically
 * wrong, which is worse than no brand at all because it reads as verified.
 *
 * ⚠⚠ **`tan(sweep / 4)`. Not `/2`.** Quoted from Draft's `arc.ts:195`, not
 * recited from memory: *"The bulge factor is `tan(sweep / 4)`: zero is a
 * straight segment, ±1 is a semicircle."*
 *
 * This is the `an-adjacent-quantity-is-not-the-quantity` family in its purest
 * form. `tan(θ/4)`, `tan(θ/2)` and `θ/2` are all dimensionless, all agree at
 * zero, and **diverge smoothly** — so the wrong one gives arcs subtly the wrong
 * size everywhere and exactly right on every straight segment. A fixture set of
 * rectangles cannot tell them apart. The tests therefore use sweeps where the
 * three disagree by more than any tolerance could hide.
 *
 * ⚠ Coordinates are deliberately NOT branded. A 2D transposition is a mirror
 * about the diagonal and is usually visible; a wrong bulge convention is
 * invisible. Booleans compute intersections constantly and arithmetic on a
 * branded number decays to `number`, so branding x and y would mean a cast on
 * nearly every line — and a cast is where the safety leaks back out. One brand
 * kept beats three cast around.
 */
export type Bulge = number & { readonly __unit: "tan-quarter-sweep" };

/** The sweep a bulge encodes, signed: positive runs `p1 → p2` counter-clockwise. */
export const sweepOf = (b: Bulge): number => 4 * Math.atan(b);

/**
 * A polyline vertex as Draft spells it: a point, and how the segment LEAVING it
 * bends on the way to the next vertex.
 *
 * ⚠ The bulge belongs to the segment that STARTS here, not the one that ends
 * here. An off-by-one in that association rotates every arc in the loop by one
 * position — closed, right edge count, wrong shape.
 */
export interface PolyVertex {
  readonly x: number;
  readonly y: number;
  readonly bulge: Bulge;
}

/**
 * One polyline segment as a kernel `Edge`.
 *
 * ⚠ A zero bulge is a LINE, not a degenerate arc, and Draft's reader says the
 * same: *"callers must treat that as a line, not as a degenerate arc."* An arc
 * of zero sweep has an infinite radius, and every formula below divides by
 * `sin(sweep/2)`.
 */
export function edgeFromBulge(p1: Vec2, p2: Vec2, bulge: Bulge, tol: number): Edge {
  const chord = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  if (Math.abs(bulge) <= tol || chord <= tol) return { kind: "line", from: p1, to: p2 };

  const sweep = 4 * Math.atan(bulge);
  const half = sweep / 2;
  // ⚠ Both `radius` and `cos(half)` carry sign here. That is what puts the
  // centre on the correct side for a reflex arc (|bulge| > 1) without a
  // special case — and a special case is where the reflex quadrants get lost.
  const radius = chord / (2 * Math.sin(half));
  const apothem = radius * Math.cos(half);

  const ux = (p2.x - p1.x) / chord;
  const uy = (p2.y - p1.y) / chord;
  // The LEFT normal of p1→p2. ⚠ Which normal is correct is NOT asserted here
  // from first principles — it is checked against Draft's own `bulgeToArc` in
  // test/area/bulge.oracle.test.ts. Deriving it and believing the derivation is
  // exactly how a mirrored arc ships: closed, right length, wrong shape.
  const centre = v2(
    (p1.x + p2.x) / 2 - uy * apothem,
    (p1.y + p2.y) / 2 + ux * apothem,
  );

  /**
   * ⚠⚠ **`to` is `from + sweep`, NOT `atan2` of the endpoint.**
   *
   * This was two `atan2` calls, and it was wrong for every reflex arc —
   * measured, not suspected: a square of side 10 with a 1.5 bulge encloses
   * 168.09 and this returned 75.91. Nine of twenty-two inputs.
   *
   * `Edge` says *"counter-clockwise is increasing, and the sign carries the
   * direction"*, but `atan2` returns a value in (−π, π] describing POSITION.
   * The signed sweep was computed three lines above and then thrown away, so
   * the traversal always took the short way round:
   *
   *   |b| < 1  the centre falls on opposite sides for opposite signs, so the
   *            raw angles happened to order correctly — coincidence, not
   *            mechanism, and it is what made the bug invisible for a day.
   *   |b| = 1  the apothem is ZERO, so both signs share a centre and `+1` and
   *            `−1` produced an identical Edge, byte for byte.
   *   |b| > 1  the arc is reflex and must go the LONG way; raw atan2 can only
   *            ever describe the short one, so it drew the minor arc where the
   *            major one belonged. Closed, plausible size, wrong shape.
   *
   * ⚠ The comment above about the centre is still true and is exactly what
   * misled: the CENTRE is right for reflex arcs. The traversal was not, and
   * the centre being right is what made it look handled.
   */
  const from = Math.atan2(p1.y - centre.y, p1.x - centre.x);
  const to = from + sweep;
  // ⚠ Travelling the signed sweep from p1 must land on p2. Asserted rather
  // than assumed, because "from + sweep reaches the far end" is precisely the
  // kind of thing that reads as obvious and is how this went wrong once.
  const landed = v2(centre.x + Math.abs(radius) * Math.cos(to), centre.y + Math.abs(radius) * Math.sin(to));
  // ⚠ The bound is the CALLER's tolerance scaled by the radius, not a
  // constant. An arc of radius 10 000 and one of radius 0.01 do not land
  // equally close in absolute terms, and a fixed epsilon would refuse the
  // first or wave through the second.
  if (Math.hypot(landed.x - p2.x, landed.y - p2.y) > tol * Math.max(Math.abs(radius), 1)) {
    return { kind: "line", from: p1, to: p2 };
  }
  return { kind: "arc", centre, radius: Math.abs(radius), from, to };
}

/**
 * The inverse, for handing a result back to Draft.
 *
 * `ccw` states whether the traversal `p1 → p2` runs counter-clockwise, which
 * the caller knows from the edge's stored direction.
 */
export function bulgeOfArc(centre: Vec2, p1: Vec2, p2: Vec2, ccw: boolean): Bulge {
  const a1 = Math.atan2(p1.y - centre.y, p1.x - centre.x);
  const a2 = Math.atan2(p2.y - centre.y, p2.x - centre.x);
  const wrap = (a: number): number => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const sweep = ccw ? wrap(a2 - a1) : -wrap(a1 - a2);
  return Math.tan(sweep / 4) as Bulge;
}
