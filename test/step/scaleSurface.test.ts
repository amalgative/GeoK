import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { curvePointAt, type StepCurve } from "../../src/step/geometry";
import { importStep } from "../../src/step/import";
import { scaleCurveParameter, scaleStepCurve, scaleStepSurface, scaleSurfaceParameters } from "../../src/step/scale";
import { surfaceAt, type StepSurface } from "../../src/step/surface";

const DIR = join(import.meta.dirname, "fixtures");
const tol = () => {
  const r = tolerance(1e-7, 0.05);
  if (!r.ok) throw new Error(r.refusal.key);
  return r.value;
};

/** Every surface and curve the corpus can show, one of each kind. */
const harvest = () => {
  const surfaces = new Map<string, StepSurface>();
  const curves = new Map<string, StepCurve>();
  const files = [...readdirSync(DIR).filter((f) => f.endsWith(".step")),
    ...readdirSync(join(DIR, "units")).map((f) => join("units", f))];
  for (const name of files) {
    const r = importStep(readFileSync(join(DIR, name), "utf8"), tol());
    if (!r.ok) continue;
    for (const s of r.value.solids) {
      for (const f of s.faces) if (!surfaces.has(f.surface.kind)) surfaces.set(f.surface.kind, f.surface);
      for (const e of s.edges) if (!curves.has(e.curve.kind)) curves.set(e.curve.kind, e.curve);
    }
  }
  return { surfaces, curves };
};

const { surfaces, curves } = harvest();

/**
 * ⚠⚠⚠ **The transform the kernel owes its callers, tested against the
 * EVALUATOR rather than argued from the annotations it replaces.**
 *
 * Draft converts imported geometry into the drawing's units field by field,
 * deciding each case by reading doc comments here: `extrusion.direction` scales
 * because one says *"Direction times magnitude"*, `revolution.axis` does not
 * because one says *"Unit"*. **A comment can change without the reader
 * noticing and no gate on either side could see it.**
 *
 * ⚠ So the invariant is not "each field was scaled as the comment says". It is
 * **`surfaceAt(scale(s, k), u, v) === k · surfaceAt(s, u, v)`** — the surface in
 * a k-times-larger frame must evaluate to k times the point, at every
 * parameter. A field scaled that should not be, or not scaled that should,
 * cannot satisfy that: `revolution.axis` scaled would shear instead of rotate,
 * and `extrusion.direction` left alone would sweep the wrong distance.
 *
 * ⚠⚠ It is also why this needed the inch fixtures. `nurbs`, `extrusion` and
 * `revolution` had no witness outside millimetres, and a transform is exactly
 * the thing that looks correct in the frame where it is the identity.
 */
