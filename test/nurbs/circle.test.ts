import { describe, expect, it } from "vitest";

import { nurbsCurve, type NurbsCurve } from "../../src/nurbs/curve";
import { derivativesAt } from "../../src/nurbs/evaluate";
import { arcLength } from "../../src/nurbs/length";
import { tolerance, type Tolerance } from "../../src/core/tolerance";
import { dist, v3 } from "../../src/core/vec";

/**
 * T0's done-when, first clause: *"a rational quadratic circle evaluates to
 * within 1e-12 of the analytic circle"*.
 *
 * ⚠ **This is not an oracle test and does not stand in for one** (a
 * hand-computed expectation is not an oracle). It is something
 * narrower and worth having anyway: the circle is the one curve where a closed
 * form exists for every quantity this tier computes, so it checks the *maths*
 * rather than the *implementation* — evaluation, arc length, and the relation
 * between parameter and angle all against `cos` and `sin`.
 *
 * The oracle suite in `test/oracle/` is what checks this kernel against another
 * implementation. This checks both of them against a circle.
 */

function tol(): Tolerance {
  const t = tolerance(1e-12, 1e-9);
  if (!t.ok) throw new Error("unreachable");
  return t.value;
}

/** The standard nine-point rational quadratic circle, exact for any radius. */
function unitCircle(t: Tolerance, radius = 1): NurbsCurve {
  const r2 = Math.SQRT1_2;
  const p = (x: number, y: number) => v3(x * radius, y * radius, 0);
  const built = nurbsCurve(
    {
      degree: 2,
      controls: [
        p(1, 0), p(1, 1), p(0, 1), p(-1, 1), p(-1, 0), p(-1, -1), p(0, -1), p(1, -1), p(1, 0),
      ],
      knots: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
      weights: [1, r2, 1, r2, 1, r2, 1, r2, 1],
    },
    t,
  );
  if (!built.ok) throw new Error(`the circle must build: ${built.refusal.key}`);
  return built.value;
}

describe("the rational quadratic circle", () => {
  const t = tol();
  const circle = unitCircle(t);

  it("evaluates to within 1e-12 of the analytic circle", () => {
    // 401 parameters, deliberately not a multiple of the four knot spans: a grid
    // that lands on 0.25, 0.5 and 0.75 tests the four Bezier segments at their
    // joins and nowhere near the middle of one.
    let worst = 0;
    for (let i = 0; i <= 400; i++) {
      const u = i / 400;
      const got = derivativesAt(circle, u);
      expect(got.ok).toBe(true);
      if (!got.ok) throw new Error("unreachable");
      // The radius is the claim, not the angle: this parameterisation is NOT
      // proportional to angle (a rational quadratic arc is swept unevenly), so
      // the analytic statement available at every u is |C(u)| = 1.
      worst = Math.max(worst, Math.abs(Math.hypot(got.value.point.x, got.value.point.y) - 1));
    }
    expect(worst).toBeLessThan(1e-12);
  });

  it("stays on the circle at large radius, where the error would be relative", () => {
    const big = unitCircle(t, 1e6);
    let worst = 0;
    for (let i = 0; i <= 400; i++) {
      const got = derivativesAt(big, i / 400);
      if (!got.ok) throw new Error("unreachable");
      worst = Math.max(worst, Math.abs(Math.hypot(got.value.point.x, got.value.point.y) / 1e6 - 1));
    }
    expect(worst).toBeLessThan(1e-12);
  });

  it("has a derivative everywhere perpendicular to its own radius", () => {
    // The independent statement about the FIRST derivative that does not need
    // an oracle: on a circle about the origin, C(u) · C'(u) = 0 exactly.
    let worst = 0;
    for (let i = 0; i <= 400; i++) {
      const got = derivativesAt(circle, i / 400);
      if (!got.ok) throw new Error("unreachable");
      const { point, first } = got.value;
      const speed = Math.hypot(first.x, first.y);
      worst = Math.max(worst, Math.abs((point.x * first.x + point.y * first.y) / speed));
    }
    expect(worst).toBeLessThan(1e-12);
  });

  it("has an arc length of exactly 2π, and inverts it back to the right point", () => {
    const table = arcLength(circle, t);
    expect(table.ok).toBe(true);
    if (!table.ok) throw new Error(`length refused: ${table.refusal.key}`);

    expect(Math.abs(table.value.total - 2 * Math.PI)).toBeLessThan(1e-12);

    // The inversion's own analytic check: `d` units along a unit circle from
    // (1, 0) is the point at angle `d`. Nothing about the NURBS parameterisation
    // enters this, which is what makes it a test of the inversion rather than a
    // restatement of it.
    let worst = 0;
    for (let i = 0; i <= 64; i++) {
      const d = (2 * Math.PI * i) / 64;
      const u = table.value.paramAt(d);
      expect(u.ok, `paramAt(${d})`).toBe(true);
      if (!u.ok) throw new Error("unreachable");
      const got = derivativesAt(circle, u.value);
      if (!got.ok) throw new Error("unreachable");
      worst = Math.max(worst, dist(got.value.point, v3(Math.cos(d), Math.sin(d), 0)));
    }
    expect(worst).toBeLessThan(1e-9);
  });
});
