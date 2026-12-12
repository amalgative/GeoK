import { num, ok, refuse, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import { add, cross, dist, dot, scale, sub, v3, type Vec3 } from "../core/vec";
import { nurbsSurface, surfaceDomain, surfacePointAt, type NurbsSurface } from "../nurbs/surface";
import type { StepContext } from "./context";
import {
  instance,
  integerListAt,
  isA,
  listAt,
  nameOf,
  numberAt,
  numberListAt,
  recordNamed,
  refAt,
} from "./model";
import {
  curvePointAt,
  impliedKnotForm,
  impliedKnots,
  readCurve,
  readDirection,
  readPlacement,
  readPoint,
  readVector,
  type Placement,
  type StepCurve,
  positiveLength,
} from "./geometry";
import type { StepFile, StepInstance } from "./parse";

/**
 * STEP surfaces — T6.
 *
 * The five analytic surfaces of ISO 10303-42 stay analytic, for the reason
 * `geometry.ts` gives about curves: a cylinder that knows it is a cylinder can
 * be meshed exactly along its ruling, and Draft's solids are parametric
 * for the same reason. A `B_SPLINE_SURFACE_WITH_KNOTS` becomes a `NurbsSurface`,
 * which is what it is — and so does a `QUASI_UNIFORM_SURFACE`, `UNIFORM_SURFACE`
 * or `BEZIER_SURFACE`, whose knots are implied (`impliedKnots` in `geometry.ts`).
 *
 * ⚠ **Everything else is refused by name.** `SURFACE_OF_REVOLUTION`,
 * `SURFACE_OF_LINEAR_EXTRUSION`, `OFFSET_SURFACE` and the bounded family are
 * real surfaces this tier does not carry, and that is a decision rather than a
 * gap. The refusal names the entity, so the
 * degradation report can say *which* surface was skipped rather than how many.
 */
export type StepSurface =
  | { readonly kind: "plane"; readonly id: number; readonly placement: Placement }
  | {
      readonly kind: "cylinder";
      readonly id: number;
      readonly placement: Placement;
      readonly radius: number;
    }
  | {
      readonly kind: "cone";
      readonly id: number;
      readonly placement: Placement;
      readonly radius: number;
      /** Half-angle at the apex, radians. */
      readonly semiAngle: number;
    }
  | {
      readonly kind: "sphere";
      readonly id: number;
      readonly placement: Placement;
      readonly radius: number;
    }
  | {
      readonly kind: "torus";
      readonly id: number;
      readonly placement: Placement;
      readonly major: number;
      readonly minor: number;
    }
  | {
      readonly kind: "nurbs";
      readonly id: number;
      readonly surface: NurbsSurface;
      /**
       * The period of each direction the surface CLOSES in, `hi − lo` of its
       * domain; `null` where it does not. Derived from the geometry by
       * `nurbsPeriods`, never from the file's `u_closed`/`v_closed` flags. See
       * there.
       */
      readonly periods: SurfacePeriods;
    }
  /**
   * A curve swept along a vector — ISO 10303-42's `surface_of_linear_extrusion`.
   *
   * ⚠ Ordinary in files this project did not write. The exporter behind most
   * fixtures turns a prism over a straight profile into planes, so no fixture
   * had one until a spline edge was extruded on purpose; a file from a
   * commercial modeller is full of them,
   * because a great deal of real geometry is swept rather than primitive.
   */
  | {
      readonly kind: "extrusion";
      readonly id: number;
      readonly curve: StepCurve;
      /** Direction times magnitude, as the file's `VECTOR` states it. */
      readonly direction: Vec3;
    }
  /** A curve turned about an axis — `surface_of_revolution`. */
  | {
      readonly kind: "revolution";
      readonly id: number;
      readonly curve: StepCurve;
      readonly origin: Vec3;
      /** Unit. */
      readonly axis: Vec3;
    };

export function readSurface(file: StepFile, id: number, context: StepContext): Result<StepSurface> {
  const found = instance(file, id);
  if (!found.ok) return found;
  const entity = found.value;

  const positioned = (name: string): Result<Placement> => {
    const record = recordNamed(entity, name);
    if (record === null) {
      return refuse("geometry.refuse.stepUnsupportedSurface", { entity: name, id: num(id) });
    }
    const placementId = refAt(entity, record, 1);
    if (!placementId.ok) return placementId;
    return readPlacement(file, placementId.value);
  };

  if (isA(entity, "PLANE")) {
    const placement = positioned("PLANE");
    if (!placement.ok) return placement;
    return ok({ kind: "plane", id, placement: placement.value });
  }

  if (isA(entity, "CYLINDRICAL_SURFACE")) {
    const placement = positioned("CYLINDRICAL_SURFACE");
    if (!placement.ok) return placement;
    const radius = numberAt(entity, recordNamed(entity, "CYLINDRICAL_SURFACE")!, 2);
    if (!radius.ok) return radius;
    if (!positiveLength(radius.value)) {
      return refuse("geometry.refuse.stepDegenerateGeometry", { id: num(id), what: "cylinder radius" });
    }
    return ok({ kind: "cylinder", id, placement: placement.value, radius: radius.value });
  }

  if (isA(entity, "CONICAL_SURFACE")) {
    const placement = positioned("CONICAL_SURFACE");
    if (!placement.ok) return placement;
    const record = recordNamed(entity, "CONICAL_SURFACE")!;
    const radius = numberAt(entity, record, 2);
    if (!radius.ok) return radius;
    const semiAngle = numberAt(entity, record, 3);
    if (!semiAngle.ok) return semiAngle;
    return ok({
      kind: "cone",
      id,
      placement: placement.value,
      radius: radius.value,
      semiAngle: semiAngle.value * context.radiansPerAngleUnit,
    });
  }

  if (isA(entity, "SPHERICAL_SURFACE")) {
    const placement = positioned("SPHERICAL_SURFACE");
    if (!placement.ok) return placement;
    const radius = numberAt(entity, recordNamed(entity, "SPHERICAL_SURFACE")!, 2);
    if (!radius.ok) return radius;
    if (!positiveLength(radius.value)) {
      return refuse("geometry.refuse.stepDegenerateGeometry", { id: num(id), what: "sphere radius" });
    }
    return ok({ kind: "sphere", id, placement: placement.value, radius: radius.value });
  }

  if (isA(entity, "TOROIDAL_SURFACE")) {
    const placement = positioned("TOROIDAL_SURFACE");
    if (!placement.ok) return placement;
    const record = recordNamed(entity, "TOROIDAL_SURFACE")!;
    const major = numberAt(entity, record, 2);
    if (!major.ok) return major;
    const minor = numberAt(entity, record, 3);
    if (!minor.ok) return minor;
    return ok({
      kind: "torus",
      id,
      placement: placement.value,
      major: major.value,
      minor: minor.value,
    });
  }

  const extrusion = recordNamed(entity, "SURFACE_OF_LINEAR_EXTRUSION");
  if (extrusion !== null) {
    const curveId = refAt(entity, extrusion, 1);
    if (!curveId.ok) return curveId;
    const curve = readCurve(file, curveId.value, context);
    if (!curve.ok) return curve;
    const vectorId = refAt(entity, extrusion, 2);
    if (!vectorId.ok) return vectorId;
    const direction = readVector(file, vectorId.value);
    if (!direction.ok) return direction;
    return ok({ kind: "extrusion", id, curve: curve.value, direction: direction.value });
  }

  const revolution = recordNamed(entity, "SURFACE_OF_REVOLUTION");
  if (revolution !== null) {
    const curveId = refAt(entity, revolution, 1);
    if (!curveId.ok) return curveId;
    const curve = readCurve(file, curveId.value, context);
    if (!curve.ok) return curve;
    const axisId = refAt(entity, revolution, 2);
    if (!axisId.ok) return axisId;
    const axis = readAxis1(file, axisId.value);
    if (!axis.ok) return axis;
    return ok({
      kind: "revolution",
      id,
      curve: curve.value,
      origin: axis.value.origin,
      axis: axis.value.direction,
    });
  }

  if (isA(entity, "B_SPLINE_SURFACE_WITH_KNOTS") || impliedKnotForm(entity, "SURFACE") !== null) {
    const surface = readBSplineSurface(file, entity, context.tolerance);
    if (!surface.ok) return surface;
    return ok({ kind: "nurbs", id, surface: surface.value, periods: nurbsPeriods(surface.value) });
  }

  return refuse("geometry.refuse.stepUnsupportedSurface", { entity: nameOf(entity), id: num(id) });
}

/**
 * `B_SPLINE_SURFACE_WITH_KNOTS`, rational or not.
 *
 * The control net arrives as a list of lists of references, and the weights —
 * when the instance is the COMPLEX rational form — as a list of lists of
 * numbers in the same shape. The same trap as the curve case and worse: a
 * surface whose weights were missed is wrong only where the weights differ,
 * which on a filleted or lofted body is exactly the interesting part.
 */
function readBSplineSurface(
  file: StepFile,
  entity: StepInstance,
  tol: Tolerance,
): Result<NurbsSurface> {
  const record = recordNamed(entity, "B_SPLINE_SURFACE_WITH_KNOTS");
  const form = record === null ? impliedKnotForm(entity, "SURFACE") : null;
  if (record === null && form === null) {
    return refuse("geometry.refuse.stepUnsupportedSurface", {
      entity: nameOf(entity),
      id: num(entity.id),
    });
  }

  /**
   * ⚠⚠ **A complex instance splits these parameters** — see the long note in
   * `geometry.ts`'s `readBSplineCurve`, which met the same shape one record
   * earlier. `B_SPLINE_SURFACE` carries the two degrees and the control net;
   * `B_SPLINE_SURFACE_WITH_KNOTS` carries only the four knot lists. Reading
   * the simple offsets against a complex instance asks for a number where a
   * list is, which is what `i.step` refused on until this existed.
   */
  const plain = recordNamed(entity, "B_SPLINE_SURFACE");
  const at = (simple: number, complex: number): number => (plain === null ? simple : complex);
  // ⚠ A simple `QUASI_UNIFORM_SURFACE('F2',1,1,((…)),…)` carries
  // `B_SPLINE_SURFACE`'s parameters at the simple offsets, as in `geometry.ts`.
  const from = plain ?? record ?? form!.record;

  const degreeU = numberAt(entity, from, at(1, 0));
  if (!degreeU.ok) return degreeU;
  const degreeV = numberAt(entity, from, at(2, 1));
  if (!degreeV.ok) return degreeV;

  const rows = listAt(entity, from, at(3, 2));
  if (!rows.ok) return rows;
  const controls: Vec3[][] = [];
  for (const row of rows.value) {
    if (row.kind !== "list") {
      return refuse("geometry.refuse.controlNetNotRectangular", {
        expected: num(0),
        found: num(0),
        id: num(entity.id),
      });
    }
    const points: Vec3[] = [];
    for (const item of row.items) {
      if (item.kind !== "ref") {
        return refuse("geometry.refuse.controlNetNotRectangular", {
          expected: num(0),
          found: num(0),
          id: num(entity.id),
        });
      }
      const point = readPoint(file, item.id);
      if (!point.ok) return point;
      points.push(point.value);
    }
    controls.push(points);
  }

  const expand = (multiplicities: number[], values: number[]): number[] => {
    const out: number[] = [];
    values.forEach((value, i) => {
      for (let k = 0; k < multiplicities[i]; k++) out.push(value);
    });
    return out;
  };

  let knotsU: number[];
  let knotsV: number[];
  if (record === null) {
    // The outer list runs along `u`, so its length counts the `u` control
    // points; a ragged net is `nurbsSurface`'s to refuse, not this line's.
    const u = impliedKnots(form!.form, degreeU.value, controls.length, entity.id);
    if (!u.ok) return u;
    const v = impliedKnots(form!.form, degreeV.value, controls[0]?.length ?? 0, entity.id);
    if (!v.ok) return v;
    knotsU = u.value;
    knotsV = v.value;
  } else {
    const multU = integerListAt(entity, record, at(8, 0));
    if (!multU.ok) return multU;
    const multV = integerListAt(entity, record, at(9, 1));
    if (!multV.ok) return multV;
    const knotU = numberListAt(entity, record, at(10, 2));
    if (!knotU.ok) return knotU;
    const knotV = numberListAt(entity, record, at(11, 3));
    if (!knotV.ok) return knotV;
    knotsU = expand(multU.value, knotU.value);
    knotsV = expand(multV.value, knotV.value);
  }

  const input = {
    degreeU: degreeU.value,
    degreeV: degreeV.value,
    controls,
    knotsU,
    knotsV,
  };

  const rational = recordNamed(entity, "RATIONAL_B_SPLINE_SURFACE");
  if (rational === null) return nurbsSurface(input, tol);

  const weightRows = listAt(entity, rational, 0);
  if (!weightRows.ok) return weightRows;
  const weights: number[][] = [];
  for (const row of weightRows.value) {
    if (row.kind !== "list") {
      return refuse("geometry.refuse.weightCountMismatch", { expected: num(0), found: num(0) });
    }
    const values: number[] = [];
    for (const item of row.items) {
      if (item.kind !== "real" && item.kind !== "integer") {
        return refuse("geometry.refuse.weightCountMismatch", { expected: num(0), found: num(0) });
      }
      values.push(item.value);
    }
    weights.push(values);
  }
  return nurbsSurface({ ...input, weights }, tol);
}

/**
 * The point at surface parameters `(u, v)`, in ISO 10303-42's own
 * parameterisation for each surface.
 *
 * ⚠ **These formulae are the contract with the file's pcurves.** A face's
 * trimming loops arrive as curves in this parameter space, written by whichever
 * system made the file; if this function disagrees with the standard about what
 * `v` means on a cone, every trimmed face comes out subtly the wrong shape and
 * nothing about the mesh looks obviously broken. They are stated once, here.
 */
export function surfaceAt(surface: StepSurface, u: number, v: number): Vec3 {
  switch (surface.kind) {
    case "plane": {
      const p = surface.placement;
      return add(p.origin, add(scale(p.x, u), scale(p.y, v)));
    }
    case "cylinder": {
      const p = surface.placement;
      const r = surface.radius;
      return add(
        p.origin,
        add(add(scale(p.x, r * Math.cos(u)), scale(p.y, r * Math.sin(u))), scale(p.z, v)),
      );
    }
    case "cone": {
      const p = surface.placement;
      const r = surface.radius + v * Math.tan(surface.semiAngle);
      return add(
        p.origin,
        add(add(scale(p.x, r * Math.cos(u)), scale(p.y, r * Math.sin(u))), scale(p.z, v)),
      );
    }
    case "sphere": {
      const p = surface.placement;
      const r = surface.radius;
      const ring = r * Math.cos(v);
      return add(
        p.origin,
        add(
          add(scale(p.x, ring * Math.cos(u)), scale(p.y, ring * Math.sin(u))),
          scale(p.z, r * Math.sin(v)),
        ),
      );
    }
    case "torus": {
      const p = surface.placement;
      const ring = surface.major + surface.minor * Math.cos(v);
      return add(
        p.origin,
        add(
          add(scale(p.x, ring * Math.cos(u)), scale(p.y, ring * Math.sin(u))),
          scale(p.z, surface.minor * Math.sin(v)),
        ),
      );
    }
    case "nurbs": {
      // ⚠⚠ A closed direction is evaluated MODULO its period. A ring that
      // crosses the seam is continuous in parameter space (`continueFrom` in
      // `face.ts`), so it reaches past `hi` or below `lo`, and the B-spline
      // basis there is not the surface: `findSpan` clamps to the end span and
      // its polynomial runs on off the edge. Inside the domain nothing moves,
      // bit for bit.
      const d = surfaceDomain(surface.surface);
      return surfacePointAt(
        surface.surface,
        intoDomain(u, d.u[0], d.u[1], surface.periods.u),
        intoDomain(v, d.v[0], d.v[1], surface.periods.v),
      );
    }
    case "extrusion":
      // `u` is the swept curve's own parameter and `v` the multiplier on the
      // extrusion vector, magnitude included — so `v` is a length only when the
      // file wrote a unit vector, which it need not.
      return add(curvePointAt(surface.curve, u), scale(surface.direction, v));
    case "revolution": {
      // `u` is the angle and `v` the swept curve's parameter — that way round,
      // and the other way round would be a surface that looks plausible and is
      // transposed. ISO 10303-42 fixes it; nothing in the file restates it.
      const p = sub(curvePointAt(surface.curve, v), surface.origin);
      const a = surface.axis;
      // Rodrigues, written out rather than as a matrix: three terms, and the
      // middle one is the component along the axis, which does not turn.
      const along = dot(p, a);
      const turned = add(
        add(scale(p, Math.cos(u)), scale(cross(a, p), Math.sin(u))),
        scale(a, along * (1 - Math.cos(u))),
      );
      return add(surface.origin, turned);
    }
  }
}

/**
 * `AXIS1_PLACEMENT` — a point and a direction, with no reference direction.
 *
 * The lesser cousin of `AXIS2_PLACEMENT_3D`: a revolution needs an axis to turn
 * about and has no use for a frame, so the standard gives it one that carries
 * no handedness.
 */
function readAxis1(file: StepFile, id: number): Result<{ origin: Vec3; direction: Vec3 }> {
  const found = instance(file, id);
  if (!found.ok) return found;
  const record = recordNamed(found.value, "AXIS1_PLACEMENT");
  if (record === null) {
    return refuse("geometry.refuse.stepUnexpectedToken", {
      expected: "AXIS1_PLACEMENT",
      found: nameOf(found.value),
      id: num(id),
    });
  }
  const originId = refAt(found.value, record, 1);
  if (!originId.ok) return originId;
  const origin = readPoint(file, originId.value);
  if (!origin.ok) return origin;

  let direction = v3(0, 0, 1);
  const axisParam = record.params[2];
  if (axisParam !== undefined && axisParam.kind === "ref") {
    const read = readDirection(file, axisParam.id);
    if (!read.ok) return read;
    direction = read.value;
  }
  return ok({ origin: origin.value, direction });
}

/**
 * The distance from a point to the surface, or `null` where no closed form is
 * available.
 *
 * ⚠⚠ **This exists because measuring through parameter space gives the wrong
 * answer at a seam, and the wrong answer was driving refinement.** The obvious
 * way to ask how far a triangle strays from its surface is to take the
 * parameters of its corners, average them, and compare the surface there against
 * the triangle's centroid. That is right for a triangle sitting in the middle of
 * a face and badly wrong for one spanning a seam: on a cylinder or a cone,
 * `u = 0` and `u = 2π` are the same line in space, so a perfectly good sliver
 * along the seam averages to a parameter on the FAR SIDE of the body.
 *
 * Measured on the sphere-cone fixture: the cone's mesh was reported at 0.307
 * against a tolerance of 0.05 while its true worst deviation was **0.033** —
 * already inside the budget. The importer then refined the edges it thought were
 * at fault, and the mesh it produced next was genuinely worse, at 1.26. A false
 * measurement is not a cosmetic problem when something acts on it.
 *
 * Each analytic surface has an exact answer, all of them in the same shape: put
 * the point into the surface's own frame and reduce to a one-dimensional
 * distance. A NURBS surface has no closed form and returns `null` and the
 * caller falls back to parameter space.
 *
 * ⚠⚠ **That fallback was justified here by a claim about the FIXTURES — "a
 * lofted patch in these files is not periodic" — and the claim is no longer
 * true.** `i.step` is a cylinder converted to NURBS, and its
 * `B_SPLINE_SURFACE` carries `u_closed = .T.`: a periodic NURBS surface, which
 * is exactly the shape that made the cone report 0.307 against a true 0.033
 * when the seam averaged a parameter to the far side of the body.
 *
 * It is still sound, and now for a reason that is measured rather than assumed.
 * The mesh of `rational-curves` reports **0.02336** where an independent
 * measurement of the true worst is **0.02335** — agreeing to five decimals on a periodic
 * NURBS surface. What makes it hold is that the trimming ring is CONTINUOUS in
 * parameter space (`continueFrom` in `face.ts`), so no centroid is averaged
 * across a seam; periodicity alone was never the thing that mattered.
 *
 * ⚠ The general lesson, from the Draft session: **a fix applied to the reader
 * does not fix the fixture set.** This comment was written when the claim was
 * true, the fixture that falsifies it arrived for an unrelated reason, and
 * nothing pointed at the stale justification — the code was right throughout,
 * and the sentence explaining why had quietly stopped being the reason.
 */
export function distanceToSurface(surface: StepSurface, point: Vec3): number | null {
  const signed = signedDistanceToSurface(surface, point);
  return signed === null ? null : Math.abs(signed);
}

/**
 * `distanceToSurface` with its SIGN: positive away from the axis (or along a
 * plane's normal), negative towards it.
 *
 * ⚠⚠ Exists because an unsigned distance cannot locate the worst point of a
 * flat triangle on a SADDLE. On a torus's inner half the triangle's sag is
 * positive in some directions and negative in others, and a quadratic fitted
 * to absolute values puts its extremum in the wrong place. `refineFace` fits
 * the signed values. Added 2026-09-23.
 */
export function signedDistanceToSurface(surface: StepSurface, point: Vec3): number | null {
  // ⚠ A swept surface's distance depends on the swept CURVE, which is a
  // projection rather than a formula. Returning null sends the caller to the
  // parameter-space measure, which is sound for an extrusion and carries the
  // seam caveat for a revolution — see `surfacePeriods`.
  if (surface.kind === "nurbs" || surface.kind === "extrusion" || surface.kind === "revolution") {
    return null;
  }
  const p = surface.placement;
  const local = sub(point, p.origin);
  const axial = dot(local, p.z);
  const radial = Math.hypot(dot(local, p.x), dot(local, p.y));
  /** Of two signed candidates, the one nearer the surface, sign kept. */
  const nearer = (a: number, b: number): number => (Math.abs(a) <= Math.abs(b) ? a : b);
  switch (surface.kind) {
    case "plane":
      return axial;
    case "cylinder":
      return radial - surface.radius;
    case "cone": {
      // In a plane through the axis the cone is the line
      // `signed = radius + axial·tan(semi_angle)`, and the point sits at
      // signed radius `+radial` on one side and `−radial` on the other.
      // ⚠⚠ Both sides, since 2026-09-23: past the apex the cone is on the far
      // side, and measuring only the near one read `screw.step` 14.14 off a
      // cone its mesh lay on.
      const slope = Math.tan(surface.semiAngle);
      const line = surface.radius + axial * slope;
      return nearer(radial - line, -(radial + line)) / Math.hypot(1, slope);
    }
    case "sphere":
      return Math.hypot(radial, axial) - surface.radius;
    case "torus":
      // ⚠⚠ Both tube circles, centred at `±major`, for the same reason: a
      // spindle torus (`minor > major`) crosses the axis. For a ring torus the
      // far circle is never strictly nearer, so this is the old value there.
      return nearer(
        Math.hypot(radial - surface.major, axial) - surface.minor,
        Math.hypot(radial + surface.major, axial) - surface.minor,
      );
  }
}

/**
 * The period of each parameter direction, where it has one.
 *
 * ⚠⚠ **Needed to measure a triangle's deviation without being fooled by a
 * seam.** On a closed surface `u` and `u + 2π` are the same place, so a
 * perfectly good sliver lying along the seam has corners at both ends of the
 * parameter range, and averaging them lands on the far side of the body.
 *
 * The first fix for that was to stop using parameters at all and measure
 * geometrically — distance from the triangle to the surface. That killed the
 * false positive and lost something important with it: a triangle sitting on
 * the WRONG PART of the right surface is at zero distance from it. A mutation
 * that made every seam take the same pcurve branch — which folds a cylinder
 * inside out — went from killed to SURVIVING, because every vertex of the
 * folded mesh was still exactly on the cylinder.
 *
 * Unwrapping the parameters before averaging keeps both properties: the seam
 * sliver averages to a parameter beside itself, and a triangle in the wrong
 * place still shows up as one.
 */
export interface SurfacePeriods {
  readonly u: number | null;
  readonly v: number | null;
}

export function surfacePeriods(surface: StepSurface): SurfacePeriods {
  const turn = 2 * Math.PI;
  switch (surface.kind) {
    case "plane":
      return { u: null, v: null };
    case "cylinder":
    case "cone":
      return { u: turn, v: null };
    case "sphere":
      // Closed around the axis; `v` runs from pole to pole and stops.
      return { u: turn, v: null };
    case "torus":
      return { u: turn, v: turn };
    case "nurbs":
      // ⚠⚠ Until 2026-09-23 this was `{ u: null, v: null }`, on the reasoning
      // that a closed B-spline is written with repeated control points rather
      // than a flag this reader keeps. Fusion's `610_DC_Jack.step` face #797
      // is closed in `v` over [0, 2π], its ring crosses that seam, and with no
      // period `continueFrom` left the crossing as a jump of a whole period:
      // the worst triangle spanned the surface and the face met its tolerance
      // at 280×. See `nurbsPeriods`.
      return surface.periods;
    case "extrusion":
      // Periodic only if the swept curve is, which this does not claim.
      return { u: null, v: null };
    case "revolution":
      return { u: turn, v: null };
  }
}

/** Is the surface one a flat triangle can follow exactly? */
export const surfaceIsPlanar = (surface: StepSurface): boolean => surface.kind === "plane";

/**
 * How far a step in `u` and a step in `v` move on the surface, near `(u, v)`.
 *
 * ⚠⚠ **Parameter space has no metric of its own, and pretending it does is a
 * bug with a shape.** On a cylinder `u` is an angle and `v` is a length; a
 * triangulator comparing "1.5 in u" against "30 in v" is comparing radians with
 * millimetres, and will happily call a triangle sweeping half a fillet smaller
 * than one spanning its length.
 *
 * This is the diagonal of the first fundamental form — `|∂S/∂u|` and `|∂S/∂v|` —
 * by central difference rather than by five analytic derivatives. A difference
 * is enough because the only consumer SCALES parameter space with it, which is
 * a change of units and not a measurement: being a few percent off makes the
 * triangles very slightly differently shaped and cannot make them wrong.
 */
export function surfaceScaleAt(
  surface: StepSurface,
  u: number,
  v: number,
): { readonly u: number; readonly v: number } {
  // The step is derived, not chosen: a central difference trades a truncation
  // error growing with the square of the step against a rounding error falling
  // with it, and the two balance at the cube root of the machine epsilon.
  // Writing a number here instead would be a magnitude nobody could argue with,
  // which is what the tolerance discipline is about.
  const h = Math.cbrt(Number.EPSILON);
  const du = dist(surfaceAt(surface, u + h, v), surfaceAt(surface, u - h, v)) / (2 * h);
  const dv = dist(surfaceAt(surface, u, v + h), surfaceAt(surface, u, v - h)) / (2 * h);
  // A pole, a degenerate direction, or a surface flat in one parameter would
  // give zero and collapse the space it is meant to measure; falling back to 1
  // leaves that direction unscaled, which is the same as not knowing.
  return { u: du > 0 ? du : 1, v: dv > 0 ? dv : 1 };
}

/** `x` moved by whole periods into `[lo, hi]`; unchanged when already there or not periodic. */
export function intoDomain(x: number, lo: number, hi: number, period: number | null): number {
  if (period === null || (x >= lo && x <= hi)) return x;
  const moved = x - Math.floor((x - lo) / period) * period;
  // ⚠ Rounding can land a hair outside; the ends are the same place, so clamp.
  return Math.min(hi, Math.max(lo, moved));
}

/**
 * The directions in which a B-spline surface CLOSES, each with its period —
 * `hi − lo` of the domain, which is `2π` only when the writer chose angles.
 *
 * ⚠⚠⚠ **Decided by the GEOMETRY, not by the file's `u_closed` / `v_closed`.**
 * ISO 10303-42 states those flags, but they are the writer's claim, and over
 * the foreign corpora (634 B-spline faces, measured
 * 2026-09-23) they disagree with the surface: every face flagged `.T.` did
 * close (12 of 12), and **six faces flagged `.F.` close exactly** — control
 * rows identical bit for bit — in `bobbin.step` and `lamp.step`. A flag that
 * is wrong in one direction is not a test; the rims are.
 *
 * A direction closes when BOTH hold:
 *
 * 1. **Its two rims are one curve, point for point**, within the modelling
 *    tolerance — `S(·, lo)` against `S(·, hi)` at the SAME other parameter,
 *    because a period means `S(u, v + P) = S(u, v)`, not merely that the two
 *    rims trace the same locus. Where both ends of the knot vector are clamped
 *    and the two end rows carry proportional weights, each rim is the rational
 *    curve of ONE row of the net over the same basis and weights, so their
 *    difference is a convex combination of the row differences and
 *    `max |P_lo,i − P_hi,i|` BOUNDS it: exact, not sampled. Otherwise — an
 *    unclamped (periodic-form) knot vector, as in `CAP_50SGV_8_10.stp`, or
 *    weights that are not proportional — the rims are SAMPLED, `2·degree + 1`
 *    points per knot span of the other direction. ⚠ That is a measurement at
 *    samples, not a bound, and is the weaker half of this test.
 * 2. **The direction is not COLLAPSED.** Two rims closer than the tolerance
 *    are also what a sliver narrower than the tolerance has: `SOD_323.stp`
 *    has six B-spline faces whose domain in one direction is under 1e-5 wide
 *    and whose rims are 3e-7 to 1.5e-6 apart, inside that file's own
 *    tolerance. Nothing there wraps round. So some point of the surface along
 *    the direction must lie further from its rim than the tolerance — the
 *    iso-curve has to go somewhere before it comes back.
 *
 * ⚠ The period is exactly `hi − lo`, with no tolerance in it: the seam is
 * where the domain ends, and a period is a translation of the domain onto
 * itself. `surfaceAt` evaluates a closed direction modulo it.
 */
export function nurbsPeriods(s: NurbsSurface): SurfacePeriods {
  const d = surfaceDomain(s);
  const modelling = s.tolerance.modelling;
  const countU = s.controls.length;
  const countV = s.controls[0].length;
  const w = s.weights;

  /** Is the knot vector clamped (multiplicity `degree + 1`) at both ends? */
  const clamped = (knots: readonly number[], degree: number, count: number): boolean => {
    for (let i = 0; i <= degree; i++) {
      if (knots[i] !== knots[0] || knots[count + i] !== knots[count]) return false;
    }
    return true;
  };
  /** `2·degree + 1` samples over every non-empty span of a knot vector's domain. */
  const samples = (knots: readonly number[], degree: number, count: number): number[] => {
    const out: number[] = [];
    const per = 2 * degree + 1;
    for (let i = degree; i < count; i++) {
      const a = knots[i];
      const b = knots[i + 1];
      if (!(b > a)) continue;
      for (let k = 0; k < per; k++) out.push(a + ((b - a) * k) / per);
    }
    out.push(knots[count]);
    return out;
  };
  const gap = (a: Vec3, b: Vec3): number => dist(a, b);

  const closes = (along: "u" | "v"): number | null => {
    const [lo, hi] = along === "u" ? d.u : d.v;
    if (!(hi > lo)) return null;
    const at = (t: number, other: number): Vec3 =>
      along === "u" ? surfacePointAt(s, t, other) : surfacePointAt(s, other, t);
    const others =
      along === "u" ? samples(s.knotsV, s.degreeV, countV) : samples(s.knotsU, s.degreeU, countU);

    // 1. The rims coincide.
    const count = along === "u" ? countU : countV;
    const rowCount = along === "u" ? countV : countU;
    const control = (end: number, k: number): Vec3 =>
      along === "u" ? s.controls[end][k] : s.controls[k][end];
    const weight = (end: number, k: number): number =>
      w === undefined ? 1 : along === "u" ? w[end][k] : w[k][end];
    const isClamped =
      along === "u" ? clamped(s.knotsU, s.degreeU, countU) : clamped(s.knotsV, s.degreeV, countV);
    let proportional = isClamped;
    if (proportional) {
      const ratio = weight(count - 1, 0) / weight(0, 0);
      for (let k = 0; k < rowCount && proportional; k++) {
        if (weight(count - 1, k) !== ratio * weight(0, k)) proportional = false;
      }
    }
    if (proportional) {
      for (let k = 0; k < rowCount; k++) {
        if (!(gap(control(0, k), control(count - 1, k)) <= modelling)) return null;
      }
    } else {
      for (const o of others) if (!(gap(at(lo, o), at(hi, o)) <= modelling)) return null;
    }

    // 2. The direction is not collapsed.
    const along_ =
      along === "u" ? samples(s.knotsU, s.degreeU, countU) : samples(s.knotsV, s.degreeV, countV);
    for (const o of others) {
      const rim = at(lo, o);
      for (const t of along_) if (gap(at(t, o), rim) > modelling) return hi - lo;
    }
    return null;
  };

  return { u: closes("u"), v: closes("v") };
}
