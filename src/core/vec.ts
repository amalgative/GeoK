/**
 * Three-dimensional vectors.
 *
 * ⚠ **Three, not two, and that is a decision rather than a default.** Draft's
 * `Curve` is planar and its `Point` is `{x, y}`, so a 2D kernel would be
 * a smaller thing to write and would fit T0 exactly. It would also have to be
 * torn up at T4, where surfaces are inherently spatial, and at T6, where a STEP
 * file is a solid model in a world coordinate system and always was. Committing
 * to 2D here would buy a tier and cost the four after it.
 *
 * The cost is paid honestly at the seam instead: `adapters/draft.ts` refuses a
 * curve that does not lie in the XY plane, with a key, rather than projecting it
 * and handing Draft a shadow that looks like geometry.
 */
export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * A point in a two-dimensional space that is NOT the drawing plane.
 *
 * ⚠ Kept distinct from `Vec3` with `z = 0` on purpose. The one thing this type
 * is for is a surface's `(u, v)` parameters, where the two numbers are not
 * lengths, are not in the same units as each other on a cone, and must never be
 * mixed into a distance. A parameter pair typed as a point is how a caller ends
 * up measuring an angle in millimetres.
 */
export interface Vec2 {
  readonly x: number;
  readonly y: number;
}

export const v2 = (x: number, y: number): Vec2 => ({ x, y });

export const v3 = (x: number, y: number, z = 0): Vec3 => ({ x, y, z });

export const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
export const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
export const scale = (a: Vec3, k: number): Vec3 => ({ x: a.x * k, y: a.y * k, z: a.z * k });
export const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;

export const cross = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});

export const length = (a: Vec3): number => Math.hypot(a.x, a.y, a.z);
export const dist = (a: Vec3, b: Vec3): number => Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
export const isFinite3 = (a: Vec3): boolean =>
  Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z);

/**
 * Distance from `p` to the SEGMENT `a`–`b`, not to the infinite line.
 *
 * The segment, because the one caller is the tessellator asking how far the
 * true curve strays from the chord that will stand in for it — and a chord is a
 * segment. Measuring to the line would understate the error wherever the curve
 * runs past the end of its own chord, which is precisely the hooked, high-
 * curvature piece a subdivision most needs to split.
 *
 * A degenerate chord (both ends coincident, as at the seam of a closed span)
 * collapses to a point distance, which is the right answer and not a special
 * case: the "chord" a closed loop contributes really is a point.
 */
export function distanceToSegment(p: Vec3, a: Vec3, b: Vec3): number {
  return distanceToSegmentAt(p.x, p.y, p.z, a.x, a.y, a.z, b.x, b.y, b.z);
}

/**
 * The same distance, from loose coordinates — for hot loops that hold their
 * points in a flat buffer and would otherwise allocate to ask this question.
 *
 * ⚠⚠ **The `Vec3` form allocated FOUR intermediates per call** — two `sub`, a
 * `scale`, an `add` — and `tessellate`'s flatness test calls it once per
 * interior control point, on top of the three `projectAt` allocates for the
 * points themselves. Profiled after `subdivideInto` landed, over 400
 * tessellations of the bench circle:
 *
 *     flatten          [tessellate.ts]   21.5%
 *     subdivideInto    [bezier.ts]       18.7%
 *     ⚠ (anon)         [vec.ts]          17.2%
 *     garbage collector                   9.6%
 *
 * ⚠ **`Math.hypot`, deliberately, not `Math.sqrt` of a sum of squares.** The
 * faster form squares its inputs and overflows above ~1.3e154 — the same
 * `extent²` cliff `unmeasurableEdge` exists to catch in `area.ts`. This
 * function is the one the tessellator asks on every control point of every
 * curve, including one on a survey grid, and it returns **bit-identical**
 * results to the `Vec3` form because it runs the identical arithmetic.
 */
export function distanceToSegmentAt(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const denom = abx * abx + aby * aby + abz * abz;
  if (denom === 0) return Math.hypot(px - ax, py - ay, pz - az);
  const raw = ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / denom;
  const t = raw < 0 ? 0 : raw > 1 ? 1 : raw;
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t), pz - (az + abz * t));
}
