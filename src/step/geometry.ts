import { num, ok, refuse, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import { add, cross, dist, dot, length as norm, scale, sub, v3, type Vec3 } from "../core/vec";
import { nurbsCurve, domainOf, type NurbsCurve } from "../nurbs/curve";
import { derivativesAtUnchecked, pointAtUnchecked } from "../nurbs/evaluate";
import { tessellateRange } from "../nurbs/tessellate";
import type { StepContext } from "./context";
import {
  booleanAt,
  instance,
  integerListAt,
  isA,
  nameOf,
  numberAt,
  numberListAt,
  recordNamed,
  refAt,
  refListAt,
} from "./model";
import type { StepFile, StepInstance, StepRecord } from "./parse";

/**
 * STEP geometry — points, placements and CURVES — T6.
 *
 * ⚠⚠ **Curves are converted to their own kind, not flattened into one.** Draft's
 * specification is explicit that *"CURVES are the part that always survives,
 * whatever the format"* — a STEP file's edges are things Draft can hold exactly —
 * and Draft holds lines, arcs and ellipses as first-class entities. Turning a
 * `CIRCLE` into a rational NURBS would be lossless as maths and lossy as
 * INTERCHANGE: Draft would receive a spline where it has an arc, and every
 * downstream thing that knows what an arc is would stop knowing.
 *
 * So `LINE`, `CIRCLE` and `ELLIPSE` stay analytic, and only a B-spline — a
 * `B_SPLINE_CURVE_WITH_KNOTS`, or a subtype whose knots are implied (see
 * `impliedKnots`) — becomes a `NurbsCurve`, which it already is.
 *
 * **The parameterisation is STEP's, exactly.** A `CIRCLE`'s parameter is the
 * angle in the placement's plane; a `LINE`'s is the multiplier on its direction
 * VECTOR, magnitude included. Keeping them means an edge's trim values, which
 * the file states in that parameterisation, need no conversion — and a
 * conversion is a place for a factor of `2π` to hide.
 */

/** An orthonormal frame — STEP's `AXIS2_PLACEMENT_3D`, made usable. */
export interface Placement {
  readonly origin: Vec3;
  readonly x: Vec3;
  readonly y: Vec3;
  readonly z: Vec3;
}

export type StepCurve =
  | { readonly kind: "line"; readonly id: number; readonly origin: Vec3; readonly direction: Vec3 }
  | { readonly kind: "circle"; readonly id: number; readonly placement: Placement; readonly radius: number }
  | {
      readonly kind: "ellipse";
      readonly id: number;
      readonly placement: Placement;
      readonly major: number;
      readonly minor: number;
    }
  | { readonly kind: "bspline"; readonly id: number; readonly curve: NurbsCurve };

/**
 * A length the file states, which must be a real number GREATER THAN ZERO.
 *
 * ⚠⚠ **`!(x > 0)` catches NaN and accepts Infinity**, and that is not a
 * near-miss — it is the two halves of one fault, and this guard had the wrong
 * half everywhere. NaN loses every comparison so `x > 0` is false and the
 * refusal fires; Infinity is ORDERED so `x > 0` is true and it sails through.
 * `Number.isNaN` does exactly the reverse. Only `Number.isFinite` catches both.
 *
 * Measured before this: a `CIRCLE` whose radius is written `1.E400` — which
 * parses to `Infinity` under IEEE 754 — imported with **`ok: true` and one
 * meshed face**.
 *
 * ⚠ Found by Draft's session reporting the identical signature on their own
 * solid dimensions, where `Math.min(20, 20, Infinity) / 2` produced a
 * confident maximum fillet radius of 10 for a box of infinite height. Same
 * fault, same direction, two repositories, no shared code.
 *
 * ⚠⚠ The fault is general: one path catches Infinity and leaks NaN, another
 * catches NaN and leaks Infinity. **A check written for the costume rather than the fault catches
 * half of it** — and which half is decided by which comparison the author
 * happened to reach for.
 */
export const positiveLength = (x: number): boolean => Number.isFinite(x) && x > 0;

const unit = (v: Vec3, id: number, what: string): Result<Vec3> => {
  const l = norm(v);
  if (!positiveLength(l)) return refuse("geometry.refuse.stepDegenerateGeometry", { id: num(id), what });
  return ok(scale(v, 1 / l));
};

/** `CARTESIAN_POINT` — 2D in a parameter space, 3D in the model. */
export function readPoint(file: StepFile, id: number): Result<Vec3> {
  const found = instance(file, id);
  if (!found.ok) return found;
  const record = recordNamed(found.value, "CARTESIAN_POINT");
  if (record === null) {
    return refuse("geometry.refuse.stepUnexpectedToken", {
      expected: "CARTESIAN_POINT",
      found: nameOf(found.value),
      id: num(id),
    });
  }
  const coords = numberListAt(found.value, record, 1);
  if (!coords.ok) return coords;
  return ok(v3(coords.value[0] ?? 0, coords.value[1] ?? 0, coords.value[2] ?? 0));
}

/** `DIRECTION`, normalised. A zero direction is a refusal, not a default. */
export function readDirection(file: StepFile, id: number): Result<Vec3> {
  const found = instance(file, id);
  if (!found.ok) return found;
  const record = recordNamed(found.value, "DIRECTION");
  if (record === null) {
    return refuse("geometry.refuse.stepUnexpectedToken", {
      expected: "DIRECTION",
      found: nameOf(found.value),
      id: num(id),
    });
  }
  const coords = numberListAt(found.value, record, 1);
  if (!coords.ok) return coords;
  return unit(v3(coords.value[0] ?? 0, coords.value[1] ?? 0, coords.value[2] ?? 0), id, "DIRECTION");
}

/**
 * `AXIS2_PLACEMENT_3D` — an origin, a Z and an approximate X.
 *
 * ⚠ **`ref_direction` is only approximately the X axis and STEP says so.** ISO
 * 10303-42 defines X as the ref_direction with its Z component projected out,
 * so a file whose two directions are not perpendicular — and real files have
 * them off by 1e-16 constantly — still defines an exact frame. Using
 * `ref_direction` unmodified builds a frame that is very slightly non-orthogonal
 * and puts a matching error into every point on every curve placed in it.
 *
 * Both directions may be `$`, in which case ISO 10303-42's defaults apply.
 */
export function readPlacement(file: StepFile, id: number): Result<Placement> {
  const found = instance(file, id);
  if (!found.ok) return found;

  // ⚠ **A 2D placement is a PARAMETER-SPACE frame, and it is not optional.**
  // Every pcurve that is a circle — which is every hole and every fillet on a
  // cylinder — positions itself with an `AXIS2_PLACEMENT_2D`, whose location is
  // a `(u, v)` pair and whose single direction is the u axis. Reading only the
  // 3D form leaves those faces unmeshed, and the shape they leave behind is a
  // hole in the solid rather than an error anyone would notice.
  const flat = recordNamed(found.value, "AXIS2_PLACEMENT_2D");
  if (flat !== null) {
    const originId = refAt(found.value, flat, 1);
    if (!originId.ok) return originId;
    const origin = readPoint(file, originId.value);
    if (!origin.ok) return origin;
    let x = v3(1, 0, 0);
    const refParam = flat.params[2];
    if (refParam !== undefined && refParam.kind === "ref") {
      const read = readDirection(file, refParam.id);
      if (!read.ok) return read;
      x = read.value;
    }
    // The frame is right-handed in the (u, v) plane; `z` exists only so that
    // one `Placement` type serves both spaces.
    return ok({ origin: origin.value, x, y: v3(-x.y, x.x, 0), z: v3(0, 0, 1) });
  }

  const record = recordNamed(found.value, "AXIS2_PLACEMENT_3D");
  if (record === null) {
    return refuse("geometry.refuse.stepUnexpectedToken", {
      expected: "AXIS2_PLACEMENT_3D or AXIS2_PLACEMENT_2D",
      found: nameOf(found.value),
      id: num(id),
    });
  }

  const originId = refAt(found.value, record, 1);
  if (!originId.ok) return originId;
  const origin = readPoint(file, originId.value);
  if (!origin.ok) return origin;

  let z = v3(0, 0, 1);
  const axisParam = record.params[2];
  if (axisParam !== undefined && axisParam.kind === "ref") {
    const read = readDirection(file, axisParam.id);
    if (!read.ok) return read;
    z = read.value;
  }

  let reference = Math.abs(z.x) > Math.abs(z.y) ? v3(0, 1, 0) : v3(1, 0, 0);
  const refParam = record.params[3];
  if (refParam !== undefined && refParam.kind === "ref") {
    const read = readDirection(file, refParam.id);
    if (!read.ok) return read;
    reference = read.value;
  }

  const x = unit(sub(reference, scale(z, dot(reference, z))), id, "ref_direction parallel to axis");
  if (!x.ok) return x;
  return ok({ origin: origin.value, x: x.value, y: cross(z, x.value), z });
}

/**
 * The curve a `#id` denotes.
 *
 * `SURFACE_CURVE` and `SEAM_CURVE` are unwrapped to their 3D geometry: both are
 * a 3D curve plus the same curve expressed in one or two surfaces' parameter
 * spaces, and the 3D one is what an edge is. The parameter-space copies matter
 * to face meshing and are read there, by name, rather than smuggled through
 * this return type.
 */
export function readCurve(file: StepFile, id: number, context: StepContext): Result<StepCurve> {
  return readCurveFrom(file, id, context, new Set());
}

/**
 * ⚠⚠ **`seen` because a curve can name another curve, and a file can make that
 * a cycle.** `SURFACE_CURVE`, `SEAM_CURVE` and `TRIMMED_CURVE` each read the
 * curve they wrap; one that wraps itself recursed until the stack overflowed
 * and THREW out of a function that returns a `Result` — the shape measured
 * 2026-09-23 on a self-referencing unit in `context.ts`.
 */
function readCurveFrom(
  file: StepFile,
  id: number,
  context: StepContext,
  seen: ReadonlySet<number>,
): Result<StepCurve> {
  if (seen.has(id)) {
    return refuse("geometry.refuse.stepUnsupportedCurve", { entity: "a curve that contains itself", id: num(id) });
  }
  const inside = new Set([...seen, id]);
  const found = instance(file, id);
  if (!found.ok) return found;
  const entity = found.value;

  for (const wrapper of ["SURFACE_CURVE", "SEAM_CURVE"]) {
    const record = recordNamed(entity, wrapper);
    if (record !== null) {
      const inner = refAt(entity, record, 1);
      if (!inner.ok) return inner;
      return readCurveFrom(file, inner.value, context, inside);
    }
  }

  /**
   * ⚠⚠ **`TRIMMED_CURVE` is read as its basis curve, and its trims are NOT
   * used** — which is right only where something else bounds the curve.
   *
   * ISO 10303-42: `TRIMMED_CURVE(name, basis_curve, trim_1, trim_2,
   * sense_agreement, master_representation)`, the trims being a point, a
   * parameter or both. One foreign writer emits one as the geometry of EVERY
   * arc edge. On an `EDGE_CURVE` the edge's own vertices bound it, so
   * the trims restate what the vertices already say — measured 2026-09-23 on
   * all 398 in that writer's corpus files (every one a `CIRCLE` basis, Cartesian
   * trims, `.T.`, an `EDGE_CURVE`'s geometry and nothing else): trim_1 sits on
   * the start vertex and trim_2 on the end, worst gap 9.5e-16 at radii of
   * 10 and up. As a pcurve, `parametersAlong` solves the parameters from the
   * points rather than trusting any range; as a swept curve, the face bounds
   * it.
   *
   * ⚠ Where NOTHING else bounds it — a curve standing alone in a wireframe —
   * dropping the trims would hand over a whole circle or an infinite line for
   * an arc or a segment. `recoverCurves` walks only edges, so it does not
   * reach one today; a reader of loose curves must not reuse this unchanged.
   *
   * ⚠⚠ **`sense_agreement` is NOT redundant, and dropping it would pick the
   * other arc.** An edge's `same_sense` is relative to its geometry, and a
   * `.F.` trimmed curve runs AGAINST its basis — so reading the bare basis
   * would walk a circle edge the other way round between the same two
   * vertices: the complement of the arc. The geometry is therefore returned
   * REVERSED, which keeps every consumer's `same_sense` logic unchanged. The
   * reversed parameterisation is `−t` on a line, `2π − t` on a conic (mod
   * 2π) and `a + b − t` on a spline — which is ASSUMED, not measured, to be
   * what a swept surface over such a curve means; no corpus file has one.
   */
  const trimmed = recordNamed(entity, "TRIMMED_CURVE");
  if (trimmed !== null) {
    const basisId = refAt(entity, trimmed, 1);
    if (!basisId.ok) return basisId;
    const basis = readCurveFrom(file, basisId.value, context, inside);
    if (!basis.ok) return basis;
    const sense = booleanAt(entity, trimmed, 4);
    if (!sense.ok) return sense;
    return sense.value ? basis : reversedCurve(basis.value, context.tolerance);
  }

  const line = recordNamed(entity, "LINE");
  if (line !== null) {
    const pointId = refAt(entity, line, 1);
    if (!pointId.ok) return pointId;
    const origin = readPoint(file, pointId.value);
    if (!origin.ok) return origin;
    const vectorId = refAt(entity, line, 2);
    if (!vectorId.ok) return vectorId;
    const direction = readVector(file, vectorId.value);
    if (!direction.ok) return direction;
    return ok({ kind: "line", id, origin: origin.value, direction: direction.value });
  }

  const circle = recordNamed(entity, "CIRCLE");
  if (circle !== null) {
    const placement = readConicPlacement(file, entity, circle);
    if (!placement.ok) return placement;
    const radius = numberAt(entity, circle, 2);
    if (!radius.ok) return radius;
    if (!positiveLength(radius.value)) {
      return refuse("geometry.refuse.stepDegenerateGeometry", { id: num(id), what: "CIRCLE radius" });
    }
    return ok({ kind: "circle", id, placement: placement.value, radius: radius.value });
  }

  const ellipse = recordNamed(entity, "ELLIPSE");
  if (ellipse !== null) {
    const placement = readConicPlacement(file, entity, ellipse);
    if (!placement.ok) return placement;
    const major = numberAt(entity, ellipse, 2);
    if (!major.ok) return major;
    const minor = numberAt(entity, ellipse, 3);
    if (!minor.ok) return minor;
    if (!positiveLength(major.value) || !positiveLength(minor.value)) {
      return refuse("geometry.refuse.stepDegenerateGeometry", { id: num(id), what: "ELLIPSE radii" });
    }
    return ok({
      kind: "ellipse",
      id,
      placement: placement.value,
      major: major.value,
      minor: minor.value,
    });
  }

  if (isA(entity, "B_SPLINE_CURVE_WITH_KNOTS") || impliedKnotForm(entity, "CURVE") !== null) {
    const curve = readBSplineCurve(file, entity, context.tolerance);
    if (!curve.ok) return curve;
    return ok({ kind: "bspline", id, curve: curve.value });
  }

  // A reason, naming what was found. A `POLYLINE` or an `OFFSET_CURVE_3D` is
  // not a bug here — it is a curve this tier does not carry.
  return refuse("geometry.refuse.stepUnsupportedCurve", {
    entity: nameOf(entity),
    id: num(id),
  });
}

/**
 * `VECTOR` — a direction and a magnitude, multiplied out.
 *
 * Exported because `surface.ts` needs it: a `SURFACE_OF_LINEAR_EXTRUSION`
 * sweeps along one, and its magnitude is part of the parameterisation rather
 * than a detail — `v` is a length only when the file wrote a unit vector.
 */
export function readVector(file: StepFile, id: number): Result<Vec3> {
  const found = instance(file, id);
  if (!found.ok) return found;
  const record = recordNamed(found.value, "VECTOR");
  if (record === null) {
    return refuse("geometry.refuse.stepUnexpectedToken", {
      expected: "VECTOR",
      found: nameOf(found.value),
      id: num(id),
    });
  }
  const directionId = refAt(found.value, record, 1);
  if (!directionId.ok) return directionId;
  const direction = readDirection(file, directionId.value);
  if (!direction.ok) return direction;
  const magnitude = numberAt(found.value, record, 2);
  if (!magnitude.ok) return magnitude;
  if (magnitude.value === 0) {
    return refuse("geometry.refuse.stepDegenerateGeometry", { id: num(id), what: "VECTOR magnitude" });
  }
  return ok(scale(direction.value, magnitude.value));
}

/** A conic's `position` — parameter 1 of both `CIRCLE` and `ELLIPSE`. */
function readConicPlacement(
  file: StepFile,
  entity: StepInstance,
  record: StepRecord,
): Result<Placement> {
  const placementId = refAt(entity, record, 1);
  if (!placementId.ok) return placementId;
  return readPlacement(file, placementId.value);
}

/**
 * `B_SPLINE_CURVE_WITH_KNOTS`, rational or not.
 *
 * ⚠ **The rational form is a COMPLEX instance** — `RATIONAL_B_SPLINE_CURVE`
 * carrying the weights sits beside `B_SPLINE_CURVE_WITH_KNOTS` carrying
 * everything else, in one `#id`. A reader that dispatches on a single entity
 * name reads the control points and misses the weights, producing a curve that
 * is right wherever the weights happen to be equal and wrong on precisely the
 * arcs a CAD system stored exactly.
 *
 * STEP states knots as distinct values plus multiplicities; `NurbsCurve` wants
 * them expanded, which is where the two representations meet.
 */
function readBSplineCurve(
  file: StepFile,
  entity: StepInstance,
  tol: Tolerance,
): Result<NurbsCurve> {
  const record = recordNamed(entity, "B_SPLINE_CURVE_WITH_KNOTS");
  const form = record === null ? impliedKnotForm(entity, "CURVE") : null;
  if (record === null && form === null) {
    return refuse("geometry.refuse.stepUnsupportedCurve", {
      entity: nameOf(entity),
      id: num(entity.id),
    });
  }

  /**
   * ⚠⚠ **A complex instance SPLITS the parameters, and does not merely add
   * weights to the simple ones.**
   *
   * The simple form is one record with everything in it:
   *
   *     B_SPLINE_CURVE_WITH_KNOTS('', degree, (points), form, closed,
   *                               selfInt, (mults), (knots), spec)
   *
   * The rational form is a complex instance where `B_SPLINE_CURVE` carries the
   * degree and the control points, `B_SPLINE_CURVE_WITH_KNOTS` carries ONLY the
   * knots, and the name lives in `REPRESENTATION_ITEM`:
   *
   *     ( BOUNDED_CURVE() B_SPLINE_CURVE(2,(#26,…),.UNSPECIFIED.,.T.,.F.)
   *       B_SPLINE_CURVE_WITH_KNOTS((1,2,2,2,2,1),(-2.09,0.,…),.UNSPECIFIED.)
   *       … RATIONAL_B_SPLINE_CURVE((1.,0.5,1.,0.5,…)) REPRESENTATION_ITEM('') )
   *
   * So there is no fixed index for the degree: it is parameter 1 in one layout
   * and parameter 0 of a DIFFERENT RECORD in the other, and reading the simple
   * offsets against a complex instance asks for a number where a list is.
   *
   * ⚠ The comment above this function has warned since it was written that a
   * reader dispatching on one entity name "misses the weights". It was right
   * about the shape and understated it — the weights are not the only thing in
   * the other record — and no fixture could tell, because every spline in the
   * suite was NON-rational with all weights 1. Dropping the weight read
   * entirely changed nothing and no test noticed. `i.step` is a cylinder put
   * through a wholesale conversion to NURBS, which is what a great many CAD
   * exports look like, and it refused all three faces on the first run.
   */
  const plain = recordNamed(entity, "B_SPLINE_CURVE");
  // ⚠ The simple implied-knot forms — `QUASI_UNIFORM_CURVE('C36',1,(…),…)` —
  // carry exactly `B_SPLINE_CURVE`'s own parameters, name first, so they read
  // at the simple offsets like `B_SPLINE_CURVE_WITH_KNOTS` does.
  const head = plain ?? record ?? form!.record;
  const degree = numberAt(entity, head, plain === null ? 1 : 0);
  if (!degree.ok) return degree;
  const controlIds = refListAt(entity, head, plain === null ? 2 : 1);
  if (!controlIds.ok) return controlIds;
  const controls: Vec3[] = [];
  for (const id of controlIds.value) {
    const point = readPoint(file, id);
    if (!point.ok) return point;
    controls.push(point.value);
  }

  const knots: number[] = [];
  if (record === null) {
    const implied = impliedKnots(form!.form, degree.value, controls.length, entity.id);
    if (!implied.ok) return implied;
    knots.push(...implied.value);
  }
  const multiplicities = record === null ? ok([]) : integerListAt(entity, record, plain === null ? 6 : 0);
  if (!multiplicities.ok) return multiplicities;
  const distinct = record === null ? ok([]) : numberListAt(entity, record, plain === null ? 7 : 1);
  if (!distinct.ok) return distinct;
  if (multiplicities.value.length !== distinct.value.length) {
    return refuse("geometry.refuse.stepDegenerateGeometry", {
      id: num(entity.id),
      what: "knot multiplicities do not match knot values",
    });
  }
  distinct.value.forEach((value, i) => {
    for (let k = 0; k < multiplicities.value[i]; k++) knots.push(value);
  });

  const rational = recordNamed(entity, "RATIONAL_B_SPLINE_CURVE");
  if (rational === null) {
    return nurbsCurve({ degree: degree.value, controls, knots }, tol);
  }
  const weights = numberListAt(entity, rational, 0);
  if (!weights.ok) return weights;
  return nurbsCurve({ degree: degree.value, controls, knots, weights: weights.value }, tol);
}

/**
 * The B-spline subtypes whose knots ISO 10303-42 IMPLIES rather than states.
 *
 * ⚠⚠ **They are not approximations and not a different curve kind.** Each is
 * a `B_SPLINE_CURVE` (or `_SURFACE`) whose knot vector is fixed by its degree
 * and control count, and some writers emit nothing else: every line and every
 * spline edge in the NIST files from one exporter is a
 * `QUASI_UNIFORM_CURVE`, and every face a `QUASI_UNIFORM_SURFACE` or a
 * rational `B_SPLINE_SURFACE_WITH_KNOTS`. Until 2026-09-23 this reader refused
 * all of them as unsupported, so those files meshed nothing.
 *
 * They arrive simple — `QUASI_UNIFORM_CURVE('E4',1,(#132,#133),…)`, with
 * `B_SPLINE_CURVE`'s own parameters — or complex, where the subtype's record is
 * EMPTY and the degree and control points sit in `B_SPLINE_CURVE`, exactly as
 * in the rational `WITH_KNOTS` layout: `( … B_SPLINE_CURVE(2,(…),…)
 * QUASI_UNIFORM_CURVE() RATIONAL_B_SPLINE_CURVE((…)) … )`.
 */
export type KnotForm = "uniform" | "quasiUniform" | "bezier";

const KNOT_FORMS: readonly { readonly name: string; readonly form: KnotForm }[] = [
  { name: "QUASI_UNIFORM", form: "quasiUniform" },
  { name: "UNIFORM", form: "uniform" },
  { name: "BEZIER", form: "bezier" },
];

/** Which implied-knot subtype this instance is, if any — `CURVE` or `SURFACE`. */
export function impliedKnotForm(
  entity: StepInstance,
  of: "CURVE" | "SURFACE",
): { readonly form: KnotForm; readonly record: StepRecord } | null {
  for (const { name, form } of KNOT_FORMS) {
    const record = recordNamed(entity, `${name}_${of}`);
    if (record !== null) return { form, record };
  }
  return null;
}

/**
 * The knot vector ISO 10303-42 implies for `count` control points of `degree`,
 * expanded — the `default_b_spline_knots` and `default_b_spline_knot_mult`
 * functions, with `k = count − 1` the upper control-point index:
 *
 *     uniform        −d, −d+1, …, k+1           every knot once
 *     quasiUniform   0, 1, …, k−d+1             ends d+1 times, the rest once
 *     bezier         0, 1, …, k/d               ends d+1 times, the rest d times
 *
 * ⚠ The VALUES are integers, not normalised to [0, 1], and that is load-bearing:
 * a face's pcurves are written in the surface's parameter space, so a
 * quasi-uniform surface with four spans has `u` in [0, 4] and a reader that
 * normalised would put every trimming loop a quarter of the size.
 *
 * ⚠ A piecewise Bézier needs `k` divisible by `d` — whole segments — and one
 * that is not is refused rather than rounded.
 */
export function impliedKnots(
  form: KnotForm,
  degree: number,
  count: number,
  id: number,
): Result<number[]> {
  const k = count - 1;
  if (!Number.isInteger(degree) || degree < 1 || count < degree + 1) {
    return refuse("geometry.refuse.stepDegenerateGeometry", {
      id: num(id),
      what: "spline degree and control point count",
    });
  }
  const knots: number[] = [];
  if (form === "uniform") {
    for (let i = -degree; i <= k + 1; i++) knots.push(i);
    return ok(knots);
  }
  const last = form === "quasiUniform" ? k - degree + 1 : k / degree;
  if (!Number.isInteger(last)) {
    return refuse("geometry.refuse.stepDegenerateGeometry", {
      id: num(id),
      what: "Bezier control point count is not whole segments",
    });
  }
  const interior = form === "quasiUniform" ? 1 : degree;
  for (let value = 0; value <= last; value++) {
    const times = value === 0 || value === last ? degree + 1 : interior;
    for (let m = 0; m < times; m++) knots.push(value);
  }
  return ok(knots);
}

/**
 * The same point set traversed the other way — for a `TRIMMED_CURVE` whose
 * `sense_agreement` is `.F.`.
 *
 * A line's direction is negated; a conic's frame keeps its x axis and flips y
 * and z, so `t ↦ −t`; a spline's control points and weights are reversed and
 * its knots reflected about the middle of its domain.
 */
function reversedCurve(curve: StepCurve, tol: Tolerance): Result<StepCurve> {
  switch (curve.kind) {
    case "line":
      return ok({ ...curve, direction: scale(curve.direction, -1) });
    case "circle":
    case "ellipse": {
      const p = curve.placement;
      return ok({ ...curve, placement: { ...p, y: scale(p.y, -1), z: scale(p.z, -1) } });
    }
    case "bspline": {
      const c = curve.curve;
      const [lo, hi] = domainOf(c);
      const reversed = nurbsCurve(
        {
          degree: c.degree,
          controls: [...c.controls].reverse(),
          knots: c.knots.map((u) => lo + hi - u).reverse(),
          ...(c.weights === undefined ? {} : { weights: [...c.weights].reverse() }),
        },
        tol,
      );
      if (!reversed.ok) return reversed;
      return ok({ kind: "bspline", id: curve.id, curve: reversed.value });
    }
  }
}

// ── Evaluating a STEP curve in STEP's own parameterisation ──────────────────

/** The point at parameter `t`, in the curve's own parameterisation. */
export function curvePointAt(curve: StepCurve, t: number): Vec3 {
  switch (curve.kind) {
    case "line":
      return add(curve.origin, scale(curve.direction, t));
    case "circle": {
      const { placement: p, radius: r } = curve;
      return add(p.origin, add(scale(p.x, r * Math.cos(t)), scale(p.y, r * Math.sin(t))));
    }
    case "ellipse": {
      const { placement: p } = curve;
      return add(
        p.origin,
        add(scale(p.x, curve.major * Math.cos(t)), scale(p.y, curve.minor * Math.sin(t))),
      );
    }
    case "bspline":
      return pointAtUnchecked(curve.curve, t);
  }
}

/** The parameter range the curve is defined over, before any edge trims it. */
export function curveDomain(curve: StepCurve): readonly [number, number] {
  switch (curve.kind) {
    case "line":
      // A line is infinite; the range is whatever the edge says. Reporting the
      // whole real line would be true and useless, so the caller is expected to
      // trim, and `paramAtPoint` is how it does.
      return [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY];
    case "circle":
    case "ellipse":
      return [0, 2 * Math.PI];
    case "bspline":
      return domainOf(curve.curve);
  }
}

/** Is this curve closed on itself — a full circle, or a periodic spline? */
export const curveIsClosed = (curve: StepCurve, tol: Tolerance): boolean => {
  if (curve.kind === "circle" || curve.kind === "ellipse") return true;
  const [lo, hi] = curveDomain(curve);
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return false;
  return dist(curvePointAt(curve, lo), curvePointAt(curve, hi)) <= tol.modelling;
};

/**
 * The parameter at which the curve passes through `point`.
 *
 * ⚠ **This is what an edge's trim values actually are.** STEP gives an
 * `EDGE_CURVE` its two ends as `VERTEX_POINT`s — positions, not parameters —
 * so the range has to be recovered. Closed forms exist for a line and the two
 * conics and are used, because a numeric search on a straight line would be
 * both slower and less accurate than the projection that defines it.
 *
 * For a B-spline the ends of the domain are tried FIRST. That is not an
 * optimisation: an edge on a spline almost always spans the whole curve, the
 * ends are then exact, and the alternative — a sampled search that lands 1e-12
 * inside the domain — would put a gap between two edges that share a vertex.
 */
export function paramAtPoint(curve: StepCurve, point: Vec3, tol: Tolerance): Result<number> {
  switch (curve.kind) {
    case "line": {
      const d = dot(curve.direction, curve.direction);
      return ok(dot(sub(point, curve.origin), curve.direction) / d);
    }
    case "circle":
    case "ellipse": {
      const { placement: p } = curve;
      const local = sub(point, p.origin);
      const a = curve.kind === "circle" ? curve.radius : curve.major;
      const b = curve.kind === "circle" ? curve.radius : curve.minor;
      const t = Math.atan2(dot(local, p.y) / b, dot(local, p.x) / a);
      return ok(t < 0 ? t + 2 * Math.PI : t);
    }
    case "bspline": {
      const [lo, hi] = domainOf(curve.curve);
      /**
       * ⚠⚠ The NEARER end, not the first one within tolerance. Until
       * 2026-09-23 this tried `lo` first, so on a spline shorter than the
       * modelling tolerance both vertices matched `lo` and the edge collapsed
       * to `[lo, lo]`: `SOD_323.stp` edge #1740, 7.6e-7 long against the
       * file's stated 2e-6, refused its face as `parameterOutsideDomain`.
       */
      const toLo = dist(pointAtUnchecked(curve.curve, lo), point);
      const toHi = dist(pointAtUnchecked(curve.curve, hi), point);
      if (Math.min(toLo, toHi) <= tol.modelling) return ok(toHi < toLo ? hi : lo);
      return projectOntoNurbs(curve.curve, point, lo, hi, tol);
    }
  }
}

/**
 * The nearest parameter on a NURBS to a point, by sampling then Newton.
 *
 * Sample-then-refine, for the reason Draft's `curveIntersect.ts` gives for the
 * same shape: the sampling decides WHICH root is found and the refinement
 * decides how accurate it is, and conflating them puts the answer visibly off
 * the geometry. Newton is on `f(u) = (C(u) − P) · C'(u) = 0` — the stationary
 * condition for distance — whose derivative needs `C''`, which is why T0's
 * second derivative is load-bearing here and not only in Draft's offset.
 */
function projectOntoNurbs(
  curve: NurbsCurve,
  point: Vec3,
  lo: number,
  hi: number,
  tol: Tolerance,
): Result<number> {
  const SAMPLES = 64;
  let best = lo;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let i = 0; i <= SAMPLES; i++) {
    const u = lo + ((hi - lo) * i) / SAMPLES;
    const d = dist(pointAtUnchecked(curve, u), point);
    if (d < bestDistance) {
      bestDistance = d;
      best = u;
    }
  }

  let u = best;
  for (let step = 0; step < 32; step++) {
    const jet = derivativesAtUnchecked(curve, u);
    const delta = sub(jet.point, point);
    const f = dot(delta, jet.first);
    const df = dot(jet.first, jet.first) + dot(delta, jet.second);
    if (df === 0) break;
    const next = Math.max(lo, Math.min(hi, u - f / df));
    if (next === u) break;
    u = next;
  }

  if (dist(pointAtUnchecked(curve, u), point) > tol.modelling) {
    return refuse("geometry.refuse.stepPointNotOnCurve", {
      distance: num(dist(pointAtUnchecked(curve, u), point)),
      tolerance: num(tol.modelling),
    });
  }
  return ok(u);
}

