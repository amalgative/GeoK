import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { filletBoxEdges, filletCylinderEdges, type BoxEdgeId } from "../../src/fillet/edge";

/**
 * **Does the solid actually have a fillet of radius `r`?**
 *
 * ⚠⚠ **Agreement with another implementation does not answer this.** Give both
 * implementations the same `r`, have both interpret it as something else in the
 * same way, and volume and area agree to machine precision on geometry that is
 * wrong. Such agreement is a statement that two implementations read the
 * REQUEST identically — which is worth having and is not the drafter's question.
 *
 * ⚠ **A fillet that is 0.98r will not mate with the part it was drawn for, and
 * it looks perfect.** Draft's PM asked whether the selected-edge tier carries the
 * equivalent of the primitive tier's Minkowski distance field. It did not.
 *
 * ## ⚠⚠ The independent route, and why it is not the closed form again
 *
 * A rolling ball of radius `r` in a convex corner defines membership directly.
 * Let `d1` and `d2` be the distances from a point to the two faces the edge
 * joins, measured INWARD. The corner block is `d1 < r, d2 < r`, and inside it the
 * material the ball cannot reach — the part that is cut away — is
 *
 *     (r − d1)² + (r − d2)² > r²
 *
 * That is a definition written in terms of `r` and nothing else. It shares no
 * line with `filletBoxEdges`, mentions no volume formula, and integrating it
 * numerically gives the removed material independently.
 *
 * ⚠ Sampling is restricted to the corner blocks, where the removed fraction is
 * `1 − π/4 ≈ 0.215` rather than the `0.007` it would be over the whole box.
 * **A 200× variance reduction for free**, and without it a 2% radius error sits
 * inside the noise instead of six standard deviations outside it.
 *
 * ⚠⚠ A point is counted for the LOWEST-INDEXED edge whose block contains it, so
 * blocks that overlap at a corner are partitioned rather than double-counted —
 * which means the vertex blends are measured too, by the same predicate, with no
 * separate case.
 */

const tol = () => {
  const t = tolerance(1e-9, 0.05);
  if (!t.ok) throw new Error("unreachable");
  return t.value;
};

/**
 * A fixed stream, so a failure is reproducible and a pass is not luck twice.
 *
 * ⚠⚠ **`mulberry32`, and the first version of this file used a plain LCG with
 * multiplier 1103515245 — which got the answer WRONG BY 23%.**
 *
 * That generator's consecutive triples fall on a small number of lattice planes
 * in 3D, the classic spectral failure. Sampling `(a, b, t)` from consecutive
 * draws put every point on one of those planes, and the fraction of them inside
 * a quarter disc is not the fraction of the SQUARE inside it. Measured `0.1654`
 * where the exact answer is `1 − π/4 = 0.2146`.
 *
 * ⚠ It was visible only because this test integrates a quantity whose closed
 * form is known — the check validated itself against a case whose answer was
 * already on the page. **A Monte Carlo test with a bad generator does not look
 * broken; it looks like a failing implementation**, and the implementation was
 * the first thing I suspected.
 */
