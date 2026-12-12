import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { parseStepFile } from "../../src/step/parse";
import { readContext } from "../../src/step/context";
import { meshFace } from "../../src/step/face";
import { readSurface, distanceToSurface } from "../../src/step/surface";
import { instancesOf, recordNamed, refAt } from "../../src/step/model";
import { tolerance } from "../../src/core/tolerance";
import { v3 } from "../../src/core/vec";
import manifest from "./fixtures/manifest.json";

/**
 * ⚠⚠⚠ **`metRequestedTolerance` means the mesh is within the tolerance, checked
 * by someone other than the measure that decided it.**
 *
 * `refineFace` judges a triangle by a handful of samples. Until 2026-09-23 they
 * were the centroid and the three edge midpoints, and the worst point of a flat
 * triangle is usually neither: 5 analytic faces across fixtures and corpus
 * were over 5e-2, and 19 over 5e-3, while the report said met. At the parent
 * commit this test fails three cases: `nist-ftc-06-inch` at both tolerances
 * and `c.step` at 5e-3.
 *
 * This checks every triangle of every analytic face at 45 points (a
 * barycentric grid of step 1/8) against the EXACT distance, independent of
 * the samples refinement uses.
 */
const GRID: [number, number, number][] = [];
for (let i = 0; i <= 8; i++) for (let j = 0; j <= 8 - i; j++) GRID.push([i / 8, j / 8, (8 - i - j) / 8]);

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

describe("⚠⚠⚠ a face reported within tolerance IS within it", () => {
  const files = [...manifest.fixtures.map((f) => f.file), "nist-ftc-06-inch.stp"];
  for (const tess of [5e-2, 5e-3]) {
    it.each(files)(`%s at ${tess}`, (name) => {
      const file = parseStepFile(fixture(name));
      if (!file.ok) return;
      const t = tolerance(1e-7, tess);
      if (!t.ok) throw new Error("tolerance");
      const ctx = readContext(file.value, t.value);
      if (!ctx.ok) return;
      for (const face of instancesOf(file.value, "ADVANCED_FACE")) {
        const rec = recordNamed(face, "ADVANCED_FACE");
        const sid = rec === null ? null : refAt(face, rec, 2);
        if (!sid?.ok) continue;
        const surface = readSurface(file.value, sid.value, ctx.value);
        if (!surface.ok || distanceToSurface(surface.value, v3(0, 0, 0)) === null) continue;
        const meshed = meshFace(file.value, face.id, ctx.value);
        if (!meshed.ok || meshed.value.worstDeviation > ctx.value.tolerance.tessellation) continue;
        const P = meshed.value.mesh.positions;
        let worst = 0;
        for (const [a, b, c] of meshed.value.mesh.triangles) {
          for (const [x, y, z] of GRID) {
            const q = v3(
              x * P[a].x + y * P[b].x + z * P[c].x,
              x * P[a].y + y * P[b].y + z * P[c].y,
              x * P[a].z + y * P[b].z + z * P[c].z,
            );
            worst = Math.max(worst, distanceToSurface(surface.value, q)!);
          }
        }
        expect(worst, `${name} face #${face.id}`).toBeLessThanOrEqual(ctx.value.tolerance.tessellation);
      }
    });
  }
});
