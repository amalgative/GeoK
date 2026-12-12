import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { v3 } from "../../src/core/vec";
import { nurbsCurve } from "../../src/nurbs/curve";
import { derivativesAt, pointAt } from "../../src/nurbs/evaluate";

const tol = () => {
  const t = tolerance(1e-12, 1e-9);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/** n choose k, exactly — the degrees here are small enough for it to be exact. */
function choose(n: number, k: number): number {
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return Math.round(r);
}

/**
 * A Bézier curve from the Bernstein basis, directly.
 *
 * ⚠ This is not a reimplementation of de Boor — it shares no code and no idea
 * with it. Bernstein is a sum of `C(n,i) (1-t)^(n-i) t^i P_i`; de Boor is a
 * knot-interval recursion. **Two routes to the same curve is the point**: an
 * error in the recursion cannot also be present here.
 */
function bernstein(controls: readonly [number, number, number][], t: number) {
  const n = controls.length - 1;
  let x = 0;
  let y = 0;
  let z = 0;
  for (let i = 0; i <= n; i++) {
    const b = choose(n, i) * (1 - t) ** (n - i) * t ** i;
    x += b * controls[i][0];
    y += b * controls[i][1];
    z += b * controls[i][2];
  }
  return { x, y, z };
}

/** The Bézier derivative: `n (P_{i+1} − P_i)` on the degree below. */
function bernsteinDerivative(controls: readonly [number, number, number][], t: number) {
  const n = controls.length - 1;
  const diffs = controls.slice(0, -1).map((p, i): [number, number, number] => [
    n * (controls[i + 1][0] - p[0]),
    n * (controls[i + 1][1] - p[1]),
    n * (controls[i + 1][2] - p[2]),
  ]);
  return bernstein(diffs, t);
}

/**
 * ⚠⚠ **Exact evidence for every degree, without an oracle — the gap real
 * drawings cannot close.**
 *
 * Measured across every DXF available: **0 splines of any degree but 3, out of
 * 10,194.** No volume of real files fixes that; it is a property of the
 * population, not of the sampling. So every non-cubic path was carried by
 * agreement with **geomdl** at 1e-12 — a golden file, which is an oracle and
 * not a proof.
 *
 * ⚠ A Bézier is a B-spline with **no interior knots**, so its value is the
 * Bernstein sum exactly. That is a closed form: no library, no golden file, and
 * a disagreement here means one of two independent routes to the same curve is
 * wrong rather than that two implementations differ.
 *
 * ⚠⚠ Draft's session proposed this. Their other suggestion — a rational
 * quadratic with weights `(1, cos θ, 1)` being exactly a circular arc — turned
 * out to be **already covered**: `test/nurbs/circle.test.ts` checks the nine-
 * point rational circle against the analytic one to 1e-12, including at large
 * radius and on the derivative. **The adoption case said the rational path
 * carried synthetic evidence only, and that was wrong.**
 */
describe("⚠⚠ every degree against the Bernstein form, which needs no oracle", () => {
  /** Degree `p` needs `p + 1` control points and a clamped knot vector. */
  const bezier = (p: number) => {
    const controls: [number, number, number][] = Array.from({ length: p + 1 }, (_, i) => [
      i,
      // ⚠ Not collinear and not symmetric: a straight or symmetric control net
      // makes several wrong answers agree with the right one.
      (i % 3) - 1 + 0.37 * i,
      Math.sin(i * 1.7),
    ]);
    const knots = [...Array(p + 1).fill(0), ...Array(p + 1).fill(1)];
    return { controls, knots };
  };

  for (const p of [1, 2, 3, 4, 5, 6, 7]) {
    it(`degree ${p} matches the Bernstein sum exactly`, () => {
      const { controls, knots } = bezier(p);
      const c = nurbsCurve(
        { degree: p, knots, controls: controls.map(([x, y, z]) => v3(x, y, z)) },
        tol(),
      );
      expect(c.ok, c.ok ? "" : c.refusal.key).toBe(true);
      if (!c.ok) return;

      let worst = 0;
      for (let k = 0; k <= 200; k++) {
        const t = k / 200;
        const got = pointAt(c.value, t);
        expect(got.ok, `degree ${p} at t=${t}`).toBe(true);
        if (!got.ok) return;
        const want = bernstein(controls, t);
        worst = Math.max(
          worst,
          Math.hypot(got.value.x - want.x, got.value.y - want.y, got.value.z - want.z),
        );
      }
      // ⚠ Absolute, and legitimately so: the control net spans about 7 units,
      // so this IS relative to the case scale within an order of magnitude.
      expect(worst, `degree ${p} worst divergence ${worst.toExponential(2)}`).toBeLessThan(1e-13);
    });

    /**
     * ⚠ The derivative separately, because it is the path `offset` and `fillet`
     * use and because a point-only check passes against an evaluator whose
     * derivative triangle is wrong.
     */
    it(`degree ${p} — first derivative matches the Bernstein derivative`, () => {
      const { controls, knots } = bezier(p);
      const c = nurbsCurve(
        { degree: p, knots, controls: controls.map(([x, y, z]) => v3(x, y, z)) },
        tol(),
      );
      if (!c.ok) throw new Error(c.refusal.key);

      let worst = 0;
      for (let k = 0; k <= 100; k++) {
        const t = k / 100;
        const got = derivativesAt(c.value, t);
        expect(got.ok, `degree ${p} derivative at t=${t}`).toBe(true);
        if (!got.ok) return;
        const want = bernsteinDerivative(controls, t);
        const d = got.value.first;
        worst = Math.max(worst, Math.hypot(d.x - want.x, d.y - want.y, d.z - want.z));
      }
      expect(worst, `degree ${p} derivative worst ${worst.toExponential(2)}`).toBeLessThan(1e-12);
    });
  }
});
