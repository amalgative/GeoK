import { v3, type Vec3 } from "../core/vec";
import type { NurbsCurve } from "../nurbs/curve";
import type { NurbsSurface } from "../nurbs/surface";
import type { Placement, StepCurve } from "./geometry";
import type { StepSurface } from "./surface";

/**
 * ⚠⚠⚠ **Rescaling a STEP descriptor into another length unit — the kernel
 * owning a transform its callers were reconstructing from doc comments.**
 *
 * Draft converts imported geometry into the drawing's units and was doing it
 * FIELD BY FIELD, deciding each case by reading annotations in `surface.ts`:
 * `extrusion.direction` scaled because a comment said *"Direction times
 * magnitude"*, `revolution.axis` did not because a comment said *"Unit"*.
 *
 * ⚠ **A repository reading another repository's comments as a specification is
 * exactly as fragile as it sounds.** The annotation can change without the
 * reader noticing, and no gate on either side could see it: Draft's
 * exhaustiveness guard catches a new KIND and cannot catch a changed MEANING
 * for an existing field. **This function makes that a compile error instead.**
 *
 * ⚠⚠ **Every rule below was derived from the code that USES the field, not
 * from the comment beside it** — which is the whole point, since the comments
 * are what is being replaced:
 *
 *     line.direction        `origin + direction·t`      multiplies a parameter -> SCALES
 *     extrusion.direction   `point(u) + direction·v`    multiplies a parameter -> SCALES
 *     revolution.axis       Rodrigues rotation axis     must stay unit         -> NO
 *     placement.x/y/z       an orthonormal basis        must stay unit         -> NO
 *     cone.semiAngle        an angle                                           -> NO
 *     knots, weights        parameters and ratios                              -> NO
 *     NurbsCurve.tolerance  a length, travelling with the curve      -> SCALES
 *
 * ⚠ That last one is the field a per-field transform is most likely to miss.
 * It is a `Tolerance`, not a coordinate, so it does not look like geometry —
 * and a curve carried into a 25.4× frame with a millimetre tolerance still
 * attached would be sampled 25.4× too finely for the rest of its life.
 */
const scalePlacement = (p: Placement, k: number): Placement => ({
  // ⚠ Only the origin. `x`, `y`, `z` are an orthonormal basis and scaling them
  // would leave a placement that is no longer a rotation.
  origin: v3(p.origin.x * k, p.origin.y * k, p.origin.z * k),
  x: p.x,
  y: p.y,
  z: p.z,
});

const scaleVec = (a: Vec3, k: number): Vec3 => v3(a.x * k, a.y * k, a.z * k);

const scaleNurbsCurve = (c: NurbsCurve, k: number): NurbsCurve => ({
  ...c,
  controls: c.controls.map((p) => scaleVec(p, k)),
  // ⚠ `knots` are parameters and `weights` are ratios; both are dimensionless
  // and both are left exactly as they are.
  tolerance: { modelling: c.tolerance.modelling * k, tessellation: c.tolerance.tessellation * k },
});

const scaleNurbsSurface = (s: NurbsSurface, k: number): NurbsSurface => ({
  ...s,
  controls: s.controls.map((row) => row.map((p) => scaleVec(p, k))),
  tolerance: { modelling: s.tolerance.modelling * k, tessellation: s.tolerance.tessellation * k },
});

/**
 * A STEP curve in a frame `factor` times larger.
 *
 * ⚠ Exhaustive by `kind` with no `default`, so a curve kind added to the union
 * fails to compile here rather than silently travelling unscaled.
 */
export function scaleStepCurve(curve: StepCurve, factor: number): StepCurve {
  switch (curve.kind) {
    case "line":
      return {
        ...curve,
        origin: scaleVec(curve.origin, factor),
        // ⚠ SCALES. `curvePointAt` evaluates `origin + direction·t`, so `t` is a
        // pure parameter and the magnitude lives here. A file may write a unit
        // vector and need not.
        direction: scaleVec(curve.direction, factor),
      };
    case "circle":
      return { ...curve, placement: scalePlacement(curve.placement, factor), radius: curve.radius * factor };
    case "ellipse":
      return {
        ...curve,
        placement: scalePlacement(curve.placement, factor),
        major: curve.major * factor,
        minor: curve.minor * factor,
      };
    case "bspline":
      return { ...curve, curve: scaleNurbsCurve(curve.curve, factor) };
  }
}

