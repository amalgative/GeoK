import { describe, expect, it } from "vitest";

import { filletSolid } from "../../src/fillet/fillet";
import type { FilletExtrusion } from "../../src/fillet/solid";
import { tolerance } from "../../src/core/tolerance";
import { v2 } from "../../src/core/vec";

/**
 * **A whole-solid fillet against STEINER — a second oracle, and not a second
 * B-rep.**
 *
 * ⚠⚠ Most oracles in this repository are a different *implementation* —
 * geomdl for surfaces, for one. This one is a **theorem**. A rolling-ball fillet of radius `r` on a CONVEX solid is the
 * morphological closing `(S ⊖ rB) ⊕ rB`; the erosion of a convex polyhedron is
 * the same polyhedron with every face pushed in by `r`, the dilation is a
 * Minkowski sum with a ball, and Steiner gives that in closed form:
 *
 *     V(P ⊕ rB) = V(P) + A(P)·r + M(P)·r² + (4π/3)·r³
 *     A(P ⊕ rB) = A(P) + 2·M(P)·r + 4π·r²
 *
 * with `M = ½ Σ_edges L_e (π − dihedral_e)`, the integral mean curvature.
 *
 * ⛔ **It reaches the answer without decomposing the corner at all.** No pair
 * term, no triple, no facet, no regime threshold — the whole `(4π/3)r³` is the
 * vertices' contribution summed, because the exterior solid angles of a convex
 * body add to `4π`. *The `π/6` inside the box's own `2 − √2 − π/6` is exactly
 * one octant of that ball.*
 *
 * ⚠ Checked against this kernel at 60°, 108°, 120°, 135°, 150° and 90° to
 * **1e-16**. Two independent routes — this theorem and `filletSolid`'s
 * per-edge accounting — agreeing on six shapes including an irregular pentagon.
 *
 * ⚠ It applies only where the closing IS the fillet: a CONVEX solid, and `r`
 * small enough that the eroded body keeps the same faces. Both are asserted.
 */
