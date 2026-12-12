import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { nurbsCurve } from "../../src/nurbs/curve";
import { pointAtUnchecked } from "../../src/nurbs/evaluate";
import { tessellate } from "../../src/nurbs/tessellate";

const tol = (t: number) => {
  const r = tolerance(1e-9, t);
  if (!r.ok) throw new Error(r.refusal.key);
  return r.value;
};

/**
 * ⚠⚠⚠ **The curves that separate a BOUND from an ESTIMATE.**
 *
 * This kernel subdivides until a convex-hull bound proves the chord is inside
 * tolerance. A tessellator that ESTIMATES the deflection from the curve is not
 * doing the same thing, though on a well-behaved curve — a rational circle —
 * both land at about half the budget and the difference is invisible. **A
 * feature narrow in PARAMETER is what an estimator can step over and a hull
 * bound cannot**, and that is what these three curves have.
 *
 * **What is asserted is this kernel's own side** — that its bound holds on
 * exactly the kind of curve an estimate can step over.
 */
const CURVES = [
  {
    name: "a spike narrow in parameter",
    degree: 3,
    controls: [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0], [3.5, 6, 0], [4, 0, 0], [5, 0, 0], [6, 0, 0], [7, 0, 0]],
    knots: [0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 6, 6, 6],
  },
  {
    name: "a near-cusp doubling back on itself",
    degree: 3,
    controls: [[0, 0, 0], [3, 0, 0], [3, 0.02, 0], [0, 0.02, 0], [0, 0.04, 0], [3, 0.04, 0]],
    knots: [0, 0, 0, 0, 1, 2, 3, 3, 3, 3],
  },
  {
    /**
     * ⚠⚠ **Straight at both ends, with everything happening in the middle.**
     * An estimator reading the endpoints sees a line.
     */
    name: "two tight wiggles far apart",
    degree: 3,
    controls: [[0, 0, 0], [0.2, 0, 0], [0.4, 2, 0], [0.6, 0, 0], [5, 0, 0], [9.4, 0, 0], [9.6, 2, 0], [9.8, 0, 0], [10, 0, 0]],
    knots: [0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 6, 6, 6],
  },
] as const;

