import { readFileSync } from "node:fs";

import { tolerance, type Tolerance } from "../../src/core/tolerance";
import { v3, type Vec3 } from "../../src/core/vec";
import { nurbsSurface, type NurbsSurface } from "../../src/nurbs/surface";
import { parseStepFile } from "../../src/step/parse";
import { readContext, type StepContext } from "../../src/step/context";
import { readSurface, type StepSurface } from "../../src/step/surface";
import { meshFace, readFaceRings } from "../../src/step/face";
import { instancesOf, recordNamed, refAt } from "../../src/step/model";
import type { Placement } from "../../src/step/geometry";

/**
 * ⚠⚠ **The real corpus, as `(exact surface, 3-D box, exact NURBS)` per face —
 * built HERE and not in `src/`, on purpose.**
 *
 * **No 3-D bounding volume exists anywhere in `src/`**, and a census is not a reason to put one there: a box is
 * a decision about what a B-rep carries, and this file only needs one to decide
 * which face pairs are worth asking about. `src/` is unchanged by any of this.
 *
 * ⚠ Everything here is in the FILE'S OWN LENGTH UNIT. `readSurface` returns the
 * file's numbers and `meshFace` meshes in the same frame, so the two agree;
 * `importStep` is what converts to millimetres, and going through it would put
 * a unit conversion between the surface and the box. Tangency is scale-free, so
 * nothing below depends on which unit it is.
 */

export interface Box {
  readonly lo: readonly [number, number, number];
  readonly hi: readonly [number, number, number];
}

export interface CorpusFace {
  readonly id: number;
  readonly kind: StepSurface["kind"] | "?";
  readonly step: StepSurface | null;
  readonly box: Box | null;
  /** The same surface as an exact NURBS, or `null` if this reader cannot. */
  readonly nurbs: NurbsSurface | null;
  /** Why there is no NURBS, for a census that must not silently drop faces. */
  readonly why: string;
}

const W = Math.SQRT1_2;
const RING: readonly (readonly [number, number])[] = [
  [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0],
];
const RING_W = RING.map((_, i) => (i % 2 === 1 ? W : 1));
const RING_KNOTS = [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4];

export const boxDiagonal = (b: Box): number =>
  Math.hypot(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1], b.hi[2] - b.lo[2]);

/** Do the two boxes touch or overlap, allowing `pad` of slack on each? */
export const boxesOverlap = (a: Box, b: Box, pad: number): boolean =>
  [0, 1, 2].every((i) => a.lo[i] - pad <= b.hi[i] + pad && b.lo[i] - pad <= a.hi[i] + pad);

const dotv = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;

/** The extent of `box`'s eight corners along `dir`, measured from `origin`. */
function extentAlong(box: Box, origin: Vec3, dir: Vec3): [number, number] {
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < 8; i++) {
    const p = v3(
      (i & 1 ? box.hi : box.lo)[0] - origin.x,
      (i & 2 ? box.hi : box.lo)[1] - origin.y,
      (i & 4 ? box.hi : box.lo)[2] - origin.z,
    );
    const s = dotv(p, dir);
    lo = Math.min(lo, s);
    hi = Math.max(hi, s);
  }
  return [lo, hi];
}

const placed = (p: Placement, a: number, b: number, c: number): Vec3 =>
  v3(
    p.origin.x + a * p.x.x + b * p.y.x + c * p.z.x,
    p.origin.y + a * p.x.y + b * p.y.y + c * p.z.y,
    p.origin.z + a * p.x.z + b * p.y.z + c * p.z.z,
  );

/**
 * The same surface the file states, as an exact NURBS, extended over the face's
 * own box where the analytic surface is unbounded.
 *
 * ⚠ Exact, not fitted: the rational quadratic circle is the conic exactly, and
 * a cone is a ruled surface between two such circles because the representation
 * is affine in the radius. `test/nurbs/branchPointCensus.test.ts` measures the
 * claim rather than asserting it — every sample must lie on the STEP surface's
 * own closed form.
 */
