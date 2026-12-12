import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { v2 } from "../../src/core/vec";
import { filletSolid } from "../../src/fillet/fillet";
import { filletMesh } from "../../src/fillet/mesh";
import type { FilletSolid } from "../../src/fillet/solid";
import type { Mesh } from "../../src/mesh/mesh";

const tol = (tessellation: number) => {
  const t = tolerance(1e-12, tessellation);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/**
 * ⚠⚠ **Σ(area × outward normal) = 0 over any closed surface.**
 *
 * Exact, oracle-free, and independent of shape — the T3 analogue of
 * inclusion–exclusion. It is not a statement about fillets at all; it is
 * Gauss's divergence theorem applied to a constant field, so it holds for
 * anything watertight and correctly wound and breaks for anything that is not.
 */
function closure(m: Mesh): { residual: number; area: number } {
  let x = 0;
  let y = 0;
  let z = 0;
  let area = 0;
  for (const [a, b, c] of m.triangles) {
    const p = m.positions[a];
    const q = m.positions[b];
    const r = m.positions[c];
    const ux = q.x - p.x, uy = q.y - p.y, uz = q.z - p.z;
    const vx = r.x - p.x, vy = r.y - p.y, vz = r.z - p.z;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    x += nx / 2;
    y += ny / 2;
    z += nz / 2;
    area += Math.hypot(nx, ny, nz) / 2;
  }
  return { residual: Math.hypot(x, y, z), area };
}

/** Enclosed volume by the divergence theorem — the mesh's own opinion. */
function meshVolume(m: Mesh): number {
  let v = 0;
  for (const [a, b, c] of m.triangles) {
    const p = m.positions[a];
    const q = m.positions[b];
    const r = m.positions[c];
    v += (p.x * (q.y * r.z - q.z * r.y) - p.y * (q.x * r.z - q.z * r.x) + p.z * (q.x * r.y - q.y * r.x)) / 6;
  }
  return Math.abs(v);
}

const CASES: [string, FilletSolid, number][] = [
  ["box", { kind: "box", length: 40, width: 30, height: 20 }, 4],
  ["cube", { kind: "box", length: 20, width: 20, height: 20 }, 3],
  ["cylinder", { kind: "cylinder", radius: 10, height: 30 }, 3],
  ["cone", { kind: "cone", radius: 10, topRadius: 4, height: 20 }, 1],
  [
    "extrusion",
    { kind: "extrusion", loop: [v2(0, 0), v2(40, 0), v2(40, 30), v2(0, 30)], height: 20 },
    5,
  ],
];

/**
 * ⚠⚠ **T3's resolution, stated the way T7's is.**
 *
 * The gap: every defect caught returned zero, flipped a sign, or was out by
 * more than 10%. T7 now answers it with an exact identity. T3 needs its own
 * answer, and it matters more than T7's because `filletSolidMesh` is **live in
 * Draft's FILLET command today** while area is not yet in a shipped Draft path.
 *
 * ⚠ The obvious instrument does not work. Comparing mesh volume to the analytic
 * volume gives **0.41% at τ=0.05** — the error is dominated by tessellation, so
 * a 1% systematic bug would sit inside the same band as the honest
 * approximation and be indistinguishable from it.
 *
 * ⚠⚠ **What discriminates is the CONVERGENCE RATE, not the error.** A finer
 * tolerance shrinks the tessellation error and leaves a systematic one
 * untouched, so the ratio between two tolerances collapses when one is present.
 * Measured, injecting a synthetic error into the cylinder's real figures:
 *
 *     systematic 0.000%  ->  ratio 10.30   not detected
 *     systematic 0.010%  ->  ratio  8.38   not detected
 *     systematic 0.040%  ->  ratio  5.56   ⚠ detected
 *     systematic 0.100%  ->  ratio  3.58   ⚠ detected
 *     systematic 1.000%  ->  ratio  1.34   ⚠ detected
 *
 * **So T3 detects a systematic volume error above roughly 0.04% — twenty-five
 * times below the 1% band that had no instrument at all.** That is the number
 * this file exists to state, and it is measured rather than argued.
 */
describe("⚠⚠ small errors in T3: what the mesh can be trusted to within", () => {
  /**
   * ⚠ The exact half. This one is not an approximation converging on anything —
   * it is an identity, so its residual is pure arithmetic noise and it detects
   * a broken triangle, a flipped winding or a hole at machine precision.
   */
  for (const [name, solid, radius] of CASES) {
    it(`${name} — the mesh closes on itself to machine precision`, () => {
      const m = filletMesh(solid, radius, tol(0.005));
      expect(m.ok, m.ok ? "" : m.refusal.key).toBe(true);
      if (!m.ok) return;
      const { residual, area } = closure(m.value.mesh);
      // ⚠ Relative to total area, because the identity's residual scales with
      // the surface it is summed over. An absolute bound would be slack on the
      // box and impossible on the cone.
      expect(residual / area, `${name}: Σ(area × normal) ≠ 0`).toBeLessThan(1e-13);
    });
  }

  /**
   * ⚠⚠ The discriminating half. Ten times the tolerance must give about ten
   * times the error — first-order convergence — and anything systematic breaks
   * that without necessarily looking large.
   */
  for (const [name, solid, radius] of CASES) {
    it(`⚠⚠ ${name} — the volume error shrinks with the tolerance, so nothing systematic hides in it`, () => {
      const exact = filletSolid(solid, radius, tol(0.05));
      expect(exact.ok).toBe(true);
      if (!exact.ok) return;

      const at = (t: number): number => {
        const m = filletMesh(solid, radius, tol(t));
        if (!m.ok) throw new Error(`${name} at ${t}: ${m.refusal.key}`);
        return Math.abs(meshVolume(m.value.mesh) / exact.value.volume - 1);
      };
      const coarse = at(0.05);
      const fine = at(0.005);

      // ⚠ Measured 9.7 to 10.6 across these five. The bound is 8, which is
      // where a 0.04% systematic error starts to show — below the noise in the
      // ratio and well above what a real defect would leave.
      expect(coarse / fine, `${name}: ratio ${(coarse / fine).toFixed(2)}`).toBeGreaterThan(8);
      // ⚠ And the coarse error must be a tessellation error, not a bug wearing
      // one: 0.41% is the worst measured here.
      expect(coarse, `${name}: coarse error ${(coarse * 100).toFixed(3)}%`).toBeLessThan(0.01);
    }, 30_000);
  }
});
