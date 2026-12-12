import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { importStep } from "../../src/step/import";
import { tolerance } from "../../src/core/tolerance";
import type { Vec3 } from "../../src/core/vec";
import manifest from "./fixtures/manifest.json";

/**
 * Is the mesh WATERTIGHT?
 *
 * ⚠⚠ **This is the test the interior refinement most needs, and it did not
 * exist while that refinement was being designed.** A closed solid's surface
 * has every edge shared by exactly two triangles. A crack — a T-junction where
 * one face put a vertex its neighbour did not — shows up as an edge used once,
 * and shows up nowhere else: the volume barely moves, no face is refused, and
 * the picture looks right.
 *
 * The whole safety argument for `refineFace` is that it never splits a boundary
 * edge, because a face's boundary is shared vertex-for-vertex with the faces
 * across it. That argument is exactly what this measures. The two earlier
 * attempts at refinement — denser edges, and centroid insertion — were both
 * chosen for crack-freeness too, and neither was ever checked.
 *
 * ⚠ Matched by POSITION, not by index. Faces are meshed independently and
 * concatenated, so two faces meeting along an edge hold their own copies of its
 * vertices; they are equal because both sides tessellated the same 3D curve
 * over the same range with the same tolerance, which is the property under
 * test rather than an implementation detail to route around.
 */

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

/** A position, as a key. Exact: two faces should agree bit for bit, not nearly. */
const key = (p: Vec3): string => `${p.x},${p.y},${p.z}`;

/**
 * ⚠ **An open shell cannot be watertight, and asking whether it is gets a
 * meaningless "no" rather than a useful answer.** It has a boundary; its
 * boundary edges belong to exactly one triangle, by definition. So the test
 * splits: a closed solid must have every edge used twice, and an open shell
 * must be MANIFOLD (no edge used three or more times, which is a fold) with its
 * once-used edges forming closed LOOPS — every boundary vertex of even degree.
 *
 * ⚠⚠ **The shell's check is weaker than the solid's, and it is worth being
 * plain about how.** Even-degree boundary vertices catch a fold and catch a
 * boundary that stops in mid-air, but a crack whose two lips happen to close up
 * into a loop of their own would pass. The closed-solid check has no such gap,
 * which is one more reason a body that could be closed should arrive closed.
 */
describe("every closed solid meshes watertight", () => {
  const rows: string[] = [];

  for (const entry of manifest.fixtures) {
    it(`${entry.name}`, () => {
      const t = tolerance(1e-7, 0.05);
      if (!t.ok) throw new Error("unreachable");
      const imported = importStep(fixture(entry.file), t.value);
      if (!imported.ok) throw new Error(imported.refusal.key);

      for (const solid of imported.value.solids) {
        const uses = new Map<string, number>();
        for (const [a, b, c] of solid.mesh.triangles) {
          for (const [i, j] of [[a, b], [b, c], [c, a]] as const) {
            const ends = [key(solid.mesh.positions[i]), key(solid.mesh.positions[j])].sort();
            const edge = `${ends[0]}|${ends[1]}`;
            uses.set(edge, (uses.get(edge) ?? 0) + 1);
          }
        }

        const open = [...uses.values()].filter((n) => n !== 2).length;
        const kind = solid.closed ? "solid" : "shell";
        rows.push(
          `  ${entry.name.padEnd(17)} ${kind} #${solid.id}  ${uses.size} edges, ${open} not shared by exactly two triangles`,
        );

        if (solid.closed) {
          expect(
            open,
            `${entry.name} solid #${solid.id}: ${open} of ${uses.size} edges are cracks or folds`,
          ).toBe(0);
          continue;
        }

        const folds = [...uses.values()].filter((n) => n > 2).length;
        expect(folds, `${entry.name} shell #${solid.id}: ${folds} edges used by 3+ triangles`).toBe(
          0,
        );

        // The once-used edges are the shell's boundary; they must close up.
        const degree = new Map<string, number>();
        for (const [edge, n] of uses) {
          if (n !== 1) continue;
          for (const end of edge.split("|")) degree.set(end, (degree.get(end) ?? 0) + 1);
        }
        const dangling = [...degree.values()].filter((n) => n % 2 !== 0).length;
        expect(
          dangling,
          `${entry.name} shell #${solid.id}: ${dangling} boundary vertices of odd degree`,
        ).toBe(0);
        expect(degree.size, `${entry.name} shell #${solid.id} must have a boundary`).toBeGreaterThan(
          0,
        );
      }
    });
  }

  it("reports the edge counts", () => {
    console.log(`watertightness, by solid:\n${rows.join("\n")}`);
    expect(rows.length).toBeGreaterThanOrEqual(manifest.fixtures.length);
  });
});

/**
 * ⚠⚠ **No triangle has two coincident corners.** Such a triangle has no area
 * and counts the edge beside it twice. Until 2026-09-23, `nist-ftc-06-inch.stp`
 * carried 200 of them on six torus band faces, and an exact-coordinate edge
 * count read 188 edges as used more than twice in a closed solid. `buildFace`
 * now drops them on every route.
 *
 * ⚠ The file is outside the manifest, so it is named here as well.
 */
describe("⚠⚠ no triangle has two coincident corners", () => {
  const files = [...manifest.fixtures.map((f) => f.file), "nist-ftc-06-inch.stp"];
  it.each(files)("%s", (file) => {
    const t = tolerance(1e-7, 0.05);
    if (!t.ok) throw new Error("unreachable");
    const imported = importStep(fixture(file), t.value);
    if (!imported.ok) return;
    for (const solid of imported.value.solids) {
      const P = solid.mesh.positions;
      const collapsed = solid.mesh.triangles.filter(
        ([a, b, c]) => key(P[a]) === key(P[b]) || key(P[b]) === key(P[c]) || key(P[c]) === key(P[a]),
      ).length;
      expect(collapsed, `solid #${solid.id}`).toBe(0);
    }
  });

  it("⚠⚠ nist-ftc-06-inch: closed, and no edge used more than twice", () => {
    /**
     * ⚠ 188 before 2026-09-23. The last 4 collapsed triangles were made by the
     * inch-to-millimetre scaling, after meshing had already removed the rest;
     * `withoutCollapsed` in `import.ts` removes those. My first reading of the
     * last few as collinear T-junction stitches was wrong: I saw zero area and
     * did not check that the corners were distinct.
     */
    const t = tolerance(1e-7, 0.05);
    if (!t.ok) throw new Error("unreachable");
    const imported = importStep(fixture("nist-ftc-06-inch.stp"), t.value);
    if (!imported.ok) throw new Error(imported.refusal.key);
    const uses = new Map<string, number>();
    let open = 0;
    for (const solid of imported.value.solids) {
      const P = solid.mesh.positions;
      for (const [a, b, c] of solid.mesh.triangles) {
        for (const [x, y] of [[a, b], [b, c], [c, a]]) {
          const kx = key(P[x]);
          const ky = key(P[y]);
          const e = kx < ky ? `${kx}|${ky}` : `${ky}|${kx}`;
          uses.set(e, (uses.get(e) ?? 0) + 1);
        }
      }
    }
    for (const n of uses.values()) if (n === 1) open++;
    expect(open).toBe(0);
    expect([...uses.values()].filter((n) => n > 2).length).toBe(0);
  });
});
