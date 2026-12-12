import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { filletSolid } from "../../src/fillet/fillet";
import { filletMesh } from "../../src/fillet/mesh";
import { KNOWN_UNFILLETABLE } from "../../src/fillet/solid";

const tol = () => {
  const t = tolerance(1e-9, 0.05);
  if (!t.ok) throw new Error(t.refusal.key);
  return t.value;
};

const wedge = (length: number, width: number, height: number) =>
  ({ kind: "wedge", length, width, height }) as const;

/**
 * ⚠⚠ **A wedge is half a box, and this kernel fillets it as the extrusion it
 * is.** Nothing here re-derives the arithmetic; what is asserted is that the
 * REDUCTION is the right one, because that is the only new claim.
 */
describe("a wedge, filleted as the extrusion of its right triangle", () => {
  /**
   * ⚠⚠ **Invariance under a rigid motion.**
   *
   * `wedge(L, W, H)` and `wedge(H, W, L)` are the SAME SOLID — the same right
   * triangle, extruded the same distance, one of them turned over. A fillet is
   * invariant under a rigid motion, so the two must agree exactly.
   */
  it("⚠⚠ is the same solid turned over — (L,W,H) and (H,W,L) must agree exactly", () => {
    const a = filletSolid(wedge(80, 20, 10), 1.5, tol());
    const b = filletSolid(wedge(10, 20, 80), 1.5, tol());
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.value.volume).toBe(b.value.volume);
    expect(a.value.area).toBe(b.value.area);
  });

  /**
   * ⚠ The reduction itself, stated as an assertion rather than as a comment.
   * If `wedgeAsExtrusion` were ever transposed — width for height, or the
   * triangle mirrored — this is what would fail.
   */
  it("⚠ IS the extrusion of its own right triangle", () => {
    const w = filletSolid(wedge(40, 30, 20), 3, tol());
    const e = filletSolid(
      {
        kind: "extrusion",
        loop: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 0, y: 20 }],
        height: 30,
      },
      3,
      tol(),
    );
    expect(w.ok && e.ok).toBe(true);
    if (!w.ok || !e.ok) return;
    expect(w.value.volume).toBe(e.value.volume);
    expect(w.value.area).toBe(e.value.area);
  });

  it("⚠ approaches HALF the box as the radius vanishes", () => {
    for (const r of [0.05, 0.005]) {
      const g = filletSolid(wedge(40, 30, 20), r, tol());
      expect(g.ok).toBe(true);
      if (!g.ok) return;
      // A fillet only ever removes, so it approaches half the box from below.
      expect(g.value.volume).toBeLessThan(12000);
      expect(g.value.volume).toBeGreaterThan(12000 * (1 - 60 * r * r));
    }
  });

  /**
   * ⚠⚠ **The mesh comes back in DRAFT's frame, not the extrusion's.**
   *
   * `wedgeAsExtrusion` lays the triangle in the profile plane and pushes it
   * along the width, so the mesh arrives with `y` and `z` exchanged and has to
   * be turned back. Volume and area could ignore that; a picture cannot.
   *
   * ⚠⚠ Checked on the BOUNDING BOX — but only ONE extent survives a fillet
   * exactly, and picking the wrong one is how I first wrote this. The two
   * triangular ends are FLAT and are not touched at their extremes, so the
   * width is preserved to the bit. The other two are not: the base and the back
   * are flat too, so `x` and `z` still START at 0, but the 26.6° toe and the
   * top edge are rounded away, and the extent shrinks by the setback. Measured
   * at r=2: x reaches 33.52 rather than 40, which is the 6.5 the toe's bisector
   * gives up. **My first version asserted 40 and the mesh was right.**
   *
   * ⚠ The exact one is the useful one anyway: a y/z swap would put 30 in `z`,
   * and 30 is the only number here that cannot arrive by rounding.
   */
  it("⚠⚠ meshes in Draft's frame — the width is exact, and a swap would move it", () => {
    const m = filletMesh(wedge(40, 30, 20), 2, tol());
    expect(m.ok).toBe(true);
    if (!m.ok) return;
    const ps = m.value.mesh.positions;
    const of = (f: (p: { x: number; y: number; z: number }) => number) => {
      const vs = ps.map(f);
      return { min: Math.min(...vs), max: Math.max(...vs) };
    };
    const x = of((p) => p.x), y = of((p) => p.y), z = of((p) => p.z);
    // ⚠ The extrusion direction, preserved exactly by the two flat ends.
    expect(y.max - y.min).toBeCloseTo(30, 9);
    // The flat base and back are untouched, so both still start at zero.
    expect(x.min).toBeCloseTo(0, 9);
    expect(z.min).toBeCloseTo(0, 9);
    // ⚠ And both shrink, by the setback of the corner each one loses.
    expect(x.max).toBeGreaterThan(33);
    expect(x.max).toBeLessThan(40);
    expect(z.max).toBeGreaterThan(17);
    expect(z.max).toBeLessThan(20);
  });

  /**
   * ⚠⚠ **And the winding, which the swap inverts.** Exchanging two axes is a
   * REFLECTION — determinant −1 — so every triangle's winding flips with it.
   * `triangles` is documented counter-clockwise seen from OUTSIDE, and the
   * signed volume of a closed mesh is positive exactly when that holds. A mesh
   * wound inside out renders as a shape rather than as an error, so nothing
   * downstream would have said anything.
   */
  it("⚠⚠ is wound outward after the turn — signed volume positive, not negative", () => {
    const m = filletMesh(wedge(40, 30, 20), 2, tol());
    expect(m.ok).toBe(true);
    if (!m.ok) return;
    const { positions, triangles } = m.value.mesh;
    let six = 0;
    for (const [i, j, k] of triangles) {
      const a = positions[i], b = positions[j], c = positions[k];
      six +=
        a.x * (b.y * c.z - b.z * c.y) -
        a.y * (b.x * c.z - b.z * c.x) +
        a.z * (b.x * c.y - b.y * c.x);
    }
    const signed = six / 6;
    expect(signed, "outward winding gives a POSITIVE signed volume").toBeGreaterThan(0);
    // ⚠ And it is the right solid, not merely a positively-wound one: a faceted
    // mesh under-fills the rounded parts, so it sits just below the exact figure.
    const exact = filletSolid(wedge(40, 30, 20), 2, tol());
    if (!exact.ok) throw new Error(exact.refusal.key);
    expect(signed).toBeLessThan(exact.value.volume);
    expect(signed).toBeGreaterThan(exact.value.volume * 0.99);
  });

  it("⚠ and `wedge` is off the unfilletable list, which sweep/loft are not", () => {
    expect(KNOWN_UNFILLETABLE).not.toContain("wedge");
    expect([...KNOWN_UNFILLETABLE].sort()).toEqual(["loft", "sweep"]);
  });
});
