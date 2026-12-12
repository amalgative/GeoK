import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { v3, type Vec3 } from "../../src/core/vec";
import { domainOf, nurbsCurve, type NurbsCurve } from "../../src/nurbs/curve";
import { pointAt } from "../../src/nurbs/evaluate";

/**
 * ⚠ The mesh, or a thrown failure naming why there is not one — for the cases
 * whose subject is the GEOMETRY rather than the tolerance outcome. The cases
 * that are about the outcome narrow on `met` themselves, a few lines up.
 */
const meshOf = (r: ReturnType<typeof tessellateSurface>) => {
  if (!r.ok) throw new Error(`tessellate refused: ${r.refusal.key}`);
  if (!r.value.met) {
    throw new Error(`coarser than asked: ${r.value.coarse.worstDeviation} > ${r.value.asked}`);
  }
  return r.value.mesh;
};

import {
  extrudeSurface,
  isocurveAt,
  nurbsSurface,
  revolveSurface,
  ruledSurface,
  tessellateSurface,
  surfaceDomain,
  surfaceJetAt,
  surfaceNormalAt,
  surfacePointAt,
  unitNormalAt,
} from "../../src/nurbs/surface";

const tol = () => {
  const t = tolerance(1e-12, 1e-9);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/**
 * ⚠⚠ **T4's first slice: surface evaluation, checked against CLOSED FORMS.**
 *
 * `surfaceJetAt` has existed since T6 needed to ask where a surface is in order
 * to mesh a face, and it was plainly not T4 — nothing constructs a surface,
 * lofts one, or hands one to Draft. What it also had was **no dedicated
 * test**: it was exercised only through STEP import, against another kernel's
 * meshes.
 *
 * ⚠ That is the wrong footing for a kernel's own surfaces. **A surface
 * evaluator whose only evidence is agreement with another kernel cannot
 * replace that kernel** — the same trap `bernstein.test.ts` pulled curve
 * evaluation out of.
 *
 * So every case here has an exact parametrisation and no oracle:
 *
 * | surface | what makes it exact |
 * |---|---|
 * | bilinear patch | degree 1×1 IS the bilinear form, term for term |
 * | cylinder | rational quadratic circle × linear — the radius is exactly constant |
 * | plane | any degree, and every point satisfies the plane equation exactly |
 *
 * ⚠⚠ **Agreement between two implementations is evidence that they do the same
 * thing. A closed form is evidence that one of them is right.**
 */
describe("⚠⚠ T4: surface evaluation against closed forms", () => {
  /**
   * A bilinear patch. Degree 1 in both directions is not *approximately* the
   * bilinear interpolant — it is that interpolant, so every term can be written
   * out and compared.
   */
  describe("a bilinear patch", () => {
    const P: Vec3[][] = [
      [v3(0, 0, 0), v3(0, 4, 1)],
      [v3(5, 0, 2), v3(5, 4, -1)],
    ];
    const built = nurbsSurface(
      { degreeU: 1, degreeV: 1, controls: P, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1] },
      tol(),
    );

    it("evaluates to the bilinear form exactly", () => {
      expect(built.ok, built.ok ? "" : built.refusal.key).toBe(true);
      if (!built.ok) return;
      let worst = 0;
      for (let i = 0; i <= 20; i++) {
        for (let j = 0; j <= 20; j++) {
          const u = i / 20;
          const v = j / 20;
          const jet = surfaceJetAt(built.value, u, v);
          const exact = (k: "x" | "y" | "z") =>
            (1 - u) * (1 - v) * P[0][0][k] +
            (1 - u) * v * P[0][1][k] +
            u * (1 - v) * P[1][0][k] +
            u * v * P[1][1][k];
          worst = Math.max(
            worst,
            Math.hypot(jet.point.x - exact("x"), jet.point.y - exact("y"), jet.point.z - exact("z")),
          );
        }
      }
      expect(worst, `worst ${worst.toExponential(2)}`).toBeLessThan(1e-14);
    });

    /**
     * ⚠ Both partials separately. A point-only check passes against an
     * evaluator whose derivative rows are wrong, and the derivatives are what
     * a normal — and therefore every T5 intersection — is built from.
     */
    it("matches both partial derivatives exactly", () => {
      if (!built.ok) throw new Error("the patch must build");
      let worstU = 0;
      let worstV = 0;
      for (let i = 0; i <= 20; i++) {
        for (let j = 0; j <= 20; j++) {
          const u = i / 20;
          const v = j / 20;
          const jet = surfaceJetAt(built.value, u, v);
          const du = (k: "x" | "y" | "z") =>
            (1 - v) * (P[1][0][k] - P[0][0][k]) + v * (P[1][1][k] - P[0][1][k]);
          const dv = (k: "x" | "y" | "z") =>
            (1 - u) * (P[0][1][k] - P[0][0][k]) + u * (P[1][1][k] - P[1][0][k]);
          worstU = Math.max(
            worstU,
            Math.hypot(jet.du.x - du("x"), jet.du.y - du("y"), jet.du.z - du("z")),
          );
          worstV = Math.max(
            worstV,
            Math.hypot(jet.dv.x - dv("x"), jet.dv.y - dv("y"), jet.dv.z - dv("z")),
          );
        }
      }
      expect(worstU, `dP/du worst ${worstU.toExponential(2)}`).toBeLessThan(1e-14);
      expect(worstV, `dP/dv worst ${worstV.toExponential(2)}`).toBeLessThan(1e-14);
    });
  });

  /**
   * ⚠⚠ **The RATIONAL surface path, which no STEP fixture available exercises
   * and no drawing ever will** — 0 rational splines of 10,194 across every DXF.
   *
   * A cylinder is the nine-point rational quadratic circle extruded linearly.
   * Its radius is not approximately constant; it is exactly constant, so
   * `|P| − R` is a closed-form check on the whole rational apparatus — the
   * quotient rule, the weights, and both knot vectors at once.
   */
  describe("a cylinder, which is exactly a rational surface", () => {
    const R = 3;
    const H = 7;
    const w = Math.SQRT1_2;
    const ring: [number, number][] = [
      [R, 0], [R, R], [0, R], [-R, R], [-R, 0], [-R, -R], [0, -R], [R, -R], [R, 0],
    ];
    const built = nurbsSurface(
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

    it("every point is exactly on the cylinder", () => {
      expect(built.ok, built.ok ? "" : built.refusal.key).toBe(true);
      if (!built.ok) return;
      const d = surfaceDomain(built.value);
      // ⚠ The U domain is 0..4, not 0..1 — the axis that produced two shipped
      // defects in curves. Asserted so a change to the knot handling shows up
      // here rather than in something built on it.
      expect(d.u).toEqual([0, 4]);
      let worstR = 0;
      let worstZ = 0;
      for (let i = 0; i <= 80; i++) {
        for (let j = 0; j <= 8; j++) {
          const u = d.u[0] + ((d.u[1] - d.u[0]) * i) / 80;
          const v = d.v[0] + ((d.v[1] - d.v[0]) * j) / 8;
          const jet = surfaceJetAt(built.value, u, v);
          worstR = Math.max(worstR, Math.abs(Math.hypot(jet.point.x, jet.point.y) - R));
          worstZ = Math.max(worstZ, Math.abs(jet.point.z - (H * j) / 8));
        }
      }
      expect(worstR, `radius worst ${worstR.toExponential(2)}`).toBeLessThan(1e-13);
      expect(worstZ, `height worst ${worstZ.toExponential(2)}`).toBeLessThan(1e-13);
    });

    /**
     * ⚠ `dP/du` must be tangent to the circle, so it is perpendicular to the
     * radius — exactly, at every point. This is the derivative check the
     * rational quotient rule cannot fake: a wrong weight derivative shows up as
     * a component along the radius.
     */
    it("its u-derivative is perpendicular to the radius everywhere", () => {
      if (!built.ok) throw new Error("the cylinder must build");
      const d = surfaceDomain(built.value);
      let worst = 0;
      for (let i = 0; i <= 80; i++) {
        const u = d.u[0] + ((d.u[1] - d.u[0]) * i) / 80;
        const jet = surfaceJetAt(built.value, u, 0.5);
        const dot = jet.du.x * jet.point.x + jet.du.y * jet.point.y;
        const scale = Math.hypot(jet.du.x, jet.du.y) * R;
        if (scale > 0) worst = Math.max(worst, Math.abs(dot) / scale);
      }
      expect(worst, `normalised dot ${worst.toExponential(2)}`).toBeLessThan(1e-13);
    });

    /** ⚠ And `dP/dv` is the extrusion direction — exactly (0, 0, H). */
    it("its v-derivative is the extrusion direction exactly", () => {
      if (!built.ok) throw new Error("the cylinder must build");
      const d = surfaceDomain(built.value);
      let worst = 0;
      for (let i = 0; i <= 40; i++) {
        const u = d.u[0] + ((d.u[1] - d.u[0]) * i) / 40;
        const jet = surfaceJetAt(built.value, u, 0.5);
        worst = Math.max(worst, Math.hypot(jet.dv.x, jet.dv.y, jet.dv.z - H));
      }
      expect(worst, `dP/dv worst ${worst.toExponential(2)}`).toBeLessThan(1e-13);
    });
  });
});

/**
 * ⚠⚠ **Slice 2: the second partials, which T5 needs and T4 does not.**
 *
 * A surface–surface intersection is walked by a Newton step whose Jacobian
 * comes from the first partials and whose step length is governed by curvature.
 * T4 asks for evaluation, isocurves, normals and tessellation — none of
 * which need second order. These are here because the tier above is the reason
 * T4 exists at all.
 *
 * ⚠ Every check below is a closed form. None of them needs to know the
 * surface's parametrisation, which matters because a rational quadratic circle
 * does **not** traverse its arc at constant angular speed — so `d²P/du²` is not
 * `−R(cos, sin)` and cannot be written down directly.
 *
 * What *can* be written down is what the geometry forces:
 *
 * | surface | exact relation | why |
 * |---|---|---|
 * | bilinear | `d²P/du² = 0`, `d²P/dv² = 0` | degree 1 in each direction |
 * | bilinear | `d²P/dudv = P₀₀ − P₀₁ − P₁₀ + P₁₁`, constant | the only surviving term |
 * | cylinder | `d²P/dv² = 0` and `d²P/dudv = 0` | linear in v, and the circle does not depend on v |
 * | cylinder | `P · P_uu = −\|P_u\|²` | differentiate `\|P\|² = R²` twice |
 *
 * ⚠⚠ That last one is the whole rational apparatus at second order in one
 * relation, and it holds **whatever** the parametrisation does.
 */
/**
 * ⚠⚠⚠ **`surfacePointAt` and `surfaceJetAt().point` must agree BIT-EXACTLY, and
 * this is the only thing keeping them together.**
 *
 * `surfacePointAt` was `surfaceJetAt(s, u, v).point` — correct, and it computed
 * basis derivatives to order 2, six homogeneous accumulators and the full
 * rational quotient rule, then discarded five of six results. Measured
 * 2026-09-18 on a degree-2×1 patch: **10.31 µs per point**, against 10.36 µs for
 * the whole jet — the same, which was the tell. Written as its own order-0
 * evaluation it is **0.323 µs**, a **32x** reduction, and `e.step` (four
 * `B_SPLINE_SURFACE_WITH_KNOTS` faces) imports in **2,270 ms against 11,213 ms**,
 * A/B'd in one run.
 *
 * ⚠⚠ Two evaluations of one definition is a duplication, and duplications drift.
 * `toBe` rather than a tolerance, deliberately: the point path is the **order-0
 * case of the jet's own arithmetic in the same accumulation order**, so equality
 * is exact and not approximate. If a refactor makes it merely close, that is a
 * different algorithm and this must fail — *identical results are the property,
 * not similar ones*.
 *
 * ⚠ Swept over rational and non-rational patches and both directions, because
 * the weights are where the two forms could diverge without the geometry looking
 * wrong.
 */
describe("⚠⚠⚠ the fast point path is the jet's own arithmetic", () => {
  const patches = () => {
    const out: { name: string; s: ReturnType<typeof nurbsSurface> }[] = [];
    // ⚠ A rational quarter-arc swept along v: the weights are where the two
    // forms could diverge while the geometry still looked right.
    const R = Math.SQRT1_2;
    out.push({
      name: "rational in u — a quarter arc swept",
      s: nurbsSurface(
        {
          degreeU: 2,
          degreeV: 1,
          controls: [
            [v3(1, 0, 1), v3(5, 0, 5)],
            [v3(1, 1, 1), v3(5, 5, 5)],
            [v3(0, 1, 1), v3(0, 5, 5)],
          ],
          weights: [
            [1, 1],
            [R, R],
            [1, 1],
          ],
          knotsU: [0, 0, 0, 1, 1, 1],
          knotsV: [0, 0, 1, 1],
        },
        tol(),
      ),
    });
    out.push({
      name: "non-rational, degree 2 in both",
      s: nurbsSurface(
        {
          degreeU: 2,
          degreeV: 2,
          controls: [0, 1, 2].map((i) => [0, 1, 2].map((j) => v3(i, j, i * j * 0.37 + i * 0.11))),
          knotsU: [0, 0, 0, 1, 1, 1],
          knotsV: [0, 0, 0, 1, 1, 1],
        },
        tol(),
      ),
    });
    return out;
  };

  it("⚠⚠⚠ agrees with surfaceJetAt().point exactly, everywhere", () => {
    let compared = 0;
    for (const { name, s } of patches()) {
      expect(s.ok, `${name} must build`).toBe(true);
      if (!s.ok) continue;
      const d = surfaceDomain(s.value);
      for (let i = 0; i <= 40; i++) {
        for (let j = 0; j <= 13; j++) {
          const u = d.u[0] + ((d.u[1] - d.u[0]) * i) / 40;
          const v = d.v[0] + ((d.v[1] - d.v[0]) * j) / 13;
          const fast = surfacePointAt(s.value, u, v);
          const jet = surfaceJetAt(s.value, u, v).point;
          // ⚠ toBe, not toBeCloseTo. See the note above: near-equality here is a
          // different algorithm, and the point of this test is that it is not.
          expect(fast.x, `${name} x at (${u}, ${v})`).toBe(jet.x);
          expect(fast.y, `${name} y at (${u}, ${v})`).toBe(jet.y);
          expect(fast.z, `${name} z at (${u}, ${v})`).toBe(jet.z);
          compared++;
        }
      }
    }
    // ⚠ Vacuity: both patches must have built and been swept.
    expect(compared, "both patches must be swept").toBe(2 * 41 * 14);
  });

  /**
   * ⚠⚠ **The exactness pin above cannot catch a REVERSION**, because
   * `surfacePointAt = surfaceJetAt(...).point` agrees with itself perfectly. It
   * would be a silent 5x regression on every STEP import with a B-spline
   * surface, caught by nothing. This is that guard.
   *
   * ⚠⚠⚠ A RATIO, not a time. Both figures are measured in the same loop on the
   * same machine in the same second, so machine load cancels — and load is the
   * single most misleading quantity in this repo's history of timing claims. An
   * absolute threshold here would be a coincidence waiting to expire.
   *
   * ⚠ The bar is **3x** against a measured **13x–32x**, so there is at least 4x
   * of room. It is a reversion detector, not a performance target: it should
   * fail when the point path stops being its own evaluation, and at no other
   * time.
   */
  it("⚠⚠ the point path stays much cheaper than the jet, or it has been reverted", () => {
    const s = patches()[1].s;
    expect(s.ok).toBe(true);
    if (!s.ok) return;
    const d = surfaceDomain(s.value);
    const at = (i: number) => ({
      u: d.u[0] + ((d.u[1] - d.u[0]) * (i % 97)) / 97,
      v: d.v[0] + ((d.v[1] - d.v[0]) * (i % 89)) / 89,
    });
    let acc = 0;
    const N = 30_000;
    // ⚠ Warm both paths before timing either, so the first one measured does not
    // pay for the other's compilation.
    for (let i = 0; i < 5_000; i++) {
      const { u, v } = at(i);
      acc += surfacePointAt(s.value, u, v).x + surfaceJetAt(s.value, u, v).point.x;
    }
    let t0 = process.hrtime.bigint();
    for (let i = 0; i < N; i++) {
      const { u, v } = at(i);
      acc += surfacePointAt(s.value, u, v).x;
    }
    const point = Number(process.hrtime.bigint() - t0);
    t0 = process.hrtime.bigint();
    for (let i = 0; i < N; i++) {
      const { u, v } = at(i);
      acc += surfaceJetAt(s.value, u, v).point.x;
    }
    const jet = Number(process.hrtime.bigint() - t0);
    expect(Number.isFinite(acc), "the loops must not be optimised away").toBe(true);
    expect(
      jet / point,
      `the jet is only ${(jet / point).toFixed(1)}x the point path — has surfacePointAt gone back to calling surfaceJetAt?`,
    ).toBeGreaterThan(3);
  }, 30_000);
});

describe("⚠⚠ T4 slice 2: second partials, against closed forms", () => {
  describe("a bilinear patch has no curvature except the cross term", () => {
    const P: Vec3[][] = [
      [v3(0, 0, 0), v3(0, 4, 1)],
      [v3(5, 0, 2), v3(5, 4, -1)],
    ];
    const built = nurbsSurface(
      { degreeU: 1, degreeV: 1, controls: P, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1] },
      tol(),
    );

    it("d²P/du² and d²P/dv² are exactly zero", () => {
      expect(built.ok).toBe(true);
      if (!built.ok) return;
      let worst = 0;
      for (let i = 0; i <= 12; i++) {
        for (let j = 0; j <= 12; j++) {
          const jet = surfaceJetAt(built.value, i / 12, j / 12);
          worst = Math.max(
            worst,
            Math.hypot(jet.duu.x, jet.duu.y, jet.duu.z),
            Math.hypot(jet.dvv.x, jet.dvv.y, jet.dvv.z),
          );
        }
      }
      expect(worst, `worst ${worst.toExponential(2)}`).toBeLessThan(1e-14);
    });

    it("d²P/dudv is the constant corner combination", () => {
      if (!built.ok) throw new Error("the patch must build");
      const want = (k: "x" | "y" | "z") => P[0][0][k] - P[0][1][k] - P[1][0][k] + P[1][1][k];
      let worst = 0;
      for (let i = 0; i <= 12; i++) {
        for (let j = 0; j <= 12; j++) {
          const jet = surfaceJetAt(built.value, i / 12, j / 12);
          worst = Math.max(
            worst,
            Math.hypot(jet.duv.x - want("x"), jet.duv.y - want("y"), jet.duv.z - want("z")),
          );
        }
      }
      expect(worst, `worst ${worst.toExponential(2)}`).toBeLessThan(1e-14);
    });
  });

  describe("a cylinder, where the parametrisation is not uniform", () => {
    const R = 3;
    const H = 7;
    const w = Math.SQRT1_2;
    const ring: [number, number][] = [
      [R, 0], [R, R], [0, R], [-R, R], [-R, 0], [-R, -R], [0, -R], [R, -R], [R, 0],
    ];
    const built = nurbsSurface(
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

    it("is linear in v, so d²P/dv² and d²P/dudv vanish exactly", () => {
      expect(built.ok).toBe(true);
      if (!built.ok) return;
      const d = surfaceDomain(built.value);
      let worst = 0;
      for (let i = 0; i <= 60; i++) {
        for (const v of [0.1, 0.5, 0.9]) {
          const u = d.u[0] + ((d.u[1] - d.u[0]) * i) / 60;
          const jet = surfaceJetAt(built.value, u, v);
          worst = Math.max(
            worst,
            Math.hypot(jet.dvv.x, jet.dvv.y, jet.dvv.z),
            Math.hypot(jet.duv.x, jet.duv.y, jet.duv.z),
          );
        }
      }
      expect(worst, `worst ${worst.toExponential(2)}`).toBeLessThan(1e-12);
    });

    /**
     * ⚠⚠ **The rational second derivative, checked without knowing the
     * parametrisation.** `|P|² = R²` for every u, so differentiating twice
     * gives `P·P_uu + P_u·P_u = 0` — an identity the surface must satisfy
     * however fast it traverses its own arc.
     *
     * ⚠ This is the check that catches a dropped cross term. `S_uu` for a
     * rational surface is `(A_uu − 2w_u S_u − w_uu S)/w`; the factor of two is
     * the product rule, and omitting it is right for every weight-1 surface —
     * which is every STEP fixture and every real spline.
     */
    /**
     * ⚠⚠ **The identity below is WEAK and this one is the check that bites.**
     *
     * `P·P_uu = −|P_u|²` constrains only the RADIAL component of `d²P/du²`; the
     * tangential component is free. Two mutants proved it: dropping the factor
     * of two from `S_uu` and dropping a cross term from `S_uv` both **survived**
     * the identity while being plainly wrong.
     *
     * ⚠ So `duu` is checked against a central difference of `du` — and the
     * chain is worth stating exactly, because it is weaker than a closed form
     * and stronger than agreement between implementations:
     *
     * 1. `du` is verified against a **closed form** (the exact bilinear
     *    derivative, and ⟂-to-radius on the cylinder).
     * 2. `duu` is verified to be **the derivative of `du`**.
     *
     * That makes `duu` right *given* that `du` is, which is a real chain and
     * not a circle. ⚠ It is not the same as checking `duu` against a formula,
     * and it is recorded as the lesser thing it is.
     *
     * ⚠⚠ A window straddling a KNOT is excluded, because the second derivative
     * is genuinely discontinuous there. Including them reported **41%** error on
     * a correct implementation — an instrument disagreeing with the truth for a
     * reason that is about the instrument.
     */
    it("⚠⚠ d²P/du² is the derivative of dP/du, away from knots", () => {
      if (!built.ok) throw new Error("the cylinder must build");
      const d = surfaceDomain(built.value);
      const h = 1e-6;
      let worst = 0;
      let checked = 0;
      for (let i = 1; i < 600; i++) {
        const u = d.u[0] + ((d.u[1] - d.u[0]) * i) / 600;
        if ([1, 2, 3].some((k) => Math.abs(u - k) < 2 * h)) continue;
        const jet = surfaceJetAt(built.value, u, 0.5);
        const before = surfaceJetAt(built.value, u - h, 0.5);
        const after = surfaceJetAt(built.value, u + h, 0.5);
        const fdx = (after.du.x - before.du.x) / (2 * h);
        const fdy = (after.du.y - before.du.y) / (2 * h);
        const scale = Math.max(Math.hypot(fdx, fdy), 1e-300);
        worst = Math.max(worst, Math.hypot(jet.duu.x - fdx, jet.duu.y - fdy) / scale);
        checked++;
      }
      /**
     * ⚠⚠ **EXACT, not a lower bound.** Measured 2026-09-06 after an exact
     * non-vacuity count of 24 turned out to be a FINDING in
     * `weldToSolid.test.ts`, where the loose form would have passed in silence.
     * These populations are generated in THIS repository and do not grow by
     * accident, so an exact pin costs nothing and makes a coverage change
     * something somebody has to state.
     */
      expect(checked, "the comparison did not run").toBe(596);  // was > 500
      expect(worst, `relative worst ${worst.toExponential(2)}`).toBeLessThan(1e-7);
    });

    /** ⚠ And the same for the mixed partial, which has two correction terms. */
    it("⚠ d²P/dudv is the v-derivative of dP/du", () => {
      if (!built.ok) throw new Error("the cylinder must build");
      const d = surfaceDomain(built.value);
      const h = 1e-6;
      let worst = 0;
      for (let i = 1; i < 200; i++) {
        const u = d.u[0] + ((d.u[1] - d.u[0]) * i) / 200;
        if ([1, 2, 3].some((k) => Math.abs(u - k) < 2 * h)) continue;
        const jet = surfaceJetAt(built.value, u, 0.5);
        const before = surfaceJetAt(built.value, u, 0.5 - h);
        const after = surfaceJetAt(built.value, u, 0.5 + h);
        const fd = [
          (after.du.x - before.du.x) / (2 * h),
          (after.du.y - before.du.y) / (2 * h),
          (after.du.z - before.du.z) / (2 * h),
        ];
        // ⚠ Absolute, and relative to dP/du's own magnitude — the true answer
        // here is ZERO, so there is nothing to be relative to.
        const scale = Math.max(Math.hypot(jet.du.x, jet.du.y, jet.du.z), 1);
        worst = Math.max(
          worst,
          Math.hypot(jet.duv.x - fd[0], jet.duv.y - fd[1], jet.duv.z - fd[2]) / scale,
        );
      }
      expect(worst, `relative worst ${worst.toExponential(2)}`).toBeLessThan(1e-7);
    });

    it("satisfies P·P_uu = −|P_u|² — necessary, and not sufficient", () => {
      if (!built.ok) throw new Error("the cylinder must build");
      const d = surfaceDomain(built.value);
      let worst = 0;
      for (let i = 0; i <= 60; i++) {
        const u = d.u[0] + ((d.u[1] - d.u[0]) * i) / 60;
        const jet = surfaceJetAt(built.value, u, 0.5);
        const dot = jet.point.x * jet.duu.x + jet.point.y * jet.duu.y;
        const speed = jet.du.x * jet.du.x + jet.du.y * jet.du.y;
        // ⚠ Relative to the speed, because that is the scale of both terms and
        // it varies by a factor of several across the arc.
        worst = Math.max(worst, Math.abs(dot + speed) / Math.max(speed, 1e-300));
      }
      expect(worst, `relative worst ${worst.toExponential(2)}`).toBeLessThan(1e-12);
    });
  });
});

/**
 * ⚠⚠ **A patch rational in BOTH directions, because the cylinder cannot test
 * the mixed partial's cross terms.**
 *
 * `S_uv = (A_uv − w_u S_v − w_v S_u − w_uv S) / w` has one correction per
 * direction. On a cylinder the weights do not vary with `v` at all, so `w_v` is
 * **zero** and dropping that whole term changes nothing — a mutant that removes
 * it survives every test above.
 *
 * ⚠ Found by mutation, not by reading: the cylinder looked like it covered the
 * rational path because it killed the *weights-ignored* mutant. It covers the
 * rational path **in one direction**, and "rational" was doing the same work
 * "synthetic" was doing before Bernstein.
 *
 * ⚠⚠ There is no closed form for this surface, and that is stated rather than
 * hidden: it is checked by the same chain as `duu` — first partials verified
 * against closed forms elsewhere, second partials verified to be their
 * derivatives. **Weaker than a closed form, stronger than agreement with
 * another implementation.**
 */
describe("⚠⚠ a patch rational in both directions", () => {
  const built = nurbsSurface(
    {
      degreeU: 2,
      degreeV: 2,
      controls: [
        [v3(0, 0, 0), v3(0, 2, 1), v3(0, 4, 0)],
        [v3(3, 0, 1), v3(3, 2, 3), v3(3, 4, 1)],
        [v3(6, 0, 0), v3(6, 2, 1), v3(6, 4, -1)],
      ],
      // ⚠ Every weight different, and different along both axes — so no term of
      // the quotient rule can be dropped without changing the answer.
      weights: [
        [1, 0.6, 1.3],
        [0.8, 2.1, 0.5],
        [1.7, 0.9, 1],
      ],
      knotsU: [0, 0, 0, 1, 1, 1],
      knotsV: [0, 0, 0, 1, 1, 1],
    },
    tol(),
  );

  it("⚠ its weights really do vary in both directions", () => {
    // ⚠ Asserted, because a fixture whose weights vary in one direction only is
    // the cylinder again wearing a different shape — and that is exactly how
    // the gap this file closes came to exist.
    expect(built.ok, built.ok ? "" : built.refusal.key).toBe(true);
    if (!built.ok) return;
    const w = built.value.weights;
    expect(w).toBeDefined();
    if (!w) return;
    expect(new Set(w[0]).size, "weights constant along v").toBeGreaterThan(1);
    expect(new Set(w.map((r) => r[0])).size, "weights constant along u").toBeGreaterThan(1);
  });

  for (const [name, pick] of [
    ["d²P/du²", (j: ReturnType<typeof surfaceJetAt>) => j.duu],
    ["d²P/dudv", (j: ReturnType<typeof surfaceJetAt>) => j.duv],
    ["d²P/dv²", (j: ReturnType<typeof surfaceJetAt>) => j.dvv],
  ] as const) {
    it(`${name} is the derivative it claims to be`, () => {
      if (!built.ok) throw new Error("the patch must build");
      const h = 1e-6;
      let worst = 0;
      let checked = 0;
      for (let i = 1; i < 20; i++) {
        for (let j = 1; j < 20; j++) {
          const u = i / 20;
          const v = j / 20;
          const jet = surfaceJetAt(built.value, u, v);
          // ⚠ Each second partial is the derivative of a FIRST partial, in the
          // direction that names it — so each is compared against a difference
          // of the right one.
          const along = name === "d²P/dv²" ? "dv" : "du";
          const inV = name !== "d²P/du²";
          const before = surfaceJetAt(built.value, inV ? u : u - h, inV ? v - h : v);
          const after = surfaceJetAt(built.value, inV ? u : u + h, inV ? v + h : v);
          const fd = [
            (after[along].x - before[along].x) / (2 * h),
            (after[along].y - before[along].y) / (2 * h),
            (after[along].z - before[along].z) / (2 * h),
          ];
          const got = pick(jet);
          const scale = Math.max(Math.hypot(fd[0], fd[1], fd[2]), 1e-6);
          worst = Math.max(worst, Math.hypot(got.x - fd[0], got.y - fd[1], got.z - fd[2]) / scale);
          checked++;
        }
      }
      // ⚠ Exact — see the note on the 596 above. Was `> 300`.
      expect(checked).toBe(361);
      expect(worst, `${name} relative worst ${worst.toExponential(2)}`).toBeLessThan(1e-6);
    });
  }
});

/**
 * ⚠⚠ **Slice 3: normals, and the pole where there is no normal to give.**
 *
 * A sphere is exactly a rational biquadratic surface — the nine-point circle
 * revolved through a five-point semicircle — so two closed forms are available
 * and both are checks on the *whole* vector rather than one component:
 *
 * | relation | why it is exact |
 * |---|---|
 * | `\|P\| = R` | every point is on the sphere, by construction |
 * | `n ∥ P` | the normal to a sphere at `P` is the radius through `P` |
 *
 * ⚠ The second is the check slice 2 lacked. `P·P_uu = −\|P_u\|²` constrained one
 * component and two wrong implementations passed it; `n ∥ P` pins the normal's
 * direction completely, in all three components at once.
 */
describe("⚠⚠ T4 slice 3: a sphere, its normals, and its poles", () => {
  const R = 5;
  const w = Math.SQRT1_2;
  const circle: [number, number][] = [
    [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0],
  ];
  const meridian: [number, number][] = [[0, -R], [R, -R], [R, 0], [R, R], [0, R]];
  const mw = [1, w, 1, w, 1];
  const built = nurbsSurface(
    {
      degreeU: 2,
      degreeV: 2,
      controls: circle.map(([cx, cy]) => meridian.map(([rho, z]) => v3(cx * rho, cy * rho, z))),
      weights: circle.map((_, i) => meridian.map((_, j) => (i % 2 === 1 ? w : 1) * mw[j])),
      knotsU: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4],
      knotsV: [0, 0, 0, 1, 1, 2, 2, 2],
    },
    tol(),
  );

  it("every point is exactly on the sphere", () => {
    expect(built.ok, built.ok ? "" : built.refusal.key).toBe(true);
    if (!built.ok) return;
    const d = surfaceDomain(built.value);
    // ⚠ Neither domain is 0..1 — u spans 0..4 and v spans 0..2.
    expect(d.u).toEqual([0, 4]);
    expect(d.v).toEqual([0, 2]);
    let worst = 0;
    for (let i = 0; i <= 40; i++) {
      for (let j = 0; j <= 20; j++) {
        const u = (d.u[1] * i) / 40;
        const v = (d.v[1] * j) / 20;
        const p = surfaceJetAt(built.value, u, v).point;
        worst = Math.max(worst, Math.abs(Math.hypot(p.x, p.y, p.z) - R));
      }
    }
    expect(worst, `worst ${worst.toExponential(2)}`).toBeLessThan(1e-13);
  });

  it("⚠⚠ the normal is parallel to the radius — the whole vector, not one component", () => {
    if (!built.ok) throw new Error("the sphere must build");
    const d = surfaceDomain(built.value);
    let worst = 0;
    let checked = 0;
    for (let i = 0; i <= 40; i++) {
      for (let j = 1; j < 20; j++) {
        const u = (d.u[1] * i) / 40;
        const v = (d.v[1] * j) / 20;
        const n = unitNormalAt(built.value, u, v, tol());
        expect(n.ok, `away from the poles there is a normal at (${u}, ${v})`).toBe(true);
        if (!n.ok) return;
        const p = surfaceJetAt(built.value, u, v).point;
        // ⚠ |n · P̂| = 1 exactly when n is along the radius. This pins the
        // direction in all three components, which is what slice 2's identity
        // could not do.
        const dot = Math.abs((n.value.x * p.x + n.value.y * p.y + n.value.z * p.z) / R);
        worst = Math.max(worst, Math.abs(1 - dot));
        checked++;
      }
    }
    // ⚠ Exact — see the note on the 596 above. Was `> 700`.
    expect(checked).toBe(779);
    expect(worst, `worst 1−|n·P̂| ${worst.toExponential(2)}`).toBeLessThan(1e-13);
  });

  /**
   * ⚠⚠ **The pole, which is reachable and was returning `(0, 0, 0)` silently.**
   *
   * At `v = 0` and `v = 2` a whole edge of the control net collapses to a single
   * point, `dP/du` vanishes, and the cross product is **exactly zero** —
   * measured, not argued. `surfaceNormalAt` returns that vector; a caller
   * asking for a direction gets a `Vec3` with nothing to say it has none.
   */
  it("⚠⚠ has no normal at either pole, and says so", () => {
    if (!built.ok) throw new Error("the sphere must build");
    /**
     * ⚠⚠ **"Exactly zero" was wrong and the correction matters.** A first probe
     * sampled `u` on a grid that happened to land on knot values, where the
     * arithmetic cancels exactly, and reported `0.00e+0`. At `u = 1.5` the raw
     * normal is **1.7e-15** — vanishing, not vanished.
     *
     * ⚠ Which is precisely why the refusal is RELATIVE: `|du × dv| <= tol ·
     * |du| · |dv|`. A test for exact zero would pass at three points and fail
     * at the fourth, and an absolute epsilon would need a constant nobody could
     * justify. Compared against a real normal elsewhere on this sphere — of
     * order 20 — a pole's is fifteen orders down.
     */
    for (const [name, v] of [["south", 0], ["north", 2]] as const) {
      for (const u of [0, 1.5, 3.2]) {
        const raw = surfaceNormalAt(built.value, u, v);
        const away = surfaceNormalAt(built.value, u, 1);
        const here = Math.hypot(raw.x, raw.y, raw.z);
        const typical = Math.hypot(away.x, away.y, away.z);
        expect(typical, "a normal away from the pole is not itself tiny").toBeGreaterThan(1);
        expect(here / typical, `${name} pole at u=${u}, relative to a real normal`)
          .toBeLessThan(1e-14);
        const n = unitNormalAt(built.value, u, v, tol());
        expect(n.ok, `${name} pole must refuse`).toBe(false);
        if (n.ok) return;
        expect(n.refusal.key).toBe("geometry.refuse.surfaceNormalUndefined");
      }
    }
  });

  /**
   * ⚠⚠ **The OTHER degeneracy: partials that are parallel without vanishing.**
   *
   * A control net whose four corners are collinear has `|du| = 2` and
   * `|dv| = 1` — both healthy — and a cross product of zero, because they point
   * the same way. **The pole test above cannot reach this case**, and a mutant
   * proved it: deleting the parallelism condition killed nothing until this
   * fixture existed.
   *
   * ⚠ Two conditions, two fixtures. A guard with two clauses needs a case per
   * clause, and "the guard is tested" would have covered one of them.
   */
  it("⚠⚠ refuses where the partials are parallel without vanishing", () => {
    const flat = nurbsSurface(
      {
        degreeU: 1,
        degreeV: 1,
        controls: [
          [v3(0, 0, 0), v3(1, 0, 0)],
          [v3(2, 0, 0), v3(3, 0, 0)],
        ],
        knotsU: [0, 0, 1, 1],
        knotsV: [0, 0, 1, 1],
      },
      tol(),
    );
    expect(flat.ok, flat.ok ? "" : flat.refusal.key).toBe(true);
    if (!flat.ok) return;
    const jet = surfaceJetAt(flat.value, 0.5, 0.5);
    // ⚠ Asserted, because if either partial were tiny this would be the POLE
    // case again wearing different coordinates — which is how the first version
    // of this file thought it had covered both.
    expect(Math.hypot(jet.du.x, jet.du.y, jet.du.z)).toBeGreaterThan(0.5);
    expect(Math.hypot(jet.dv.x, jet.dv.y, jet.dv.z)).toBeGreaterThan(0.5);
    const n = unitNormalAt(flat.value, 0.5, 0.5, tol());
    expect(n.ok, "collinear corners have no normal").toBe(false);
    if (n.ok) return;
    expect(n.refusal.key).toBe("geometry.refuse.surfaceNormalUndefined");
  });

  /**
   * ⚠ The control, and it is not decoration: a refusal that fires everywhere is
   * indistinguishable from one that fires at the poles, and the test above
   * cannot tell them apart on its own.
   */
  it("⚠ and a normal everywhere else", () => {
    if (!built.ok) throw new Error("the sphere must build");
    let refused = 0;
    for (let i = 0; i <= 20; i++) {
      for (let j = 1; j < 20; j++) {
        const n = unitNormalAt(built.value, (4 * i) / 20, (2 * j) / 20, tol());
        if (!n.ok) refused++;
      }
    }
    expect(refused, "the refusal fires away from the poles").toBe(0);
  });
});