describe("the bound holds where an estimate does not", () => {
  for (const c of CURVES) {
    it(`⚠⚠ ${c.name}: every chord inside the tolerance, measured against the CURVE`, () => {
      const built = nurbsCurve(
        {
          degree: c.degree,
          controls: c.controls.map(([x, y, z]) => ({ x, y, z })),
          knots: [...c.knots],
        },
        /**
         * ⚠ Built at 1e-6, FINER than anything asked below, because a curve
         * carries its own tolerance and `tessellate` cannot promise more than
         * the geometry was built to. Building at 1e-3 and then asking for 1e-4
         * returns `withinTolerance: false` — correctly, and it is what this
         * test did on its first run.
         */
        tol(1e-6),
      );
      expect(built.ok).toBe(true);
      if (!built.ok) return;

      for (const asked of [1e-2, 1e-3, 1e-4]) {
        const t = tessellate(built.value, tol(asked));
        expect(t.ok, `${c.name} at ${asked}`).toBe(true);
        if (!t.ok) return;
        expect(t.value.withinTolerance).toBe(true);

        /**
         * ⚠ Measured against the curve by DENSE SAMPLING, not by re-reading the
         * bound the tessellator used. Checking a criterion against itself would
         * pass however wrong the criterion was.
         */
        let worst = 0;
        const s = t.value.samples;
        for (let i = 0; i + 1 < s.length; i++) {
          const a = s[i].p;
          const b = s[i + 1].p;
          const ex = b.x - a.x, ey = b.y - a.y, ez = b.z - a.z;
          const len = ex * ex + ey * ey + ez * ez;
          for (let k = 1; k < 32; k++) {
            const p = pointAtUnchecked(built.value, s[i].u + (s[i + 1].u - s[i].u) * (k / 32));
            let f = len > 0 ? ((p.x - a.x) * ex + (p.y - a.y) * ey + (p.z - a.z) * ez) / len : 0;
            f = Math.max(0, Math.min(1, f));
            worst = Math.max(
              worst,
              Math.hypot(p.x - (a.x + f * ex), p.y - (a.y + f * ey), p.z - (a.z + f * ez)),
            );
          }
        }
        expect(worst, `${c.name} at ${asked}: worst ${worst.toExponential(3)}`).toBeLessThanOrEqual(asked);
      }
    });
  }

  /**
   * ⚠ And the curves are genuinely hard, rather than three easy ones with
   * alarming names. If a future change made them cheap this would pass while
   * meaning nothing, so the point counts are pinned as a floor.
   */
  it("⚠ these curves actually cost something — the fixtures are not secretly flat", () => {
    const counts = CURVES.map((c) => {
      const built = nurbsCurve(
        { degree: c.degree, controls: c.controls.map(([x, y, z]) => ({ x, y, z })), knots: [...c.knots] },
        tol(1e-6),
      );
      if (!built.ok) throw new Error(built.refusal.key);
      const t = tessellate(built.value, tol(1e-3));
      if (!t.ok) throw new Error(t.refusal.key);
      return t.value.samples.length;
    });
    expect(counts.every((n) => n > 15), `point counts ${counts.join(", ")}`).toBe(true);
  });

  /**
   * ⚠⚠⚠ **AND IT IS NOT ONLY A CONSTRUCTED PROBLEM — real data is checked
   * too.**
   *
   * The three curves above prove the mechanism exists. **Only real data says it
   * matters**, and a pathological spline nobody would author would have proved a
   * theorem and settled nothing. So the same check runs over the 43 splines
   * lifted from a real architectural drawing, at τ = 1e-4: this kernel misses on 0 of 43,
   * worst 0.734× of tolerance. ⚠ The drawing's units cannot be stated from this
   * fixture and none is guessed at.
   *
   * ⚠ Asserted: the bound holds on every spline in the file.
   */
  it("⚠⚠⚠ the bound holds on all 43 splines from a real drawing", () => {
    const corpus = JSON.parse(
      readFileSync(new URL("../adapters/realSplines.json", import.meta.url), "utf8"),
    ) as { splines: { d: number; k: number[]; c: number[] }[] };

    let checked = 0;
    let worst = 0;
    for (const s of corpus.splines) {
      const controls = [];
      for (let i = 0; i < s.c.length; i += 2) controls.push({ x: s.c[i], y: s.c[i + 1], z: 0 });
      const built = nurbsCurve({ degree: s.d, controls, knots: s.k }, tol(1e-9));
      if (!built.ok) continue;
      const t = tessellate(built.value, tol(1e-4));
      expect(t.ok).toBe(true);
      if (!t.ok) return;
      expect(t.value.withinTolerance).toBe(true);
      checked++;

      const pts = t.value.samples;
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i].p;
        const b = pts[i + 1].p;
        const ex = b.x - a.x, ey = b.y - a.y, ez = b.z - a.z;
        const len = ex * ex + ey * ey + ez * ez;
        for (let k = 1; k < 16; k++) {
          const p = pointAtUnchecked(built.value, pts[i].u + (pts[i + 1].u - pts[i].u) * (k / 16));
          let f = len > 0 ? ((p.x - a.x) * ex + (p.y - a.y) * ey + (p.z - a.z) * ez) / len : 0;
          f = Math.max(0, Math.min(1, f));
          worst = Math.max(
            worst,
            Math.hypot(p.x - (a.x + f * ex), p.y - (a.y + f * ey), p.z - (a.z + f * ez)),
          );
        }
      }
    }
    expect(checked, "splines checked").toBe(43);
    expect(worst / 1e-4, `worst ${(worst / 1e-4).toFixed(3)}x of tolerance`).toBeLessThanOrEqual(1);
  });
});
