import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { parseStepFile } from "../../src/step/parse";
import { readContext } from "../../src/step/context";
import { meshFace, readFaceRings } from "../../src/step/face";
import { importStep } from "../../src/step/import";
import { weldToSolidMesh } from "../../src/mesh/csg";
import { shell, shellVolume } from "../../src/nurbs/shell";
import { tolerance } from "../../src/core/tolerance";

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const tol = () => {
  const t = tolerance(1e-7, 0.05);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/**
 * ⚠⚠ **A torus is not RULED in `v`, so a strip between its two rims is a chord
 * across the tube.**
 *
 * A cylinder and a cone are ruled: the straight line from a point on one rim to
 * the point opposite it lies in the surface, so a two-row strip is exact and no
 * interior rows are needed. On a torus the same line cuts through the tube, and
 * the error is the sagitta of the minor circle over the whole `v` span — which
 * refinement cannot fix, because the boundary is locked and there is nothing
 * interior to split until a row exists.
 *
 * ⚠ These six faces are the last of NIST's 144, and under all-or-nothing
 * acceptance they are what withholds the whole body. `dev/r` is the instrument,
 * not the face count: the cylinders were caught because their deviation was
 * 0.85–0.97 of their radius, a bimodality no face count could show.
 *
 * ⚠⚠ Written before the implementation and red at the moment of commitment.
 */
describe("⚠⚠ a toroidal band needs rows through the tube", () => {
  const FACES = [339, 340, 341, 365, 366, 367] as const;

  const parsed = () => {
    const file = parseStepFile(fixture("nist-ftc-06-inch.stp"));
    if (!file.ok) throw new Error("parse");
    const ctx = readContext(file.value, tol());
    if (!ctx.ok) throw new Error(ctx.refusal.key);
    return { file: file.value, ctx: ctx.value };
  };

  /**
   * ⚠⚠ **The control.** If these stopped being toroidal two-rim bands the
   * assertions below would be about something else entirely.
   */
  it("⚠⚠ the fixture really is six toroidal bands with two rims each", () => {
    const { file, ctx } = parsed();
    for (const id of FACES) {
      const rings = readFaceRings(file, id, ctx);
      expect(rings.ok, `#${id}`).toBe(true);
      if (!rings.ok) continue;
      expect(rings.value.surface.kind, `#${id}`).toBe("torus");
      expect(rings.value.rings.length, `#${id}`).toBe(2);
    }
  });

  it("⚠⚠ they mesh, inside the tolerance actually used", () => {
    const { file, ctx } = parsed();
    for (const id of FACES) {
      const m = meshFace(file, id, ctx);
      expect(m.ok, m.ok ? "" : `#${id}: ${m.refusal.key}`).toBe(true);
      if (!m.ok) continue;
      // ⚠ `ctx.tolerance` is in the FILE's units — `readContext` guarantees it.
      expect(m.value.worstDeviation, `#${id}`).toBeLessThanOrEqual(ctx.tolerance.tessellation);
    }
  });

  /**
   * ⚠ **Rows are added only where the surface CURVES in `v`.** A cylinder band
   * is ruled and must stay a two-row strip; adding rows to it would be triangles
   * bought for nothing, and would say the fix was about refinement rather than
   * about ruling.
   */
  it("⚠ and a cylindrical band gains no rows, because it is ruled", () => {
    const { file, ctx } = parsed();
    // #305: a two-rim cylindrical band, 34 points on each rim.
    const rings = readFaceRings(file, 305, ctx);
    const m = meshFace(file, 305, ctx);
    expect(rings.ok).toBe(true);
    expect(m.ok).toBe(true);
    if (!rings.ok || !m.ok) return;
    expect(rings.value.surface.kind).toBe("cylinder");
    const rimPoints = rings.value.rings.reduce((n, r) => n + r.uv.length, 0);
    // ⚠ Exactly the rim points and nothing else: no interior row was created.
    expect(m.value.mesh.positions.length).toBe(rimPoints);
  });

  /**
   * ⚠⚠ **The whole body, which is what the all-or-nothing ruling turns on.** With the six
   * meshing, NIST's part stops being withheld and arrives complete.
   */
  it("⚠⚠ NIST's 144-face part imports WHOLE", () => {
    const r = importStep(fixture("nist-ftc-06-inch.stp"), tol());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.report.facesMeshed).toBe(144);
    expect(r.value.report.facesRefused).toBe(0);
    expect(r.value.report.lost).not.toContain("step.lost.incompleteBodyWithheld");
    expect(r.value.solids[0].mesh.triangles.length).toBeGreaterThan(0);
  });
});

