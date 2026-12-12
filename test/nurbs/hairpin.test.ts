import { describe, expect, it } from "vitest";

import { nurbsCurve } from "../../src/nurbs/curve";
import { pointAt } from "../../src/nurbs/evaluate";
import { tessellate } from "../../src/nurbs/tessellate";
import { tolerance } from "../../src/core/tolerance";
import { distanceToSegment, v3 } from "../../src/core/vec";

/**
 * The hairpin — the curve that tells a SEGMENT from a LINE.
 *
 * ⚠⚠ **This test came from Draft's session, and it found a real hole here.**
 * They mutated their own "distance to segment" into "distance to a line" and it
 * survived their entire suite — beside a comment asserting the segment was
 * necessary, with nothing testing it. Run against this package, the identical
 * mutation survived all 214 tests here too.
 *
 * The case that separates them is a curve that doubles back. `tessellate.ts`
 * bounds a Bézier's deviation by the furthest of its control points FROM THE
 * CHORD, and a chord is a segment: a control point behind the chord's start is
 * far from the segment and can be arbitrarily close to the infinite line
 * through it. Measure to the line and the bound reads flat, one chord is
 * emitted, and the curve swings five units away from it.
 *
 * ⚠ It is not a contrived shape. It is what a tessellator meets at the tip of
 * a fillet, at a cusp, and anywhere a spline reverses — and the deviation it
 * hides is unbounded, not small.
 */
describe("a curve that doubles back over its own chord", () => {
  const t = (() => {
    const built = tolerance(1e-9, 0.01);
    if (!built.ok) throw new Error("unreachable");
    return built.value;
  })();

  // A chord one millimetre long on the x-axis, and a control point ten units
  // behind its start — ten from the segment, a thousandth from the line.
  const hairpin = (() => {
    const built = nurbsCurve(
      {
        degree: 2,
        controls: [v3(0, 0, 0), v3(-10, 0.001, 0), v3(0.001, 0, 0)],
        knots: [0, 0, 0, 1, 1, 1],
      },
      t,
    );
    if (!built.ok) throw new Error(`the hairpin must build: ${built.refusal.key}`);
    return built.value;
  })();

  it("really is the shape this is about", () => {
    // Asserted rather than assumed: if the control net stopped doubling back,
    // the test below would keep passing and stop meaning anything.
    const far = pointAt(hairpin, 0.5);
    if (!far.ok) throw new Error("unreachable");
    expect(far.value.x).toBeLessThan(-4);
    expect(distanceToSegment(v3(-10, 0.001, 0), v3(0, 0, 0), v3(0.001, 0, 0))).toBeGreaterThan(9);
  });

  it("is tessellated within its stated tolerance anyway", () => {
    const samples = tessellate(hairpin, t);
    expect(samples.ok).toBe(true);
    if (!samples.ok) throw new Error("unreachable");

    let worst = 0;
    for (let i = 0; i + 1 < samples.value.samples.length; i++) {
      const a = samples.value.samples[i];
      const b = samples.value.samples[i + 1];
      for (let k = 1; k < 32; k++) {
        const u = a.u + ((b.u - a.u) * k) / 32;
        const p = pointAt(hairpin, u);
        if (!p.ok) throw new Error("unreachable");
        worst = Math.max(worst, distanceToSegment(p.value, a.p, b.p));
      }
    }
    expect(worst).toBeLessThanOrEqual(t.tessellation);
  });
});
