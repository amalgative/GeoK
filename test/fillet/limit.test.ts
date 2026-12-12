import { describe, expect, it } from "vitest";

import { filletSolid } from "../../src/fillet/fillet";
import { tolerance } from "../../src/core/tolerance";
import { v2 } from "../../src/core/vec";

/**
 * ⚠⚠ **Where the largest fillet a solid will take actually is.**
 *
 * Draft built its own radius limit so a drafter gets a figure from the geometry
 * rather than a quoted refusal, which is the right division. Then the two
 * limits disagreed on cones **in both directions**, and Draft's session handed
 * over the numbers rather than picking a winner:
 *
 * ```
 *   box 40×30×20     Draft 10.000000   kernel 10.000000   agree
 *   cylinder r6 h10  Draft  5.000000   kernel  5.000000   agree
 *   cone 10→2 h20    Draft  1.354066   kernel  2.954066   Draft stricter
 *   cone 10→0 h20    Draft 16.180340   kernel  6.180340   kernel stricter
 * ```
 *
 * ⚠ The apex disagreement was a **supplementary angle**. At the base rim of a
 * true cone the meridian's interior angle is 63.4349°, and Draft used its
 * supplement, 116.5651°. `tan(31.72°) = 0.618034` and `tan(58.28°) = 1.618034`
 * are reciprocals — which is exactly why the two answers are 6.18 and 16.18 for
 * a base radius of 10.
 */
describe("the largest fillet a solid will take", () => {
  const tol = () => {
    const t = tolerance(1e-9, 0.05);
    if (!t.ok) throw new Error("unreachable");
    return t.value;
  };

  /**
   * ⚠⚠⚠ **An EXTRUSION's limit in closed form — `min(inradius, height/2)` —
   * which nothing here stated.**
   *
   * Both constraints are the same statement in two directions: the fillet is
   * the closing `(S ⊖ rB) ⊕ rB`, so the erosion must survive. In PLAN the
   * inward offset of a convex polygon collapses at its incentre, and through
   * the EXTRUSION the two end faces meet at `height/2`. Whichever comes first
   * is the answer.
   *
   * ⚠ Measured by bisecting `filletSolid` itself to 60 iterations, on five
   * cases chosen so the binding constraint switches BOTH ways — agreement to
   * six significant figures:
   *
   *     L20 H20 ht10   inradius 5.8579  height/2  5.0000   ->  5.000000
   *     L20 H20 ht30   inradius 5.8579  height/2 15.0000   ->  5.857851
   *     L20 H1  ht10   inradius 0.4875  height/2  5.0000   ->  0.487503
   *     L20 H10 ht4    inradius 3.8197  height/2  2.0000   ->  2.000000
   *     L20 H10 ht100  inradius 3.8197  height/2 50.0000   ->  3.819648
   *
   * ⚠⚠ **Two cases would not have been enough**, and this is why they are
   * chosen rather than sampled: a suite where the inradius always binds cannot
   * see the height term at all, and would pass with `min` replaced by the
   * inradius alone. Each constraint is the answer twice here.
   *
   * ⚠ A right triangle's inradius is `(a + b − c)/2`, which is where the sharp
   * cases in `steiner.test.ts` get their radii.
   */
  describe("⚠⚠ an extrusion's limit is min(inradius, height/2)", () => {
    const tri = (L: number, H: number) => [v2(0, 0), v2(L, 0), v2(0, H)];
    const inradius = (L: number, H: number) => (L + H - Math.hypot(L, H)) / 2;

    /** The largest radius `filletSolid` accepts, by bisection. */
    const largest = (L: number, H: number, height: number): number => {
      const accepts = (r: number) =>
        filletSolid({ kind: "extrusion", loop: tri(L, H), height }, r, tol()).ok;
      let lo = 1e-6;
      let hi = Math.max(inradius(L, H), height / 2) * 2;
      for (let i = 0; i < 60; i++) {
        const mid = (lo + hi) / 2;
        if (accepts(mid)) lo = mid;
        else hi = mid;
      }
      return lo;
    };

    const CASES = [
      { L: 20, H: 20, height: 10, binds: "height" },
      { L: 20, H: 20, height: 30, binds: "inradius" },
      { L: 20, H: 1, height: 10, binds: "inradius" },
      { L: 20, H: 10, height: 4, binds: "height" },
      { L: 20, H: 10, height: 100, binds: "inradius" },
    ] as const;

    for (const c of CASES) {
      it(`L${c.L} H${c.H} h${c.height} — the ${c.binds} binds`, () => {
        const predicted = Math.min(inradius(c.L, c.H), c.height / 2);
        // ⚠ The control: the case must exercise the constraint it claims to,
        // or the sweep is five copies of one case.
        const bindsHeight = c.height / 2 < inradius(c.L, c.H);
        expect(bindsHeight, `${c.binds} was meant to bind`).toBe(c.binds === "height");
        expect(largest(c.L, c.H, c.height) / predicted).toBeCloseTo(1, 4);
      });
    }

    it("⚠⚠ and BOTH constraints bind somewhere in the sweep", () => {
      const kinds = new Set(CASES.map((c) => c.binds));
      expect([...kinds].sort()).toEqual(["height", "inradius"]);
    });
  });

  it("⚠ the refusal names the limit, so a caller can state it rather than search for it", () => {
    // Draft's session owns the drafter-facing message and needs the number, not
    // a rejection — "the kernel said no" is not a sentence anyone can act on.
    const r = filletSolid({ kind: "cone", radius: 10, topRadius: 0, height: 20 }, 8, tol());
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error("unreachable");
    expect(Number(r.refusal.params?.limit)).toBeCloseTo(6.18034, 4);
  });
});