/**
 * ⚠⚠ **Slice 4: isocurves — and the prediction about them was wrong.**
 *
 * The plan for T4 said this would be the first place in T4 where the strongest
 * available evidence is not a closed form: *"an isocurve can only be checked
 * against the surface it came from — one implementation against another of the
 * same kernel."*
 *
 * ⚠ **That is false, and the reason is the same one that made the sphere work.**
 * An isocurve of a *known* surface is a known curve:
 *
 * | surface | isocurve at fixed v | at fixed u |
 * |---|---|---|
 * | cylinder | a **circle** of radius R at height Hv | a **straight line** |
 * | sphere | a **circle** of radius √(R²−z²) at height z | a meridian: a circle through the poles |
 * | bilinear | a straight line | a straight line |
 *
 * Each of those is a closed form with no oracle and no reference to the
 * surface's own evaluator. **The weaker check was available and unnecessary.**
 *
 * ⚠⚠ Extraction is exact rather than sampled: a tensor-product surface is a
 * curve whose control points are curves, so fixing one parameter collapses the
 * net and leaves a genuine NURBS curve — same degree, same knots. There is no
 * tolerance in it to report.
 */
describe("⚠⚠ T4 slice 4: isocurves, against closed forms after all", () => {
  const R = 3;
  const H = 7;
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

  for (const v of [0, 0.37, 1]) {
    it(`a cylinder's isocurve at v=${v} is exactly a circle`, () => {
      expect(cylinder.ok).toBe(true);
      if (!cylinder.ok) return;
      const iso = isocurveAt(cylinder.value, "v", v, tol());
      expect(iso.ok, iso.ok ? "" : iso.refusal.key).toBe(true);
      if (!iso.ok) return;
      const [lo, hi] = domainOf(iso.value);
      let worstR = 0;
      let worstZ = 0;
      for (let i = 0; i <= 80; i++) {
        const u = lo + ((hi - lo) * i) / 80;
        const p = pointAt(iso.value, u);
        expect(p.ok).toBe(true);
        if (!p.ok) return;
        worstR = Math.max(worstR, Math.abs(Math.hypot(p.value.x, p.value.y) - R));
        worstZ = Math.max(worstZ, Math.abs(p.value.z - H * v));
      }
      expect(worstR, `radius ${worstR.toExponential(2)}`).toBeLessThan(1e-14);
      expect(worstZ, `height ${worstZ.toExponential(2)}`).toBeLessThan(1e-14);
    });
  }

  it("a cylinder's isocurve at fixed u is exactly straight", () => {
    if (!cylinder.ok) throw new Error("the cylinder must build");
    const iso = isocurveAt(cylinder.value, "u", 1.5, tol());
    expect(iso.ok, iso.ok ? "" : iso.refusal.key).toBe(true);
    if (!iso.ok) return;
    const a = pointAt(iso.value, 0);
    const b = pointAt(iso.value, 1);
    if (!a.ok || !b.ok) throw new Error("endpoints");
    // ⚠ Asserted, or "straight" would also be true of a point.
    expect(Math.hypot(b.value.x - a.value.x, b.value.y - a.value.y, b.value.z - a.value.z))
      .toBeGreaterThan(1);
    let worst = 0;
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      const p = pointAt(iso.value, t);
      if (!p.ok) return;
      worst = Math.max(
        worst,
        Math.hypot(
          p.value.x - (a.value.x + (b.value.x - a.value.x) * t),
          p.value.y - (a.value.y + (b.value.y - a.value.y) * t),
          p.value.z - (a.value.z + (b.value.z - a.value.z) * t),
        ),
      );
    }
    expect(worst, `straightness ${worst.toExponential(2)}`).toBeLessThan(1e-14);
  });

  /**
   * ⚠⚠ **The sphere, where the weights combine in BOTH directions.**
   *
   * A cylinder's weights do not vary with `v`, so extracting at fixed `v`
   * combines a constant — the weighted average and the plain average are the
   * same number and a wrong implementation passes. On a sphere they differ, and
   * the isocurve is still a closed form: a circle of radius `√(R²−z²)`.
   */
  it("⚠⚠ a sphere's isocurve is a circle of the right smaller radius", () => {
    const RS = 5;
    const meridian: [number, number][] = [[0, -RS], [RS, -RS], [RS, 0], [RS, RS], [0, RS]];
    const mw = [1, w, 1, w, 1];
    const sphere = nurbsSurface(
      {
        degreeU: 2,
        degreeV: 2,
        controls: ring.map(([cx, cy]) =>
          meridian.map(([rho, z]) => v3((cx / R) * rho, (cy / R) * rho, z)),
        ),
        weights: ring.map((_, i) => meridian.map((_, j) => (i % 2 === 1 ? w : 1) * mw[j])),
        knotsU: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4],
        knotsV: [0, 0, 0, 1, 1, 2, 2, 2],
      },
      tol(),
    );
    expect(sphere.ok, sphere.ok ? "" : sphere.refusal.key).toBe(true);
    if (!sphere.ok) return;

    for (const v of [0.4, 1.0, 1.6]) {
      const iso = isocurveAt(sphere.value, "v", v, tol());
      expect(iso.ok, iso.ok ? "" : iso.refusal.key).toBe(true);
      if (!iso.ok) return;
      const [lo, hi] = domainOf(iso.value);
      // ⚠ The height is read from the curve, not assumed — the v parametrisation
      // of a rational semicircle is not linear in z, and asserting a formula
      // for it would be asserting the parametrisation rather than the geometry.
      const mid = pointAt(iso.value, (lo + hi) / 2);
      if (!mid.ok) return;
      const z = mid.value.z;
      const want = Math.sqrt(Math.max(0, RS * RS - z * z));
      expect(want, "a degenerate ring would prove nothing").toBeGreaterThan(0.5);
      let worst = 0;
      for (let i = 0; i <= 60; i++) {
        const u = lo + ((hi - lo) * i) / 60;
        const p = pointAt(iso.value, u);
        if (!p.ok) return;
        worst = Math.max(
          worst,
          Math.abs(Math.hypot(p.value.x, p.value.y) - want),
          Math.abs(p.value.z - z),
        );
      }
      expect(worst, `v=${v}: worst ${worst.toExponential(2)}`).toBeLessThan(1e-13);
    }
  });
});

