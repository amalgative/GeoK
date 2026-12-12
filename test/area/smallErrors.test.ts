import { describe, expect, it } from "vitest";

import { loopArea, type Area } from "../../src/area/area";
import { areaBoolean } from "../../src/area/boolean";
import { edgeFromBulge } from "../../src/area/bulge";
import { tolerance } from "../../src/core/tolerance";
import { v2 } from "../../src/core/vec";

const tol = () => {
  const t = tolerance(1e-9, 0.01);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

const mk = (p: readonly number[]): Area => {
  const n = p.length / 3;
  const edges = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    edges.push(
      edgeFromBulge(v2(p[i * 3], p[i * 3 + 1]), v2(p[j * 3], p[j * 3 + 1]), p[i * 3 + 2] as never, 1e-9),
    );
  }
  return { outer: { edges }, holes: [] };
};

const measure = (areas: readonly Area[]): number =>
  areas.reduce(
    (s, a) => s + Math.abs(loopArea(a.outer)) - a.holes.reduce((h, x) => h + Math.abs(loopArea(x)), 0),
    0,
  );

/**
 * ⚠⚠ **An instrument for SMALL errors, which is the gap an earlier report named
 * about itself.**
 *
 * > *We found the bugs our instruments were shaped to find. Every defect caught
 * > returned zero, flipped a sign, or was out by more than 10% — large enough to
 * > survive being formatted for display. There is no evidence at all about 1%
 * > errors, and the tools that would find them are not the tools built today.*
 *
 * A 1% error is the dangerous size: too small to look wrong on screen, big
 * enough to be built. Nothing here could have caught one, because every check
 * compared against an oracle at a tolerance chosen to accommodate the oracle.
 *
 * **Inclusion–exclusion is exact and needs no oracle at all:**
 *
 *     area(A ∪ B) + area(A ∩ B) = area(A) + area(B)
 *
 * It is an identity, not an approximation, so the residual is pure arithmetic
 * noise — and any error in splitting, classification, winding or measurement
 * breaks it. It runs over randomly generated pairs, so it is not a fixture set
 * with an axis pinned.
 *
 * ⚠⚠ **The test reports its own RESOLUTION rather than only passing.** An
 * instrument that says "ok" tells you nothing about what it could have missed;
 * one that says "the worst residual I saw was 1.5e-11" tells you exactly which
 * errors it would and would not have found. Measured over 400 random pairs at
 * each configuration:
 *
 *     straight edges, at the origin      4.0e-16
 *     straight edges, at 1e6             4.0e-16   ← localisation holds
 *     arcs, at the origin                1.6e-13
 *     arcs, at 1e3                       7.4e-13
 *     arcs, at 1e6                       1.5e-11   ← 100x worse than at zero
 *
 * ⚠ So the honest claim is: **a 1% error in an area boolean would be caught by
 * nine orders of magnitude**, and the arc path is measurably worse far from the
 * origin without being anywhere near wrong. That degradation is real and is
 * recorded here rather than discovered later — it is the same axis that made
 * `loopArea` return zero, showing up as a much smaller effect now that the
 * computation is localised.
 *
 * ⚠ The bounds asserted are ~30x the observed worst, so a genuine regression
 * fails and arithmetic weather does not.
 */
