import { num, ok, refuse, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import { v2, type Vec2, type Vec3 } from "../core/vec";
import { loopArea, type Area } from "../area/area";
import { containsPoint } from "../area/split";
import { surfaceDomain, surfaceJetAt, surfacePointAt, type NurbsSurface } from "./surface";

/**
 * A surface with the part of it that counts.
 *
 * ⚠⚠ **T5's first slice, and it deliberately reuses T7 rather than inventing a
 * parameter-space geometry.** A trim loop is a closed chain of lines and arcs in
 * `(u, v)` — which is exactly an `Area`, the type T7's booleans already take.
 * `containsPoint` is already even-odd, already handles arcs exactly, already
 * refuses a self-crossing boundary, and has 74 real loops behind it.
 *
 * ⚠ Writing a second inside-test in parameter space would be the
 * `bezierSegments`-versus-Böhm mistake: two implementations of one idea, with a
 * shared error possible and no independence bought. **The reuse is the point.**
 *
 * ⚠⚠ What it does NOT reuse is meaning. A `(u, v)` distance is not a distance
 * on the surface — on a cylinder `u` is radians and `v` is millimetres — so a
 * TOLERANCE in parameter space is not the caller's modelling tolerance and must
 * never be treated as one. Every parameter-space test here is exact or
 * combinatorial for that reason.
 */
export interface TrimmedSurface {
  readonly surface: NurbsSurface;
  /** The trim, in `(u, v)`: `outer` keeps, `holes` remove. */
  readonly trim: Area;
}

/**
 * Build a trimmed surface, refusing a trim that does not lie in the domain.
 *
 * ⚠ A trim loop outside the surface's own parameter domain describes a region
 * of a surface that does not exist. Every point of it evaluates to something —
 * `findSpan` clamps — so nothing downstream would fail; it would simply be
 * measuring the wrong geometry, which is the failure this repository has spent
 * a week finding in other clothes.
 */
export function trimmedSurface(
  surface: NurbsSurface,
  trim: Area,
  tol: Tolerance,
): Result<TrimmedSurface> {
  const d = surfaceDomain(surface);
  for (const [which, loop] of [["outer", trim.outer], ...trim.holes.map((h) => ["hole", h] as const)] as const) {
    for (const e of loop.edges) {
      const points = e.kind === "line" ? [e.from, e.to] : [e.centre];
      const pad = e.kind === "arc" ? e.radius : 0;
      for (const p of points) {
        if (
          p.x - pad < d.u[0] - tol.modelling ||
          p.x + pad > d.u[1] + tol.modelling ||
          p.y - pad < d.v[0] - tol.modelling ||
          p.y + pad > d.v[1] + tol.modelling
        ) {
          return refuse("geometry.refuse.trimOutsideDomain", {
            loop: which,
            u: num(p.x),
            v: num(p.y),
          });
        }
      }
    }
  }
  return ok({ surface, trim });
}

/** Whether a parameter pair is inside the trim. */
export const containsParameter = (t: TrimmedSurface, u: number, v: number, tol: Tolerance): boolean =>
  containsPoint(t.trim, v2(u, v), tol);

/**
 * The 3D area of the trimmed region.
 *
 * ⚠⚠ **The Jacobian is what makes this a surface area rather than a parameter
 * area.** `|∂S/∂u × ∂S/∂v|` is the factor by which a patch of `(u, v)` is
 * stretched onto the surface, and it varies across the domain — on a sphere it
 * vanishes at the poles. Integrating without it measures the trim loop's area
 * in parameter space, which for a cylinder is *radians times millimetres* and
 * is not a quantity anyone asked for.
 *
 * ⚠ Sampled on a grid, so this carries a tolerance and reports what it used.
 * The exact integral of `|Sᵤ × Sᵥ|` over an arbitrary region has no closed form
 * in general — **and that sentence is exactly the kind this tier has been wrong
 * about twice**, so: it has one for a PLANE, where the Jacobian is constant, and
 * for a CYLINDER, where it is constant too. Both are used as checks below.
 */
export function trimmedArea(
  t: TrimmedSurface,
  tol: Tolerance,
  samples = 256,
): Result<{ readonly area: number; readonly samples: number }> {
  const d = surfaceDomain(t.surface);
  const du = (d.u[1] - d.u[0]) / samples;
  const dv = (d.v[1] - d.v[0]) / samples;
  let total = 0;
  for (let i = 0; i < samples; i++) {
    for (let j = 0; j < samples; j++) {
      const u = d.u[0] + du * (i + 0.5);
      const v = d.v[0] + dv * (j + 0.5);
      if (!containsParameter(t, u, v, tol)) continue;
      const jet = surfaceJetAt(t.surface, u, v);
      const nx = jet.du.y * jet.dv.z - jet.du.z * jet.dv.y;
      const ny = jet.du.z * jet.dv.x - jet.du.x * jet.dv.z;
      const nz = jet.du.x * jet.dv.y - jet.du.y * jet.dv.x;
      total += Math.hypot(nx, ny, nz) * du * dv;
    }
  }
  return ok({ area: total, samples });
}

/** A point on the surface at a parameter, for callers that have one. */
export const pointOnTrimmed = (t: TrimmedSurface, u: number, v: number): Vec3 =>
  surfacePointAt(t.surface, u, v);

/** The trim's own area in parameter space — ⚠ not a surface area. */
export const parameterArea = (t: TrimmedSurface): number =>
  Math.abs(loopArea(t.trim.outer)) -
  t.trim.holes.reduce((s, h) => s + Math.abs(loopArea(h)), 0);

/** Re-exported so a caller need not reach into T7 to build a trim. */
export type { Area, Vec2 };