/**
 * A polyline along part of a curve, within the tessellation tolerance.
 *
 * Each kind is tessellated by the bound that fits it, rather than everything
 * being pushed through one:
 *
 * - A **line** is its two endpoints. Subdividing a straight line to a chord
 *   tolerance is a loop that terminates immediately and a reader who wonders why.
 * - A **circle**'s chord error is its sagitta, `r(1 − cos(Δ/2))`, solved for the
 *   step exactly. The same closed form Draft uses in `curveIntersect.ts`.
 * - An **ellipse** is the affine image of a unit circle, and an affine map
 *   stretches a deviation by at most its largest singular value — the major
 *   radius. So bounding the unit circle's sagitta by `tolerance / major` bounds
 *   the ellipse's by `tolerance`. Conservative near the ends of the minor axis
 *   and rigorous everywhere, which is the right way round.
 * - A **B-spline** goes through T0's convex-hull subdivision, which is the only
 *   one of the four that had to be argued for (see `tessellate.ts`).
 */
export interface CurveSample {
  /** The curve's own parameter, in STEP's parameterisation. */
  readonly t: number;
  readonly p: Vec3;
}

export function tessellateStepCurve(
  curve: StepCurve,
  t0: number,
  t1: number,
  tol: Tolerance,
): Result<CurveSample[]> {
  if (curve.kind === "line") {
    return ok([
      { t: t0, p: curvePointAt(curve, t0) },
      { t: t1, p: curvePointAt(curve, t1) },
    ]);
  }

  if (curve.kind === "circle" || curve.kind === "ellipse") {
    const radius = curve.kind === "circle" ? curve.radius : curve.major;
    const sweep = t1 - t0;
    // `1 − tolerance/radius` below −1 means the tolerance exceeds the diameter,
    // where a single chord is already inside it; the clamp is what makes that
    // case one segment rather than a NaN.
    const ratio = Math.max(-1, 1 - Math.min(tol.tessellation, radius) / radius);
    const step = 2 * Math.acos(ratio);
    const n = Math.min(MAX_CONIC_SAMPLES, Math.max(1, Math.ceil(Math.abs(sweep) / step)));
    const out: CurveSample[] = [];
    for (let i = 0; i <= n; i++) {
      const t = t0 + (sweep * i) / n;
      out.push({ t, p: curvePointAt(curve, t) });
    }
    return ok(out);
  }

  const samples = tessellateRange(curve.curve, t0, t1, tol);
  if (!samples.ok) return samples;
  /**
   * ⚠⚠ **T6 is the caller that needs the guarantee, so T6 asks for it.**
   *
   * `tessellateRange` reports non-convergence with a flag rather than refusing,
   * because a renderer needs points and an unverified polyline is usually
   * fine. A STEP face is not that caller: an edge that did not converge must
   * become a REFUSED FACE, counted in `facesRefused` and named in the
   * degradation report, or T6's whole promise — that it says what it lost —
   * stops being true.
   *
   * ⚠ This is the refusal that used to live inside `tessellate`. It did not
   * disappear; it moved to the place that actually depends on it.
   */
  if (!samples.value.withinTolerance) {
    return refuse("geometry.refuse.tessellationDidNotConverge", {
      lo: num(t0),
      hi: num(t1),
      tolerance: num(tol.tessellation),
    });
  }
  const out = samples.value.samples.map((s) => ({ t: s.u, p: s.p }));
  // `tessellateRange` walks increasing parameter; an edge traversed backwards
  // wants the same points in the other order, and reversing here keeps the
  // parameters attached to their points rather than recomputing them.
  return ok(t1 < t0 ? out.reverse() : out);
}

