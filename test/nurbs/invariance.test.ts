import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { v3 } from "../../src/core/vec";
import { nurbsCurve } from "../../src/nurbs/curve";
import { derivativesAtUnchecked } from "../../src/nurbs/evaluate";
import { arcLength } from "../../src/nurbs/length";

/**
 * T0 across SCALE and DISTANCE FROM THE ORIGIN — the two axes that turned out
 * to hide real defects in T3 and T7, applied to the tier everything rests on.
 *
 * ⚠⚠ **The assertion is that the kernel does not AMPLIFY the input's own
 * imprecision, not that the answer is exact.** A control point at 1e9 is
 * quantised to about 2.4e-7 by the double that holds it, so a curve of size 1
 * there is a differently-shaped curve before any code runs. Demanding 1e-9
 * would fail for a reason that has nothing to do with this repository, and
 * "we fixed it" would then mean "we loosened it until it passed".
 *
 * ⚠ So the bound is computed from the geometry: one ulp at the coordinate
 * magnitude, divided by the size of the feature. Drift below that line is
 * inherited; drift above it is the kernel's own.
 */

const tol = () => {
  const t = tolerance(1e-9, 1e-3);
  if (!t.ok) throw new Error("unreachable");
  return t.value;
};

const SHAPE = [[0, 0], [1, 2], [3, -1], [4, 1.5], [5.5, 0.5]] as const;

function build(size: number, at: number) {
  const controls = SHAPE.map(([x, y]) => v3(x * size + at + 0.37, y * size + at + 0.37, 0));
  const r = nurbsCurve({ degree: 3, controls, knots: [0, 0, 0, 0, 0.5, 1, 1, 1, 1] }, tol());
  if (!r.ok) throw new Error(r.refusal.key);
  return r.value;
}

/**
 * The error this comparison cannot fairly hold the kernel to, from two sources.
 *
 * ⚠ **Representation.** A coordinate of magnitude `m` is held to one ulp, so a
 * feature of size `s` sitting at `m` is already a different shape before any
 * code runs. The fixture's coordinates are `x·size + at + 0.37`, so the
 * magnitude is at least 0.37 even at the origin — my first version used
 * `max(at, size)` and failed the `size 1e-3 at 0` case for ignoring it.
 *
 * ⚠⚠ **Tolerance.** Arc length is integrated to an ABSOLUTE tolerance, because
 * tolerance travels with the operation. So its RELATIVE accuracy
 * necessarily degrades as the curve shrinks: 1e-9 absolute on a curve 6.3e-3
 * long is 1.6e-7 relative, and that is the answer being correct, not drifting.
 * A bound built only from representation calls that a failure.
 */
function inheritedNoise(size: number, at: number, length: number, modelling: number): number {
  const mag = Math.max(Math.abs(at) + 0.37, size);
  const ulp = 2 ** (Math.floor(Math.log2(mag)) - 52);
  return Math.max(ulp / size, modelling / (length * size), Number.EPSILON * 8);
}

describe("T0 is invariant under translation and scaling, to the precision of its inputs", () => {
  const ref = build(1, 0);
  const refLen = arcLength(ref, tol());
  if (!refLen.ok) throw new Error("reference length");
  const refD = derivativesAtUnchecked(ref, 0.4).first;

  for (const [size, at] of [
    [1, 0], [1, 1e3], [1, 1e6], [1, 1e9],
    [1e-3, 0], [1e-3, 1e6], [1e3, 1e9], [1e6, 0],
  ] as const) {
    it(`a ${size}-unit curve at ${at}: length scales, derivative scales, neither drifts`, () => {
      const c = build(size, at);
      const L = arcLength(c, tol());
      expect(L.ok, `size ${size} at ${at} refused`).toBe(true);
      if (!L.ok) throw new Error(L.refusal.key);

      const bound = inheritedNoise(size, at, refLen.value.total, tol().modelling);
      // ⚠ Arc length is proportional to size and independent of position.
      const lenErr = Math.abs(L.value.total / size - refLen.value.total) / refLen.value.total;
      expect(lenErr, `length drift ${lenErr.toExponential(2)} exceeds inherited ${bound.toExponential(2)}`)
        .toBeLessThan(bound);

      // ⚠ The first derivative is proportional to size and independent of position.
      const d = derivativesAtUnchecked(c, 0.4).first;
      const dErr = Math.hypot(d.x / size - refD.x, d.y / size - refD.y) / Math.hypot(refD.x, refD.y);
      expect(dErr, `derivative drift ${dErr.toExponential(2)} exceeds inherited ${bound.toExponential(2)}`)
        .toBeLessThan(bound);
    });
  }

  it("⚠ the bound is not vacuous — it is tighter than the drift it permits at every point", () => {
    // A bound that grew faster than any real error would pass everything.
    // At the origin it must be near machine epsilon, not a free pass.
    const L = refLen.value.total;
    // At the origin, a unit curve: nothing but epsilon and the tolerance term.
    expect(inheritedNoise(1, 0, L, 1e-9)).toBeLessThan(1e-9);
    // At 1e9 representation dominates, and it must not be a free pass.
    expect(inheritedNoise(1, 1e9, L, 1e-9)).toBeLessThan(1e-6);
    expect(inheritedNoise(1, 1e9, L, 1e-9)).toBeGreaterThan(1e-8);
  });
});
