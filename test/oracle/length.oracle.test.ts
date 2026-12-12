import { describe, expect, it } from "vitest";

import golden from "./nurbs.golden.json";
import { ORACLE_CASES } from "./cases";
import { nurbsCurve } from "../../src/nurbs/curve";
import { arcLength } from "../../src/nurbs/length";
import { tolerance } from "../../src/core/tolerance";
import { v3 } from "../../src/core/vec";

/**
 * Arc length against `scipy.integrate.quad` — the oracle for T0's second item.
 *
 * ⚠ **A different quadrature, on purpose.** The oracle is adaptive QUADPACK; this
 * kernel is a fixed ten-point Gauss–Legendre rule with panel doubling. Two
 * implementations of the SAME rule would agree about the places that rule is
 * blind — a corner at a knot, a speed that varies by orders of magnitude across
 * one span — so the comparison would confirm nothing that mattered. These two
 * are blind in different places, which is the only reason an agreement between
 * them is evidence.
 *
 * The golden also carries scipy's own error estimate per case, and the
 * comparison is made against the larger of that and the kernel's tolerance:
 * demanding agreement tighter than the oracle claims for itself would be
 * measuring QUADPACK's residual and calling it a bug here.
 */
describe("arc length against scipy", () => {
  const reports: string[] = [];

  for (const input of ORACLE_CASES) {
    const expected = golden.cases.find((c) => c.name === input.name)!;

    it(`${input.name}`, () => {
      const t = tolerance(1e-10, 1e-6);
      if (!t.ok) throw new Error("unreachable");

      const built = nurbsCurve(
        {
          degree: input.degree,
          controls: input.controls.map((p) => v3(p[0], p[1], p[2])),
          knots: input.knots,
          ...(input.weights === undefined ? {} : { weights: input.weights }),
        },
        t.value,
      );
      expect(built.ok).toBe(true);
      if (!built.ok) throw new Error("unreachable");

      const table = arcLength(built.value, t.value);
      expect(table.ok, `${input.name} length refused`).toBe(true);
      if (!table.ok) throw new Error("unreachable");

      const error = Math.abs(table.value.total - expected.length);
      const budget = Math.max(expected.lengthAbsErr, expected.length * 1e-10);
      reports.push(
        `  ${input.name.padEnd(30)} ours ${table.value.total.toPrecision(12)}  rel ${(
          error / expected.length
        ).toExponential(1)}`,
      );
      expect(error, `${input.name}: |ours − scipy|`).toBeLessThanOrEqual(budget);

      // The cumulative table must be a partition of the total, not a set of
      // independently-computed numbers that happen to be close: a walk that
      // disagreed with its own endpoint would put DIVIDE's last station past
      // the end of the curve.
      expect(table.value.cumulative[table.value.cumulative.length - 1]).toBe(table.value.total);
      for (let i = 1; i < table.value.cumulative.length; i++) {
        expect(table.value.cumulative[i]).toBeGreaterThanOrEqual(table.value.cumulative[i - 1]);
      }
    });
  }

  it("reports the length divergence", () => {
    console.log(`arc length against scipy, by case:\n${reports.join("\n")}`);
    expect(reports.length).toBe(ORACLE_CASES.length);
  });
});