export function stepSurfaceAsNurbs(
  s: StepSurface,
  box: Box,
  t: Tolerance,
  grow = 0.25,
): NurbsSurface | null {
  const build = (input: Parameters<typeof nurbsSurface>[0]): NurbsSurface | null => {
    const r = nurbsSurface(input, t);
    return r.ok ? r.value : null;
  };
  const pad = grow * Math.max(boxDiagonal(box), 1e-12);

  switch (s.kind) {
    case "nurbs":
      return s.surface;
    case "plane": {
      const [a0, a1] = extentAlong(box, s.placement.origin, s.placement.x);
      const [b0, b1] = extentAlong(box, s.placement.origin, s.placement.y);
      return build({
        degreeU: 1,
        degreeV: 1,
        controls: [
          [placed(s.placement, a0 - pad, b0 - pad, 0), placed(s.placement, a0 - pad, b1 + pad, 0)],
          [placed(s.placement, a1 + pad, b0 - pad, 0), placed(s.placement, a1 + pad, b1 + pad, 0)],
        ],
        knotsU: [0, 0, 1, 1],
        knotsV: [0, 0, 1, 1],
      });
    }
    case "cylinder": {
      const [z0, z1] = extentAlong(box, s.placement.origin, s.placement.z);
      return build({
        degreeU: 2,
        degreeV: 1,
        controls: RING.map(([cx, cy]) => [
          placed(s.placement, cx * s.radius, cy * s.radius, z0 - pad),
          placed(s.placement, cx * s.radius, cy * s.radius, z1 + pad),
        ]),
        weights: RING.map((_, i) => [RING_W[i], RING_W[i]]),
        knotsU: RING_KNOTS,
        knotsV: [0, 0, 1, 1],
      });
    }
    case "cone": {
      /**
       * ⚠⚠ **Never extended past the APEX.** `radius + v·tan` going negative
       * puts the control ring on the OTHER NAPPE, which is a different surface
       * from the one `distanceToSurface` describes — measured 4.3e-1 relative
       * off-surface on NIST `#368` before this clamp existed, and that reading
       * is what stopped the census being run against a broken instrument.
       */
      const tan = Math.tan(s.semiAngle);
      const [z0raw, z1raw] = extentAlong(box, s.placement.origin, s.placement.z);
      let z0 = z0raw - pad;
      let z1 = z1raw + pad;
      if (tan !== 0) {
        const vApex = -s.radius / tan;
        if (tan > 0) z0 = Math.max(z0, vApex);
        else z1 = Math.min(z1, vApex);
      }
      if (!(z1 > z0)) return null;
      const r0 = s.radius + z0 * tan;
      const r1 = s.radius + z1 * tan;
      return build({
        degreeU: 2,
        degreeV: 1,
        controls: RING.map(([cx, cy]) => [
          placed(s.placement, cx * r0, cy * r0, z0),
          placed(s.placement, cx * r1, cy * r1, z1),
        ]),
        weights: RING.map((_, i) => [RING_W[i], RING_W[i]]),
        knotsU: RING_KNOTS,
        knotsV: [0, 0, 1, 1],
      });
    }
    case "sphere": {
      const r = s.radius;
      const meridian: readonly (readonly [number, number])[] = [[0, -r], [r, -r], [r, 0], [r, r], [0, r]];
      const meridianW = [1, W, 1, W, 1];
      return build({
        degreeU: 2,
        degreeV: 2,
        controls: RING.map(([cx, cy]) =>
          meridian.map(([rho, z]) => placed(s.placement, cx * rho, cy * rho, z)),
        ),
        weights: RING.map((_, i) => meridianW.map((mw) => RING_W[i] * mw)),
        knotsU: RING_KNOTS,
        knotsV: [0, 0, 0, 1, 1, 2, 2, 2],
      });
    }
    case "torus": {
      return build({
        degreeU: 2,
        degreeV: 2,
        controls: RING.map(([cx, cy]) =>
          RING.map(([mr, mz]) => {
            const rho = s.major + s.minor * mr;
            return placed(s.placement, cx * rho, cy * rho, s.minor * mz);
          }),
        ),
        weights: RING.map((_, i) => RING.map((_j, j) => RING_W[i] * RING_W[j])),
        knotsU: RING_KNOTS,
        knotsV: RING_KNOTS,
      });
    }
    default:
      // `extrusion` and `revolution` carry a swept CURVE, which this reader
      // does not turn into a surface. Counted, never silently dropped.
      return null;
  }
}

