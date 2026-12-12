import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { v3 } from "../../src/core/vec";
import { nurbsSurface, type NurbsSurface } from "../../src/nurbs/surface";
import { crossingNear } from "../../src/nurbs/intersect3";
import {
  RING,
  RING_KNOTS,
  RING_W,
  W,
  cone45,
  cylinderY,
  cylinderZ,
  plane,
  planeZ,
  sphere,
} from "./quadrics";

const tol = () => {
  const t = tolerance(1e-12, 1e-9);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};


/**
 * Sweep a spread of starting guesses and keep the crossings that were found.
 * ⚠ Refusals are counted, not ignored: a check that silently accepted zero
 * crossings would pass on a `crossingNear` that never returned anything.
 */
const sweep = (
  s1: NurbsSurface,
  s2: NurbsSurface,
  guesses: readonly { u1: number; v1: number; u2: number; v2: number }[],
) => {
  const found = [];
  for (const g of guesses) {
    const r = crossingNear(s1, s2, g, tol());
    if (r.ok) found.push(r.value);
  }
  return found;
};

/** Guesses spread over a revolution surface's `u` and a plane's middle. */
const spread = (vs: readonly number[], uMax = 4) =>
  vs.flatMap((v1) =>
    [0.4, 1.1, 1.9, 2.6, 3.3].map((u1) => ({ u1: u1 % uMax, v1, u2: 0.5, v2: 0.5 })),
  );

