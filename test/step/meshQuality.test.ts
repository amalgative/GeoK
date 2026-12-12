import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { importStep } from "../../src/step/import";

/**
 * ⚠⚠⚠ **What an imported mesh may not contain, measured on the fixtures rather
 * than argued about in a unit test.**
 *
 * Two properties of an imported mesh are invisible to every other test in this
 * suite, because both are invisible to an AREA measure and area is what the
 * corpus tests use:
 *
 * 1. **A triangle with zero area AND zero perimeter.** Its shape quality is
 *    `4√3·0/0` — `NaN` — and it has no normal at all. Two fixtures produced one
 *    on the first attempt at this, and nothing failed: area measures are
 *    `|u × v| / 2` so a degenerate triangle contributes exactly nothing, and a
 *    mesh with three extra nonsense triangles measures identically to one
 *    without them.
 *
 * 2. **Backwards winding.** `delaunayFlips` shipped with half its flips wound
 *    inside out and twelve unit tests and a mutation sweep all passed, because
 *    every area measure here is orientation-blind. It was caught by a signed
 *    VOLUME. The local form of that invariant is asserted below, per undirected
 *    edge, which needs no closed surface to be checkable.
 *
 * ⚠⚠⚠ **What this does NOT do, said plainly because a green corpus check reads
 * like a proof of whatever it is standing next to.** `src/mesh/triangulate.ts`
 * gained two guards on 2026-09-18 — a separation floor in
 * `insertInteriorPoints` and an inversion guard in `delaunayFlips` — after
 * circumcentre refinement on this path produced triangles with three coincident
 * vertices. **Neither guard is pinned by this file**: the STEP path does not
 * call the refinement today, and both guards were mutated away with these
 * assertions still passing. Their pins are unit tests in
 * `test/mesh/delaunayFlips.test.ts`, each verified to go red when its guard is
 * removed.
 *
 * ⚠ So this is a FLOOR under what `importStep` may hand a consumer, and it is
 * the floor that would have caught the original defect at the settings that
 * produced it. It is deliberately not the pin for the fix. See
 * `testing-the-ingredients-is-not-testing-the-wiring`.
 */
const FIXTURES = join(new URL("..", import.meta.url).pathname, "step", "fixtures");

/** The fixtures with curved faces — the ones shape repair actually touches. */
const CURVED = ["b.step", "c.step", "d.step", "e.step", "f.step", "g.step", "h.step", "i.step", "n.step"];

describe("⚠⚠⚠ what an imported mesh may not contain", () => {
  for (const name of CURVED) {
    it(`⚠⚠ ${name} has no degenerate triangle and no backwards winding`, () => {
      const tol = tolerance(1e-9, 0.005);
      expect(tol.ok).toBe(true);
      if (!tol.ok) return;
      const result = importStep(readFileSync(join(FIXTURES, name), "utf8"), tol.value);
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      let triangles = 0;
      let degenerate = 0;
      let inconsistent = 0;
      let interior = 0;
      for (const solid of result.value.solids) {
        const P = solid.mesh.positions;
        const net = new Map<string, number>();
        for (const [i, j, k] of solid.mesh.triangles) {
          triangles++;
          const a = P[i];
          const b = P[j];
          const c = P[k];
          /**
           * ⚠ The SUM OF SQUARED EDGE LENGTHS, not the area. A zero-area
           * triangle is ordinary — three collinear points, which the ear
           * clipper emits by the hundred and which have a perfectly good
           * normal from their neighbours. What has no answer at all is a
           * triangle whose three vertices are the SAME POINT, and that is
           * what this measures.
           */
          const perimeter2 =
            (b.x - a.x) ** 2 + (b.y - a.y) ** 2 + (b.z - a.z) ** 2 +
            (c.x - b.x) ** 2 + (c.y - b.y) ** 2 + (c.z - b.z) ** 2 +
            (a.x - c.x) ** 2 + (a.y - c.y) ** 2 + (a.z - c.z) ** 2;
          if (perimeter2 === 0) degenerate++;
          for (const [p, q] of [[i, j], [j, k], [k, i]] as const) {
            const key = p < q ? `${p},${q}` : `${q},${p}`;
            net.set(key, (net.get(key) ?? 0) + (p < q ? 1 : -1));
          }
        }
        for (const value of net.values()) {
          if (value === 0) interior++;
          else if (Math.abs(value) > 1) inconsistent++;
        }
      }
      // ⚠ Vacuity: a fixture that refused every face would pass every count.
      expect(triangles, "no triangles were checked").toBeGreaterThan(100);
      expect(interior, "no interior edges were checked").toBeGreaterThan(50);
      expect(degenerate, `${degenerate} triangles have three coincident vertices`).toBe(0);
      expect(
        inconsistent,
        `${inconsistent} edges are traversed the same way by both their triangles`,
      ).toBe(0);
    });
  }
});
