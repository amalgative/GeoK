import { describe, expect, it } from "vitest";

import {
  BOX_EDGES,
  CYLINDER_EDGES,
  filletBoxEdges,
  filletConeEdges,
  filletExtrusionEdges,
  filletRevolutionEdges,
  filletCylinderEdges,
  type BoxEdgeId,
  type ConeEdgeId,
  type CylinderEdgeId,
} from "../../src/fillet/edge";
import type { FilletRevolution, SectionPoint } from "../../src/fillet/solid";
import { tolerance } from "../../src/core/tolerance";

const tol = () => {
  const t = tolerance(1e-9, 0.05);
  if (!t.ok) throw new Error("unreachable");
  return t.value;
};

const box = (length: number, width: number, height: number) =>
  ({ kind: "box", length, width, height }) as const;

const cyl = (radius: number, height: number) =>
  ({ kind: "cylinder", radius, height }) as const;

const cone = (radius: number, topRadius: number, height: number) =>
  ({ kind: "cone", radius, topRadius, height }) as const;

/**
 * Selected-edge fillets on a box.
 *
 * ⚠⚠ **Each assertion says what it stands on.**
 *
 *   **ARITHMETIC** — a value derived by hand, in algebra, written as an
 *   expression rather than as a decimal. Owes nothing to this kernel.
 *
 * ⚠ The label is kept visible for a reason worth keeping: without it the
 * closed forms rot into "the values we have always had". Only some cases can
 * be written down; that is exactly why the ones that can must be visible.
 */