describe("⚠⚠ small errors: inclusion–exclusion, which is exact", () => {
  /** Deterministic, so a failure reproduces. */
  const generator = (seed: number) => () =>
    ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

  function sweep(at: number, curved: boolean): { worst: number; tested: number; refused: number } {
    const rnd = generator(987654321);
    let worst = 0;
    let tested = 0;
    let refused = 0;
    for (let t = 0; t < 400; t++) {
      const s = 1 + rnd() * 20;
      const b = curved ? (rnd() - 0.5) * 1.2 : 0;
      const A = mk([at, at, b, at + s, at, 0, at + s, at + s, b, at, at + s, 0]);
      const dx = (rnd() - 0.5) * 2 * s;
      const dy = (rnd() - 0.5) * 2 * s;
      const s2 = 1 + rnd() * 20;
      const b2 = curved ? (rnd() - 0.5) * 1.2 : 0;
      const B = mk([
        at + dx, at + dy, b2,
        at + dx + s2, at + dy, 0,
        at + dx + s2, at + dy + s2, b2,
        at + dx, at + dy + s2, 0,
      ]);
      const union = areaBoolean(A, B, "union", tol());
      const meet = areaBoolean(A, B, "intersect", tol());
      // ⚠ A refusal is not a failure here — a generated pair may be degenerate,
      // and refusing is the correct answer. It IS counted, so that a change
      // which quietly starts refusing everything cannot pass as a clean sweep.
      if (!union.ok || !meet.ok) {
        refused++;
        continue;
      }
      tested++;
      const combined = measure(union.value) + measure(meet.value);
      const separate = Math.abs(loopArea(A.outer)) + Math.abs(loopArea(B.outer));
      worst = Math.max(worst, Math.abs(combined - separate) / Math.max(separate, 1e-300));
    }
    return { worst, tested, refused };
  }

  const CASES: [string, number, boolean, number][] = [
    ["straight edges at the origin", 0, false, 1e-14],
    ["straight edges at 1e6", 1e6, false, 1e-14],
    ["arcs at the origin", 0, true, 5e-12],
    ["arcs at 1e3", 1e3, true, 2e-11],
    ["arcs at 1e6", 1e6, true, 5e-10],
  ];

  for (const [name, at, curved, bound] of CASES) {
    it(`${name} — the identity holds to ${bound.toExponential(0)}`, () => {
      const { worst, tested, refused } = sweep(at, curved);
      // ⚠ Most pairs must actually be measured, or the sweep proves nothing.
      /**
       * ⚠⚠ **Exact at 400, which is the whole population — so this now asserts
       * what the message always claimed: NOTHING was refused.**
       *
       * `> 300` let a quarter of the 400 refuse silently while the test still
       * read as passing, and the failure message would have reported it to
       * nobody.
       */
      expect(tested, `${refused} of 400 refused`).toBe(400);
      expect(worst, `worst relative residual over ${tested} pairs`).toBeLessThan(bound);
    }, 60_000);
  }

  /**
   * ⚠⚠ The claim the whole file exists to support, asserted rather than implied:
   * a 1% error cannot hide in here. If this ever fails while the cases above
   * pass, the instrument has lost its resolution and the bounds above are
   * measuring noise rather than correctness.
   */
  it("⚠⚠ a 1% error would be caught by more than eight orders of magnitude", () => {
    const { worst } = sweep(1e6, true);
    /**
     * ⚠ The worst configuration, not the best — arcs at 1e6. Quoting the margin
     * from the straight-edge case at the origin would be true and useless: it
     * is the weakest resolution that bounds what this instrument can miss.
     */
    expect(worst, "the noise floor at the worst configuration").toBeLessThan(1e-10);
    expect(0.01 / worst, "orders of magnitude between our noise and a 1% error").toBeGreaterThan(1e8);
  }, 60_000);
});

/**
 * ⚠⚠ **`RESOLVABLE = 50` measured on both sides, because a threshold with a
 * measured failure on one side and nothing on the other is half an argument.**
 *
 * The standard comes from `Number.EPSILON * 8`, which is the best-supported
 * number in this repository — not because 8 was derived but because the gap it
 * must sit in was measured above and below. This does the same for the area
 * boolean's feature floor.
 *
 * ⚠ The previous claim about this constant was WRONG. The thresholds notes said
 * a real loop sat at 47.5× and the margin was 5%. That figure is real and
 * belongs to `strayVertex`'s `> 50` on longest-over-median edge — **a different
 * constant with the same value**, in a test harness, measuring a different
 * quantity. The true margin over real data is **25×**.
 */
describe("⚠ the area feature floor, measured above and below", () => {
  const TM = 1e-9;
  const at = (k: number) => {
    const s = k * TM;
    const t = tolerance(TM, 0.01);
    if (!t.ok) throw new Error("tolerance");
    const A = mk([0, 0, 0, s, 0, 0, s, s, 0, 0, s, 0]);
    const B = mk([s / 2, s / 2, 0, s * 1.5, s / 2, 0, s * 1.5, s * 1.5, 0, s / 2, s * 1.5, 0]);
    return { r: areaBoolean(A, B, "union", t.value), want: 1.75 * s * s };
  };

  /**
   * ⚠⚠ The lower side. With the guard removed these return `ok: true` with four
   * to six areas and **100% error** — a successful result enclosing nothing.
   * With it in place they refuse by name, which is the whole point of the
   * constant and the only thing that makes the band safe.
   */
  for (const k of [2, 5, 10, 20, 40, 49]) {
    it(`⚠ a feature ${k}× the tolerance is refused rather than measured`, () => {
      const { r } = at(k);
      expect(r.ok, `${k}× must not return a number`).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.areaFeatureBelowTolerance");
    });
  }

  /**
   * ⚠ The upper side, and the control. Immediately above the threshold the
   * answer is not merely accepted — it is EXACT. A test asserting only that the
   * band below refuses would pass against a guard that refuses everything.
   */
  for (const k of [50, 60, 100, 1000]) {
    it(`a feature ${k}× the tolerance is measured, and correctly`, () => {
      const { r, want } = at(k);
      expect(r.ok, r.ok ? "" : r.refusal.key).toBe(true);
      if (!r.ok) return;
      const got = r.value.reduce((x, a) => x + Math.abs(loopArea(a.outer)), 0);
      expect(Math.abs(got / want - 1), `${k}×`).toBeLessThan(1e-9);
    });
  }
});
