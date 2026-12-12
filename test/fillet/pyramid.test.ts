import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { filletSolid } from "../../src/fillet/fillet";
import { filletMesh } from "../../src/fillet/mesh";
import { KNOWN_UNFILLETABLE } from "../../src/fillet/solid";

const tol = (t = 0.02) => {
  const r = tolerance(1e-9, t);
  if (!r.ok) throw new Error(r.refusal.key);
  return r.value;
};

const pyramid = (sides: number, radius: number, topRadius: number, height: number) =>
  ({ kind: "pyramid", sides, radius, topRadius, height }) as const;

const ngon = (sides: number, radius: number) =>
  Array.from({ length: sides }, (_, i) => {
    const a = Math.PI / 2 + (2 * Math.PI * i) / sides;
    return { x: radius * Math.cos(a), y: radius * Math.sin(a) };
  });

/**
 * ⚠⚠ **A whole-solid fillet of a convex polyhedron is the morphological
 * OPENING** — `(P ⊖ rB) ⊕ rB`, the union of every ball of radius `r` that fits
 * inside — and Steiner turns that into closed form. These are its oracles.
 *
 * The oracles below are all against code that already ships: the prism
 * identity, the box identity, and the cone as the `N → ∞` limit.
 */
describe("a pyramid, filleted as the opening of a convex polytope", () => {
  it("⚠⚠ with no taper IS the extrusion of its own polygon — exactly", () => {
    for (const N of [3, 5, 6, 8]) {
      const R = 10, H = 15, r = 1.5;
      const p = filletSolid(pyramid(N, R, R, H), r, tol());
      const e = filletSolid({ kind: "extrusion", loop: ngon(N, R), height: H }, r, tol());
      expect(p.ok && e.ok).toBe(true);
      if (!p.ok || !e.ok) return;
      expect(Math.abs(p.value.volume / e.value.volume - 1), `N=${N} volume`).toBeLessThan(1e-15);
      expect(Math.abs(p.value.area / e.value.area - 1), `N=${N} area`).toBeLessThan(1e-15);
    }
  });

  /**
   * ⚠ A four-sided prism IS a box. Two derivations that share no arithmetic — Steiner on
   * an eroded polytope, and the box's per-edge sum with inclusion–exclusion
   * corners — landing on the same bits.
   */
  it("⚠⚠ a square prism IS a box, to the last bit", () => {
    const R = 10, H = 15, r = 2;
    const p = filletSolid(pyramid(4, R, R, H), r, tol());
    const b = filletSolid(
      { kind: "box", length: R * Math.SQRT2, width: R * Math.SQRT2, height: H }, r, tol(),
    );
    expect(p.ok && b.ok).toBe(true);
    if (!p.ok || !b.ok) return;
    expect(p.value.volume).toBe(b.value.volume);
    expect(p.value.area).toBe(b.value.area);
  });

  /**
   * ⚠ A frustum turned over is the SAME SOLID, so the two must agree exactly —
   * and they do by construction, because the arithmetic normalises the wider
   * end to the base. Asserted anyway: the normalisation is one line and its
   * absence would be a second tip branch at the other end.
   */
  it("⚠ a frustum turned over is the same solid", () => {
    const a = filletSolid(pyramid(6, 10, 4, 20), 1.5, tol());
    const b = filletSolid(pyramid(6, 4, 10, 20), 1.5, tol());
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.value.volume).toBe(b.value.volume);
    expect(a.value.area).toBe(b.value.area);
  });

  /**
   * ⚠⚠ **The cone is the `N → ∞` limit.** A LIMIT rather than a comparison: the residual must fall as
   * `1/N²`, which is the rate a polygon approaches its circle, and a formula
   * wrong in any `N`-dependent term would not converge at that rate.
   */
  it("⚠⚠ converges to the cone at 1/N², which a wrong N-term would not", () => {
    const R0 = 12, R1 = 6, H = 20, r = 1.5;
    const cone = filletSolid({ kind: "cone", radius: R0, topRadius: R1, height: H }, r, tol());
    expect(cone.ok).toBe(true);
    if (!cone.ok) return;
    const errs = [100, 1000].map((N) => {
      const g = filletSolid(pyramid(N, R0, R1, H), r, tol());
      if (!g.ok) throw new Error(g.refusal.key);
      return Math.abs(g.value.volume / cone.value.volume - 1);
    });
    // Tenfold N must cut the error a hundredfold — allow a factor of two either way.
    expect(errs[0] / errs[1]).toBeGreaterThan(50);
    expect(errs[0] / errs[1]).toBeLessThan(200);
  });

  /**
   * ⚠⚠ **The mesher's own witness — volume and area cannot supply it.**
   *
   * Both are invariant under a reflection and a picture is not, so a mesh wound
   * inside out would pass every arithmetic check above and render as a shape
   * rather than as an error. 3N cylinder patches and 2N sphere patches with
   * seams between them is exactly where that goes wrong quietly.
   *
   * ⚠ Checked per TRIANGLE, not by signed volume: a signed volume is a sum, and
   * a handful of inverted triangles among hundreds would leave it positive.
   */
  it("⚠⚠ every triangle faces outward — checked one by one, not summed", () => {
    for (const [N, R1] of [[6, 6], [4, 0], [3, 0], [8, 5]]) {
      const solid = pyramid(N, 10, R1, 20);
      const m = filletMesh(solid, 1.5, tol());
      expect(m.ok, `N=${N}`).toBe(true);
      if (!m.ok) return;
      const { positions, triangles } = m.value.mesh;
      const c = positions.reduce(
        (a, p) => ({ x: a.x + p.x / positions.length, y: a.y + p.y / positions.length, z: a.z + p.z / positions.length }),
        { x: 0, y: 0, z: 0 },
      );
      let inward = 0;
      for (const [i, j, k] of triangles) {
        const a = positions[i], b = positions[j], d = positions[k];
        const n = {
          x: (b.y - a.y) * (d.z - a.z) - (b.z - a.z) * (d.y - a.y),
          y: (b.z - a.z) * (d.x - a.x) - (b.x - a.x) * (d.z - a.z),
          z: (b.x - a.x) * (d.y - a.y) - (b.y - a.y) * (d.x - a.x),
        };
        const mid = { x: (a.x + b.x + d.x) / 3 - c.x, y: (a.y + b.y + d.y) / 3 - c.y, z: (a.z + b.z + d.z) / 3 - c.z };
        if (n.x * mid.x + n.y * mid.y + n.z * mid.z <= 0) inward++;
      }
      expect(inward, `N=${N} R1=${R1}: triangles wound inward`).toBe(0);
      expect(triangles.length).toBeGreaterThan(4 * N);
    }
  });

  /**
   * ⚠⚠⚠ **TRUE pyramids at four or more faces — checked WITHOUT an oracle,
   * because there cannot be one.**
   *
   * At `N = 3` a ball can touch all three faces at the apex, so the blend IS a
   * sphere patch and the answer is unambiguous. At four or more no ball touches
   * all the planes at once, so the fillet is genuinely not unique there and a
   * reference value would pin one construction's choice as though it were an
   * answer.
   *
   * ⚠⚠ **But watertightness needs no oracle.** "Is this surface closed" is a
   * question about the mesh alone — and it is the exact property that was broken
   * for these shapes until 2026-09-10, invisible because no true pyramid was in
   * the mesh suite's case list. **The gap was not that the check was weak; it
   * was that these shapes reached no check at all.**
   */
  it("⚠⚠ a true pyramid at N ≥ 4 meshes watertight and converges, oracle or not", () => {
    for (const [N, R, H, r] of [[4, 10, 20, 1.5], [5, 10, 20, 1.2], [6, 10, 20, 1.2], [8, 12, 18, 1]] as const) {
      const solid = pyramid(N, R, 0, H);
      const exact = filletSolid(solid, r, tol());
      expect(exact.ok, `N=${N}`).toBe(true);
      if (!exact.ok) return;

      let previous = 0;
      for (const t of [0.05, 0.005, 0.001]) {
        const m = filletMesh(solid, r, tol(t));
        expect(m.ok, `N=${N} at τ=${t}`).toBe(true);
        if (!m.ok) return;
        const { positions, triangles } = m.value.mesh;

        // ⚠ An open edge is one used by a single triangle — a hole a drafter
        // would see. Counted here rather than trusted from elsewhere.
        const uses = new Map<string, number>();
        for (const [a, b, c] of triangles) {
          for (const [i, j] of [[a, b], [b, c], [c, a]] as const) {
            const k = i < j ? `${i}-${j}` : `${j}-${i}`;
            uses.set(k, (uses.get(k) ?? 0) + 1);
          }
        }
        expect([...uses.values()].filter((n) => n !== 2).length, `N=${N} τ=${t}: cracks`).toBe(0);

        let six = 0;
        for (const [i, j, k] of triangles) {
          const a = positions[i], b = positions[j], d = positions[k];
          six += a.x * (b.y * d.z - b.z * d.y) - a.y * (b.x * d.z - b.z * d.x) + a.z * (b.x * d.y - b.y * d.x);
        }
        const volume = six / 6;
        // ⚠⚠ Watertight is not enough: a closed mesh of the WRONG surface is
        // closed too. It must inscribe, and it must keep improving.
        expect(volume, `N=${N} τ=${t} must inscribe`).toBeLessThan(exact.value.volume);
        expect(volume, `N=${N} τ=${t} must improve on ${previous}`).toBeGreaterThan(previous);
        previous = volume;
      }
    }
  });

  /**
   * ⚠ The mesh must enclose the body the arithmetic measures, and enclose
   * slightly LESS of it: a faceted surface inscribes a convex one. A mesh that
   * came out larger would be bulging outward, which is the other way a blend
   * can be built wrong.
   *
   * ⚠⚠ **It must also keep IMPROVING, and this test is what caught it not
   * doing so.** The first vertex patch was a single fan from its centre, which
   * refines around the rim and never radially, so the deficit converged to
   * 0.048% and stopped — with `withinTolerance: true` throughout. **A residual
   * that stops falling is a piece of surface nothing refines**, and a bound
   * alone would have passed it. Measured after the fix:
   *
   *     0.05 -> 1.094%   0.01 -> 0.223%   0.002 -> 0.060%   0.0005 -> 0.015%
   */
  it("⚠ the mesh inscribes the closed form, and tightens as the tolerance does", () => {
    const solid = pyramid(6, 10, 6, 20);
    const exact = filletSolid(solid, 1.5, tol());
    expect(exact.ok).toBe(true);
    if (!exact.ok) return;
    let previous = 0;
    for (const t of [0.05, 0.01, 0.002, 0.0005]) {
      const m = filletMesh(solid, 1.5, tol(t));
      expect(m.ok).toBe(true);
      if (!m.ok) return;
      const { positions, triangles } = m.value.mesh;
      let six = 0;
      for (const [i, j, k] of triangles) {
        const a = positions[i], b = positions[j], d = positions[k];
        six += a.x * (b.y * d.z - b.z * d.y) - a.y * (b.x * d.z - b.z * d.x) + a.z * (b.x * d.y - b.y * d.x);
      }
      const volume = six / 6;
      expect(volume, `tol ${t} must inscribe`).toBeLessThan(exact.value.volume);
      expect(volume, `tol ${t} must improve on ${previous}`).toBeGreaterThan(previous);
      previous = volume;
    }
    expect(previous / exact.value.volume).toBeGreaterThan(0.9998);
  });

  describe("⛔ what it refuses", () => {
    it("a radius the body cannot absorb", () => {
      const r = filletSolid(pyramid(6, 10, 6, 20), 9, tol());
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.refusal.key).toBe("geometry.refuse.filletRadiusTooLarge");
    });

    it("⚠ fewer than three sides, and a fractional count", () => {
      for (const sides of [2, 0, 4.5]) {
        const r = filletSolid(pyramid(sides, 10, 0, 20), 1, tol());
        expect(r.ok, `sides=${sides}`).toBe(false);
        if (!r.ok) expect(r.refusal.key).toBe("geometry.refuse.filletSolidDegenerate");
      }
    });

    it("⚠ pyramid is off the unfilletable list; sweep and loft are the last two", () => {
      expect([...KNOWN_UNFILLETABLE].sort()).toEqual(["loft", "sweep"]);
    });
  });
});
