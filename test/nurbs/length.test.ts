import { describe, expect, it } from "vitest";

import { nurbsCurve, type NurbsCurveInput } from "../../src/nurbs/curve";
import { arcLength } from "../../src/nurbs/length";
import { derivativesAt } from "../../src/nurbs/evaluate";
import { tolerance } from "../../src/core/tolerance";
import { length as norm, v3 } from "../../src/core/vec";

/**
 * The length inversion on the curves that break a naive Newton — a T0
 * requirement, and the safeguard Draft paid for once already.
 *
 * ⚠ **This file exists because a mutation pass found it missing.** Deleting the
 * bisection bracket from `length.ts` — leaving a bare Newton step — passed every
 * other test in the suite. `ellipse.ts` in Draft records what that costs there:
 * on a 1000:1 sliver the step is `error / speed`, the speed near the ends of the
 * major axis is the MINOR radius, and the iteration walks off the curve; fuzzing
 * 20,000 arcs found it in 0.07% of cases. A NURBS has the sharper version of the
 * same problem — a genuine CUSP, where the speed is not merely small but zero
 * and the unsafeguarded step is infinite.
 */

const t = (() => {
  const built = tolerance(1e-9, 1e-6);
  if (!built.ok) throw new Error("unreachable");
  return built.value;
})();

function build(spec: NurbsCurveInput) {
  const c = nurbsCurve(spec, t);
  if (!c.ok) throw new Error(`build refused: ${c.refusal.key}`);
  return c.value;
}

/** Three coincident control points at full multiplicity: the speed reaches zero. */
const CUSP: NurbsCurveInput = {
  degree: 3,
  controls: [
    v3(0, 0, 0), v3(2, 4, 0), v3(4, 0, 0), v3(4, 0, 0), v3(4, 0, 0), v3(6, -4, 0), v3(8, 0, 0),
  ],
  knots: [0, 0, 0, 0, 1, 2, 3, 4, 4, 4, 4],
};

/** A 2000-long, 2-wide rational loop — the NURBS analogue of Draft's flat ellipse. */
const SLIVER: NurbsCurveInput = {
  degree: 2,
  controls: [v3(-1000, 0, 0), v3(0, 1, 0), v3(1000, 0, 0), v3(0, -1, 0), v3(-1000, 0, 0)],
  knots: [0, 0, 0, 1, 1, 2, 2, 2],
  weights: [1, Math.SQRT1_2, 1, Math.SQRT1_2, 1],
};

describe("inverting arc length where Newton alone fails", () => {
  it("has a curve whose speed really does reach zero", () => {
    // The premise of the test below, asserted rather than assumed: if this curve
    // stopped having a cusp, the safeguard test would keep passing and stop
    // meaning anything.
    const cusp = build(CUSP);
    const jet = derivativesAt(cusp, 2);
    if (!jet.ok) throw new Error("unreachable");
    expect(norm(jet.value.first)).toBeLessThan(1e-12);
  });

  for (const [name, spec] of [
    ["a curve with a cusp", CUSP],
    ["a 1000:1 sliver", SLIVER],
  ] as const) {
    it(`walks ${name} to 200 stations without losing one`, () => {
      const curve = build(spec);
      const table = arcLength(curve, t);
      if (!table.ok) throw new Error(`length refused: ${table.refusal.key}`);

      let previous = -Infinity;
      for (let i = 0; i <= 200; i++) {
        const d = (table.value.total * i) / 200;
        const u = table.value.paramAt(d);
        expect(u.ok, `${name}: station ${i} of 200, at distance ${d}`).toBe(true);
        if (!u.ok) throw new Error("unreachable");
        // Monotone and inside the domain: a Newton step that escaped and came
        // back would satisfy the length test at a parameter on the wrong side
        // of the cusp, which is the failure the bracket prevents and which an
        // ok/not-ok check alone would not see.
        expect(u.value).toBeGreaterThanOrEqual(previous);
        previous = u.value;
      }
    });
  }
});