describe("⚠⚠ fillets on SELECTED edges of a box", () => {
  describe("ARITHMETIC — derived by hand, owing nothing to this code", () => {
    /**
     * A 10 cube, one vertical edge, `r = 5` — the largest radius that fits.
     *
     *     removed  = (1 − π/4)·r²·L = (1 − π/4)·25·10 = 250 − 62.5π
     *     volume   = 1000 − 250 + 62.5π = 750 + 62.5π
     *
     *     per edge = (π/2 − 2)·r·L − 2(1 − π/4)·r²
     *              = 50(π/2 − 2) − 50(1 − π/4) = 37.5π − 150
     *     area     = 600 + 37.5π − 150 = 450 + 37.5π
     */
    it("a 10 cube with one edge at r = 5 is 750 + 62.5π", () => {
      const r = filletBoxEdges(box(10, 10, 10), ["+x+y"], 5, tol());
      expect(r.ok, r.ok ? "" : r.refusal.key).toBe(true);
      if (!r.ok) return;
      expect(r.value.volume).toBeCloseTo(750 + 62.5 * Math.PI, 12);
      expect(r.value.area).toBeCloseTo(450 + 37.5 * Math.PI, 12);
    });

    /**
     * 20 × 14 × 9, the `+x+y` edge — which runs along z, so `L = 9` — at `r = 3`.
     *
     *     volume = 2520 − 81(1 − π/4)                     = 2439 + 20.25π
     *     area   = 1172 + 27(π/2 − 2) − 18(1 − π/4)       = 1100 + 18π
     */
    it("20 × 14 × 9 with +x+y at r = 3 is 2439 + 20.25π", () => {
      const r = filletBoxEdges(box(20, 14, 9), ["+x+y"], 3, tol());
      expect(r.ok, r.ok ? "" : r.refusal.key).toBe(true);
      if (!r.ok) return;
      expect(r.value.volume).toBeCloseTo(2439 + 20.25 * Math.PI, 11);
      expect(r.value.area).toBeCloseTo(1100 + 18 * Math.PI, 11);
    });

    /**
     * ⚠⚠ **The term that gets forgotten, isolated so that forgetting it fails.**
     *
     * Rounding an edge shortens it at neither end, so the two faces at its ENDS
     * each lose a corner notch of `(1 − π/4)r²`. Drop that term and the volume
     * is still right — it is an AREA-only mistake — so no volume case can catch
     * it. Two edges of DIFFERENT lengths on the same box separate it: the
     * length-proportional part differs and the per-edge constant does not.
     */
    it("⚠ the end-cap notch is not proportional to edge length", () => {
      const alongZ = filletBoxEdges(box(20, 14, 9), ["+x+y"], 2, tol());
      const alongX = filletBoxEdges(box(20, 14, 9), ["+y+z"], 2, tol());
      expect(alongZ.ok && alongX.ok).toBe(true);
      if (!alongZ.ok || !alongX.ok) return;
      const base = 2 * (20 * 14 + 20 * 9 + 14 * 9);
      const notch = 2 * (1 - Math.PI / 4) * 4;
      expect(base - alongZ.value.area).toBeCloseTo((2 - Math.PI / 2) * 2 * 9 + notch, 12);
      expect(base - alongX.value.area).toBeCloseTo((2 - Math.PI / 2) * 2 * 20 + notch, 12);
    });

    /**
     * ⚠⚠ **The case that pins the corner terms.**
     *
     * A cube of side `a` with every edge rounded at `r = a/2` IS a ball: every
     * flat has been consumed, every cylinder has closed up, and the eight corner
     * octants are the whole surface. So the entire expression — twelve edge
     * terms, twenty-four pair terms and eight triple terms — must collapse to
     * `(4/3)πr³` and `4πr²`.
     */
    it("⚠⚠ a cube with every edge at r = a/2 is a SPHERE", () => {
      const r = filletBoxEdges(box(10, 10, 10), [...BOX_EDGES], 5, tol());
      expect(r.ok, r.ok ? "" : r.refusal.key).toBe(true);
      if (!r.ok) return;
      expect(r.value.volume).toBeCloseTo((4 / 3) * Math.PI * 125, 10);
      expect(r.value.area).toBeCloseTo(4 * Math.PI * 25, 10);
    });

    /**
     * ⚠⚠ **The two quantities approach the box at DIFFERENT rates, and asserting
     * one bound for both is how this test failed when it was first written.**
     *
     * Volume's smallest term is `(1 − π/4)r²L`, so it approaches as `O(r²)`.
     * Area's is `(π/2 − 2)rL`, which is `O(r)` — at `r = 1e-7` that is already
     * `−1.8e-6`, six orders larger than the volume's departure. **A single
     * `toBeCloseTo` for both asserted that area has no linear term**, which is
     * false and would have been "fixed" by loosening the volume bound too.
     */
    it("⚠ r → 0 returns the box, at O(r²) in volume and O(r) in area", () => {
      const r = filletBoxEdges(box(20, 14, 9), ["+x+y", "+y+z", "+x+z"], 1e-7, tol());
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.volume).toBeCloseTo(2520, 10);
      expect(1172 - r.value.area).toBeCloseTo((2 - Math.PI / 2) * 1e-7 * (9 + 20 + 14), 12);
    });

    it("⚠ rounding two disjoint edges removes exactly twice one edge's material", () => {
      const one = filletBoxEdges(box(20, 14, 9), ["+x+y"], 3, tol());
      const two = filletBoxEdges(box(20, 14, 9), ["+x+y", "-x-y"], 3, tol());
      expect(one.ok && two.ok).toBe(true);
      if (!one.ok || !two.ok) return;
      const solid = 20 * 14 * 9;
      expect(solid - two.value.volume).toBeCloseTo(2 * (solid - one.value.volume), 12);
    });
  });

  describe("ARITHMETIC — a cylinder's rims, where the fillet is a quarter torus", () => {
    /**
     * ⚠⚠ **The limit where the rim rounds away completely.**
     *
     * At `r = R` the rim rounds away completely: the quarter torus loses its
     * major radius and becomes half a ball, so the solid is a cylinder of height
     * `H − r` capped by a HEMISPHERE. Both quantities must collapse to that.
     */
    it("⚠⚠ r = R rounds the rim away to a hemisphere", () => {
      const R = 7;
      const H = 25;
      const got = filletCylinderEdges(cyl(R, H), ["+z"], R, tol());
      expect(got.ok, got.ok ? "" : got.refusal.key).toBe(true);
      if (!got.ok) return;
      expect(got.value.volume).toBeCloseTo(Math.PI * R * R * (H - R) + (2 * Math.PI * R ** 3) / 3, 9);
      expect(got.value.area).toBeCloseTo(
        Math.PI * R * R + 2 * Math.PI * R * (H - R) + 2 * Math.PI * R * R,
        9,
      );
    });

    /**
     * ⚠ Pappus twice, with two DIFFERENT centroids: the quarter disc's sits
     * `4r/3π` from its centre and the quarter arc's `2r/π`. Using one for the
     * other is the mistake this case is shaped to catch — it changes volume and
     * area by different factors, so no single fudge reconciles both.
     */
    it("⚠ one rim removes πr²(2R−r) less the torus that replaces it", () => {
      const R = 10;
      const H = 20;
      const r = 3;
      const got = filletCylinderEdges(cyl(R, H), ["+z"], r, tol());
      expect(got.ok).toBe(true);
      if (!got.ok) return;
      const kept = ((Math.PI ** 2 * r * r) / 2) * (R - r) + (2 * Math.PI * r ** 3) / 3;
      const removed = Math.PI * r * r * (2 * R - r) - kept;
      expect(Math.PI * R * R * H - got.value.volume).toBeCloseTo(removed, 9);
    });

    it("⚠ both rims remove exactly twice one rim's material", () => {
      const one = filletCylinderEdges(cyl(10, 20), ["+z"], 3, tol());
      const two = filletCylinderEdges(cyl(10, 20), ["+z", "-z"], 3, tol());
      expect(one.ok && two.ok).toBe(true);
      if (!one.ok || !two.ok) return;
      const solid = Math.PI * 100 * 20;
      expect(solid - two.value.volume).toBeCloseTo(2 * (solid - one.value.volume), 9);
    });

    it("⚠ r → 0 returns the cylinder, at O(r²) in volume", () => {
      const got = filletCylinderEdges(cyl(10, 20), ["+z", "-z"], 1e-7, tol());
      expect(got.ok).toBe(true);
      if (!got.ok) return;
      expect(got.value.volume).toBeCloseTo(Math.PI * 100 * 20, 9);
    });

    it("there are two rims and they are spelled once each", () => {
      expect(CYLINDER_EDGES.length).toBe(2);
      expect(new Set(CYLINDER_EDGES).size).toBe(2);
    });
  });

  describe("⛔ what a cylinder refuses", () => {
    /**
     * ⚠⚠ **Both rims eating toward each other — the parallel-edge case, and on a
     * cylinder it is the ORDINARY one.** They share no vertex, so nothing about
     * corners applies; a short cylinder filleted at both ends is exactly the
     * shape where the arithmetic stays additive after the side has gone.
     */
    it("⚠⚠ both rims when 2r exceeds the height", () => {
      const got = filletCylinderEdges(cyl(50, 5), ["+z", "-z"], 3, tol());
      expect(got.ok).toBe(false);
      if (!got.ok) expect(got.refusal.key).toBe("geometry.refuse.filletWouldSelfIntersect");
    });

    it("⚠ but ONE rim at that same radius is fine — the refusal is about the pair", () => {
      expect(filletCylinderEdges(cyl(50, 5), ["+z"], 3, tol()).ok).toBe(true);
    });

    it("a radius wider than the cap", () => {
      const got = filletCylinderEdges(cyl(4, 100), ["+z"], 5, tol());
      expect(got.ok).toBe(false);
      if (!got.ok) expect(got.refusal.key).toBe("geometry.refuse.filletRadiusTooLarge");
    });

    it("a rim this solid does not have", () => {
      const got = filletCylinderEdges(cyl(10, 10), ["+x" as CylinderEdgeId], 1, tol());
      expect(got.ok).toBe(false);
      if (!got.ok) expect(got.refusal.key).toBe("geometry.refuse.filletEdgeNotFound");
    });

    it("a degenerate cylinder, before anything is measured", () => {
      const got = filletCylinderEdges(cyl(10, 0), ["+z"], 1, tol());
      expect(got.ok).toBe(false);
      if (!got.ok) expect(got.refusal.key).toBe("geometry.refuse.filletSolidDegenerate");
    });
  });

  describe("ARITHMETIC — a cone's rims, where the dihedral is not a right angle", () => {
    /**
     * ⚠⚠ **The check that validates the whole construction at once.**
     *
     * A cylinder IS a frustum whose two radii are equal, so the general rim
     * derivation — interior angle `θ`, kite minus sector, two different centroids
     * revolved by Pappus — must reproduce `filletCylinderEdges` exactly when
     * `R0 = R1`. It does, to float noise.
     *
     * ⚠ That single agreement exercises every part of the derivation: the angle,
     * the setback `r/tan(θ/2)`, the kite's centroid, the sector's `4r sin(φ/2)/3φ`
     * and the arc's `2r sin(φ/2)/φ`. Get any one of them wrong and the special
     * case parts company with a formula that was derived independently.
     */
    it("⚠⚠ a frustum with equal radii IS a cylinder, and agrees exactly", () => {
      for (const [R, H, r] of [[10, 20, 3], [4, 9, 1.5], [50, 8, 2]] as const) {
        const asCone = filletConeEdges(cone(R, R, H), ["+z"], r, tol());
        const asCyl = filletCylinderEdges(cyl(R, H), ["+z"], r, tol());
        expect(asCone.ok && asCyl.ok, `R=${R}`).toBe(true);
        if (!asCone.ok || !asCyl.ok) return;
        expect(asCone.value.volume).toBeCloseTo(asCyl.value.volume, 9);
        expect(asCone.value.area).toBeCloseTo(asCyl.value.area, 9);
      }
    });

    it("⚠ r → 0 returns the frustum, at O(r²) in volume", () => {
      const got = filletConeEdges(cone(10, 6, 12), ["+z", "-z"], 1e-7, tol());
      expect(got.ok).toBe(true);
      if (!got.ok) return;
      expect(got.value.volume).toBeCloseTo(((Math.PI * 12) / 3) * (100 + 60 + 36), 8);
    });
  });

  describe("⛔ what a cone refuses, and the apex is not a radius problem", () => {
    /**
     * ⚠⚠ **A true cone's apex is a SINGULARITY, not an edge** — the same
     * reclassification `EDGELESS_SOLIDS` made for the sphere and the torus. It
     * refuses BEFORE any measurement, so the answer is "there is nothing there
     * to round" rather than "that radius does not fit", which is a different
     * sentence and sends a drafter somewhere different.
     */
    it("⚠⚠ the apex of a true cone, at any radius", () => {
      for (const r of [0.001, 1, 1000]) {
        const got = filletConeEdges(cone(10, 0, 15), ["+z"], r, tol());
        expect(got.ok, `r=${r}`).toBe(false);
        if (!got.ok) expect(got.refusal.key).toBe("geometry.refuse.filletApexIsNotAnEdge");
      }
    });

    it("⚠ but a true cone's BASE rim rounds normally", () => {
      expect(filletConeEdges(cone(10, 0, 15), ["-z"], 2, tol()).ok).toBe(true);
    });

    /**
     * ⚠⚠ **The SETBACK is what has to fit, not the radius**, and on a shallow
     * cone they differ by `tan(θ/2)`. This radius is a fifth of the rim and
     * still runs off the cap — a check written on `r` would let it through.
     */
    it("⚠⚠ a radius that fits the rim but whose setback does not", () => {
      /**
       * ⚠ A flat disc tapering hard: the BOTTOM rim's interior angle is 3.1°,
       * so `t = 37·r`. At `r = 1.2` — three per cent of the 40-unit rim — the
       * setback is 44.5 and runs off the cap. **A check written on `r` lets this
       * through by a factor of thirty.**
       *
       * ⚠ The sharp corner is at the BOTTOM of a converging frustum, not the
       * top; my first version of this case had it the other way round and the
       * setback came out at 0.016 instead of 44.5.
       */
      const got = filletConeEdges(cone(40, 3, 2), ["-z"], 1.2, tol());
      expect(got.ok).toBe(false);
      if (!got.ok) expect(got.refusal.key).toBe("geometry.refuse.filletRadiusTooLarge");
      // ⚠ And half that radius fits, so the bound is on the setback and not a
      // blanket refusal of shallow cones.
      expect(filletConeEdges(cone(40, 3, 2), ["-z"], 0.6, tol()).ok).toBe(true);
    });

    it("⚠ both rims whose setbacks together exceed the slant", () => {
      const got = filletConeEdges(cone(10, 8, 3), ["+z", "-z"], 2.4, tol());
      expect(got.ok).toBe(false);
      if (!got.ok) {
        expect(["geometry.refuse.filletWouldSelfIntersect", "geometry.refuse.filletRadiusTooLarge"])
          .toContain(got.refusal.key);
      }
    });
  });

  describe("ARITHMETIC — an extrusion's vertical edges", () => {
    const v2 = (x: number, y: number) => ({ x, y });
    const rect = (L: number, W: number) => [v2(0, 0), v2(L, 0), v2(L, W), v2(0, W)];
    const extr = (loop: { x: number; y: number }[], height: number) =>
      ({ kind: "extrusion", loop, height }) as const;
    const ALL4 = ["v0", "v1", "v2", "v3"];

    /**
     * ⚠⚠ **The free oracle hiding inside the type hierarchy: a box IS an
     * extrusion of a rectangle.**
     *
     * Two implementations derived independently — one from axis-aligned face
     * distances, one from profile interior angles — must agree exactly on the
     * same solid. They do, to `0.0e+0`. ⚠ That single assertion covers the angle
     * computation, the setback, the plan area and BOTH area terms at once, and a
     * compensating pair of errors cannot survive it because neither side was
     * written with the other in view.
     */
    it("⚠⚠ a box is an extrusion of a rectangle, and the two agree exactly", () => {
      const asExtrusion = filletExtrusionEdges(extr(rect(20, 14), 9), ALL4, 3, tol());
      const asBox = filletBoxEdges(box(20, 14, 9), ["-x-y", "+x-y", "+x+y", "-x+y"], 3, tol());
      expect(asExtrusion.ok && asBox.ok).toBe(true);
      if (!asExtrusion.ok || !asBox.ok) return;
      expect(asExtrusion.value.volume).toBe(asBox.value.volume);
      expect(asExtrusion.value.area).toBe(asBox.value.area);
    });

    /**
     * ⚠⚠ **Draft's first separation axis: two heights, same profile.**
     *
     * Volume is purely `H`-proportional, so doubling the height doubles the
     * removed material exactly. Area is NOT — it carries a per-edge constant of
     * `2A` from the two end caps — so the difference between two heights must
     * equal the linear part with **no constant surviving**. Dropping that
     * constant leaves the volume right and this the only thing that objects.
     */
    it("⚠⚠ height separates the linear part from the per-edge constant", () => {
      const base = rect(20, 14);
      const a = filletExtrusionEdges(extr(base, 9), ALL4, 3, tol());
      const b = filletExtrusionEdges(extr(base, 18), ALL4, 3, tol());
      expect(a.ok && b.ok).toBe(true);
      if (!a.ok || !b.ok) return;
      const plan = 20 * 14;
      // ⚠ Removed material is exactly proportional to height.
      expect(plan * 18 - b.value.volume).toBeCloseTo(2 * (plan * 9 - a.value.volume), 9);
      // ⚠⚠ And the AREA difference contains no constant: base area grows by
      // perimeter·ΔH, and the fillet's linear term by the same ΔH.
      const perimeter = 2 * (20 + 14);
      const theta = Math.PI / 2;
      const t = 3 / Math.tan(theta / 2);
      const linear = perimeter + 4 * (3 * (Math.PI - theta) - 2 * t);
      expect(b.value.area - a.value.area).toBeCloseTo(linear * 9, 9);
    });

    /**
     * ⚠⚠ **Draft's second axis: equal PERIMETER, different corner counts.**
     *
     * A square of side 8 and a regular octagon both of perimeter 32, at the same
     * height. Every perimeter-proportional term is identical between them, so
     * anything that differs is per-CORNER — and without this fixture a per-corner
     * constant hides inside a perimeter-proportional one, which is the box's
     * defect wearing a different noun.
     */
    it("⚠⚠ equal perimeter and different corner counts separate per-corner terms", () => {
      const P = 32;
      const square = rect(P / 4, P / 4);
      const side = P / 8;
      const circum = side / (2 * Math.sin(Math.PI / 8));
      const octagon = Array.from({ length: 8 }, (_, k) => {
        const a = (k + 0.5) * (Math.PI / 4);
        return v2(circum * Math.cos(a), circum * Math.sin(a));
      });
      const r = 1;
      const H = 10;
      const s = filletExtrusionEdges(extr(square, H), ALL4, r, tol());
      const o = filletExtrusionEdges(
        extr(octagon, H),
        Array.from({ length: 8 }, (_, i) => `v${i}`),
        r,
        tol(),
      );
      expect(s.ok && o.ok).toBe(true);
      if (!s.ok || !o.ok) return;

      // The removed material per corner, from the interior angle alone.
      const removedAt = (theta: number) =>
        (r / Math.tan(theta / 2)) * r - 0.5 * r * r * (Math.PI - theta);
      const sqRemoved = 4 * removedAt(Math.PI / 2) * H;
      const octRemoved = 8 * removedAt((3 * Math.PI) / 4) * H;
      const planSq = (P / 4) ** 2;
      const planOct = 2 * Math.SQRT2 * (P / 8) ** 2 * (1 + Math.SQRT2) / (1 + Math.SQRT2) * 0 +
        (8 * 0.5 * circum * circum * Math.sin(Math.PI / 4));
      expect(planSq * H - s.value.volume).toBeCloseTo(sqRemoved, 9);
      expect(planOct * H - o.value.volume).toBeCloseTo(octRemoved, 9);
      // ⚠ And they differ — an octagon's shallower corners remove LESS each but
      // there are twice as many, so the totals are not equal and a formula that
      // only knew the perimeter would give one number for both.
      expect(sqRemoved).not.toBeCloseTo(octRemoved, 3);
    });

    it("⚠ a clockwise profile is the same solid as a counter-clockwise one", () => {
      const ccw = filletExtrusionEdges(extr(rect(20, 14), 9), ["v0"], 3, tol());
      const cw = filletExtrusionEdges(
        extr([v2(0, 0), v2(0, 14), v2(20, 14), v2(20, 0)], 9),
        ["v0"],
        3,
        tol(),
      );
      expect(ccw.ok && cw.ok).toBe(true);
      if (!ccw.ok || !cw.ok) return;
      expect(cw.value.volume).toBeCloseTo(ccw.value.volume, 9);
      expect(cw.value.area).toBeCloseTo(ccw.value.area, 9);
    });
  });

  describe("⛔ what an extrusion refuses", () => {
    const v2 = (x: number, y: number) => ({ x, y });
    const extr = (loop: { x: number; y: number }[], height: number) =>
      ({ kind: "extrusion", loop, height }) as const;
    /** An L, whose only reflex corner is `v4` at (5, 4). */
    const ell = [v2(0, 0), v2(10, 0), v2(10, 10), v2(5, 10), v2(5, 4), v2(0, 4)];

    /**
     * ⚠⚠ A concave corner is a GAP, not a category error — at an inward corner a
     * fillet ADDS material and the construction changes sign. Named separately
     * from the apex for exactly that reason.
     */
    it("⚠⚠ the one inward corner of an L, and only that one", () => {
      const bad = filletExtrusionEdges(extr(ell, 5), ["v4"], 1, tol());
      expect(bad.ok).toBe(false);
      if (!bad.ok) expect(bad.refusal.key).toBe("geometry.refuse.filletConcaveEdgeUnsupported");
      // ⚠ The other five are convex and round normally — the refusal is about
      // the corner, not about the profile having a reflex corner anywhere in it.
      for (const i of [0, 1, 2, 3, 5]) {
        expect(filletExtrusionEdges(extr(ell, 5), [`v${i}`], 1, tol()).ok, `v${i}`).toBe(true);
      }
    });

    /**
     * ⚠⚠ **The setbacks at a segment's two ends DIFFER**, because the interior
     * angles differ — so this is not `2r` and it is not symmetric. A thin sliver
     * of a triangle has one very sharp corner whose setback swallows the segment
     * on its own.
     */
    it("⚠⚠ two corners whose setbacks together exceed the segment between them", () => {
      // ⚠ The tip's interior angle is 0.04 rad, so its setback is 50·r. At
      // r = 0.7 that is 35 against a 30-long segment; at r = 0.5 it is 25 and
      // FITS — my first version used 0.5 and the test passed when it should not
      // have, which is the arithmetic being checked rather than assumed.
      const sliver = [v2(0, 0), v2(30, 0), v2(30, 1.2)];
      expect(filletExtrusionEdges(extr(sliver, 5), ["v0", "v1"], 0.5, tol()).ok).toBe(true);
      const got = filletExtrusionEdges(extr(sliver, 5), ["v0", "v1"], 0.7, tol());
      expect(got.ok).toBe(false);
      if (!got.ok) expect(got.refusal.key).toBe("geometry.refuse.filletWouldSelfIntersect");
    });

    it("⚠ a tapered extrusion, which every formula here assumes away", () => {
      const got = filletExtrusionEdges(
        { kind: "extrusion", loop: [v2(0, 0), v2(9, 0), v2(9, 9), v2(0, 9)], height: 4, taper: 0.1 },
        ["v0"],
        1,
        tol(),
      );
      expect(got.ok).toBe(false);
      if (!got.ok) expect(got.refusal.key).toBe("geometry.refuse.filletSolidNotPrimitive");
    });

    it("a corner index this profile does not have", () => {
      const got = filletExtrusionEdges(extr(ell, 5), ["v9"], 1, tol());
      expect(got.ok).toBe(false);
      if (!got.ok) expect(got.refusal.key).toBe("geometry.refuse.filletEdgeNotFound");
    });
  });

  describe("ARITHMETIC — a revolution's rims, and the cycle of free oracles", () => {
    /**
     * ⚠ `rho` and `z` are BRANDED — `Radial` and `Axial` — so a section point
     * cannot be built with the two swapped. The brand is erased once here rather
     * than at forty call sites.
     */
    const P = (rho: number, z: number) => ({ rho, z }) as unknown as SectionPoint;
    const rev = (section: SectionPoint[]): FilletRevolution =>
      ({ kind: "revolution", section });

    /**
     * ⚠⚠ **The cycle Draft named, closed.**
     *
     *     box       = extrusion of a rectangle      0.0e+0   ✅
     *     cylinder  = frustum at R0 = R1            1e-13    ✅
     *     cylinder  = revolution of a rectangle              ✅ here
     *     frustum   = revolution of a trapezoid              ✅ here
     *
     * Four derivations of the same geometry, written on different days by
     * different routes — axis-aligned face distances, axis-aligned Pappus, a
     * kite-and-sector at a general dihedral, and a general revolved corner. They
     * meet only at these limits. **A compensating pair of errors would have to
     * survive all four**, and no two of them were written with the others in
     * view.
     */
    it("⚠⚠ a revolution of a RECTANGLE is a cylinder, over a RANGE", () => {
      for (const [R, H, r] of [
        [10, 20, 3], [10, 20, 0.4], [10, 20, 9.5],
        [0.5, 40, 0.2], [400, 3, 1.4],
        // ⚠⚠ The two exact ties, which is where the two paths disagreed until
        // the tie comparison was made rounding-aware: 2r = H, and r = R where
        // the rim rounds away to a HEMISPHERE.
        [7, 7, 3.5], [10, 20, 10],
      ] as const) {
        const rect = rev([P(0, 0), P(R, 0), P(R, H), P(0, H)]);
        for (const [rims, caps] of [
          [["r1"], ["-z"]], [["r2"], ["+z"]], [["r1", "r2"], ["-z", "+z"]],
        ] as const) {
          const a = filletRevolutionEdges(rect, rims, r, tol());
          const b = filletCylinderEdges(cyl(R, H), caps as readonly ("-z" | "+z")[], r, tol());
          const where = `R=${R} H=${H} r=${r} ${rims.join(",")}`;
          // ⚠ Both must AGREE ABOUT REFUSING too — a pair that agrees on numbers
          // and disagrees on admissibility is still two different functions.
          expect(a.ok, `${where}: ok-ness must match`).toBe(b.ok);
          if (!a.ok || !b.ok) continue;
          expect(a.value.volume, `volume ${where}`).toBeCloseTo(b.value.volume, 8);
          expect(a.value.area, `area ${where}`).toBeCloseTo(b.value.area, 8);
        }
      }
    });

    /**
     * ⚠⚠ **Over a RANGE, not at the degenerate point — Draft's question, and it
     * decides whether the duplication argument holds at all.**
     *
     * Two implementations can agree exactly at one limit and diverge everywhere
     * a drafter works, and the drift this pair is meant to catch is precisely
     * the kind that shows up away from a limit. So: converging and diverging
     * frusta, steep and shallow, radii from a fortieth of the rim to most of it.
     */
    it("⚠⚠ a revolution of a TRAPEZOID is a frustum, over a RANGE", () => {
      for (const [R0, R1, H, r] of [
        [10, 6, 12, 2], [10, 6, 12, 0.3], [10, 6, 12, 3.5],
        [6, 10, 12, 2], [20, 4, 30, 3], [4, 20, 30, 3],
        [8, 7.5, 40, 1.5], [30, 24, 4, 1], [200, 5, 60, 4],
      ] as const) {
        const trap = rev([P(0, 0), P(R0, 0), P(R1, H), P(0, H)]);
        for (const [rims, caps] of [
          [["r1"], ["-z"]], [["r2"], ["+z"]], [["r1", "r2"], ["-z", "+z"]],
        ] as const) {
          const a = filletRevolutionEdges(trap, rims, r, tol());
          const b = filletConeEdges(cone(R0, R1, H), caps as readonly ConeEdgeId[], r, tol());
          const where = `${R0}->${R1} H=${H} r=${r} ${rims.join(",")}`;
          expect(a.ok, `${where}: ok-ness must match`).toBe(b.ok);
          if (!a.ok || !b.ok) continue;
          expect(a.value.volume, `volume ${where}`).toBeCloseTo(b.value.volume, 7);
          expect(a.value.area, `area ${where}`).toBeCloseTo(b.value.area, 7);
        }
      }
    });

    /**
     * ⚠⚠ **At `2r = H` the answer is a SPHERE, and that is a number rather than
     * an admissibility.**
     *
     * The tie case was fixed by making the comparison tolerate its own rounding,
     * and the test that caught it only asserted that both paths agreed about NOT
     * refusing. ⚠ Draft's point: *a tie comparison that admits the input and then
     * computes a slightly-not-a-sphere is indistinguishable from one that works*,
     * because nothing checks the value. So both fillets meeting on a cylinder
     * must return exactly `(4/3)πr³` and `4πr²` — owed to neither implementation.
     */
    it("⚠⚠ at 2r = H a cylinder IS a sphere, by value and not by admissibility", () => {
      for (const R of [10, 0.25, 800]) {
        const H = 2 * R;
        const exactV = (4 / 3) * Math.PI * R ** 3;
        const exactA = 4 * Math.PI * R * R;
        const viaCylinder = filletCylinderEdges(cyl(R, H), ["-z", "+z"], R, tol());
        const viaRevolution = filletRevolutionEdges(
          rev([P(0, 0), P(R, 0), P(R, H), P(0, H)]), ["r1", "r2"], R, tol(),
        );
        expect(viaCylinder.ok && viaRevolution.ok, `R=${R}`).toBe(true);
        if (!viaCylinder.ok || !viaRevolution.ok) return;
        // ⚠ 12 significant figures, on both paths, against the closed form.
        expect(viaCylinder.value.volume / exactV, `cyl volume R=${R}`).toBeCloseTo(1, 12);
        expect(viaCylinder.value.area / exactA, `cyl area R=${R}`).toBeCloseTo(1, 12);
        expect(viaRevolution.value.volume / exactV, `rev volume R=${R}`).toBeCloseTo(1, 12);
        expect(viaRevolution.value.area / exactA, `rev area R=${R}`).toBeCloseTo(1, 12);
      }
    });

    /**
     * ⚠⚠ **The tie tolerance is four ulps, and this is what stops that becoming a
     * fudge.**
     *
     * A tolerance nobody probes drifts into a chosen number the first time
     * someone widens it to make a case pass, and its comment still says
     * "derived". So: a cylinder whose height is SHORT of `2r` by a few ulps must
     * still be admitted, and one short by a visible amount must be refused.
     * ⚠ The gap between those two is the tolerance's whole claim.
     */
    it("⚠⚠ the four-ulp slack admits a tie and still refuses a real overlap", () => {
      const R = 10;
      const r = 5;
      // Exactly 2r: the tie, admitted.
      expect(filletCylinderEdges(cyl(R, 10), ["-z", "+z"], r, tol()).ok, "exact tie").toBe(true);
      // A few ulps short of 2r: still the tie, still admitted.
      const nudged = 10 - 4 * Number.EPSILON * 10;
      expect(filletCylinderEdges(cyl(R, nudged), ["-z", "+z"], r, tol()).ok, "ulps short").toBe(true);
      // ⚠⚠ Visibly short — a millionth — is a real overlap and must be refused.
      // If the slack ever grows to swallow this, the test says so.
      const shorter = 10 - 1e-6;
      expect(filletCylinderEdges(cyl(R, shorter), ["-z", "+z"], r, tol()).ok, "1e-6 short").toBe(false);
    });

    it("⚠ r → 0 returns the revolved body", () => {
      const R = 10;
      const H = 20;
      const got = filletRevolutionEdges(
        rev([P(0, 0), P(R, 0), P(R, H), P(0, H)]), ["r1", "r2"], 1e-7, tol(),
      );
      expect(got.ok).toBe(true);
      if (!got.ok) return;
      expect(got.value.volume).toBeCloseTo(Math.PI * R * R * H, 6);
    });
  });

  describe("⛔ what a revolution refuses", () => {
    const P = (rho: number, z: number) => ({ rho, z }) as unknown as SectionPoint;
    const rev = (section: SectionPoint[]): FilletRevolution =>
      ({ kind: "revolution", section });

    /**
     * ⚠⚠ **A profile corner ON the axis sweeps a rim of radius zero — a point,
     * not an edge.** The cone's apex arriving through a different door, and it
     * reuses `filletApexIsNotAnEdge` rather than inventing a second sentence for
     * the same fact. ⚠ True for the flat cap centre of a cylinder AND for the
     * genuine apex of a cone, which are different geometry and the same answer:
     * there is no dihedral there for a ball to roll into.
     */
    it("⚠⚠ a profile corner on the axis, cap centre or cone apex alike", () => {
      const cylinder = rev([P(0, 0), P(10, 0), P(10, 20), P(0, 20)]);
      const trueCone = rev([P(0, 0), P(10, 0), P(0, 15)]);
      for (const [name, solid, id] of [
        ["a cylinder's cap centre", cylinder, "r0"],
        ["a cylinder's other cap centre", cylinder, "r3"],
        ["a true cone's apex", trueCone, "r2"],
      ] as const) {
        const got = filletRevolutionEdges(solid, [id], 2, tol());
        expect(got.ok, name).toBe(false);
        if (!got.ok) expect(got.refusal.key, name).toBe("geometry.refuse.filletApexIsNotAnEdge");
      }
      // ⚠ And the cone's BASE rim, which is off the axis, rounds normally.
      expect(filletRevolutionEdges(trueCone, ["r1"], 2, tol()).ok).toBe(true);
    });

    it("⚠ an inward corner of the profile", () => {
      // A stepped shaft: the corner at (4, 6) turns into the material.
      const stepped = rev([P(0, 0), P(8, 0), P(8, 6), P(4, 6), P(4, 12), P(0, 12)]);
      const got = filletRevolutionEdges(stepped, ["r3"], 1, tol());
      expect(got.ok).toBe(false);
      if (!got.ok) expect(got.refusal.key).toBe("geometry.refuse.filletConcaveEdgeUnsupported");
      // ⚠ Its outward neighbour on the same step still rounds.
      expect(filletRevolutionEdges(stepped, ["r2"], 1, tol()).ok).toBe(true);
    });

    it("⚠ two rims whose setbacks exceed the profile segment between them", () => {
      const squat = rev([P(0, 0), P(10, 0), P(10, 1.5), P(0, 1.5)]);
      const got = filletRevolutionEdges(squat, ["r1", "r2"], 1, tol());
      expect(got.ok).toBe(false);
      if (!got.ok) expect(got.refusal.key).toBe("geometry.refuse.filletWouldSelfIntersect");
      // ⚠ One rim at that same radius fits — the refusal is about the pair.
      expect(filletRevolutionEdges(squat, ["r1"], 1, tol()).ok).toBe(true);
    });

    it("a corner index this profile does not have", () => {
      const got = filletRevolutionEdges(rev([P(0, 0), P(5, 0), P(5, 5), P(0, 5)]), ["r7"], 1, tol());
      expect(got.ok).toBe(false);
      if (!got.ok) expect(got.refusal.key).toBe("geometry.refuse.filletEdgeNotFound");
    });
  });

  describe("⛔ what it refuses, and every one names a condition a drafter can act on", () => {
    /**
     * ⚠⚠ **A rim and an upright edge always meet, so this is not a near-miss.**
     * Every vertical edge of an extrusion ends on BOTH rims. The corner where
     * the two blends run together is a third shape and is in neither
     * derivation, so their sum would be wrong by a corner apiece — silently,
     * and by an amount that shrinks with `r` exactly like a rounding error.
     */
  /**
   * ⚠⚠ **The rim's free oracle: a box IS an extrusion of a rectangle.**
   *
   * `filletBoxEdges` reaches the same solid by summing four per-edge terms and
   * then correcting four two-edge corners by inclusion–exclusion. The rim path
   * never forms a per-edge term at all — it integrates an offset BAND over the
   * rolling ball's descent, and the corners arrive as one `Σ cot(θ/2)`. The two
   * share no line of arithmetic.
   *
   * ⚠ **This identity alone would not have caught the first attempt.** That
   * version's corner factor was `1/sin θ`, which equals `cot(θ/2)` at exactly
   * one angle — `π/2`, every corner of a rectangle. So the identity below would
   * have passed it: it pins the constants, not the angle dependence.
   */
  it("⚠⚠ a rim of a rectangular extrusion IS the box's four top edges", () => {
    const rim = filletExtrusionEdges(
      { kind: "extrusion", loop: [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 20 }, { x: 0, y: 20 }], height: 10 },
      ["+z"], 2, tol(),
    );
    const four = filletBoxEdges(box(30, 20, 10), ["+x+z", "-x+z", "+y+z", "-y+z"], 2, tol());
    expect(rim.ok && four.ok).toBe(true);
    if (!rim.ok || !four.ok) return;
    /**
     * ⚠ To a few ulps, NOT bit-identical, and the difference is the honest one:
     * the two paths add the same quantities in a different ORDER. Measured at
     * 0.7 ulp. Demanding `===` here would be asserting an accident of summation
     * and would break on a compiler that reassociated either sum.
     */
    expect(Math.abs(rim.value.volume / four.value.volume - 1)).toBeLessThan(1e-15);
    expect(Math.abs(rim.value.area / four.value.area - 1)).toBeLessThan(1e-15);
  });

    it("⚠⚠ a rim and a vertical edge together, which always interact", () => {
      const r = filletExtrusionEdges(
        { kind: "extrusion", loop: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }], height: 6 },
        ["+z", "v0"], 1, tol(),
      );
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.refusal.key).toBe("geometry.refuse.filletSelectionInteracts");
    });

    it("⚠ a rim radius the profile cannot absorb — the offset would cross itself", () => {
      const r = filletExtrusionEdges(
        { kind: "extrusion", loop: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 3 }, { x: 0, y: 3 }], height: 40 },
        ["+z"], 2, tol(),
      );
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.refusal.key).toBe("geometry.refuse.filletWouldSelfIntersect");
    });

    /**
     * ⚠ The two rims eat from opposite ends of the same wall. Each is legal on
     * its own at this radius — it is the PAIR that leaves nothing between them,
     * which is the parallel-edge case one generality up.
     */
    it("⚠⚠ both rims of a short extrusion, where either alone would be fine", () => {
      const short = {
        kind: "extrusion" as const,
        loop: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }],
        height: 5,
      };
      expect(filletExtrusionEdges(short, ["+z"], 3, tol()).ok, "one rim alone is fine").toBe(true);
      const r = filletExtrusionEdges(short, ["+z", "-z"], 3, tol());
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.refusal.key).toBe("geometry.refuse.filletWouldSelfIntersect");
    });

    it("a radius that is not positive", () => {
      const r = filletBoxEdges(box(10, 10, 10), ["+x+y"], 0, tol());
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.refusal.key).toBe("geometry.refuse.filletRadiusNotPositive");
    });

    it("no edge named at all", () => {
      const r = filletBoxEdges(box(10, 10, 10), [], 2, tol());
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.refusal.key).toBe("geometry.refuse.filletEdgeNotSelected");
    });

    it("an edge this solid does not have", () => {
      const r = filletBoxEdges(box(10, 10, 10), ["+x+q" as BoxEdgeId], 2, tol());
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.refusal.key).toBe("geometry.refuse.filletEdgeNotFound");
    });

    it("⚠ a radius wider than a face the fillet has to sit on", () => {
      const r = filletBoxEdges(box(30, 2, 30), ["+x+y"], 5, tol());
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.refusal.key).toBe("geometry.refuse.filletRadiusTooLarge");
    });

    /**
     * ⚠⚠ Two PARALLEL edges facing each other. They share no vertex, so the
     * corner check says nothing about them, and the arithmetic would stay
     * additive while the flat between them had already gone.
     */
    it("⚠⚠ two parallel edges whose fillets would meet", () => {
      const r = filletBoxEdges(box(20, 5, 9), ["+x+y", "+x-y"], 3, tol());
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.refusal.key).toBe("geometry.refuse.filletWouldSelfIntersect");
    });

    it("⚠ a degenerate box, before anything is measured", () => {
      const r = filletBoxEdges(box(10, 0, 10), ["+x+y"], 2, tol());
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.refusal.key).toBe("geometry.refuse.filletSolidDegenerate");
    });
  });

  describe("⚠ the edge names themselves", () => {
    it("there are twelve, four along each axis, every one spelled once", () => {
      expect(BOX_EDGES.length).toBe(12);
      expect(new Set(BOX_EDGES).size).toBe(12);
      for (const axis of ["x", "y", "z"] as const) {
        expect(BOX_EDGES.filter((e) => !e.includes(axis)).length).toBe(4);
      }
    });

    it("⚠ a set containing the same edge twice rounds it once", () => {
      const once = filletBoxEdges(box(20, 14, 9), ["+x+y"], 3, tol());
      const twice = filletBoxEdges(box(20, 14, 9), ["+x+y", "+x+y"], 3, tol());
      expect(once.ok && twice.ok).toBe(true);
      if (!once.ok || !twice.ok) return;
      expect(twice.value.volume).toBe(once.value.volume);
      expect(twice.value.edges.length).toBe(1);
    });
  });
});