function stream(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Box = { length: number; width: number; height: number };

/** The two faces an edge joins, as inward distances from a point. */
function inwardPair(id: BoxEdgeId, box: Box, x: number, y: number, z: number): [number, number] {
  const at = (axis: string, sign: string): number => {
    const v = axis === "x" ? x : axis === "y" ? y : z;
    const e = axis === "x" ? box.length : axis === "y" ? box.width : box.height;
    return sign === "+" ? e - v : v;
  };
  return [at(id[1], id[0]), at(id[3], id[2])];
}

/** ⚠ The rolling-ball predicate, in `r` alone. No volume, no area, no formula. */
const cutAway = (d1: number, d2: number, r: number): boolean =>
  d1 < r && d2 < r && (r - d1) ** 2 + (r - d2) ** 2 > r * r;

function removedByIntegration(
  box: Box,
  edges: readonly BoxEdgeId[],
  r: number,
  perEdge = 400_000,
): number {
  const rnd = stream(20260907);
  const along = (id: BoxEdgeId): number =>
    !id.includes("x") ? box.length : !id.includes("y") ? box.width : box.height;
  let removed = 0;
  for (const [index, id] of edges.entries()) {
    // The block this edge could cut: r × r across, the full length along.
    const L = along(id);
    const blockVolume = r * r * L;
    let hits = 0;
    for (let n = 0; n < perEdge; n++) {
      // A point inside this edge's own block, expressed in box coordinates.
      const a = rnd() * r;
      const b = rnd() * r;
      const t = rnd() * L;
      const axis = !id.includes("x") ? "x" : !id.includes("y") ? "y" : "z";
      const put = (which: string, sign: string, d: number): number => {
        const e = which === "x" ? box.length : which === "y" ? box.width : box.height;
        return sign === "+" ? e - d : d;
      };
      const coord: Record<string, number> = { x: 0, y: 0, z: 0 };
      coord[axis] = t;
      coord[id[1]] = put(id[1], id[0], a);
      coord[id[3]] = put(id[3], id[2], b);
      const [x, y, z] = [coord.x, coord.y, coord.z];

      // ⚠ Count it for the FIRST edge whose block holds it, so overlapping
      // blocks at a shared vertex partition instead of double-counting.
      let owner = -1;
      for (const [j, other] of edges.entries()) {
        const [e1, e2] = inwardPair(other, box, x, y, z);
        if (e1 < r && e2 < r) {
          owner = j;
          break;
        }
      }
      if (owner !== index) continue;

      // Removed if ANY selected edge's ball cuts it away.
      const gone = edges.some((other) => {
        const [e1, e2] = inwardPair(other, box, x, y, z);
        return cutAway(e1, e2, r);
      });
      if (gone) hits++;
    }
    removed += (hits / perEdge) * blockVolume;
  }
  return removed;
}

describe("⚠⚠ the fillet actually has the radius that was asked for", () => {
  describe("a box, by integrating the rolling-ball definition", () => {
    for (const [name, box, edges, r] of [
      ["one edge", { length: 20, width: 14, height: 9 }, ["+x+y"], 3],
      ["two parallel edges", { length: 20, width: 14, height: 9 }, ["+x+y", "-x-y"], 3],
      ["⚠ a corner — three edges and a vertex blend", { length: 20, width: 14, height: 9 }, ["+x+y", "+y+z", "+x+z"], 2],
      ["a small radius, where the linear terms dominate", { length: 20, width: 14, height: 9 }, ["+x+y"], 0.75],
    ] as const) {
      it(`${name}`, () => {
        const got = filletBoxEdges({ kind: "box", ...box }, edges as readonly BoxEdgeId[], r, tol());
        expect(got.ok, got.ok ? "" : got.refusal.key).toBe(true);
        if (!got.ok) return;
        const claimed = box.length * box.width * box.height - got.value.volume;
        const measured = removedByIntegration(box, edges as readonly BoxEdgeId[], r);
        // ⚠ 1.5% — Monte Carlo noise at 400k samples per edge, not a geometry
        // tolerance. A radius wrong by 2% moves the removed volume by ~4%.
        expect(Math.abs(measured - claimed) / claimed, `${measured} vs ${claimed}`).toBeLessThan(0.015);
      });
    }

    /**
     * ⚠⚠ **The test's own sensitivity, asserted.** A check that cannot fail is
     * worth nothing, and a Monte Carlo check that is merely noisy looks exactly
     * like one that passes. Integrating with a DELIBERATELY WRONG radius must
     * come out clearly outside the bound the honest case sits inside.
     */
    it("⚠⚠ and it would catch a 2% error — the check is shown to have teeth", () => {
      const box = { length: 20, width: 14, height: 9 };
      const got = filletBoxEdges({ kind: "box", ...box }, ["+x+y"], 3, tol());
      if (!got.ok) throw new Error(got.refusal.key);
      const claimed = box.length * box.width * box.height - got.value.volume;
      for (const wrong of [0.98 * 3, 1.02 * 3]) {
        const measured = removedByIntegration(box, ["+x+y"], wrong);
        expect(
          Math.abs(measured - claimed) / claimed,
          `a fillet of ${wrong} must NOT pass as one of 3`,
        ).toBeGreaterThan(0.015);
      }
    });
  });

  /**
   * A cylinder's rim, by the same predicate in `(ρ, z)`: the inward distances
   * are `R − ρ` from the side and the height from the cap.
   */
  describe("a cylinder's rim, by the same rolling-ball definition", () => {
    for (const [name, R, H, ids, r] of [
      ["one rim", 10, 20, ["+z"], 3],
      ["both rims", 10, 20, ["+z", "-z"], 3],
      ["a rim at nearly the cap radius", 10, 20, ["+z"], 9],
    ] as const) {
      it(name, () => {
        const got = filletCylinderEdges({ kind: "cylinder", radius: R, height: H }, ids as readonly ("+z" | "-z")[], r, tol());
        expect(got.ok, got.ok ? "" : got.refusal.key).toBe(true);
        if (!got.ok) return;
        const claimed = Math.PI * R * R * H - got.value.volume;

        const rnd = stream(776655);
        const N = 1_500_000;
        let hits = 0;
        // The sampling shell: the annulus ρ ∈ [R−r, R] over the full height,
        // whose volume is known exactly and owes nothing to the fillet formula.
        const shell = Math.PI * (R * R - (R - r) ** 2) * H;
        for (let n = 0; n < N; n++) {
          // ⚠ Area-uniform in the annulus: ρ = √(a + (b−a)·u), not a + (b−a)·u.
          // A linear draw over-samples the inner edge and biases the answer low.
          const inner = (R - r) ** 2;
          const rho = Math.sqrt(inner + rnd() * (R * R - inner));
          const z = rnd() * H;
          const dSide = R - rho;
          const gone = ids.some((id) => {
            const dCap = id === "+z" ? H - z : z;
            return cutAway(dSide, dCap, r);
          });
          if (gone) hits++;
        }
        const measured = (hits / N) * shell;
        expect(Math.abs(measured - claimed) / claimed, `${measured} vs ${claimed}`).toBeLessThan(0.015);
      });
    }
  });
});
