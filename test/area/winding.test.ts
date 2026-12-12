import { describe, expect, it } from "vitest";

import { loopArea, type Loop } from "../../src/area/area";
import { edgeFromBulge } from "../../src/area/bulge";
import { containsPoint, windingContains } from "../../src/area/split";
import { tolerance } from "../../src/core/tolerance";
import { v2 } from "../../src/core/vec";

const tol = () => {
  const t = tolerance(1e-9, 0.01);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

const loop = (p: readonly number[]): Loop => {
  const n = p.length / 2;
  const edges = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    edges.push(edgeFromBulge(v2(p[i * 2], p[i * 2 + 1]), v2(p[j * 2], p[j * 2 + 1]), 0 as never, 1e-9));
  }
  return { edges };
};

/**
 * ⚠⚠ **A hole may be wound either way, and nothing in this kernel says
 * otherwise — so both must give the same answer.**
 *
 * `areaOf` takes the outer and its holes with `Math.abs`. `containsPoint`'s
 * ray-casting path is pure even-odd. The Draft adapter builds loops in whatever
 * order a drafter's region carries and normalises nothing. **Three parts of the
 * system that do not care, and one that did.**
 *
 * `windingContains` — the fallback taken when a ray hits a vertex — summed the
 * turning of every loop into one total and asked `|total| > π`. For a point
 * inside a co-wound hole that is `2π + 2π = 4π`: inside, and wrong.
 *
 *     counter-wound hole   total 0.00π   -> outside   (right)
 *     co-wound hole        total 4.00π   -> INSIDE    (wrong)
 *
 * ⚠ It is now counted per loop and combined by parity, which is what the
 * ray-casting path computes.
 *
 * ⚠⚠ Found by auditing **Draft's** side of the seam for correspondence errors,
 * at Draft's request. The defect was on **this** side — invisible from there
 * because Draft is self-consistent, and invisible from here because the common
 * path is right and the fallback is reached only when a ray hits a vertex.
 */
describe("⚠⚠ a hole's winding must not change the answer", () => {
  const outer = loop([0, 0, 10, 0, 10, 10, 0, 10]);
  const holeSame = loop([3, 3, 7, 3, 7, 7, 3, 7]);
  const holeOpposite = loop([3, 3, 3, 7, 7, 7, 7, 3]);

  it("⚠ the two holes really are wound opposite ways", () => {
    // ⚠ Asserted, because if they were not the test below would pass by
    // comparing a case with itself — the shape of half the near-misses here.
    expect(Math.sign(loopArea(holeSame))).toBe(Math.sign(loopArea(outer)));
    expect(Math.sign(loopArea(holeOpposite))).toBe(-Math.sign(loopArea(outer)));
    expect(Math.abs(loopArea(holeSame))).toBeCloseTo(Math.abs(loopArea(holeOpposite)), 12);
  });

  for (const [name, hole] of [
    ["co-wound", holeSame],
    ["counter-wound", holeOpposite],
  ] as const) {
    it(`a ${name} hole is a hole`, () => {
      const area = { outer, holes: [hole] };
      expect(containsPoint(area, v2(5, 5), tol()), "a point in the hole is outside").toBe(false);
      expect(containsPoint(area, v2(1, 1), tol()), "a point in the ring is inside").toBe(true);
      expect(containsPoint(area, v2(-1, -1), tol()), "a point outside is outside").toBe(false);
    });
  }

  /**
   * ⚠⚠ **The fallback itself, called directly — because it cannot be reached
   * from `containsPoint` at all.**
   *
   * The tests above take the ray-casting path, which was always right. They
   * would pass against the broken fallback and prove nothing about it.
   *
   * ⚠ The first version of this test computed the rule again *in the test* and
   * asserted on that copy. A mutant settled it: breaking the real function
   * killed **nothing**, because seven fixed irrational-ish ray angles are tried
   * first and a point where all seven hit a vertex is essentially
   * unconstructible. **Testing a reimplementation is not testing the code**,
   * and it is the same shape as the fillet cap whose test exercised the other
   * cap's guard.
   */
  for (const [name, hole] of [
    ["co-wound", holeSame],
    ["counter-wound", holeOpposite],
  ] as const) {
    it(`⚠⚠ the winding fallback agrees with ray casting on a ${name} hole`, () => {
      const loops = [outer, hole];
      expect(windingContains(loops, v2(5, 5)), "a point in the hole is outside").toBe(false);
      expect(windingContains(loops, v2(1, 1)), "a point in the ring is inside").toBe(true);
      expect(windingContains(loops, v2(-1, -1)), "a point outside is outside").toBe(false);
    });
  }
});