export interface LoadedCorpus {
  readonly faces: readonly CorpusFace[];
  readonly context: StepContext;
  /** The largest face box's diagonal — the model's own scale, in file units. */
  readonly modelScale: number;
}

export function loadCorpus(file: string, modelling = 1e-7, tess = 0.05): LoadedCorpus {
  const t = tolerance(modelling, tess);
  if (!t.ok) throw new Error("tolerance");
  const url = new URL(`../step/fixtures/${file}`, import.meta.url);
  const parsed = parseStepFile(readFileSync(url.pathname, "utf8"));
  if (!parsed.ok) throw new Error(`parse: ${parsed.refusal.key}`);
  const context = readContext(parsed.value, t.value);
  if (!context.ok) throw new Error(`context: ${context.refusal.key}`);

  const faces: CorpusFace[] = [];
  for (const inst of instancesOf(parsed.value, "ADVANCED_FACE")) {
    const record = recordNamed(inst, "FACE_SURFACE") ?? recordNamed(inst, "ADVANCED_FACE");
    const surfaceId = record === null ? null : refAt(inst, record, 2);
    if (record === null || surfaceId === null || !surfaceId.ok) {
      faces.push({ id: inst.id, kind: "?", step: null, box: null, nurbs: null, why: "noSurfaceRef" });
      continue;
    }
    const surface = readSurface(parsed.value, surfaceId.value, context.value);
    if (!surface.ok) {
      faces.push({ id: inst.id, kind: "?", step: null, box: null, nurbs: null, why: `surface:${surface.refusal.key}` });
      continue;
    }
    const lo: [number, number, number] = [Infinity, Infinity, Infinity];
    const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    const eat = (p: Vec3): void => {
      const c = [p.x, p.y, p.z];
      for (let i = 0; i < 3; i++) {
        lo[i] = Math.min(lo[i], c[i]);
        hi[i] = Math.max(hi[i], c[i]);
      }
    };
    let why = "mesh";
    const meshed = meshFace(parsed.value, inst.id, context.value);
    if (meshed.ok) {
      for (const p of meshed.value.mesh.positions) eat(p);
    } else {
      const rings = readFaceRings(parsed.value, inst.id, context.value);
      if (!rings.ok) {
        faces.push({ id: inst.id, kind: surface.value.kind, step: surface.value, box: null, nurbs: null, why: `noBox:${meshed.refusal.key}` });
        continue;
      }
      for (const ring of rings.value.rings) for (const p of ring.xyz) eat(p);
      why = `rings:${meshed.refusal.key}`;
    }
    if (!lo.every(Number.isFinite) || !hi.every(Number.isFinite)) {
      faces.push({ id: inst.id, kind: surface.value.kind, step: surface.value, box: null, nurbs: null, why: "emptyBox" });
      continue;
    }
    const box: Box = { lo, hi };
    const nurbs = stepSurfaceAsNurbs(surface.value, box, context.value.tolerance);
    faces.push({
      id: inst.id,
      kind: surface.value.kind,
      step: surface.value,
      box,
      nurbs,
      why: nurbs === null ? `unconvertible:${surface.value.kind}` : why,
    });
  }
  const modelScale = Math.max(
    ...faces.filter((f) => f.box !== null).map((f) => boxDiagonal(f.box as Box)),
    1,
  );
  return { faces, context: context.value, modelScale };
}