/**
 * ⚠⚠ **Slice 5: tessellation — and the tolerance does NOT mean what
 * `refineFace`'s means.**
 *
 * `refineFace` measures the **true perpendicular distance** from the flat
 * triangle to the surface. This measures the distance from the flat cell centre
 * to **the surface point at the parametric midpoint**, which is an upper bound
 * on it. They coincide only where the parametrisation is symmetric about that
 * point.
 *
 * ⚠ So this is conservative — a mesh reported within τ really is, one reported
 * outside may not be. **Reusing the shape of `refineFace` is right; reusing the
 * word while measuring a different distance is the `MAX_TRIANGLES` /
 * `MAX_MESH_TRIANGLES` trap one dimension up**, which is why the difference is
 * named rather than left to be found.
 *
 * ⚠⚠ Threshold introduced: `MAX_GRID = 128`. Measured on one side only — 128²
 * cells is 32,768 triangles, the same order as `refineFace`'s 100,000 for a
 * whole face. Nothing measures the side below.
 */
describe("⚠⚠ T4 slice 5: tessellation", () => {
  const R = 3;
  const H = 7;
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

  /**
   * ⚠⚠ **The reported deviation against the analytic sagitta**, which is a
   * closed form: a chord spanning `Δθ` of a circle of radius `R` misses it by
   * `R(1 − cos(Δθ/2))`.
   *
   * ⚠ It is a **lower bound**, not an equality, and the reason is worth
   * keeping: a rational quadratic circle does not traverse its arc at constant
   * angular speed, so equal steps in `u` are **not** equal steps in angle and
   * the worst cell spans more than `2π/n`. Measured, the ratio is stable at
   * about 1.11 — assuming equality here would have looked like an 11% error in
   * the tessellator.
   */
  /**
   * ⚠⚠ **`along` was `cells` until 2026-09-07 and is now 2 — the grid decoupled.**
   *
   * The divisions AROUND are unchanged at 8, 16 and 64, which is the point: the
   * circular direction always needed exactly what it has, and the old square
   * grid spent the same number again on a STRAIGHT RULING. Every count below is
   * reported with the deviation it achieves, and the sagitta assertions further
   * down are untouched because the geometry they measure did not move:
   *
   *     τ      grid      triangles          deviation   sagitta(around)  ratio
   *     0.5    8 × 2     32  (was 128)      2.328e-1    2.284e-1         1.019
   *     0.1   16 × 2     64  (was 512)      6.267e-2    5.764e-2         1.087
   *     0.01  64 × 2    256  (was 8,192)    4.015e-3    3.613e-3         1.111
   *
   * ⚠ **No count fell without the tolerance still being met** — `withinTolerance`
   * is asserted true at every row and the deviation still sits just above the
   * analytic sagitta, which is the real claim this case makes.
   *
   * ## ⚠⚠ The ratio has an asymptote, and it was worth checking rather than assuming
   *
   * Draft read 1.019 / 1.087 / 1.111 and asked the right question: a geometric
   * approximation usually converges TOWARD its model, and this drifts away from
   * it. **Refined four more steps rather than argued about:**
   *
   *     τ=0.5     8 × 2   ratio 1.0196      τ=1e-4    512 × 2   ratio 1.1125
   *     τ=0.1    16 × 2         1.0871      τ=1e-5   2048 × 2         1.1126
   *     τ=0.01   64 × 2         1.1109      τ=1e-6   4096 × 2         1.1126
   *     τ=0.001 256 × 2         1.1125
   *
   * ⚠ **It converges to 1.1126 and stays there**, so the `< 1.2` bound below
   * keeps 1.079× headroom at every scale and has no cliff in it. The drift is
   * the uniform-angle sagitta being an incomplete model of a RATIONAL circle's
   * parametrisation — the worst chord spans slightly more angle than 2π/n — and
   * it is a fixed property of the parametrisation, not something that grows.
   *
   * ⚠⚠ **A signature across scales settled in one measurement what no single
   * threshold could have.** Had the sequence still been climbing at 1e-6, an
   * assertion nobody chose to change would have had a cliff waiting in it.
   */
  for (const [tess, cells, along] of [[0.5, 8, 2], [0.1, 16, 2], [0.01, 64, 2], [0.001, 256, 2]] as const) {
    it(`at τ=${tess} the deviation sits just above the analytic sagitta`, () => {
      expect(cylinder.ok).toBe(true);
      if (!cylinder.ok) return;
      const t = tolerance(1e-12, tess);
      if (!t.ok) throw new Error("tolerance");
      const m = tessellateSurface(cylinder.value, t.value);
      expect(m.ok, m.ok ? "" : m.refusal.key).toBe(true);
      if (!m.ok) return;
      expect(m.value.met, "the tolerance was met").toBe(true);
      if (!m.value.met) return;
      expect(m.value.mesh.triangles.length, "grid size").toBe(2 * cells * along);
      expect(m.value.mesh.worstDeviation).toBeLessThanOrEqual(tess);
      const sagitta = R * (1 - Math.cos(Math.PI / cells));
      expect(m.value.mesh.worstDeviation, "below the uniform-angle sagitta").toBeGreaterThanOrEqual(sagitta);
      expect(m.value.mesh.worstDeviation / sagitta, "far above it").toBeLessThan(1.2);
    });
  }

  /**
   * ⚠⚠ **Asks for 1e-9, not the 1e-5 it asked for until 2026-09-07 — because the
   * decoupled grid now MEETS 1e-5, on the same surface, with 8,192 triangles.**
   *
   *     1e-5   2,048 × 2   8,192 tris    dev 3.927e-6   ⚠ now within tolerance
   *     1e-7   4,096 × 2  16,384 tris    dev 9.817e-7   at the cap, and not
   *
   * ⚠ The case still tests what it was written to test — that an unmeetable
   * request comes back saying so rather than pretending — but the tolerance that
   * is unmeetable moved by four orders of magnitude, which is the honest measure
   * of what the coupling was costing.
   */
  it("⚠ a request the grid cap cannot meet comes back saying so", () => {
    if (!cylinder.ok) throw new Error("the cylinder must build");
    const t = tolerance(1e-12, 1e-9);
    if (!t.ok) throw new Error("tolerance");
    const m = tessellateSurface(cylinder.value, t.value);
    expect(m.ok).toBe(true);
    if (!m.ok) return;
    /**
     * ⚠ Not a refusal: a coarse mesh is drawable and the shortfall says only
     * that the bound was not verified — the distinction T6 settled.
     *
     * ⚠⚠ But it is no longer a FLAG either. The mesh is on the `met: true`
     * variant only, so this test cannot reach a mesh here without saying which
     * branch it is on — and neither can a renderer. Reading the coarse mesh is
     * still allowed; doing it by accident is not.
     */
    expect(m.value.met).toBe(false);
    if (m.value.met) return;
    expect(m.value.coarse.worstDeviation).toBeGreaterThan(1e-9);
    expect(m.value.asked, "the tolerance it could not reach is reported back").toBe(1e-9);
  }, 30_000);

  /**
   * ⚠⚠ **Degenerate patches TESSELLATE, and that is correct rather than a
   * gap.** A sphere's poles have no normal — slice 3 refuses there — but the
   * surface is perfectly good and its mesh is fine. **A degeneracy in one
   * quantity is not a degeneracy in another**, and refusing to mesh a sphere
   * because it has poles would be the `filletRadiusTooLarge`-for-a-bow-tie
   * mistake: a true refusal for the wrong reason.
   */
  it("⚠⚠ a sphere with two poles tessellates, with no non-finite vertex", () => {
    const RS = 5;
    const meridian: [number, number][] = [[0, -RS], [RS, -RS], [RS, 0], [RS, RS], [0, RS]];
    const mw = [1, w, 1, w, 1];
    const sphere = nurbsSurface(
      {
        degreeU: 2,
        degreeV: 2,
        controls: ring.map(([cx, cy]) =>
          meridian.map(([rho, z]) => v3((cx / R) * rho, (cy / R) * rho, z)),
        ),
        weights: ring.map((_, i) => meridian.map((_, j) => (i % 2 === 1 ? w : 1) * mw[j])),
        knotsU: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4],
        knotsV: [0, 0, 0, 1, 1, 2, 2, 2],
      },
      tol(),
    );
    expect(sphere.ok).toBe(true);
    if (!sphere.ok) return;
    const t = tolerance(1e-12, 0.05);
    if (!t.ok) throw new Error("tolerance");
    const m = meshOf(tessellateSurface(sphere.value, t.value));
    const bad = m.positions.filter(
      (p) => !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z),
    );
    expect(bad, "a pole must not produce a non-finite vertex").toHaveLength(0);
    // ⚠ And every vertex is on the sphere — including the pole rows, where the
    // whole row collapses onto one point.
    let worst = 0;
    for (const p of m.positions) {
      worst = Math.max(worst, Math.abs(Math.hypot(p.x, p.y, p.z) - RS));
    }
    expect(worst, `worst radius error ${worst.toExponential(2)}`).toBeLessThan(0.06);
  }, 30_000);

  /**
   * ⚠⚠ **The open question is closed, and it is closed at the door.**
   *
   * A control net that is a single repeated point used to BUILD, and then
   * tessellate to eight zero-area triangles with `withinTolerance: true` and a
   * deviation of exactly 0. Every one of those is true — the surface is a
   * point, the mesh represents it, the deviation is zero — and the caller
   * receives something that renders as nothing while being told the tolerance
   * was met. **That is "an emptiness that type-checks as an answer".**
   *
   * ⚠ Draft's session called it, and on the narrower test: refuse a net with no
   * EXTENT, not a net with a degenerate row. *A degeneracy in one direction is
   * not a degeneracy in the surface* — a sphere's pole row and a cone's apex
   * row are collapsed edges of perfectly good surfaces.
   *
   * ⚠⚠ At construction rather than in the tessellator, because otherwise every
   * consumer inherits it and the fifth one forgets. **One guard at the door
   * beats five downstream.**
   */
  it("⚠⚠ a single-point control net is refused when it is BUILT", () => {
    const point = nurbsSurface(
      {
        degreeU: 1,
        degreeV: 1,
        controls: [
          [v3(1, 1, 1), v3(1, 1, 1)],
          [v3(1, 1, 1), v3(1, 1, 1)],
        ],
        knotsU: [0, 0, 1, 1],
        knotsV: [0, 0, 1, 1],
      },
      tol(),
    );
    expect(point.ok, "a point is not a surface").toBe(false);
    if (point.ok) return;
    expect(point.refusal.key).toBe("geometry.refuse.surfaceHasNoExtent");
  });

  /**
   * ⚠ The control that keeps the guard narrow. Both of these have a collapsed
   * ROW and real extent, and both must still build — a test that only checks
   * the refusal would pass against a guard that refused every surface.
   */
  it("⚠ but a collapsed EDGE is fine — a pole and a collinear net both build", () => {
    const RS = 5;
    const meridian: [number, number][] = [[0, -RS], [RS, -RS], [RS, 0], [RS, RS], [0, RS]];
    const mw = [1, w, 1, w, 1];
    const sphere = nurbsSurface(
      {
        degreeU: 2,
        degreeV: 2,
        controls: ring.map(([cx, cy]) =>
          meridian.map(([rho, z]) => v3((cx / R) * rho, (cy / R) * rho, z)),
        ),
        weights: ring.map((_, i) => meridian.map((_, j) => (i % 2 === 1 ? w : 1) * mw[j])),
        knotsU: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4],
        knotsV: [0, 0, 0, 1, 1, 2, 2, 2],
      },
      tol(),
    );
    expect(sphere.ok, sphere.ok ? "" : sphere.refusal.key).toBe(true);

    const flat = nurbsSurface(
      {
        degreeU: 1,
        degreeV: 1,
        controls: [
          [v3(0, 0, 0), v3(1, 0, 0)],
          [v3(2, 0, 0), v3(3, 0, 0)],
        ],
        knotsU: [0, 0, 1, 1],
        knotsV: [0, 0, 1, 1],
      },
      tol(),
    );
    expect(flat.ok, flat.ok ? "" : flat.refusal.key).toBe(true);
  });
});

