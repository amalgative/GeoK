import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { importStep } from "../../src/step/import";

/**
 * T6 far from the origin — the axis that cost two shipped commands elsewhere
 * and, here, an entire solid.
 *
 * ⚠⚠ **A supplier's site plan sits at these coordinates as a matter of
 * course**, and STEP files state 1e-7 as their own accuracy. At 1e9 a double
 * resolves about 1.2e-7, so that request is finer than the coordinates can
 * express — and vertices that ought to coincide stop being recognised as
 * coincident. Measured before the fix, on models translated to 1e9:
 *
 *     i.step   188 triangles -> ZERO, volume 5582 -> 0, and ok: true
 *     h.step  5180 triangles -> 150, volume 3004 -> 110.7 (96% wrong)
 *     e.step  1362 triangles -> 4,   volume 7089 -> 5558 (21.6% wrong)
 *
 * ⚠ `i.step` is the one to keep in mind: a successful import of a solid with
 * no mesh at all. Not a refusal — a `Result` that is `ok` and carries nothing.
 */

const tol = () => {
  const t = tolerance(1e-7, 0.05);
  if (!t.ok) throw new Error("unreachable");
  return t.value;
};

/**
 * ⚠ THREE-component points only. A two-component `CARTESIAN_POINT` is a
 * parameter-space position on a pcurve; shifting those corrupts the file
 * rather than translating the model. My first probe did exactly that and
 * reported zero triangles at every offset — a broken instrument reporting its
 * own wreckage as a measurement.
 */
function translate(text: string, d: number): string {
  return text.replace(/CARTESIAN_POINT\s*\(\s*''\s*,\s*\(([^)]*)\)\s*\)/g, (m, nums) => {
    const p = String(nums).split(",").map((n) => Number(n.trim()));
    if (p.length !== 3 || p.some((n) => !Number.isFinite(n))) return m;
    return `CARTESIAN_POINT('',(${p.map((n) => (n + d).toExponential(15)).join(",")}))`;
  });
}

const volumeOf = (mesh: {
  positions: readonly { x: number; y: number; z: number }[];
  triangles: readonly (readonly [number, number, number])[];
}): number => {
  if (mesh.positions.length === 0) return 0;
  const o = mesh.positions[0];
  let v = 0;
  for (const [i, j, k] of mesh.triangles) {
    const a = mesh.positions[i], b = mesh.positions[j], c = mesh.positions[k];
    const ax = a.x - o.x, ay = a.y - o.y, az = a.z - o.z;
    const bx = b.x - o.x, by = b.y - o.y, bz = b.z - o.z;
    const cx = c.x - o.x, cy = c.y - o.y, cz = c.z - o.z;
    v += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
  }
  return Math.abs(v);
};

const root = new URL("../..", import.meta.url).pathname;
// ⚠ The CURVED fixtures. The box-shaped ones (a, f, j, k) were invariant even
// before the fix, so a suite of those would have reported this as healthy.
const CURVED = ["b.step", "c.step", "d.step", "e.step", "g.step", "h.step", "i.step"];

describe("T6 imports the same solid wherever the model sits", () => {
  for (const name of CURVED) {
    const src = readFileSync(join(root, "test/step/fixtures", name), "utf8");
    const base = importStep(src, tol());
    if (!base.ok) throw new Error(`${name}: ${base.refusal.key}`);
    const want = volumeOf(base.value.solids[0].mesh);

    for (const at of [1e6, 1e9]) {
      it(`${name} translated to ${at} encloses the same volume`, () => {
        const moved = importStep(translate(src, at), tol());
        expect(moved.ok, `${name} at ${at} refused`).toBe(true);
        if (!moved.ok) throw new Error(moved.refusal.key);

        const mesh = moved.value.solids[0]?.mesh;
        // ⚠ Asserted separately and FIRST: a mesh with no triangles is the
        // failure that wore the shape of a success. `toBeCloseTo` on a volume
        // of zero against a volume of zero would have passed it.
        expect(mesh, `${name} at ${at}: no solid at all`).toBeDefined();
        expect(mesh.triangles.length, `${name} at ${at}: a solid with no mesh`).toBeGreaterThan(0);

        /**
         * ⚠ 1e-3 relative, and that is not slack — it is the tessellation
         * tolerance's own accuracy. Refinement at 0.05 makes different but
         * equally valid choices at different offsets (h.step: 5180 triangles
         * against 5270), and T6 measures the mesh's volume error at 0.78% for
         * τ=0.05 anyway. Asserting tighter would be asserting something
         * tessellation never promised.
         */
        expect(Math.abs(volumeOf(mesh) - want) / want, `${name} at ${at}`).toBeLessThan(1e-3);
      });
    }
  }

  it("⚠ the report says when the coordinates could not carry the tolerance asked for", () => {
    const src = readFileSync(join(root, "test/step/fixtures", "i.step"), "utf8");
    const near = importStep(src, tol());
    const far = importStep(translate(src, 1e9), tol());
    expect(near.ok && far.ok).toBe(true);
    if (!near.ok || !far.ok) throw new Error("unreachable");
    // At the origin the request is representable and nothing is said.
    expect(near.value.report.representationFloor).toBeNull();
    // At 1e9 it is not, and the report names the floor rather than staying quiet.
    expect(far.value.report.representationFloor).toBeGreaterThan(1e-7);
    expect(far.value.report.tolerance.modelling).toBeGreaterThan(1e-7);
  });
});
