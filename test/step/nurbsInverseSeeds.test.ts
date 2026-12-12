import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { dist, v3 } from "../../src/core/vec";
import { nurbsSurface, surfacePointAt } from "../../src/nurbs/surface";
import { uvAlongSurface } from "../../src/step/invert";
import type { StepSurface } from "../../src/step/surface";

/**
 * ⚠⚠⚠ **A B-spline surface that comes back near ITSELF, and a point on it
 * the inverse could not find.**
 *
 * `uvOnNurbs` seeds Newton from a 9 × 9 sweep of the domain, whatever the
 * surface; when that fails, its retry swept the same 9 × 9 again. On a long
 * net nine samples a side cannot tell one span from the next. Found on
 * `gear_helix.stp` (tooth flanks, degree 3 × 3 on a 6 × 38 net): Newton ran to
 * the domain bound and stopped **4.8e-3 m** from a point a dense search puts
 * **5.4e-8** from the surface, and both flanks — and the gear — were refused
 * `surfaceInversionDidNotConverge`. `linkrods.step` lost a face the same way at
 * 5e-3. Measured 2026-09-23; those files are measurement material only.
 *
 * ⚠ The shape that makes it certain is a SCROLL: a sheet rolled three turns,
 * 0.5 apart, so the nearest sweep sample is often on the wrong turn and Newton
 * converges there — a genuine local minimum, 0.5 off, ten times the budget.
 * Measured on this construction before the fix: **1,474 of 2,211** points
 * exactly on the surface refused. The remedy tries the start and middle of
 * every knot span, nearest first, once the sweep has failed.
 */
const tol = (() => {
  const t = tolerance(1e-7, 5e-2);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
})();

const TURNS = 3;
const PER_TURN = 12;
const GAP = 0.5;
const DEGREE = 3;

function scroll(): Extract<StepSurface, { kind: "nurbs" }> {
  const n = TURNS * PER_TURN + 1;
  const row = (z: number) =>
    Array.from({ length: n }, (_, k) => {
      const t = (2 * Math.PI * k) / PER_TURN;
      const r = 10 + (GAP * t) / (2 * Math.PI);
      return v3(r * Math.cos(t), r * Math.sin(t), z);
    });
  const knotsV: number[] = [];
  for (let i = 0; i <= DEGREE; i++) knotsV.push(0);
  for (let i = 1; i < n - DEGREE; i++) knotsV.push(i);
  for (let i = 0; i <= DEGREE; i++) knotsV.push(n - DEGREE);
  const s = nurbsSurface(
    { degreeU: 1, degreeV: DEGREE, controls: [row(0), row(20)], knotsU: [0, 0, 1, 1], knotsV },
    tol,
  );
  if (!s.ok) throw new Error(s.refusal.key);
  return { kind: "nurbs", id: 1, surface: s.value, periods: { u: null, v: null } };
}

describe("⚠⚠⚠ inverting a point on a surface that comes back near itself", () => {
  it("⚠⚠ finds every sampled point of a three-turn scroll, on the RIGHT turn", () => {
    const surface = scroll();
    const vHi = TURNS * PER_TURN + 1 - DEGREE;
    let tried = 0;
    for (let i = 0; i <= 4; i++) {
      for (let j = 0; j <= 60; j++) {
        const u = i / 4;
        const v = (vHi * j) / 60;
        const target = surfacePointAt(surface.surface, u, v);
        const r = uvAlongSurface(surface, [target], tol);
        if (!r.ok) throw new Error(`(${u}, ${v}): ${r.refusal.key} ${JSON.stringify(r.refusal.params)}`);
        const [at] = r.value;
        expect(dist(surfacePointAt(surface.surface, at.x, at.y), target)).toBeLessThanOrEqual(tol.modelling);
        // ⚠ The right TURN: one turn is 12 in `v`, and the wrong one is a
        // whole turn away.
        expect(Math.abs(at.y - v)).toBeLessThan(1);
        tried++;
      }
    }
    expect(tried).toBe(305);
  });
});
