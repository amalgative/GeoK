import { describe, expect, it } from "vitest";

import { coarser, sameScalar, tolerance } from "../../src/core/tolerance";
import { nurbsCurve } from "../../src/nurbs/curve";
import { tessellate } from "../../src/nurbs/tessellate";
import { v3 } from "../../src/core/vec";

/**
 * The tolerance model itself.
 *
 * ⚠ **This file exists because a mutation pass found it missing.** Every other
 * test in this suite uses the tolerance model and none of them PINNED it:
 * breaking `coarser` to take the finer of two tolerances, and stripping
 * `sameScalar` of its relative term, both survived the entire suite. Two
 * survivors in the one module that decides "what kills kernels" is the shape
 * of the failure tolerance handling is known for — the model is everywhere, so it looks
 * tested, and nothing actually asserts what it does.
 */

describe("sameScalar", () => {
  it("compares relatively at large magnitudes", () => {
    // A site plan in millimetres on a state-plane grid: coordinates near 1e6,
    // where doubles carry about 1e-10 relative precision. A fixed absolute
    // epsilon of 1e-9 here would call points distinct that a transform had
    // merely rounded — which is the failure `vec.ts` in Draft records.
    expect(sameScalar(1e6, 1e6 + 1e-4, 1e-9)).toBe(true);
    expect(sameScalar(1e6, 1e6 + 1, 1e-9)).toBe(false);
  });

  it("falls back to an absolute floor near zero, where relative degenerates", () => {
    expect(sameScalar(0, 1e-10, 1e-9)).toBe(true);
    expect(sameScalar(0, 1e-8, 1e-9)).toBe(false);
    // Relative comparison against zero is vacuous — every number is infinitely
    // far from zero relatively — so the floor is not a convenience.
    expect(sameScalar(1e-300, 0, 1e-9)).toBe(true);
  });

  it("is exact for identical values, including infinities", () => {
    expect(sameScalar(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, 1e-9)).toBe(true);
    expect(sameScalar(Number.POSITIVE_INFINITY, 1e300, 1e-9)).toBe(false);
  });
});

describe("coarser", () => {
  it("takes the LESS certain of two tolerances, field by field", () => {
    // A body built at 0.01 is not silently compared at 1e-9. Taking the
    // finer would be a claim about the inputs that the inputs do not support.
    const fine = tolerance(1e-9, 1e-6);
    const coarse = tolerance(1e-2, 1e-1);
    if (!fine.ok || !coarse.ok) throw new Error("unreachable");
    expect(coarser(fine.value, coarse.value)).toEqual({ modelling: 1e-2, tessellation: 1e-1 });
    expect(coarser(coarse.value, fine.value)).toEqual({ modelling: 1e-2, tessellation: 1e-1 });
  });

  it("mixes fields independently — a coarse identity does not coarsen a fine mesh", () => {
    const a = tolerance(1e-2, 1e-6);
    const b = tolerance(1e-9, 1e-1);
    if (!a.ok || !b.ok) throw new Error("unreachable");
    expect(coarser(a.value, b.value)).toEqual({ modelling: 1e-2, tessellation: 1e-1 });
  });
});

describe("a tolerance travels with its geometry", () => {
  it("cannot be sharpened after the fact by asking an operation for more", () => {
    // The behavioural half of the rule that tolerance travels with geometry. The curve is BUILT coarse; a
    // caller then asks to tessellate it finely. The answer must be the coarse
    // one, because nothing about the construction became more precise when the
    // caller changed their mind.
    const coarse = tolerance(1e-9, 1e-2);
    const fine = tolerance(1e-9, 1e-6);
    if (!coarse.ok || !fine.ok) throw new Error("unreachable");

    const r2 = Math.SQRT1_2;
    const spec = {
      degree: 2,
      controls: [
        v3(1, 0, 0), v3(1, 1, 0), v3(0, 1, 0), v3(-1, 1, 0), v3(-1, 0, 0),
        v3(-1, -1, 0), v3(0, -1, 0), v3(1, -1, 0), v3(1, 0, 0),
      ],
      knots: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
      weights: [1, r2, 1, r2, 1, r2, 1, r2, 1],
    };

    const builtCoarse = nurbsCurve(spec, coarse.value);
    const builtFine = nurbsCurve(spec, fine.value);
    if (!builtCoarse.ok || !builtFine.ok) throw new Error("unreachable");

    const askedFine = tessellate(builtCoarse.value, fine.value);
    const reallyCoarse = tessellate(builtCoarse.value, coarse.value);
    const reallyFine = tessellate(builtFine.value, fine.value);
    if (!askedFine.ok || !reallyCoarse.ok || !reallyFine.ok) throw new Error("unreachable");

    expect(askedFine.value.samples.length).toBe(reallyCoarse.value.samples.length);
    expect(reallyFine.value.samples.length).toBeGreaterThan(reallyCoarse.value.samples.length);
  });
});