/**
 * The most points a single conic edge is sampled at.
 *
 * A COUNT, not a floor on the angular step, and the difference is the
 * tolerance discipline's whole subject. A floor is a magnitude - a smallest meaningful angle - and
 * nobody can say what it should be. A count says what it means: this is how
 * many points anyone can use for one arc, and it is the same kind of structural
 * cap as the subdivision depth in `tessellate.ts`. It binds only when a caller
 * asks for a chord tolerance far below the radius, where the step underflows
 * toward zero.
 *
 * ⚠⚠ **And it is SILENT when it binds.** `Math.min` clamps the count and
 * nothing is flagged, refused or reported — unlike the B-spline branch below,
 * which turns non-convergence into `tessellationDidNotConverge` and a refused
 * face. **So a conic edge that needed more points than this simply gets fewer,
 * and the face is built over a boundary that missed its tolerance with nothing
 * saying so.**
 *
 * ⚠ It does not bind on any fixture in the corpus — `worstEdgeDeviation` shows
 * every boundary inside tolerance at four levels — so this is LATENT rather
 * than live. But that instrument arrived long after this cap did, and for most
 * of the cap's life nothing could have detected it firing. **A silent cap is
 * the shape that has cost this project the most.**
 */
const MAX_CONIC_SAMPLES = 1 << 20;