/**
 * ⚠⚠ **The part is a SOLID — closed, consistently oriented, and with a volume.**
 *
 * "Imports whole" and "is a solid" are different claims and today punished
 * treating them as one. At `5cfa96e` all 144 faces meshed, `unsharedEdgeCount`
 * reported **zero**, `closedShellsWithCracks` reported **zero** — and `shell()`
 * refused `shellFacesDisagree`. **The surface was closed as a GRAPH and not
 * consistently ORIENTED**, and every instrument in the import report said it was
 * fine.
 *
 * ⚠ The cause: `meshApexCap` wound its fan from the rim order, which matches the
 * grid convention (increasing `u`, then increasing `v`) only when the point it
 * closes on is at LARGER `v`. **A cone's apex is below its rim; a sphere's pole
 * is above.** So the two cone caps came out reversed and the two spherical caps
 * did not — 36 directed edges traversed the same way twice, every one of them
 * between an apex-cap cone and its neighbouring cylinder.
 *
 * ⚠⚠ **`unsharedEdgeCount` counts how many times an edge is USED, never which
 * way it is WALKED**, which is why it read zero throughout. A count of uses
 * cannot see an orientation fault, and this is the measurement that can.
 */
describe("⚠⚠ and the part is a SOLID, not merely closed", () => {
  const solid = () => {
    const r = importStep(fixture("nist-ftc-06-inch.stp"), tol());
    if (!r.ok) throw new Error(r.refusal.key);
    return r.value.solids[0];
  };

  it("⚠⚠ its shell builds — every edge walked once in each direction", () => {
    const m = weldToSolidMesh(solid().mesh);
    // ⚠ The control: a mesh this size, or the assertions below are about nothing.
    expect(m.triangles.length).toBeGreaterThan(16000);
    const s = shell(m.vertices, m.triangles.map((x) => ({ loop: [...x] })));
    expect(s.ok, s.ok ? "" : `shell refused ${s.refusal.key}`).toBe(true);
  });

  /**
   * ⚠ Genus 10 — a part with ten holes through it, which is what NIST's FTC-06
   * is. **An INTEGER genus is the invariant `shell()` proves and this asserts**:
   * a torus reported −56.5 this morning because `V` counted positions no face
   * referenced.
   */
  it("⚠ with a whole-number genus and a positive volume", () => {
    const m = weldToSolidMesh(solid().mesh);
    const s = shell(m.vertices, m.triangles.map((x) => ({ loop: [...x] })));
    expect(s.ok).toBe(true);
    if (!s.ok) return;
    expect(Number.isInteger(s.value.genus)).toBe(true);
    expect(s.value.euler).toBe(2 - 2 * s.value.genus);
    expect(s.value.genus).toBe(10);
    expect(shellVolume(s.value)).toBeGreaterThan(0);
  });

  /**
   * ⚠⚠ **The assertion `unsharedEdgeCount` cannot make.** Every edge must be
   * walked once in each direction, not merely used twice — and this is the check
   * that was missing while three separate instruments reported success.
   */
  it("⚠⚠ no directed edge is walked twice the same way", () => {
    const m = weldToSolidMesh(solid().mesh);
    const seen = new Map<string, number>();
    for (const [a, b, c] of m.triangles) {
      for (const [i, j] of [[a, b], [b, c], [c, a]] as const) {
        const k = `${i}>${j}`;
        seen.set(k, (seen.get(k) ?? 0) + 1);
      }
    }
    // ⚠ Non-vacuity on the instrument's own input, before its output is read.
    expect(seen.size).toBeGreaterThan(16000);
    expect([...seen.values()].filter((n) => n > 1).length).toBe(0);
  });
});
