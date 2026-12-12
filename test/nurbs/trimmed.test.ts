import { describe, expect, it } from "vitest";

import { edgeFromBulge } from "../../src/area/bulge";
import { tolerance } from "../../src/core/tolerance";
import { v2, v3 } from "../../src/core/vec";
import { nurbsSurface } from "../../src/nurbs/surface";
import {
  containsParameter,
  parameterArea,
  trimmedArea,
  trimmedSurface,
} from "../../src/nurbs/trimmed";

const tol = () => {
  const t = tolerance(1e-9, 0.01);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/** A circle in parameter space, as two bulged semicircles. */
const circle = (cx: number, cy: number, r: number) => ({
  edges: [
    edgeFromBulge(v2(cx - r, cy), v2(cx + r, cy), 1 as never, 1e-9),
    edgeFromBulge(v2(cx + r, cy), v2(cx - r, cy), 1 as never, 1e-9),
  ],
});

/** An axis-aligned rectangle in parameter space. */
const rect = (u0: number, v0: number, u1: number, v1: number) => ({
  edges: [
    edgeFromBulge(v2(u0, v0), v2(u1, v0), 0 as never, 1e-9),
    edgeFromBulge(v2(u1, v0), v2(u1, v1), 0 as never, 1e-9),
    edgeFromBulge(v2(u1, v1), v2(u0, v1), 0 as never, 1e-9),
    edgeFromBulge(v2(u0, v1), v2(u0, v0), 0 as never, 1e-9),
  ],
});

/**
 * ⚠⚠ **T5 slice 1: a surface with the part of it that counts.**
 *
 * A trim loop is a closed chain of lines and arcs in `(u, v)` — which is
 * exactly T7's `Area`. `containsPoint` is already even-odd, already exact on
 * arcs, already refuses a self-crossing boundary, and has 74 real hatch loops
 * behind it. **Writing a second inside-test in parameter space would be the
 * `bezierSegments`-versus-Böhm mistake**: two implementations of one idea with
 * a shared error possible and no independence bought.
 *
 * ⚠ What is NOT reused is meaning. A `(u, v)` distance is not a distance on the
 * surface — on a cylinder `u` is radians and `v` is millimetres — so nothing
 * here treats a parameter-space tolerance as the caller's modelling tolerance.
 */
describe("⚠⚠ T5 slice 1: trimmed surfaces", () => {
  // A plane over [0,10]² in z=0, parameterised on [0,1]². The Jacobian is a
  // constant 100, so a trim's 3D area is exactly its parameter area × 100.
  const plane = nurbsSurface(
    {
      degreeU: 1,
      degreeV: 1,
      controls: [
        [v3(0, 0, 0), v3(0, 10, 0)],
        [v3(10, 0, 0), v3(10, 10, 0)],
      ],
      knotsU: [0, 0, 1, 1],
      knotsV: [0, 0, 1, 1],
    },
    tol(),
  );

  it("a trim reaching outside the domain is refused, not clamped", () => {
    expect(plane.ok).toBe(true);
    if (!plane.ok) return;
    const t = trimmedSurface(plane.value, { outer: circle(0.5, 0.5, 0.9), holes: [] }, tol());
    expect(t.ok, "a trim outside the domain describes a surface that does not exist").toBe(false);
    if (t.ok) return;
    expect(t.refusal.key).toBe("geometry.refuse.trimOutsideDomain");
  });

  it("and one inside it is accepted", () => {
    if (!plane.ok) throw new Error("the plane must build");
    const t = trimmedSurface(plane.value, { outer: circle(0.5, 0.5, 0.3), holes: [] }, tol());
    expect(t.ok, t.ok ? "" : t.refusal.key).toBe(true);
    if (!t.ok) return;
    expect(containsParameter(t.value, 0.5, 0.5, tol()), "the centre is inside").toBe(true);
    expect(containsParameter(t.value, 0.05, 0.05, tol()), "a corner is outside").toBe(false);
  });

  /**
   * ⚠⚠ **The Jacobian is what makes this a surface area rather than a parameter
   * area, and the closed form separates them by a factor of 100.**
   *
   * `|∂S/∂u × ∂S/∂v|` is how much a patch of `(u, v)` is stretched onto the
   * surface. Integrating without it measures the trim loop's area in parameter
   * space — for a cylinder that is *radians times millimetres*, which is not a
   * quantity anyone asked for.
   */
  it("⚠⚠ a circular trim on a plane has the area of a circle, not of its parameter loop", () => {
    if (!plane.ok) throw new Error("the plane must build");
    const t = trimmedSurface(plane.value, { outer: circle(0.5, 0.5, 0.3), holes: [] }, tol());
    if (!t.ok) throw new Error(t.refusal.key);
    const got = trimmedArea(t.value, tol(), 512);
    expect(got.ok).toBe(true);
    if (!got.ok) return;

    const exact = Math.PI * 3 * 3;
    expect(Math.abs(got.value.area / exact - 1), `area ${got.value.area}`).toBeLessThan(1e-2);

    // ⚠ And it is nowhere near the parameter area, which is the number a missing
    // Jacobian would produce — a factor of 100 apart, so this cannot pass by
    // accident.
    const inParameters = parameterArea(t.value);
    expect(Math.abs(inParameters - Math.PI * 0.09) / (Math.PI * 0.09)).toBeLessThan(1e-6);
    expect(got.value.area / inParameters, "the Jacobian is 100").toBeCloseTo(100, 0);
  }, 30_000);

  /**
   * ⚠ **A rectangle aligned to the grid is two orders more accurate than a
   * circle, and that is about the INSTRUMENT rather than the surface.**
   *
   * Measured on the same plane's circular trim: 1.6e-3, 9.6e-4, 7.6e-4, 4.7e-5,
   * 1.3e-4 at 64, 128, 256, 512 and 1024 samples — **not monotonic.** A grid
   * quadrature over a curved boundary depends on how the cells happen to fall
   * across it, so the error oscillates inside an envelope that shrinks rather
   * than decreasing smoothly.
   *
   * ⚠⚠ So a convergence-RATE test of the kind T3 uses would be unreliable here,
   * and asserting one would have produced a flaky test whose failures looked
   * like defects. An aligned trim has no boundary error at all: **2.7e-6.**
   */
  it("⚠ an aligned trim on a cylinder is exact to the Jacobian", () => {
    const R = 3;
    const H = 8;
    const w = Math.SQRT1_2;
    const ring: [number, number][] = [
      [R, 0], [R, R], [0, R], [-R, R], [-R, 0], [-R, -R], [0, -R], [R, -R], [R, 0],
    ];
    const cylinder = nurbsSurface(
      {
        degreeU: 2,
        degreeV: 1,
        controls: ring.map(([x, y]) => [v3(x, y, 0), v3(x, y, H)]),
        weights: ring.map((_, i) => {
          const ww = i % 2 === 1 ? w : 1;
          return [ww, ww];
        }),
        knotsU: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4],
        knotsV: [0, 0, 1, 1],
      },
      tol(),
    );
    expect(cylinder.ok).toBe(true);
    if (!cylinder.ok) return;
    // u spans 0..4 for a full turn, so 1..3 is half the circumference;
    // v from 0.25 to 0.75 is half the height.
    const t = trimmedSurface(cylinder.value, { outer: rect(1, 0.25, 3, 0.75), holes: [] }, tol());
    expect(t.ok, t.ok ? "" : t.refusal.key).toBe(true);
    if (!t.ok) return;
    const got = trimmedArea(t.value, tol(), 512);
    if (!got.ok) return;
    const exact = Math.PI * R * (H / 2);
    expect(Math.abs(got.value.area / exact - 1), `area ${got.value.area}`).toBeLessThan(1e-4);
  }, 30_000);

  /**
   * ⚠ A hole is a hole in parameter space too — and this is the T7 machinery
   * doing the work, which is the whole argument for reusing it.
   */
  it("a hole in the trim removes its area", () => {
    if (!plane.ok) throw new Error("the plane must build");
    const t = trimmedSurface(
      plane.value,
      { outer: rect(0.1, 0.1, 0.9, 0.9), holes: [circle(0.5, 0.5, 0.2)] },
      tol(),
    );
    expect(t.ok, t.ok ? "" : t.refusal.key).toBe(true);
    if (!t.ok) return;
    expect(containsParameter(t.value, 0.5, 0.5, tol()), "inside the hole is outside").toBe(false);
    expect(containsParameter(t.value, 0.2, 0.2, tol()), "in the ring is inside").toBe(true);
    const got = trimmedArea(t.value, tol(), 512);
    if (!got.ok) return;
    const exact = 8 * 8 - Math.PI * 2 * 2;
    expect(Math.abs(got.value.area / exact - 1), `area ${got.value.area}`).toBeLessThan(1e-2);
  }, 30_000);
});
