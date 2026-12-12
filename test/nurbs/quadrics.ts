import { tolerance, type Tolerance } from "../../src/core/tolerance";
import { v3, type Vec3 } from "../../src/core/vec";
import { nurbsSurface, type NurbsSurface } from "../../src/nurbs/surface";

/**
 * The exact quadrics, as NURBS — shared by every surface–surface test.
 *
 * ⚠ **One copy, because two would drift.** These are not conveniences: the
 * closed forms the intersection tests check against are statements about *these
 * surfaces* — `x² + y² = z²` for the cone, `|P| = r` for the sphere — and a
 * second cone built slightly differently in another file would quietly be
 * checked against the first one's algebra.
 */
export const W = Math.SQRT1_2;

/** The nine control points of a full rational circle, as (cos, sin) pairs. */
export const RING: readonly (readonly [number, number])[] = [
  [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0],
];
export const RING_W = RING.map((_, i) => (i % 2 === 1 ? W : 1));
export const RING_KNOTS = [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4];

export const tol = (modelling = 1e-12, tessellation = 1e-9): Tolerance => {
  const t = tolerance(modelling, tessellation);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

const build = (input: Parameters<typeof nurbsSurface>[0], t: Tolerance): NurbsSurface => {
  const s = nurbsSurface(input, t);
  if (!s.ok) throw new Error(`fixture: ${s.refusal.key}`);
  return s.value;
};

/** A sphere of radius `r` centred on the z axis at height `cz`: `|P − c| = r`. */
export const sphere = (r: number, cz = 0, t = tol()): NurbsSurface => {
  const mer = [[0, -r], [r, -r], [r, 0], [r, r], [0, r]];
  const merW = [1, W, 1, W, 1];
  return build(
    {
      degreeU: 2,
      degreeV: 2,
      controls: RING.map(([cx, cy]) => mer.map(([rho, z]) => v3(cx * rho, cy * rho, z + cz))),
      weights: RING.map((_, i) => merW.map((mw) => RING_W[i] * mw)),
      knotsU: RING_KNOTS,
      knotsV: [0, 0, 0, 1, 1, 2, 2, 2],
    },
    t,
  );
};

/** A cylinder of radius `r` about the z axis: `x² + y² = r²`. */
export const cylinderZ = (r: number, z0: number, z1: number, t = tol()): NurbsSurface =>
  build(
    {
      degreeU: 2,
      degreeV: 1,
      controls: RING.map(([cx, cy]) => [v3(cx * r, cy * r, z0), v3(cx * r, cy * r, z1)]),
      weights: RING.map((_, i) => [RING_W[i], RING_W[i]]),
      knotsU: RING_KNOTS,
      knotsV: [0, 0, 1, 1],
    },
    t,
  );

/** A cylinder of radius `r` about the **y** axis: `x² + z² = r²`. */
export const cylinderY = (r: number, y0: number, y1: number, t = tol()): NurbsSurface =>
  build(
    {
      degreeU: 2,
      degreeV: 1,
      controls: RING.map(([cx, cz]) => [v3(cx * r, y0, cz * r), v3(cx * r, y1, cz * r)]),
      weights: RING.map((_, i) => [RING_W[i], RING_W[i]]),
      knotsU: RING_KNOTS,
      knotsV: [0, 0, 1, 1],
    },
    t,
  );

/**
 * A 45° cone, apex at the origin, **both nappes**: `x² + y² = z²` exactly.
 *
 * ⚠ Both halves, joined at the apex in the middle of `v`. A single-napped cone
 * cut by a vertical plane returns one branch of the hyperbola — measured, 12
 * points, every one `z > 0` — so a routine finding only the near branch of a
 * two-branch intersection would pass.
 */
export const cone45 = (height: number, t = tol()): NurbsSurface =>
  build(
    {
      degreeU: 2,
      degreeV: 1,
      controls: RING.map(([cx, cy]) => [
        v3(-cx * height, -cy * height, -height),
        v3(0, 0, 0),
        v3(cx * height, cy * height, height),
      ]),
      weights: RING.map((_, i) => [RING_W[i], RING_W[i], RING_W[i]]),
      knotsU: RING_KNOTS,
      knotsV: [0, 0, 1, 2, 2],
    },
    t,
  );

export type Vec3Like = readonly [number, number, number];

/** A plane through `origin` spanned by `a` and `b`, exactly flat. */
export const plane = (
  origin: Vec3Like,
  a: Vec3Like,
  b: Vec3Like,
  half = 12,
  t = tol(),
): NurbsSurface => {
  const at = (s: number, u: number): Vec3 =>
    v3(
      origin[0] + s * a[0] * half + u * b[0] * half,
      origin[1] + s * a[1] * half + u * b[1] * half,
      origin[2] + s * a[2] * half + u * b[2] * half,
    );
  return build(
    {
      degreeU: 1,
      degreeV: 1,
      controls: [
        [at(-1, -1), at(-1, 1)],
        [at(1, -1), at(1, 1)],
      ],
      knotsU: [0, 0, 1, 1],
      knotsV: [0, 0, 1, 1],
    },
    t,
  );
};

/** A horizontal plane at `z = h`. */
export const planeZ = (h: number, t = tol()): NurbsSurface =>
  plane([0, 0, h], [1, 0, 0], [0, 1, 0], 12, t);