/**
 * ⚠⚠ **Slice 6: construction — and every one of it is closed-form checkable.**
 *
 * The plan for T4 predicted loft would be the first oracle-only construction
 * in this tier. **That is the second prediction about available evidence this tier
 * has got wrong**, after isocurves — and both were wrong in the same direction.
 *
 * | construction | closed form |
 * |---|---|
 * | **extrude** a rational circle | the result is a cylinder: `\|P\| = R` |
 * | **revolve** a line | the result is a cylinder, exactly |
 * | **ruled loft** between two circles | the result is a **cone**: `r` is linear in `z` |
 * | any loft | **the interpolation property**: `S(u,0) = C₀(u)` exactly |
 *
 * ⚠ The interpolation property is the general one and it needs no particular
 * shape: a loft that does not pass through its own sections is wrong whatever
 * else it does, and the sections are right there to check against.
 */
describe("⚠⚠ T4 slice 6: extrude, revolve and loft, all against closed forms", () => {
  const w = Math.SQRT1_2;
  const circleAt = (radius: number, z: number) =>
    nurbsCurve(
      {
        degree: 2,
        knots: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4],
        controls: (
          [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]] as [number, number][]
        ).map(([x, y]) => v3(x * radius, y * radius, z)),
        weights: [1, w, 1, w, 1, w, 1, w, 1],
      },
      tol(),
    );

  it("revolving a line gives exactly a cylinder", () => {
    const line = nurbsCurve(
      { degree: 1, knots: [0, 0, 1, 1], controls: [v3(3, 0, 0), v3(3, 0, 7)] },
      tol(),
    );
    expect(line.ok).toBe(true);
    if (!line.ok) return;
    const s = revolveSurface(line.value, tol());
    expect(s.ok, s.ok ? "" : s.refusal.key).toBe(true);
    if (!s.ok) return;
    const d = surfaceDomain(s.value);
    let worstR = 0;
    let worstZ = 0;
    for (let i = 0; i <= 60; i++) {
      for (let j = 0; j <= 6; j++) {
        const p = surfaceJetAt(s.value, (d.u[1] * i) / 60, (d.v[1] * j) / 6).point;
        worstR = Math.max(worstR, Math.abs(Math.hypot(p.x, p.y) - 3));
        worstZ = Math.max(worstZ, Math.abs(p.z - (7 * j) / 6));
      }
    }
    expect(worstR, `radius ${worstR.toExponential(2)}`).toBeLessThan(1e-13);
    expect(worstZ, `height ${worstZ.toExponential(2)}`).toBeLessThan(1e-13);
  });

  it("extruding a circle gives exactly a cylinder", () => {
    const c = circleAt(3, 0);
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    const s = extrudeSurface(c.value, v3(0, 0, 7), tol());
    expect(s.ok, s.ok ? "" : s.refusal.key).toBe(true);
    if (!s.ok) return;
    const d = surfaceDomain(s.value);
    let worst = 0;
    for (let i = 0; i <= 60; i++) {
      for (let j = 0; j <= 6; j++) {
        const p = surfaceJetAt(s.value, (d.u[1] * i) / 60, j / 6).point;
        worst = Math.max(worst, Math.abs(Math.hypot(p.x, p.y) - 3));
      }
    }
    expect(worst, `radius ${worst.toExponential(2)}`).toBeLessThan(1e-13);
  });

  /**
   * ⚠ A profile on the far side of the axis revolves into a surface that passes
   * through itself, and every quantity taken from it afterwards is about a
   * shape nobody asked for.
   */
  it("⚠ refuses a profile that crosses the axis", () => {
    const across = nurbsCurve(
      { degree: 1, knots: [0, 0, 1, 1], controls: [v3(-1, 0, 0), v3(3, 0, 5)] },
      tol(),
    );
    if (!across.ok) throw new Error("the profile must build");
    const s = revolveSurface(across.value, tol());
    expect(s.ok).toBe(false);
    if (s.ok) return;
    expect(s.refusal.key).toBe("geometry.refuse.revolveProfileCrossesAxis");
  });

  describe("a ruled loft between two circles", () => {
    const R0 = 4;
    const R1 = 1;
    const H = 6;

    it("⚠⚠ passes through both sections exactly", () => {
      const c0 = circleAt(R0, 0);
      const c1 = circleAt(R1, H);
      if (!c0.ok || !c1.ok) throw new Error("sections");
      const s = ruledSurface(c0.value, c1.value, tol());
      expect(s.ok, s.ok ? "" : s.refusal.key).toBe(true);
      if (!s.ok) return;
      let worst = 0;
      for (const [v, c] of [[0, c0.value], [1, c1.value]] as const) {
        const [lo, hi] = domainOf(c);
        for (let i = 0; i <= 60; i++) {
          const u = lo + ((hi - lo) * i) / 60;
          const want = pointAt(c, u);
          if (!want.ok) return;
          const got = surfaceJetAt(s.value, u, v).point;
          worst = Math.max(
            worst,
            Math.hypot(got.x - want.value.x, got.y - want.value.y, got.z - want.value.z),
          );
        }
      }
      // ⚠ Bit-exact, and it should be: at v=0 and v=1 the degree-1 basis is
      // exactly 1 and 0, so the surface's control net row IS the section's.
      expect(worst, `interpolation ${worst.toExponential(2)}`).toBe(0);
    });

    /**
     * ⚠⚠ The interpolation property alone does not reach the INTERIOR — a
     * surface could pass through both sections and do anything in between. A
     * ruled loft between two circles is exactly a cone, so the interior has a
     * closed form too.
     */
    it("⚠⚠ and its interior is exactly a cone", () => {
      const c0 = circleAt(R0, 0);
      const c1 = circleAt(R1, H);
      if (!c0.ok || !c1.ok) throw new Error("sections");
      const s = ruledSurface(c0.value, c1.value, tol());
      if (!s.ok) throw new Error(s.refusal.key);
      const d = surfaceDomain(s.value);
      let worst = 0;
      for (let i = 0; i <= 60; i++) {
        for (let j = 0; j <= 20; j++) {
          const p = surfaceJetAt(s.value, (d.u[1] * i) / 60, j / 20).point;
          const want = R0 + ((R1 - R0) * p.z) / H;
          worst = Math.max(worst, Math.abs(Math.hypot(p.x, p.y) - want));
        }
      }
      expect(worst, `cone equation ${worst.toExponential(2)}`).toBeLessThan(1e-13);
    });

    it("⚠ refuses sections that are not compatible rather than reconciling them", () => {
      const c0 = circleAt(R0, 0);
      const line = nurbsCurve(
        { degree: 1, knots: [0, 0, 1, 1], controls: [v3(0, 0, H), v3(1, 0, H)] },
        tol(),
      );
      if (!c0.ok || !line.ok) throw new Error("sections");
      const s = ruledSurface(c0.value, line.value, tol());
      expect(s.ok).toBe(false);
      if (s.ok) return;
      expect(s.refusal.key).toBe("geometry.refuse.loftSectionsIncompatible");
    });
  });
});