/**
 * A STEP surface in a frame `factor` times larger.
 *
 * ⚠⚠ Exhaustive by `kind` with no `default`. Eight kinds today; a ninth is a
 * compile error until somebody states how it scales, which is the guarantee
 * Draft could not get from reading comments.
 */
export function scaleStepSurface(surface: StepSurface, factor: number): StepSurface {
  switch (surface.kind) {
    case "plane":
      return { ...surface, placement: scalePlacement(surface.placement, factor) };
    case "cylinder":
    case "sphere":
      return {
        ...surface,
        placement: scalePlacement(surface.placement, factor),
        radius: surface.radius * factor,
      };
    case "cone":
      return {
        ...surface,
        placement: scalePlacement(surface.placement, factor),
        radius: surface.radius * factor,
        // ⚠ `semiAngle` is an ANGLE and is untouched. Scaling it would open or
        // close the cone, which is a different solid rather than the same one
        // measured differently.
      };
    case "torus":
      return {
        ...surface,
        placement: scalePlacement(surface.placement, factor),
        major: surface.major * factor,
        minor: surface.minor * factor,
      };
    case "nurbs":
      return { ...surface, surface: scaleNurbsSurface(surface.surface, factor) };
    case "extrusion":
      return {
        ...surface,
        curve: scaleStepCurve(surface.curve, factor),
        // ⚠ SCALES, for the same reason `line.direction` does: `surfaceAt`
        // evaluates `point(u) + direction·v` and `v` is a parameter.
        direction: scaleVec(surface.direction, factor),
      };
    case "revolution":
      return {
        ...surface,
        curve: scaleStepCurve(surface.curve, factor),
        origin: scaleVec(surface.origin, factor),
        // ⚠ `axis` is NOT scaled. It is the axis of a Rodrigues rotation in
        // `surfaceAt`, where a non-unit vector does not rotate — it shears.
      };
  }
}

/**
 * ⚠⚠⚠ **Scaling a descriptor MOVES ITS PARAMETER DOMAIN for three of the eight
 * kinds, and this is the half a per-field transform cannot see.**
 *
 * `scaleStepSurface` puts the geometry in a new frame. It does not — and
 * cannot — change what a stored `(u, v)` means, and for three kinds `u` or `v`
 * IS a length:
 *
 *     plane      `origin + x·u + y·v`                  u and v are LENGTHS
 *     cylinder   `... + z·v`                           v is a LENGTH
 *     cone       `... + z·v`                           v is a LENGTH
 *     sphere, torus     angles only                    unchanged
 *     nurbs             knot parameters                unchanged
 *     extrusion  `point(u) + direction·v`              unchanged: direction scales
 *     revolution        angle and curve parameter      unchanged
 *
 * ⚠ So a caller that scales a surface and keeps its pcurve coordinates gets a
 * plane, a cylinder or a cone evaluated at the wrong place — and the other five
 * kinds come out right, which is what makes it hard to notice. **A STEP face
 * carries pcurves; this is not a hypothetical.**
 *
 * ⚠⚠ It is the reason `scaleStepSurface` alone is not the whole transform, and
 * the reason the annotations could never have been enough: no comment on a
 * FIELD can tell a reader that the PARAMETERS moved.
 */
export function scaleSurfaceParameters(
  surface: StepSurface,
  u: number,
  v: number,
  factor: number,
): readonly [number, number] {
  switch (surface.kind) {
    case "plane":
      return [u * factor, v * factor];
    case "cylinder":
    case "cone":
      // ⚠ `u` is the angle round the axis and does not move; `v` runs along it.
      return [u, v * factor];
    case "sphere":
    case "torus":
    case "nurbs":
    case "extrusion":
    case "revolution":
      return [u, v];
  }
}

/**
 * The same question for a curve, and the answer is always no.
 *
 * ⚠ Every `StepCurve` parameter survives a rescale untouched: a circle's and an
 * ellipse's are angles, a B-spline's are knots, and a line's multiplies a
 * `direction` that scales with the frame. **Stated as a function rather than as
 * a sentence so that a curve kind added later has to answer it.**
 */
export function scaleCurveParameter(curve: StepCurve, t: number, _factor: number): number {
  switch (curve.kind) {
    case "line":
    case "circle":
    case "ellipse":
    case "bspline":
      return t;
  }
}