describe("⚠⚠ scaling a STEP descriptor into another unit", () => {
  it("⚠ the corpus shows enough kinds to be worth testing", () => {
    // ⚠ Asserted, so this file cannot quietly become a test of two kinds.
    expect([...surfaces.keys()].sort()).toEqual(
      ["cone", "cylinder", "extrusion", "nurbs", "plane", "revolution", "sphere", "torus"],
    );
    // ⚠ No `ellipse` anywhere in the corpus — it is the fourth curve kind and
    // it has no witness at all, in any unit. Asserted as absent rather than
    // quietly omitted, so that a fixture gaining one fails here and says so.
    expect([...curves.keys()].sort()).toEqual(["bspline", "circle", "line"]);
  });

  for (const k of [25.4, 0.001, 3]) {
    it(`⚠⚠ every surface kind evaluates to exactly ${k}× its own points`, () => {
      for (const [kind, s] of surfaces) {
        const scaled = scaleStepSurface(s, k);
        for (const [u, v] of [[0.2, 0.3], [0.7, 1.1], [1.9, 0.05], [-0.4, 2.2]]) {
          /**
           * ⚠⚠ The parameters are mapped too. For a plane `u` and `v` ARE
           * lengths, and for a cylinder and a cone `v` is — so the same
           * `(u, v)` names a different point after a rescale. Evaluating the
           * scaled surface at the unmapped parameters is what this test did
           * first, and a plane failed by a factor of 25.4 rather than by an
           * epsilon.
           */
          const [su, sv] = scaleSurfaceParameters(s, u, v, k);
          const a = surfaceAt(s, u, v);
          const b = surfaceAt(scaled, su, sv);
          for (const axis of ["x", "y", "z"] as const) {
            const want = a[axis] * k;
            // ⚠ Relative where the number is large, absolute near zero — a
            // coordinate through the origin has no relative error to measure.
            const slack = Math.max(Math.abs(want), 1) * 1e-12;
            expect(Math.abs(b[axis] - want), `${kind} at (${u},${v}).${axis}`).toBeLessThan(slack);
          }
        }
      }
    });

    it(`⚠ every curve kind evaluates to exactly ${k}× its own points`, () => {
      for (const [kind, c] of curves) {
        const scaled = scaleStepCurve(c, k);
        for (const t of [0, 0.3, 1.4, -0.7]) {
          const a = curvePointAt(c, t);
          const b = curvePointAt(scaled, scaleCurveParameter(c, t, k));
          for (const axis of ["x", "y", "z"] as const) {
            const want = a[axis] * k;
            const slack = Math.max(Math.abs(want), 1) * 1e-12;
            expect(Math.abs(b[axis] - want), `${kind} at ${t}.${axis}`).toBeLessThan(slack);
          }
        }
      }
    });
  }

  /**
   * ⚠⚠ **The identity, which is the case that hides a wrong transform.** Where
   * the frames already agree a broken conversion looks perfect — it is the
   * reason the inch fixtures had to exist before this function could be
   * trusted, and it is worth asserting in its own right.
   */
  it("⚠⚠ a factor of 1 changes nothing, deeply", () => {
    for (const [kind, s] of surfaces) expect(scaleStepSurface(s, 1), kind).toEqual(s);
    for (const [kind, c] of curves) expect(scaleStepCurve(c, 1), kind).toEqual(c);
  });

  it("⚠ scaling twice is scaling once by the product", () => {
    for (const [kind, s] of surfaces) {
      const twice = scaleStepSurface(scaleStepSurface(s, 4), 0.25);
      const once = scaleStepSurface(s, 1);
      const a = surfaceAt(twice, 0.6, 0.4);
      const b = surfaceAt(once, 0.6, 0.4);
      for (const axis of ["x", "y", "z"] as const) {
        expect(Math.abs(a[axis] - b[axis]), `${kind}.${axis}`).toBeLessThan(1e-9);
      }
    }
  });

  /**
   * ⚠⚠⚠ **The field a per-field transform is most likely to miss.**
   *
   * `NurbsCurve` and `NurbsSurface` each carry a `tolerance` — a length,
   * travelling with the geometry. It is not a coordinate, so it does not look
   * like something a unit conversion touches. **A curve carried into a 25.4×
   * frame with a millimetre tolerance still attached would be sampled 25.4×
   * too finely for the rest of its life**, and nothing downstream would say so.
   */
  it("⚠⚠⚠ the NURBS tolerance travels with the geometry and scales with it", () => {
    const s = surfaces.get("nurbs");
    const c = curves.get("bspline");
    expect(s && c).toBeTruthy();
    if (!s || !c || s.kind !== "nurbs" || c.kind !== "bspline") return;
    const ss = scaleStepSurface(s, 25.4);
    const sc = scaleStepCurve(c, 25.4);
    if (ss.kind !== "nurbs" || sc.kind !== "bspline") throw new Error("kind changed");
    expect(ss.surface.tolerance.tessellation).toBeCloseTo(s.surface.tolerance.tessellation * 25.4, 15);
    expect(sc.curve.tolerance.tessellation).toBeCloseTo(c.curve.tolerance.tessellation * 25.4, 15);
    // ⚠ And the knots, which are parameters, do NOT move with it.
    expect(sc.curve.knots).toEqual(c.curve.knots);
  });
});