/**
 * ⚠⚠ **The input-side instrument: decide tangency from the INPUT NUMBERS, in
 * closed form, and report how far the relation is from holding in ULP OF THE
 * MODEL.**
 *
 * Branch-point scoping hypothesised that branch points in a real model cannot
 * arise from generic geometry — a one-ULP window means they arise because
 * someone typed the same number twice — and that the right instrument
 * would therefore be an `O(1)` exact check on the input rather than a search
 * over the parameter domain. This is that check, for the pair kinds the corpus
 * actually contains.
 *
 * ⚠⚠ **The residual is measured in ULP of the MODEL, and the first version
 * measured it in ULP of the quantity compared.** That reported `4.5e15 ULP` for
 * a common-perpendicular distance of `1.3e-17` that should have been `0` —
 * dividing a rounding-sized residual by a rounding-sized scale. The quantity's
 * own magnitude is the wrong denominator exactly where the relation holds.
 *
 * ⚠⚠ **Sound in ONE direction only.** A `locus` other than `"none"` is a
 * closed-form theorem about these two surfaces. `"none"` means *this relation
 * does not hold*, which is not the same as *no tangency exists*: the relations
 * below are the ones this corpus needed, and `"undecided"` is returned honestly
 * for every pair of kinds that has none written.
 */
export interface TangencyVerdict {
  /** What the tangency locus IS, when the relation holds. */
  readonly locus: "none" | "point" | "curve" | "surface" | "undecided";
  /** How far the relation is from holding, in ULP of the model scale. */
  readonly ulp: number;
  readonly relation: string;
}

const sub3 = (a: Vec3, b: Vec3): Vec3 => v3(a.x - b.x, a.y - b.y, a.z - b.z);
const cross3 = (a: Vec3, b: Vec3): Vec3 =>
  v3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const norm3 = (a: Vec3): number => Math.hypot(a.x, a.y, a.z);
/** The component of `w` perpendicular to the unit vector `axis`. */
const perpTo = (w: Vec3, axis: Vec3): number => {
  const along = dotv(w, axis);
  return norm3(v3(w.x - along * axis.x, w.y - along * axis.y, w.z - along * axis.z));
};