describe("⚠⚠ a collapsed control row is one vertex, not n copies of one", () => {
  const t = () => {
    const r = tolerance(1e-9, 1e-3);
    if (!r.ok) throw new Error("tolerance");
    return r.value;
  };
  const s2 = Math.SQRT1_2;
  const halfCircle = (R: number): NurbsCurve => {
    const c = nurbsCurve(
      {
        degree: 2,
        controls: [v3(0, 0, R), v3(R, 0, R), v3(R, 0, 0), v3(R, 0, -R), v3(0, 0, -R)],
        weights: [1, s2, 1, s2, 1],
        knots: [0, 0, 0, 0.5, 0.5, 1, 1, 1],
      },
      t(),
    );
    if (!c.ok) throw new Error("halfCircle");
    return c.value;
  };
  const cone = (): NurbsCurve => {
    const c = nurbsCurve({ degree: 1, controls: [v3(0, 0, 6), v3(4, 0, 0)], knots: [0, 0, 1, 1] }, t());
    if (!c.ok) throw new Error("cone");
    return c.value;
  };

  /** Edge use counts after an EXACT weld — no tolerance anywhere in the check. */
  const edgeUses = (mesh: { positions: readonly Vec3[]; triangles: readonly (readonly [number, number, number])[] }) => {
    const key = new Map<string, number>();
    const remap = mesh.positions.map((p) => {
      const k = `${p.x},${p.y},${p.z}`;
      let n = key.get(k);
      if (n === undefined) { n = key.size; key.set(k, n); }
      return n;
    });
    const uses = new Map<string, number>();
    for (const [a, b, c] of mesh.triangles) {
      const p = remap[a], q = remap[b], r = remap[c];
      if (p === q || q === r || r === p) continue;
      for (const [x, y] of [[p, q], [q, r], [r, p]] as const) {
        const k = x < y ? `${x},${y}` : `${y},${x}`;
        uses.set(k, (uses.get(k) ?? 0) + 1);
      }
    }
    let overUsed = 0;
    let boundary = 0;
    for (const n of uses.values()) {
      if (n > 2) overUsed++;
      else if (n === 1) boundary++;
    }
    return { overUsed, boundary, welded: key.size };
  };

  /**
   * ⚠⚠ **This is the regression guard for a defect that shipped.**
   *
   * A pole's parameter line is one point, but evaluating it once per grid
   * column rounded differently along the row and produced vertices exactly one
   * ulp apart — `z = 5.00000000000000000000` against `5.00000000000000088818`.
   * An exact weld cannot merge those, so every fan triangle used both ends of a
   * zero-length edge and the sphere came out non-manifold: **4 edges used 16 or
   * 32 times**, from this package's own tessellator.
   *
   * ⚠ A merge threshold in ulps was measured and would have worked — the two
   * populations sit eleven orders apart — and was rejected because that bound
   * rests entirely on `MAX_GRID`, which a later session can raise without
   * anything failing. This asserts the exact property instead.
   */
  it.each([
    ["sphere r=5", () => revolveSurface(halfCircle(5), t())],
    ["sphere r=0.05", () => revolveSurface(halfCircle(0.05), t())],
    ["sphere r=5e5", () => revolveSurface(halfCircle(5e5), t())],
    ["cone with an apex", () => revolveSurface(cone(), t())],
  ])("%s tessellates to a mesh with no edge used more than twice", (_name, build) => {
    const surf = build();
    if (!surf.ok) throw new Error("build");
    /**
     * ⚠⚠ **This case knowingly accepts a mesh coarser than it asked for, and
     * that had to become explicit.** Its subject is TOPOLOGY — no edge used more
     * than twice — which holds at any grid size, so the tolerance outcome is
     * irrelevant to it.
     *
     * ⚠ It was silently accepting one before `tessellateSurface` stopped
     * returning a skippable flag: at `r = 5` the deviation was **0.00201
     * against a request of 0.001**, and at `r = 5e5` it was **201.08 against
     * 0.001** — five orders over, from the grid cap, passing without comment.
     * Nothing was wrong with what the test asserts; what was wrong is that
     * nobody could see what it was asserting it about.
     */
    const built = tessellateSurface(surf.value, t());
    if (!built.ok) throw new Error(`tessellate refused: ${built.refusal.key}`);
    const mesh = built.value.met ? built.value.mesh : built.value.coarse;
    expect(edgeUses(mesh).overUsed).toBe(0);
  });

  it("⚠ emits exactly one vertex for the pole, and no zero-area triangles", () => {
    const surf = revolveSurface(halfCircle(5), t());
    if (!surf.ok) throw new Error("build");
    // ⚠ Also a topology case, and also knowingly coarse — see the note above.
    const raw = tessellateSurface(surf.value, t());
    if (!raw.ok) throw new Error(`tessellate refused: ${raw.refusal.key}`);
    const mesh = raw.value.met ? raw.value.mesh : raw.value.coarse;
    const poles = mesh.positions.filter((p) => Math.abs(Math.abs(p.z) - 5) < 1e-12);
    expect(poles).toHaveLength(2);
    for (const [a, b, c] of mesh.triangles) expect(a !== b && b !== c && c !== a).toBe(true);
  });

  it("⚠ leaves a genuinely open surface open — a boundary is not a duplicate", () => {
    // A cylinder has no caps. Its rims are real boundary edges used once, and
    // collapsing degeneracies must not touch them: the first version of the
    // margin measurement called a rim an unmerged duplicate 1e14 ulps wide.
    const line = nurbsCurve({ degree: 1, controls: [v3(3, 0, -4), v3(3, 0, 4)], knots: [0, 0, 1, 1] }, t());
    if (!line.ok) throw new Error("line");
    const surf = revolveSurface(line.value, t());
    if (!surf.ok) throw new Error("build");
    const mesh = meshOf(tessellateSurface(surf.value, t()));
    const { overUsed, boundary } = edgeUses(mesh);
    expect(overUsed).toBe(0);
    expect(boundary).toBeGreaterThan(0);
  });
});
