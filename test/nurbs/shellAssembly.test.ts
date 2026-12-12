import { describe, expect, it } from "vitest";

import { type Vec3 } from "../../src/core/vec";
import { shell } from "../../src/nurbs/shell";
import { cutAndMesh, merge } from "./cutCone";

/**
 * ⚠⚠⚠ **Two independently meshed faces, assembled — the thing every piece built
 * today was for.**
 *
 * A cone patch cut by a plane gives two trimmed regions. Each is meshed on its
 * own, with no knowledge of the other, and they are merged into one vertex array
 * by **exact** position equality. `shell.ts` says merging is deliberately left to
 * the caller because *"merging by proximity is a tolerance judgement of the kind
 * this repository has spent a long time learning to distrust"* — exact identity
 * is available here only because the boundary samples are shared rather than
 * re-derived on each side.
 *
 * The measurement that matters is EDGE PARITY. In a manifold surface every
 * interior edge is used by exactly two triangles; an edge used once is a
 * boundary, and an edge used once *anywhere but the boundary* is a crack.
 *
 * ⚠⚠⚠ **What this does NOT exercise, said plainly so the result is not trusted
 * for the wrong reason: the `shared` weld in `trimmedMesh` is not used here, and
 * turning it on changes nothing.** The two regions meet along the traced cut
 * curve, and the tracer has already sampled that curve far more finely than any
 * tessellation tolerance requires — so `sampleEdge` never subdivides those
 * edges, both sides emit exactly the shared curve points, and they agree
 * bit-for-bit for free. Measured: identical vertex counts and identical parity
 * with the weld applied and without.
 *
 * ⚠ The weld earns its keep on a different seam — two faces on DIFFERENT patches
 * sharing a join RIM, where the shared edge is one long boundary walk that does
 * subdivide, and where the two sides' walk endpoints come from separate Newton
 * solves a few ulps apart. `test/nurbs/weld.test.ts` covers that. This file
 * covers the assembly.
 */
/**
 * ⚠ The cone, the cut and the exact merge live in `./cutCone` — `closedShell.test.ts`
 * caps the rims of *this* assembly, and two copies of the fixture would let the
 * two files silently stop talking about the same mesh.
 */

describe("⚠⚠⚠ two trimmed faces assembled", () => {
  const isRim = (p: Vec3) => Math.abs(p.z - 1) < 1e-9 || Math.abs(p.z - 5) < 1e-9;

  it("⚠⚠⚠ every open edge is on a rim — there are no cracks between the faces", () => {
    const { vertices, faces } = merge(cutAndMesh());
    const parity = new Map<string, number>();
    for (const f of faces) {
      const [a, b, c] = f.loop;
      for (const [x, y] of [[a, b], [b, c], [c, a]] as const) {
        const key = x < y ? `${x}:${y}` : `${y}:${x}`;
        parity.set(key, (parity.get(key) ?? 0) + 1);
      }
    }
    const open: string[] = [];
    let onRim = 0;
    for (const [key, n] of parity) {
      // ⚠ Three or more uses is not a crack but a worse thing — a non-manifold
      // edge — and it must be impossible, so it is asserted separately.
      expect(n, `edge ${key} used ${n} times`).toBeLessThanOrEqual(2);
      if (n !== 1) continue;
      const [a, b] = key.split(":").map(Number);
      if (isRim(vertices[a]) && isRim(vertices[b])) onRim++;
      else if (open.length < 5) open.push(`(${vertices[a].z.toFixed(6)}, ${vertices[b].z.toFixed(6)})`);
    }
    /**
     * ⚠⚠ The assertion, and the reason it is one-sided: any open edge away from
     * `z = 1` or `z = 5` is a place where the two faces failed to share a
     * vertex, which is exactly the crack the weld exists to prevent. There is no
     * tolerance here — a vertex is shared or it is not.
     */
    expect(open, `${open.length} open edges away from the rims`).toEqual([]);
    // ⚠ Vacuity, both ways: the rims must be open, and there must be a lot of
    // shared interior. A single merged blob would pass the assertion above.
    expect(onRim, "the two rims must be open").toBeGreaterThan(100);
    expect(parity.size - onRim, "the faces must share a large interior").toBeGreaterThan(1000);
  }, 120_000);

  /**
   * ⚠⚠ Swept, because crack-free at ONE tolerance is a weaker claim than it
   * looks: the sampling density, and therefore which edges get subdivided,
   * changes with the tolerance. Measured across the range, cracks stay at zero
   * while the open-rim count grows 72 → 192 → 382 → 766 as the rims are sampled
   * more finely — which is the control that says the sweep is doing anything.
   */
  it("⚠⚠ no cracks at any tolerance, while the rims resolve", () => {
    const seen: string[] = [];
    let lastRim = 0;
    for (const tess of [2e-2, 4e-3, 1e-3]) {
      const { vertices, faces } = merge(cutAndMesh(tess));
      const parity = new Map<string, number>();
      for (const f of faces) {
        const [a, b, c] = f.loop;
        for (const [x, y] of [[a, b], [b, c], [c, a]] as const) {
          const key = x < y ? `${x}:${y}` : `${y}:${x}`;
          parity.set(key, (parity.get(key) ?? 0) + 1);
        }
      }
      let onRim = 0;
      let cracks = 0;
      for (const [key, n] of parity) {
        if (n !== 1) continue;
        const [a, b] = key.split(":").map(Number);
        if (isRim(vertices[a]) && isRim(vertices[b])) onRim++;
        else cracks++;
      }
      seen.push(`τ=${tess}: rim=${onRim} cracks=${cracks}`);
      expect(cracks, `τ=${tess} produced ${cracks} cracks`).toBe(0);
      expect(onRim, `τ=${tess} must resolve the rims more finely than ${lastRim}`).toBeGreaterThan(
        lastRim,
      );
      lastRim = onRim;
    }
    expect(seen).toHaveLength(3);
  }, 300_000);

  it("⚠⚠ shell() refuses it as OPEN, naming an edge — which is the correct answer", () => {
    const { vertices, faces } = merge(cutAndMesh());
    const s = shell(vertices, faces);
    /**
     * ⚠ A cone patch cut in two is a tube: the union of both regions still has
     * two rims, so it is not a closed shell and `shell()` is right to say so.
     * Asserted rather than skipped, because "it refuses" and "it refuses FOR THE
     * RIGHT REASON" are different claims, and only the second says the assembly
     * reached `shell()` intact.
     */
    expect(s.ok).toBe(false);
    if (s.ok) return;
    expect(s.refusal.key).toBe("geometry.refuse.shellEdgeNotShared");
  }, 120_000);
});