export function exactTangency(a: StepSurface, b: StepSurface, modelScale: number): TangencyVerdict {
  const floor = Math.max(modelScale, Number.MIN_VALUE) * Number.EPSILON;
  /** `|x − y|` in ULP of the model. */
  const gap = (x: number, y: number): number => Math.abs(x - y) / floor;
  /**
   * ⚠⚠ **"Exact" is ONE ULP of the model, not bit equality, and the corpus
   * says the choice does not matter.** Measured over NIST's 372
   * box-overlapping pairs, the residuals land in two clumps with **ten orders
   * of empty space between them**: 41 at exactly `0`, 29 in `(0, 1]`, **none
   * at all between 1 and 1.7e10**, and 280 above. A relation like
   * `|c₁−c₂| == r₁+r₂` goes through a square root, so a genuine coincidence
   * reaches the comparison a fraction of an ULP out; bit equality would have
   * called 29 exact coincidences generic. The cut may be put anywhere in
   * `[1, 1.7e10]` and nothing in the corpus moves.
   */
  const holds = (u: number): boolean => u <= 1;
  const near = (...candidates: number[]): number => Math.min(...candidates);

  const kinds = [a.kind, b.kind].sort().join("/");
  const A = a.kind <= b.kind ? a : b;
  const B = a.kind <= b.kind ? b : a;

  switch (kinds) {
    case "plane/plane": {
      if (A.kind !== "plane" || B.kind !== "plane") break;
      const c = norm3(cross3(A.placement.z, B.placement.z));
      // ⚠ `Infinity`, not a number: this is a DIRECTION condition, and reporting
      // it on the same ULP-of-the-model scale as a distance would put a
      // dimensionless residual into a column of lengths. The pairs that fail a
      // direction test are not "nearly tangent by a little".
      if (c !== 0) return { locus: "none", ulp: Number.POSITIVE_INFINITY, relation: "normals not parallel" };
      const off = Math.abs(dotv(sub3(B.placement.origin, A.placement.origin), A.placement.z)) / floor;
      return holds(off)
        ? { locus: "surface", ulp: off, relation: "coincident planes — tangent EVERYWHERE" }
        : { locus: "none", ulp: off, relation: "parallel planes, apart" };
    }
    case "cylinder/plane": {
      const P = A.kind === "plane" ? A : B;
      const C = A.kind === "plane" ? B : A;
      if (P.kind !== "plane" || C.kind !== "cylinder") break;
      const perp = dotv(P.placement.z, C.placement.z);
      if (perp !== 0) {
        // ⚠ `Infinity` for the same reason as `plane/plane` above.
        return { locus: "none", ulp: Number.POSITIVE_INFINITY, relation: "axis not parallel to the plane" };
      }
      const off = Math.abs(dotv(sub3(C.placement.origin, P.placement.origin), P.placement.z));
      const u = gap(off, C.radius);
      return { locus: holds(u) ? "curve" : "none", ulp: u, relation: "axis ∥ plane and dist == r → a RULING LINE" };
    }
    case "plane/sphere": {
      const P = A.kind === "plane" ? A : B;
      const S = A.kind === "plane" ? B : A;
      if (P.kind !== "plane" || S.kind !== "sphere") break;
      const off = Math.abs(dotv(sub3(S.placement.origin, P.placement.origin), P.placement.z));
      const u = gap(off, S.radius);
      return { locus: holds(u) ? "point" : "none", ulp: u, relation: "dist(centre, plane) == r → a POINT" };
    }
    case "sphere/sphere": {
      if (A.kind !== "sphere" || B.kind !== "sphere") break;
      const d = norm3(sub3(B.placement.origin, A.placement.origin));
      const u = near(gap(d, A.radius + B.radius), gap(d, Math.abs(A.radius - B.radius)));
      return { locus: holds(u) ? "point" : "none", ulp: u, relation: "|c₁−c₂| == r₁±r₂ → a POINT" };
    }
    case "cylinder/sphere": {
      const C = A.kind === "cylinder" ? A : B;
      const S = A.kind === "cylinder" ? B : A;
      if (C.kind !== "cylinder" || S.kind !== "sphere") break;
      const d = perpTo(sub3(S.placement.origin, C.placement.origin), C.placement.z);
      if (d / floor <= 1) {
        const u = gap(S.radius, C.radius);
        return { locus: holds(u) ? "curve" : "none", ulp: u, relation: "centre ON the axis and R == r → a CIRCLE" };
      }
      const u = near(gap(d, C.radius + S.radius), gap(d, Math.abs(C.radius - S.radius)));
      return { locus: holds(u) ? "point" : "none", ulp: u, relation: "centre off the axis, dist == r±R → a POINT" };
    }
    case "cylinder/cylinder": {
      if (A.kind !== "cylinder" || B.kind !== "cylinder") break;
      const c = cross3(A.placement.z, B.placement.z);
      const w = sub3(B.placement.origin, A.placement.origin);
      if (norm3(c) === 0) {
        const d = perpTo(w, A.placement.z);
        if (d / floor <= 1 && holds(gap(A.radius, B.radius))) {
          return { locus: "surface", ulp: 0, relation: "coaxial with equal radii — the SAME cylinder" };
        }
        const u = near(gap(d, A.radius + B.radius), gap(d, Math.abs(A.radius - B.radius)));
        return { locus: holds(u) ? "curve" : "none", ulp: u, relation: "parallel axes, dist == r₁±r₂ → a RULING LINE" };
      }
      const n = v3(c.x / norm3(c), c.y / norm3(c), c.z / norm3(c));
      const skew = Math.abs(dotv(w, n));
      if (skew / floor <= 1) {
        const u = gap(A.radius, B.radius);
        return { locus: holds(u) ? "point" : "none", ulp: u, relation: "axes MEET with r₁ == r₂ → isolated DOUBLE POINTS" };
      }
      const u = near(gap(skew, A.radius + B.radius), gap(skew, Math.abs(A.radius - B.radius)));
      return { locus: holds(u) ? "point" : "none", ulp: u, relation: "skew axes, common-perpendicular == r₁±r₂ → a POINT" };
    }
    default:
      break;
  }
  return { locus: "undecided", ulp: Number.NaN, relation: `no closed form written for ${kinds}` };
}
