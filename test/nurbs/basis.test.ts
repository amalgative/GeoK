import { describe, expect, it } from "vitest";

import { basisFuns, dersBasisFuns, findSpan, knotsOf } from "../../src/nurbs/basis";
import { nurbsCurve } from "../../src/nurbs/curve";
import { tolerance } from "../../src/core/tolerance";
import { v3 } from "../../src/core/vec";
import corpus from "../adapters/realSplines.json";

/**
 * ⚠⚠ **A2.2 and A2.3 must agree BIT FOR BIT, not to a tolerance.**
 *
 * `basisFuns` exists only as a faster path to numbers `dersBasisFuns` already
 * produces — 86% of point-evaluation time was A2.3 building a (p+1)² triangle
 * to hand back its last column. If the two ever disagree by any amount, this
 * file has become a second implementation of the thing it exists to be the
 * only copy of, and every "the kernel and Draft agree" measurement in this
 * repository would be measuring the wrong one.
 *
 * ⚠ Asserted with `toBe`, not `toBeCloseTo`. A tolerance here would permit
 * exactly the drift the test is for.
 */

const tol = () => {
  const t = tolerance(1e-9, 1e-3);
  if (!t.ok) throw new Error("unreachable");
  return t.value;
};

interface Packed { readonly d: number; readonly k: readonly number[]; readonly c: readonly number[] }

describe("A2.2 against A2.3, over the real corpus", () => {
  const curves = (corpus.splines as Packed[]).map((s) => {
    const c = nurbsCurve(
      {
        degree: s.d,
        knots: s.k,
        controls: Array.from({ length: s.c.length / 2 }, (_, i) => v3(s.c[i * 2], s.c[i * 2 + 1], 0)),
      },
      tol(),
    );
    if (!c.ok) throw new Error(c.refusal.key);
    return c.value;
  });

  it("⚠ the corpus loaded", () => {
    expect(curves.length).toBeGreaterThan(30);
  });

  it("⚠⚠ identical to the last bit, at every parameter, on every spline", () => {
    let compared = 0;
    for (const c of curves) {
      const k = knotsOf(c);
      const lo = c.knots[c.degree];
      const hi = c.knots[c.knots.length - 1 - c.degree];
      for (let i = 0; i <= 40; i++) {
        const u = lo + ((hi - lo) * i) / 40;
        const span = findSpan(k, u);
        const fast = basisFuns(k, span, u);
        const full = dersBasisFuns(k, span, u, 0)[0];
        expect(fast.length).toBe(full.length);
        for (let j = 0; j < fast.length; j++) {
          // ⚠ toBe. Exact equality or the fast path is a different algorithm.
          expect(fast[j], `spline, u=${u}, j=${j}`).toBe(full[j]);
          compared++;
        }
      }
    }
    // ⚠ A loop that ran zero times passes every assertion inside it.
    /**
     * ⚠⚠ **EXACT, not a lower bound.** Measured 2026-09-06 after an exact
     * non-vacuity count of 24 turned out to be a FINDING in
     * `weldToSolid.test.ts`, where the loose form would have passed in silence.
     * These populations are generated in THIS repository and do not grow by
     * accident, so an exact pin costs nothing and makes a coverage change
     * something somebody has to state.
     */
    expect(compared, "the comparison did not run").toBe(7052);  // was > 5000
  });

  it("⚠ the basis functions sum to one — the property that makes them a partition", () => {
    const c = curves[0];
    const k = knotsOf(c);
    const u = (c.knots[c.degree] + c.knots[c.knots.length - 1 - c.degree]) / 2;
    const N = basisFuns(k, findSpan(k, u), u);
    expect(N.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 15);
    expect(N.every((n) => n >= 0), "and are non-negative").toBe(true);
  });
});