describe("crossingNear — the atom of surface–surface intersection", () => {
  /**
   * ⚠⚠ **Every check in this file is an implicit equation, not an oracle.**
   * T5 is where the temptation to check an intersection against another
   * implementation is strongest. It is avoidable here: a point that
   * claims to lie on a sphere and a plane can be tested against `|P| = R` and
   * `P·n = d` directly, and those are exact. Agreement between two
   * implementations would only say they do the same thing.
   */
  describe("sphere ∩ plane, which is a circle", () => {
    it("lands on both surfaces to machine precision", () => {
      const s = sphere(5);
      for (const h of [0, 2, 4]) {
        const found = sweep(s, planeZ(h), spread([0.4, 1.0, 1.6]));
        expect(found.length).toBeGreaterThan(8);
        for (const c of found) {
          expect(Math.hypot(c.point.x, c.point.y, c.point.z)).toBeCloseTo(5, 12);
          expect(c.point.z).toBeCloseTo(h, 10);
        }
      }
    });

    it("has the radius √(R² − h²) that the closed form demands", () => {
      const s = sphere(5);
      for (const h of [0, 2, 4]) {
        const want = Math.sqrt(25 - h * h);
        const found = sweep(s, planeZ(h), spread([0.4, 1.0, 1.6]));
        expect(found.length).toBeGreaterThan(8);
        for (const c of found) {
          expect(Math.hypot(c.point.x, c.point.y)).toBeCloseTo(want, 10);
        }
      }
    });
  });

  /**
   * ⚠⚠ **One surface pair, four different answers** — Draft asked for this case
   * specifically, and it is the sharpest test in the file because the cone never
   * changes. Only the plane tilts, and the intersection turns from a circle into
   * an ellipse into a parabola into a hyperbola. A routine that had quietly
   * special-cased "the answer is a circle" passes the first and fails the rest.
   *
   * Each conic is checked by the equation obtained by substituting the plane
   * into `x² + y² = z²`, so the closed form is derived here rather than assumed:
   *
   * | plane        | substitute            | conic                        |
   * |--------------|-----------------------|------------------------------|
   * | `z = c`      | `x² + y² = c²`        | circle of radius `c`         |
   * | `z = mx + d` | `(1−m²)x² − 2mdx + y² = d²` | ellipse, `|m| < 1`     |
   * | `z = x + d`  | `y² = 2dx + d²`       | parabola, plane ∥ a generator |
   * | `x = a`      | `z² − y² = a²`        | hyperbola                    |
   * | `x = 0`      | `z² = y²`             | two lines through the apex   |
   */
  describe("cone ∩ plane, which is all four conics", () => {
    const cone = cone45(9);
    const onCone = (c: { point: { x: number; y: number; z: number } }) =>
      c.point.x * c.point.x + c.point.y * c.point.y - c.point.z * c.point.z;

    it("gives a circle of radius c for a horizontal plane z = c", () => {
      for (const c of [3, 6]) {
        const found = sweep(cone, planeZ(c), spread([1.3, 1.6, 1.9]));
        expect(found.length).toBeGreaterThan(8);
        for (const x of found) {
          expect(onCone(x)).toBeCloseTo(0, 9);
          expect(Math.hypot(x.point.x, x.point.y)).toBeCloseTo(c, 9);
        }
      }
    });

    it("gives an ellipse for a plane tilted less than the half-angle", () => {
      // z = m·x + d, with |m| < 1 so the plane cuts every generator.
      const m = 0.5;
      const d = 5;
      const p = plane([0, 0, d], [1, 0, m], [0, 1, 0]);
      const found = sweep(cone, p, spread([0.3, 0.7, 1.3, 1.7]));
      expect(found.length).toBeGreaterThan(8);
      for (const x of found) {
        expect(onCone(x)).toBeCloseTo(0, 8);
        const { x: px, y: py } = x.point;
        expect((1 - m * m) * px * px - 2 * m * d * px + py * py - d * d).toBeCloseTo(0, 8);
      }
    });

    it("gives a parabola when the plane is parallel to a generator", () => {
      // z = x + d is parallel to the generator (1,0,1): the ellipse opens up.
      const d = 4;
      const p = plane([0, 0, d], [1, 0, 1], [0, 1, 0]);
      const found = sweep(cone, p, spread([0.3, 0.7, 1.3, 1.7]));
      expect(found.length).toBeGreaterThan(6);
      for (const x of found) {
        expect(onCone(x)).toBeCloseTo(0, 8);
        expect(x.point.y * x.point.y - 2 * d * x.point.x - d * d).toBeCloseTo(0, 8);
      }
    });

    it("gives a hyperbola for a vertical plane x = a", () => {
      const a = 3;
      const p = plane([a, 0, 4.5], [0, 1, 0], [0, 0, 1], 9);
      const found = sweep(cone, p, spread([0.3, 0.7, 1.3, 1.7]));
      expect(found.length).toBeGreaterThan(6);
      for (const x of found) {
        expect(onCone(x)).toBeCloseTo(0, 8);
        expect(x.point.x).toBeCloseTo(a, 9);
        expect(x.point.z * x.point.z - x.point.y * x.point.y).toBeCloseTo(a * a, 8);
      }
      // ⚠ A hyperbola has TWO branches, one per nappe. Requiring both is the
      // point of the double cone: `z² − y² = a²` is satisfied just as exactly by
      // a routine that only ever returns the branch nearest the guess.
      expect(found.filter((x) => x.point.z > 0).length).toBeGreaterThan(3);
      expect(found.filter((x) => x.point.z < 0).length).toBeGreaterThan(3);
    });

    it("gives two lines through the apex for a plane containing the axis", () => {
      const p = plane([0, 0, 4.5], [0, 1, 0], [0, 0, 1], 9);
      const found = sweep(cone, p, spread([0.3, 0.7, 1.3, 1.7]));
      expect(found.length).toBeGreaterThan(6);
      for (const x of found) {
        expect(onCone(x)).toBeCloseTo(0, 8);
        expect(x.point.x).toBeCloseTo(0, 9);
        // z² = y², so the point is on z = y or on z = −y.
        expect(Math.abs(x.point.z) - Math.abs(x.point.y)).toBeCloseTo(0, 8);
      }
      // Both lines, for the same reason the hyperbola needs both branches.
      expect(found.filter((x) => x.point.z * x.point.y > 0).length).toBeGreaterThan(2);
      expect(found.filter((x) => x.point.z * x.point.y < 0).length).toBeGreaterThan(2);
    });
  });

  describe("cylinder ∩ plane", () => {
    it("gives a circle of the cylinder's radius for a perpendicular cut", () => {
      const found = sweep(cylinderZ(3, -6, 6), planeZ(1.5), spread([0.3, 0.5, 0.7]));
      expect(found.length).toBeGreaterThan(8);
      for (const c of found) {
        expect(Math.hypot(c.point.x, c.point.y)).toBeCloseTo(3, 10);
        expect(c.point.z).toBeCloseTo(1.5, 10);
      }
    });

    it("gives an ellipse whose x²/a² + y²/b² is still 1 for a slanted cut", () => {
      // The plane z = x tilts at 45°, so the section is an ellipse whose
      // projection onto z = 0 is the cylinder's own circle: x² + y² = r².
      const p = plane([0, 0, 0], [1, 0, 1], [0, 1, 0]);
      const found = sweep(cylinderZ(3, -6, 6), p, spread([0.3, 0.5, 0.7]));
      expect(found.length).toBeGreaterThan(8);
      for (const c of found) {
        expect(Math.hypot(c.point.x, c.point.y)).toBeCloseTo(3, 9);
        expect(c.point.z).toBeCloseTo(c.point.x, 9);
      }
    });
  });

  describe("sphere ∩ sphere, which is a circle in a plane neither one names", () => {
    it("puts the circle at the height the closed form predicts", () => {
      // |P| = R₁ and |P − (0,0,d)| = R₂ subtract to a plane: z = (d² + R₁² − R₂²)/2d.
      const [r1, r2, d] = [5, 4, 6];
      const z = (d * d + r1 * r1 - r2 * r2) / (2 * d);
      const rad = Math.sqrt(r1 * r1 - z * z);
      const found = sweep(sphere(r1), sphere(r2, d), [
        ...spread([1.2, 1.5, 1.8]).map((g) => ({ ...g, u2: 1.0, v2: 0.4 })),
      ]);
      expect(found.length).toBeGreaterThan(6);
      for (const c of found) {
        expect(Math.hypot(c.point.x, c.point.y, c.point.z)).toBeCloseTo(r1, 9);
        expect(Math.hypot(c.point.x, c.point.y, c.point.z - d)).toBeCloseTo(r2, 9);
        expect(c.point.z).toBeCloseTo(z, 9);
        expect(Math.hypot(c.point.x, c.point.y)).toBeCloseTo(rad, 9);
      }
    });
  });

  /**
   * ⚠⚠ **The near-tangential case, which is where the linear algebra is tested
   * rather than the geometry.** As the second sphere slides out to `d = 8` the
   * two surfaces meet at a shallower and shallower angle, their normals come
   * into near-alignment, and `JJᵀ` approaches singularity — while the answer
   * stays exactly known. At `d = 7.9999` the intersection circle has shrunk to
   * radius 0.019 and the closed form still pins it to 1e-11.
   *
   * This fixture exists because a mutant demanded it. Removing partial pivoting
   * from `solve3` survived every other test in this file, and the tempting
   * explanation — `JJᵀ` is symmetric positive semi-definite, and Gaussian
   * elimination on an SPD matrix is stable without pivoting — is **wrong here**.
   * Measured over 200k random `JJᵀ` systems built to be near-rank-deficient, the
   * pivoted and unpivoted solves disagreed by more than 1e-9 relative on 18022
   * of them, worst case 5.1e3, and disagreed about singularity itself 498 times.
   * The classical guarantee weakens exactly where rounding can push a
   * near-singular PSD matrix indefinite. The mutant had survived because no
   * fixture reached a near-singular system, not because pivoting was idle.
   */
  describe("crossings at a shallow angle, where JJᵀ is nearly singular", () => {
    it("still lands on the closed-form circle as it shrinks toward a point", () => {
      for (const d of [7.9, 7.99, 7.999, 7.9999]) {
        const z = (d * d + 25 - 9) / (2 * d);
        const rad = Math.sqrt(25 - z * z);
        const guesses = Array.from({ length: 24 }, (_, k) => ({
          u1: (0.3 + k * 0.31) % 4,
          v1: 1.2 + ((k * 0.13) % 0.7),
          u2: (0.5 + k * 0.27) % 4,
          v2: 0.3 + ((k * 0.09) % 0.5),
        }));
        const found = sweep(sphere(5), sphere(3, d), guesses);
        expect(found.length).toBeGreaterThan(20);
        for (const c of found) {
          expect(Math.hypot(c.point.x, c.point.y, c.point.z)).toBeCloseTo(5, 9);
          expect(Math.hypot(c.point.x, c.point.y, c.point.z - d)).toBeCloseTo(3, 9);
          expect(c.point.z).toBeCloseTo(z, 9);
          expect(Math.hypot(c.point.x, c.point.y)).toBeCloseTo(rad, 9);
        }
      }
    });
  });

  /**
   * ⚠ **Draft supplied this case and marked their parameterisation of it as
   * unverified inference.** So the shape is derived here rather than taken:
   * subtracting `x² + z² = r²` from `x² + y² = r²` leaves `y² = z²`, which is
   * the pair of planes `z = ±y`. That is the whole content of the Steinmetz
   * claim — two ellipses — and it needs no parameterisation to check.
   */
  describe("cylinder ∩ cylinder at right angles, the Steinmetz case", () => {
    it("lies on both cylinders and on one of the two planes z = ±y", () => {
      const r = 3;
      const found = sweep(cylinderZ(r, -6, 6), cylinderY(r, -6, 6), spread([0.3, 0.5, 0.7]));
      expect(found.length).toBeGreaterThan(8);
      for (const c of found) {
        expect(Math.hypot(c.point.x, c.point.y)).toBeCloseTo(r, 9);
        expect(Math.hypot(c.point.x, c.point.z)).toBeCloseTo(r, 9);
        expect(Math.abs(c.point.y) - Math.abs(c.point.z)).toBeCloseTo(0, 8);
      }
    });
  });

  /**
   * ⚠⚠ **The finding that renamed a refusal.** The first version of this file
   * refused tangency as `surfacesTangent`, on the reasoning that `JJᵀ` goes
   * singular when the normals align. The reasoning is real and the conclusion
   * was backwards: tangent surfaces *touch*, so a crossing point exists, and
   * Newton converges on it. Nothing here refused.
   */
  describe("tangency is found, not refused", () => {
    it("finds the point where a plane touches a sphere at its pole", () => {
      const r = crossingNear(sphere(5), planeZ(5), { u1: 1, v1: 1, u2: 0.5, v2: 0.5 }, tol());
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.point.z).toBeCloseTo(5, 6);
      expect(Math.hypot(r.value.point.x, r.value.point.y)).toBeCloseTo(0, 5);
    });

    it("finds the contact point of two externally tangent spheres", () => {
      const r = crossingNear(sphere(5), sphere(3, 8), { u1: 1, v1: 1.5, u2: 1, v2: 0.5 }, tol());
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.point.z).toBeCloseTo(5, 5);
    });

    it("finds points all along a cylinder tangent to a plane", () => {
      // x = 3 touches the r = 3 cylinder along the whole line x = 3, y = 0.
      const p = plane([3, 0, 0], [0, 1, 0], [0, 0, 1], 6);
      const found = sweep(cylinderZ(3, -6, 6), p, spread([0.2, 0.5, 0.8]));
      expect(found.length).toBeGreaterThan(4);
      for (const c of found) {
        expect(c.point.x).toBeCloseTo(3, 5);
        expect(c.point.y).toBeCloseTo(0, 4);
      }
    });
  });

  /**
   * ⚠⚠ **Plane against plane — Draft's first listed case, and the one that
   * reaches a code path nothing else does.** Two planes normal to x have, at
   * every point, all four x-derivatives zero, so an entire column of `JJᵀ` is
   * *exactly* zero rather than merely small. Instrumented across the whole
   * tier: 2,205 solves, of which **6 reach `solve3`'s unusable-pivot return and
   * all 6 are these planes**; 10 reach the relative step check; the rest
   * converge. Nothing else gets near an exactly singular system.
   *
   * ⚠ Mutating that return to `if (false)` nevertheless SURVIVES, and the
   * reason is worth knowing rather than fixing: the singular solve then yields
   * NaN, the `Number.isFinite(stepSize)` backstop catches it, and the caller
   * gets the *same* refusal key. The two guards are deliberately redundant, and
   * **a redundant guard cannot be killed by a mutant observed through the
   * public result** — which is a fact about what mutation testing can see, not
   * a gap in this fixture.
   */
  describe("plane ∩ plane", () => {
    /** The plane x = c, spanned in y and z. */
    const px = (c: number) => plane([c, 0, 0], [0, 1, 0], [0, 0, 1], 8);

    it("refuses for parallel planes, which never meet", () => {
      for (const g of [
        { u1: 0.5, v1: 0.5, u2: 0.5, v2: 0.5 },
        { u1: 0.2, v1: 0.8, u2: 0.7, v2: 0.3 },
      ]) {
        const r = crossingNear(px(2), px(5), g, tol());
        expect(r.ok).toBe(false);
        if (r.ok) continue;
        expect(r.refusal.key).toBe("geometry.refuse.crossingStepUnbounded");
      }
    });

    it("refuses for coincident planes, where every point is a solution", () => {
      // ⚠ Not a crossing curve but a whole overlapping patch. The refusal is the
      // same one, and its message says why the cause is not named: from inside
      // the loop this is indistinguishable from planes that never meet.
      const r = crossingNear(px(2), px(2), { u1: 0.3, v1: 0.7, u2: 0.6, v2: 0.2 }, tol());
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.crossingStepUnbounded");
    });
  });

  /**
   * ⚠ The unbounded-step check is RELATIVE — `gap / scale` — and this is what
   * says so. The same sphere-and-plane crossing is built at 1×, 1e3× and 1e5×
   * with a tolerance scaled to match; an absolute threshold would start
   * refusing as the model grew.
   */
  describe("the same crossing at three model scales", () => {
    it("finds it at 1×, 1e3× and 1e5× alike", () => {
      for (const k of [1, 1e3, 1e5]) {
        const t = tolerance(1e-12 * k, 1e-9 * k);
        if (!t.ok) throw new Error("tolerance");
        const s = nurbsSurface(
          {
            degreeU: 2,
            degreeV: 2,
            controls: RING.map(([cx, cy]) =>
              [[0, -5], [5, -5], [5, 0], [5, 5], [0, 5]].map(([rho, z]) =>
                v3(cx * rho * k, cy * rho * k, z * k),
              ),
            ),
            weights: RING.map((_, i) => [1, W, 1, W, 1].map((mw) => RING_W[i] * mw)),
            knotsU: RING_KNOTS,
            knotsV: [0, 0, 0, 1, 1, 2, 2, 2],
          },
          t.value,
        );
        if (!s.ok) throw new Error(s.refusal.key);
        const p = nurbsSurface(
          {
            degreeU: 1,
            degreeV: 1,
            controls: [
              [v3(-8 * k, -8 * k, 2 * k), v3(-8 * k, 8 * k, 2 * k)],
              [v3(8 * k, -8 * k, 2 * k), v3(8 * k, 8 * k, 2 * k)],
            ],
            knotsU: [0, 0, 1, 1],
            knotsV: [0, 0, 1, 1],
          },
          t.value,
        );
        if (!p.ok) throw new Error(p.refusal.key);

        let found = 0;
        for (let i = 0; i < 12; i++) {
          const r = crossingNear(
            s.value,
            p.value,
            { u1: (0.4 + i * 0.31) % 4, v1: 0.4 + ((i * 0.17) % 1.2), u2: 0.5, v2: 0.5 },
            t.value,
          );
          if (!r.ok) continue;
          found++;
          expect(Math.hypot(r.value.point.x, r.value.point.y)).toBeCloseTo(
            Math.sqrt(25 - 4) * k,
            0,
          );
        }
        expect(found).toBe(12);
      }
    });
  });

  /**
   * ⚠ What the unbounded-step refusal actually catches: surfaces that do not
   * meet near the guess. The gap it reports is real — a whole millimetre in the
   * second case — which is why calling this situation "tangent" was a lie about
   * the caller's geometry.
   */
  describe("surfaces that do not meet", () => {
    it("refuses rather than inventing a crossing, at every scale of miss", () => {
      for (const h of [5.0001, 6, 50]) {
        const r = crossingNear(sphere(5), planeZ(h), { u1: 1, v1: 1, u2: 0.5, v2: 0.5 }, tol());
        expect(r.ok).toBe(false);
        if (r.ok) continue;
        expect(r.refusal.key).toBe("geometry.refuse.crossingStepUnbounded");
      }
    });

    it("refuses for two spheres that are nowhere near each other", () => {
      const r = crossingNear(sphere(5), sphere(3, 20), { u1: 1, v1: 1, u2: 1, v2: 0.5 }, tol());
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.crossingStepUnbounded");
    });

    it("refuses to converge when the step budget runs out", () => {
      const r = crossingNear(sphere(5), planeZ(4.5), { u1: 0.2, v1: 0.05, u2: 0.5, v2: 0.5 }, tol(), 1);
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.crossingDidNotConverge");
    });
  });
});
