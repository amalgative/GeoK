import { describe, expect, it } from "vitest";

import { nurbsCurve } from "../../src/nurbs/curve";
import { derivativesAt } from "../../src/nurbs/evaluate";
import { tolerance } from "../../src/core/tolerance";
import { draftCurve } from "../../src/adapters/draft";
import golden from "../oracle/endpoint.golden.json";

/**
 * ⚠⚠ **The second derivative at a domain end, where conditioning eats it.**
 *
 * This curve is the worst endpoint case in a set of real drawings: its last
 * knot span is **7.258e-5 of the domain**. Draft's session independently measured
 * the same 7.26e-5 as the worst in the first drawing — the same block definition
 * appears in both files.
 *
 * The reference is computed by taking the hodograph TWICE in exact rational
 * arithmetic. At a clamped end the curve equals its last control point, so
 * there is no evaluation and no cancellation; the number is not an estimate.
 *
 * ⚠ This kernel is **2.8% out** on it, and that is not a defect to fix. The
 * terms combined are of order `1/span²` against control points of order 1, and
 * with a span of 7e-5 they are many decades larger than their sum. The test
 * pins the shortfall so a change that makes it worse is visible, and so nobody
 * mistakes the number for one that can be relied on to more digits.
 */
describe("the second derivative at a short-spanned domain end", () => {
  const tol = () => {
    const t = tolerance(1e-12, 1e-6);
    if (!t.ok) throw new Error("unreachable");
    return t.value;
  };

  const built = () => {
    const b = nurbsCurve(
      {
        degree: golden.degree,
        controls: golden.controls.map(([x, y, z]) => ({ x, y, z })),
        knots: golden.knots,
      },
      tol(),
    );
    if (!b.ok) throw new Error(b.refusal.key);
    return b.value;
  };

  it("is 2.8% out against an exact rational reference, and no better", () => {
    const d = derivativesAt(built(), golden.domain[1]);
    if (!d.ok) throw new Error(d.refusal.key);
    const [ex, ey, ez] = golden.exactSecondDerivativeAtEnd;
    const error = Math.hypot(d.value.second.x - ex, d.value.second.y - ey, d.value.second.z - ez);
    const relative = error / Math.hypot(ex, ey, ez);
    // Pinned, not asserted as good: 2.8% is what the conditioning allows.
    expect(relative).toBeLessThan(0.05);
    expect(relative).toBeGreaterThan(0.001);
  });

  /**
   * ⚠⚠ **A reference sampled "just inside" the end is a DIFFERENT curvature,
   * not a more accurate one.**
   *
   * Draft's session found 3,267 of 3,506 curve ends differing by more than 1e-3
   * relative between `u = end` and `u = end − 1e-6`, and declined to report it
   * as cancellation without a higher-precision reference. They were right to.
   *
   * On this curve, `1e-6` inside is 1.4% of the way through a span of 7.26e-5,
   * and the second derivative there is **5× the endpoint value** — 7.76e-6
   * against 1.53e-6. Half a span in it is **150×**. The disagreement is the
   * curve, not the arithmetic.
   */
  it("⚠⚠ the adapter DECLARES that span, which a uniform scan cannot see", () => {
    /**
     * Draft added `breaks` to its `Curve` after this fixture reached them, and
     * the defect it exists to prevent is worth pinning from this side too:
     * `offsetCurve`'s `regularity()` scans on a uniform **1/512** step, and
     * this curve's last knot span is **7.258e-5** — twenty-seven times finer.
     * A scan that steps over it understates the peak curvature by the 150×
     * measured above, and `regularity` then ACCEPTS an offset distance it
     * should refuse, producing a self-intersecting offset with nothing to say
     * so.
     *
     * ⚠ So this asserts the adapter declares a break inside the last uniform
     * step. It is the whole reason the field exists, and a `breaks` that
     * stopped at the last knot a coarse scan already visits would satisfy the
     * type and none of the purpose.
     */
    const c = draftCurve(built(), tol());
    if (!c.ok) throw new Error(c.refusal.key);
    const breaks = c.value.breaks ?? [];
    expect(breaks.length).toBeGreaterThan(0);
    const last = breaks[breaks.length - 1];
    // Inside the final 1/512 step, where a uniform scan has no sample at all.
    expect(1 - last).toBeLessThan(1 / 512);
    expect(1 - last).toBeCloseTo(golden.lastSpanOverDomain, 9);
    // Interior only: 0 and 1 are not breaks, and every sampler visits both.
    for (const b of breaks) {
      expect(b).toBeGreaterThan(0);
      expect(b).toBeLessThan(1);
    }
  });

  it("⚠ maps breaks into Draft's [0,1], which a unit-domain curve cannot show", () => {
    /**
     * ⚠⚠ The curve above has a domain of exactly [0, 1], so `k` and
     * `(k − lo)/(hi − lo)` are the same number and the mapping is invisible. A
     * mutant that dropped the map entirely SURVIVED against it.
     *
     * This one's domain is [2, 5] — what a STEP or DXF file actually states —
     * so a break at knot 3.5 must arrive as 0.5 and not as 3.5. Draft indexes
     * everything on [0,1]; a break outside it is not merely wrong, it is
     * outside the interval the consumer will look in, and would be silently
     * ignored rather than obviously bad.
     */
    const c = nurbsCurve(
      {
        degree: 2,
        controls: [
          { x: 1, y: 0, z: 0 },
          { x: 1, y: 1, z: 0 },
          { x: 0, y: 1, z: 0 },
          { x: -1, y: 1, z: 0 },
          { x: -1, y: 0, z: 0 },
        ],
        knots: [2, 2, 2, 3.5, 3.5, 5, 5, 5],
        weights: [1, Math.SQRT1_2, 1, Math.SQRT1_2, 1],
      },
      tol(),
    );
    if (!c.ok) throw new Error(c.refusal.key);
    const d = draftCurve(c.value, tol());
    if (!d.ok) throw new Error(d.refusal.key);
    // Knot 3.5 in a domain of [2, 5] is exactly halfway.
    expect(d.value.breaks).toEqual([0.5]);
  });

  it("varies by 5× within 1e-6 of the end, which is why 'just inside' is not a reference", () => {
    const c = built();
    const at = (u: number): number => {
      const d = derivativesAt(c, u);
      if (!d.ok) throw new Error(d.refusal.key);
      return Math.hypot(d.value.second.x, d.value.second.y, d.value.second.z);
    };
    const end = Math.hypot(...(golden.exactSecondDerivativeAtEnd as number[]));
    const inside = at(golden.domain[1] - 1e-6);
    expect(inside / end).toBeGreaterThan(4);
    expect(at(golden.domain[1] - golden.lastSpan / 2) / end).toBeGreaterThan(100);
  });
});