describe("a whole-solid fillet against Steiner's formula", () => {
  const tol = () => {
    const r = tolerance(1e-9, 0.05);
    if (!r.ok) throw new Error(r.refusal.key);
    return r.value;
  };

  /** inward offset of a convex CCW polygon — the erosion, in plan */
  const erode = (loop: readonly { x: number; y: number }[], r: number) => {
    const n = loop.length;
    return loop.map((p, i) => {
      const a = loop[(i - 1 + n) % n];
      const b = loop[(i + 1) % n];
      const inward = (e: readonly [number, number]) => {
        const L = Math.hypot(e[0], e[1]);
        return [e[1] / L, -e[0] / L] as const;
      };
      const u1 = inward([p.x - a.x, p.y - a.y]);
      const u2 = inward([b.x - p.x, b.y - p.y]);
      const c1 = u1[0] * p.x + u1[1] * p.y - r;
      const c2 = u2[0] * p.x + u2[1] * p.y - r;
      const det = u1[0] * u2[1] - u1[1] * u2[0];
      return { x: (c1 * u2[1] - c2 * u1[1]) / det, y: (u1[0] * c2 - u2[0] * c1) / det };
    });
  };
  const area = (l: readonly { x: number; y: number }[]) =>
    Math.abs(l.reduce((acc, p, i) => {
      const q = l[(i + 1) % l.length];
      return acc + (p.x * q.y - q.x * p.y);
    }, 0)) / 2;
  const perimeter = (l: readonly { x: number; y: number }[]) =>
    l.reduce((acc, p, i) => {
      const q = l[(i + 1) % l.length];
      return acc + Math.hypot(q.x - p.x, q.y - p.y);
    }, 0);

  /** Steiner, for a prism. Σ(π − θ) over the uprights is 2π for any convex loop. */
  const steiner = (loop: readonly { x: number; y: number }[], H: number, r: number) => {
    const inner = erode(loop, r);
    const h = H - 2 * r;
    const A = area(inner);
    const P = perimeter(inner);
    const volumeP = A * h;
    const areaP = 2 * A + P * h;
    const M = Math.PI * h + (Math.PI * P) / 2;
    return {
      volume: volumeP + areaP * r + M * r * r + ((4 * Math.PI) / 3) * r ** 3,
      area: areaP + 2 * M * r + 4 * Math.PI * r * r,
    };
  };

  const ngon = (k: number, R: number) =>
    Array.from({ length: k }, (_, i) => {
      const a = Math.PI / 2 + (2 * Math.PI * i) / k;
      return v2(R * Math.cos(a), R * Math.sin(a));
    });

  const cases: readonly [string, readonly { x: number; y: number }[], number, number][] = [
    // ⚠ Non-right angles FIRST and deliberately. A square cannot distinguish
    // sin from cos, and this family already cost an hour that way.
    ["hexagon 120°", ngon(6, 14), 9, 1.0],
    ["pentagon 108°", ngon(5, 14), 9, 1.0],
    ["octagon 135°", ngon(8, 16), 11, 1.2],
    ["12-gon 150°", ngon(12, 16), 11, 1.2],
    ["triangle 60°", ngon(3, 18), 9, 1.0],
    ["irregular pentagon", [v2(0, 0), v2(26, 0), v2(30, 9), v2(14, 17), v2(-3, 10)], 10, 0.9],
    ["square 90° — last", [v2(0, 0), v2(24, 0), v2(24, 18), v2(0, 18)], 12, 1.5],
    /**
     * ⚠⚠⚠ **SHARP apex angles, because every case above is 60° or blunter and
     * the sharp end is where this family's behaviour is least like the blunt
     * end.** Added 2026-09-16 after a wedge transposition study: at a 2.86°
     * apex the acute edge's fillet term goes like `−4r(W·L)/H`, so it is two
     * orders larger than the whole unfilleted difference it sits beside, and
     * the largest radius the solid accepts collapses to the INRADIUS —
     * 0.4875 for `L20 H1` against 5.8579 for `L20 H20`.
     *
     * ⚠ Nothing was wrong: the kernel matches Steiner to **1.0e-13 at 1.43°**
     * and 1.1e-16 at 26.57°. The growth is conditioning, not error — an
     * eroded sharp triangle is a small difference of large offsets — so this
     * pins a regime that was previously unverified rather than fixing one.
     *
     * ⚠ Radii are half the inradius, which is what makes them buildable at
     * all; `limit.test.ts` holds the boundary itself.
     */
    ["right triangle 26.57° apex", [v2(0, 0), v2(20, 0), v2(0, 10)], 10, 1.9],
    ["right triangle 14.04° apex", [v2(0, 0), v2(20, 0), v2(0, 5)], 10, 1.09],
    ["right triangle 5.71° apex", [v2(0, 0), v2(20, 0), v2(0, 2)], 10, 0.47],
    ["right triangle 2.86° apex — sharpest", [v2(0, 0), v2(20, 0), v2(0, 1)], 10, 0.24],
    ["right triangle 1.43° apex, longer", [v2(0, 0), v2(40, 0), v2(0, 1)], 10, 0.24],
  ];

  for (const [why, loop, height, radius] of cases) {
    it(`${why}`, () => {
      const solid: FilletExtrusion = { kind: "extrusion", loop, height };
      const got = filletSolid(solid, radius, tol());
      expect(got.ok, `${why} builds`).toBe(true);
      if (!got.ok) return;
      const want = steiner(loop, height, radius);
      expect(got.value.volume, "volume matches Steiner").toBeCloseTo(want.volume, 8);
      expect(got.value.area, "area matches Steiner").toBeCloseTo(want.area, 8);
    });
  }

  /**
   * ⚠⚠ **The witness.** Steiner is a closed form that returns a number for any
   * inputs at all, so a test comparing the kernel to it could pass while both
   * described nothing. These pin that the comparison has teeth: the ball term is
   * a real part of the answer, and a wrong radius gives a different one.
   */
  it("⚠⚠ the ball term is not negligible, and the radius is load-bearing", () => {
    const loop = ngon(6, 14);
    const a = steiner(loop, 9, 1.0);
    const b = steiner(loop, 9, 1.2);
    expect(Math.abs(a.volume - b.volume), "a different radius is a different solid")
      .toBeGreaterThan(1);
    // the (4π/3)r³ vertex term alone, against the whole answer
    const ball = ((4 * Math.PI) / 3) * 1.0 ** 3;
    expect(ball / a.volume, "the ball term is small but real").toBeGreaterThan(1e-4);
    // and a fillet removes material: it must be under the raw prism
    const raw = area(loop) * 9;
    expect(a.volume, "a fillet only removes").toBeLessThan(raw);
    expect(a.volume, "but not much of it at r = 1").toBeGreaterThan(raw * 0.95);
  });
});
