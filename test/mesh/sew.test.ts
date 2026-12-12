import { describe, expect, it } from "vitest";

import { sewShell } from "../../src/mesh/sew";
import { v3 } from "../../src/core/vec";
import type { Mesh } from "../../src/mesh/mesh";

/**
 * ⚠⚠⚠ The first code here that MOVES geometry. Everything above it measures.
 *
 * The rule it is built around: the budget is the caller's, always, and there
 * is no default. `shellDefects` reports how far apart the two halves of a seam
 * are; `ImportReport.statedUncertainty` reports what the file claims about its
 * own accuracy; whoever holds both decides. A library that picks the number is
 * how healing got its reputation.
 */

/** Two triangles sharing an edge, the second displaced by `d`. */
const seam = (d: number): Mesh => ({
  positions: [v3(0, 0, 0), v3(1, 0, 0), v3(0, 1, 0), v3(1, 0, d), v3(0, 0, d), v3(0, -1, d)],
  triangles: [
    [0, 1, 2] as const,
    [3, 4, 5] as const,
  ],
});

describe("⚠⚠ sewShell closes what the caller's budget covers, and no more", () => {
  it("⚠⚠⚠ a budget above the gap closes it; a budget below it does not", () => {
    const wide = sewShell(seam(1e-9), 1e-7);
    expect(wide.ok).toBe(true);
    if (!wide.ok) return;
    expect(wide.value.openBefore).toBeGreaterThan(wide.value.openAfter);
    expect(wide.value.merged).toBeGreaterThan(0);

    const narrow = sewShell(seam(1e-9), 1e-12);
    expect(narrow.ok).toBe(true);
    if (!narrow.ok) return;
    // Nothing merged, so nothing closed. The gap is still there to be found.
    expect(narrow.value.merged).toBe(0);
    expect(narrow.value.openAfter).toBe(narrow.value.openBefore);
  });

  it("⚠⚠⚠ a 5 mm gap is NOT closed by a rounding-sized budget", () => {
    // The case the whole design exists for. Closing this would be inventing
    // surface, and no amount of it being "the obvious repair" changes that.
    const r = sewShell(seam(5), 1e-7);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.merged).toBe(0);
    expect(r.value.remaining.length).toBeGreaterThan(0);
  });

  it("⚠ but it IS closed when the caller asks for a budget that covers it", () => {
    /**
     * Not a safety rail against the caller — a refusal to choose for them. A
     * gap two hundred thousand times the previous test's budget closes without
     * complaint, because this time someone asked for it.
     *
     * ⚠ My first version of this used a 5 mm gap and a budget of 6 on a 1 mm
     * fixture, and it refused — correctly, with `sewCollapsesTriangle`, since
     * a 6 mm budget swallows the triangles whole. The budget has to be read
     * against the MODEL's feature size, not against the gap alone, and that is
     * true for a caller as much as it was for me here.
     */
    const r = sewShell(seam(0.2), 0.3);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.merged).toBeGreaterThan(0);
    expect(r.value.openAfter).toBeLessThan(r.value.openBefore);
  });

  it("⚠ a budget of zero is legal and means 'weld only what is identical'", () => {
    const r = sewShell(seam(0), 0);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // The two triangles' shared corners have identical coordinates, so the
    // position array does shrink.
    expect(r.value.merged).toBeGreaterThan(0);
    /**
     * ⚠ And the open-edge count does NOT change, which surprised me into
     * checking. `openBefore` is measured against exact coordinate welding —
     * it has to be, or it would not be comparable to `openAfter` — so a
     * zero-budget sew has already been accounted for before it runs. It
     * compacts the array and closes nothing new, which is precisely what
     * "weld only what is identical" should mean.
     */
    expect(r.value.openAfter).toBe(r.value.openBefore);
  });

  it("⚠⚠ `remaining` is re-measured, not inferred from what was done", () => {
    // A caller that sews and does not re-ask has bought a watertight-LOOKING
    // body. The field exists so that is not the easy path.
    const r = sewShell(seam(1e-9), 1e-7);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const open = r.value.remaining.filter((d) => d.kind === "openEdge").length;
    expect(open).toBe(r.value.openAfter);
  });

  describe("⚠⚠⚠ and it refuses two repairs nobody asked for", () => {
    it("chaining — a run of near pairs is wider than any one pair", () => {
      /**
       * Three collinear points 1 apart. A budget of 1 joins 1-2 and 2-3, and
       * the group is 2 wide. Transitivity is how a weld walks across a feature,
       * and it is invisible unless the GROUP is measured after it forms.
       */
      const r = sewShell(
        { positions: [v3(0, 0, 0), v3(1, 0, 0), v3(2, 0, 0)], triangles: [[0, 1, 2] as const] },
        1,
      );
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.sewChainWiderThanBudget");
      // The measured width is reported, so the caller can pick a budget.
      expect(Number(r.refusal.params?.width)).toBeCloseTo(2, 12);
    });

    it("collapse — a budget larger than a real feature removes surface", () => {
      const r = sewShell(
        { positions: [v3(0, 0, 0), v3(0.1, 0, 0), v3(0, 10, 0)], triangles: [[0, 1, 2] as const] },
        0.5,
      );
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.sewCollapsesTriangle");
    });

    it("⚠ and nothing is moved when it refuses", () => {
      // Both refusals happen before any mesh is built, so there is no partial
      // repair to undo — the caller's mesh is untouched by construction.
      const mesh: Mesh = {
        positions: [v3(0, 0, 0), v3(1, 0, 0), v3(2, 0, 0)],
        triangles: [[0, 1, 2] as const],
      };
      const before = JSON.stringify(mesh);
      expect(sewShell(mesh, 1).ok).toBe(false);
      expect(JSON.stringify(mesh)).toBe(before);
    });

    it("⚠⚠ but a sliver that ARRIVED degenerate is not blamed on the budget", () => {
      /**
       * Found by a mutant: removing the "was it already degenerate?" guard left
       * every test green. Nothing here had a mesh that arrived with a collapsed
       * triangle in it — and without the guard such a mesh could not be sewn at
       * ANY budget, including zero, because the sliver it came with would be
       * counted as damage this function did.
       *
       * ⚠ Meshes do arrive like this. `unsharedEdgeCount` and `shellDefects`
       * both skip collapsed triangles rather than refusing, so being tolerant
       * of them is the established behaviour here, not a new allowance.
       */
      const withSliver: Mesh = {
        positions: [v3(0, 0, 0), v3(1, 0, 0), v3(0, 1, 0), v3(5, 5, 5)],
        triangles: [
          [0, 1, 2] as const,
          [3, 3, 3] as const, // degenerate on arrival
        ],
      };
      const r = sewShell(withSliver, 0);
      expect(r.ok, "a pre-existing sliver was blamed on the budget").toBe(true);
    });

    it("a budget that is not a usable distance", () => {
      for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
        const r = sewShell(seam(0), bad);
        expect(r.ok, String(bad)).toBe(false);
        if (!r.ok) expect(r.refusal.key).toBe("geometry.refuse.sewBudgetNotUsable");
      }
    });
  });
});
