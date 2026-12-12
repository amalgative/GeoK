import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { v3, type Vec3 } from "../../src/core/vec";
import { tessellateSurface } from "../../src/nurbs/surface";
import { shell, shellVolume } from "../../src/nurbs/shell";
import { meshBoolean, type Mesh } from "../../src/mesh/csg";
import { sphere } from "../nurbs/quadrics";

/**
 * ⚠ The mesh, or a thrown failure naming why there is not one.
 *
 * `tessellateSurface` no longer returns a mesh with a flag beside it: the mesh
 * is on the `met: true` variant only, so reaching it is a decision. In a test
 * the right decision is almost always "a shortfall is a failure", and saying so
 * once here beats narrowing at thirty call sites.
 */
const meshOf = (r: ReturnType<typeof tessellateSurface>) => {
  if (!r.ok) throw new Error(`tessellate refused: ${r.refusal.key}`);
  if (!r.value.met) {
    throw new Error(
      `coarser than asked: ${r.value.coarse.worstDeviation} > ${r.value.asked}`,
    );
  }
  return r.value.mesh;
};


const tol = (tess: number) => {
  const t = tolerance(1e-9, tess);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/**
 * ⚠⚠ **`tessellateSurface` output is NOT a solid, and this is the welding that
 * makes it one.**
 *
 * It emits a GRID over the parameter domain, so a closed surface arrives with
 * its seam column and its pole rows duplicated — the same point at two indices.
 * Measured on a sphere at τ = 0.2: **289 positions of which 242 are distinct**,
 * and 32 of its 512 triangles collapse at the poles. Handed straight to
 * `shell()` it refuses `shellEdgeNotShared`, because a seam edge is used once
 * from each side under two different names.
 *
 * ⚠ Welded on EXACT equality — the seam's two parameter values evaluate to the
 * same point bit-for-bit, so no tolerance is needed and none is used. Draft
 * welds the same way for the same reason: *"a tolerance would silently weld two
 * vertices that a thin wall keeps apart."*
 */
const weldedSphereMesh = (r: number, dx: number, tess: number): Mesh => {
  const t = tol(tess);
  const sm = meshOf(tessellateSurface(sphere(r, 0, t), t));
  const index = new Map<string, number>();
  const vertices: Vec3[] = [];
  const remap: number[] = [];
  for (const p of sm.positions) {
    const q = v3(p.x + dx, p.y, p.z);
    const key = `${q.x},${q.y},${q.z}`;
    let i = index.get(key);
    if (i === undefined) {
      i = vertices.length;
      vertices.push(q);
      index.set(key, i);
    }
    remap.push(i);
  }
  const triangles = sm.triangles
    .map(([a, b, c]) => [remap[a], remap[b], remap[c]] as [number, number, number])
    .filter(([a, b, c]) => a !== b && b !== c && c !== a);
  return { vertices, triangles };
};

const volumeOfMesh = (m: Mesh): number => {
  const s = shell(m.vertices, m.triangles.map((t) => ({ loop: [...t] })));
  if (!s.ok) throw new Error(`not a shell: ${s.refusal.key}`);
  return shellVolume(s.value);
};

const solidVolume = (r: ReturnType<typeof meshBoolean>): number => {
  if (!r.ok) throw new Error(`refused: ${r.refusal.key}`);
  if (r.value.kind !== "solid") throw new Error(`expected a solid, got ${r.value.kind}`);
  return r.value.volume;
};

/**
 * ⚠⚠ **The curved-body test Draft asked for: "boxes passing tells us the
 * algorithm is right; a tessellated sphere tells us whether it is usable."**
 *
 * Thousands of small triangles with near-coplanar neighbours, which is where a
 * BSP boolean usually breaks and is what Draft actually feeds one.
 */
describe("booleans on tessellated curved bodies", () => {
  it("⚠ a tessellated sphere is not a closed shell until it is welded", () => {
    const t = tol(0.2);
    const raw = meshOf(tessellateSurface(sphere(5, 0, t), t));
    const asIs = shell(
      raw.positions,
      raw.triangles.map((x) => ({ loop: [...x] })),
    );
    expect(asIs.ok, "the raw grid must NOT be closed, or this test proves nothing").toBe(false);
    if (!asIs.ok) expect(asIs.refusal.key).toBe("geometry.refuse.shellEdgeNotShared");

    // And welded it is a sphere: closed, genus 0.
    const welded = weldedSphereMesh(5, 0, 0.2);
    const s = shell(welded.vertices, welded.triangles.map((x) => ({ loop: [...x] })));
    expect(s.ok).toBe(true);
    if (!s.ok) return;
    expect(s.value.euler).toBe(2);
    expect(s.value.genus).toBe(0);
  });

  /**
   * ⚠⚠ **Inclusion–exclusion is the right invariant here and it is EXACT.**
   *
   * `V(A ∪ B) + V(A ∩ B) = V(A) + V(B)` holds for any two solids whatever their
   * tessellation error, so it tests the BOOLEAN rather than the mesh. Comparing
   * against an analytic sphere volume instead would measure the tessellation and
   * report it as boolean error.
   *
   * Measured residual: 2.5e-16, 1.1e-15, 4.4e-16 across three tessellations, on
   * bodies of up to 2,048 triangles.
   */
  it("⚠⚠ satisfies inclusion–exclusion exactly, on 2,048-triangle bodies", () => {
    for (const tess of [0.5, 0.2, 0.1]) {
      const A = weldedSphereMesh(5, 0, tess);
      const B = weldedSphereMesh(5, 4, tess);
      const t = tol(tess);
      const union = solidVolume(meshBoolean(A, B, "union", t));
      const inter = solidVolume(meshBoolean(A, B, "intersect", t));
      const parts = volumeOfMesh(A) + volumeOfMesh(B);
      expect(Math.abs(union + inter - parts) / parts, `τ=${tess}`).toBeLessThan(1e-12);
    }
  });

  /**
   * ⚠ And a second, independent closed form: two spheres of radius `r` whose
   * centres are `d` apart intersect in a lens of volume `π(2r−d)²(d+4r)/12`.
   * For `r = 5, d = 4` that is **226.1947**.
   *
   * A tessellated sphere under-measures its own volume, so the lens must be
   * approached FROM BELOW and must tighten as the mesh refines — which is a
   * statement about the sequence rather than any single value.
   */
  it("approaches the analytic lens volume from below as the mesh refines", () => {
    const exact = (Math.PI * (2 * 5 - 4) ** 2 * (4 + 4 * 5)) / 12;
    let previous = 0;
    /**
     * ⚠⚠ **0.02 added 2026-09-07, when `tessellateSurface` stopped over-refining.**
     * The final bound asks for 2% on the LENS, and the sequence reached it at
     * τ=0.1 only because a coupled square grid overshot the tolerance it was
     * given. Decoupled, τ=0.1 meets its contract exactly — deviation 4.97e-2 —
     * and a sphere at 1.61% volume error compounds to 2.4% on a thin lens.
     *
     *     τ=0.5   112 tris   dev 4.65e-1   sphere volume error 13.43%
     *     τ=0.2   224 tris   dev 1.93e-1                        6.31%
     *     τ=0.1   960 tris   dev 4.97e-2                        1.61%
     *     τ=0.02 3968 tris   dev 1.25e-2                        0.41%
     *
     * ⚠ **The mesh did not get worse; an unstated dependency on surplus
     * refinement got exposed.** The fix is to ask for the tolerance the
     * assertion needs, never to loosen the assertion — and the sequence is
     * longer now, so it tests convergence over a wider range than before.
     */
    for (const tess of [0.5, 0.2, 0.1, 0.02]) {
      const t = tol(tess);
      const v = solidVolume(
        meshBoolean(weldedSphereMesh(5, 0, tess), weldedSphereMesh(5, 4, tess), "intersect", t),
      );
      expect(v, `τ=${tess}`).toBeLessThan(exact);
      expect(v, `τ=${tess}`).toBeGreaterThan(previous);
      previous = v;
    }
    expect(exact - previous).toBeLessThan(exact * 0.02);
  });

  it("subtracts one curved body from another and keeps it wound outward", () => {
    const t = tol(0.2);
    const A = weldedSphereMesh(5, 0, 0.2);
    const B = weldedSphereMesh(5, 4, 0.2);
    const cut = solidVolume(meshBoolean(A, B, "subtract", t));
    const inter = solidVolume(meshBoolean(A, B, "intersect", t));
    expect(cut).toBeGreaterThan(0);
    // A − B and A ∩ B partition A exactly, whatever the tessellation.
    expect(Math.abs(cut + inter - volumeOfMesh(A)) / volumeOfMesh(A)).toBeLessThan(1e-12);
  });
});
