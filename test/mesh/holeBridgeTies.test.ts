import { describe, expect, it } from "vitest";

import { v2, type Vec2 } from "../../src/core/vec";
import { triangulate } from "../../src/mesh/triangulate";

/**
 * ⚠⚠⚠ **Holes in ROWS: two ways a bridge could be placed wrongly, both found
 * on real plates, both refused as `polygonNotSimple` with every ring simple.**
 *
 * Measured 2026-09-23 on a foreign corpus:
 * `2230_Extruded_aluminum_box_94mm.step` (two faces, four holes each),
 * `brick_thick_single_hole.stp`, `brick_thin.stp` (two faces) and
 * `motor.stp` — plates of equal holes set out on a grid. No ring crossed
 * itself or another; the triangulator refused, and each refusal withheld the
 * whole body. Those files are measurement material, so these are the same
 * arrangements BUILT here from regular polygons.
 *
 * 1. **A column**: holes one above another share their rightmost `x`, so each
 *    one's nearest visible vertex is the previous hole's bridge end — which the
 *    ring then holds TWICE, and only one copy faces the new hole.
 * 2. **A tie on the right**: a polygon with a vertical chord on its right has
 *    two rightmost vertices, and a candidate straight below runs the bridge
 *    along that chord.
 */
const polygon = (cx: number, cy: number, r: number, n: number, phase: number): Vec2[] => {
  const out: Vec2[] = [];
  // Clockwise, as a hole is written; `triangulate` normalises either way.
  for (let k = 0; k < n; k++) {
    const a = phase - (2 * Math.PI * k) / n;
    out.push(v2(cx + r * Math.cos(a), cy + r * Math.sin(a)));
  }
  return out;
};
const rectangle = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  v2(x0, y0),
  v2(x1, y0),
  v2(x1, y1),
  v2(x0, y1),
];

/** Twice the signed area of a triangle, from its corners. */
const area2 = (a: Vec2, b: Vec2, c: Vec2): number =>
  (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

/** Triangulate, and check the triangles tile outer-minus-holes exactly. */
function tiles(outer: Vec2[], holes: Vec2[][]): void {
  const r = triangulate(outer, holes);
  if (!r.ok) throw new Error(`${r.refusal.key} ${JSON.stringify(r.refusal.params)}`);
  const points = [...outer, ...holes.flat()];
  const ringArea = (ring: Vec2[]): number => {
    let s = 0;
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i];
      const q = ring[(i + 1) % ring.length];
      s += p.x * q.y - q.x * p.y;
    }
    return Math.abs(s) / 2;
  };
  const want = ringArea(outer) - holes.reduce((t, h) => t + ringArea(h), 0);
  let got = 0;
  for (const [a, b, c] of r.value) {
    const s = area2(points[a], points[b], points[c]);
    // Every triangle wound the same way: none folded over another.
    expect(s).toBeGreaterThanOrEqual(0);
    got += s / 2;
  }
  expect(Math.abs(got - want) / want).toBeLessThan(1e-12);
}

describe("⚠⚠⚠ bridging holes set out in rows", () => {
  it("⚠⚠ a COLUMN of holes sharing their rightmost x", () => {
    // Sixteen-gons with a vertex at angle 0, so each rightmost vertex is
    // unique and all four are at x = 6.
    const holes = [5, 15, 25, 35].map((y) => polygon(5, y, 1, 16, 0));
    tiles(rectangle(0, 0, 10, 40), holes);
  });

  it("⚠⚠ holes whose rightmost vertices TIE, one pair above another", () => {
    // Twelve-gons at 15° + 30°k: two vertices at ±15°, equal x, so the right
    // side is a vertical chord. Left and right pairs far apart, so each left
    // hole's nearest candidate is the other left hole, straight below.
    const holes = [
      [20, 5],
      [20, -5],
      [-20, -5],
      [-20, 5],
    ].map(([x, y]) => polygon(x, y, 1.5, 12, Math.PI / 12));
    tiles(rectangle(-30, -10, 30, 10), holes);
  });

  it("⚠ and a single hole is unchanged", () => {
    tiles(rectangle(0, 0, 10, 10), [polygon(5, 5, 1, 12, Math.PI / 12)]);
  });
});
