import { existsSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { DRAFT_ROOT, draftSuffix } from "../draftCheckout";

import { kernelCurve, type DraftBSpline } from "../../src/adapters/draft";
import { tolerance } from "../../src/core/tolerance";
import { pointAtUnchecked, derivativesAtUnchecked } from "../../src/nurbs/evaluate";
import { domainOf } from "../../src/nurbs/curve";
import corpus from "./realSplines.json";
import { ORACLE_CASES, type OracleCase } from "../oracle/cases";

/**
 * ⚠⚠ **Can this kernel be the engine underneath Draft's `bspline.ts`?**
 *
 * One NURBS implementation rather than two diverging every
 * week both files are edited. The kernel-side obstacle was that the adapter
 * only ran OUTWARD: Draft could receive a kernel curve but could not hand its
 * own splines in. `kernelCurve` is that direction, and this is the evidence
 * that it produces the same geometry Draft's own evaluator does.
 *
 * ⚠ The corpus is REAL: 120 of 1,769 SPLINE entities from a real architectural drawing,
 * a working drawing. Sampled by spread — every seventh, plus the shortest and
 * the longest — rather than by convenience, because a fixture chosen for being
 * easy to reason about is how an axis gets pinned to a constant. All degree 3,
 * none rational, which is what that drawing contains and is worth saying so
 * nobody reads this as covering the rational path.
 *
 * ⚠⚠ It is CHECKED IN rather than read from a local directory of drawings.
 * That path exists on one machine, and a comparison that needs it silently
 * skips everywhere else — which is the 34-inert-tests shape, and this file
 * would be the fourth instance today.
 */

// ⚠ `DRAFT_ROOT` and the checkout's identity come from one module now — see
// `test/draftCheckout.ts` for the false regression that put them there.
const available = existsSync(DRAFT_ROOT);

interface BSplineModule {
  bsplinePointAt: (s: unknown, t: number) => { x: number; y: number } | null;
  bsplineDeriv: (s: unknown, t: number) => { x: number; y: number } | null;
}
const loadDraft = async (): Promise<BSplineModule> =>
  (await import(`${DRAFT_ROOT}/src/engine/geometry/bspline.ts`)) as unknown as BSplineModule;

const tol = () => {
  const t = tolerance(1e-9, 1e-3);
  if (!t.ok) throw new Error("unreachable");
  return t.value;
};

interface Packed { readonly d: number; readonly k: readonly number[]; readonly c: readonly number[] }
const unpack = (s: Packed): DraftBSpline => ({
  degree: s.d,
  knots: s.k,
  controls: Array.from({ length: s.c.length / 2 }, (_, i) => ({ x: s.c[i * 2], y: s.c[i * 2 + 1] })),
});

describe("this kernel as the engine under Draft's splines" + draftSuffix(), () => {
  const splines = (corpus.splines as Packed[]).map(unpack);

  it("⚠⚠ the corpus SPANS the knot domain — the axis the old sample pinned", () => {
    /**
     * ⚠⚠ The previous version of this fixture took every 7th spline and got
     * TWO distinct knot domains out of seventeen — because 1,705 of the 1,769
     * splines are 0..1, and a stride through a 96%-uniform population returns
     * a 96%-uniform sample. **Sampling by POSITION preserves the population's
     * bias.** Spanning an axis requires sampling BY that axis.
     *
     * ⚠ And I had written a note saying this corpus could not see the
     * parameterisation difference "because every spline has domain 0..1".
     * That was true of my SAMPLE and false of the file. Draft's session found
     * it. The axis was pinned by the sampling, not by the data — which is the
     * sharpest form of "a corpus of real files is still a fixture set".
     */
    expect(splines.length).toBeGreaterThan(30);
    expect(corpus.ofTotal).toBeGreaterThan(1500);
    expect(corpus.domains, "the sample must span every domain in the file").toBe(17);
    const spread = new Set(splines.map((s) => {
      const c = kernelCurve(s, tol());
      if (!c.ok) throw new Error(c.refusal.key);
      const [lo, hi] = domainOf(c.value);
      return `${lo}..${hi}`;
    }));
    expect(spread.size).toBeGreaterThan(10);
  });

  it("⚠⚠ every real spline is ACCEPTED — a refusal here is a curve Draft draws and this cannot", () => {
    const refused: string[] = [];
    for (const [i, s] of splines.entries()) {
      const c = kernelCurve(s, tol());
      if (!c.ok) refused.push(`#${i}: ${c.refusal.key}`);
    }
    // ⚠ Not "most". One refusal is one drawing that stops opening.
    expect(refused, `${refused.length} of ${splines.length} real splines refused`).toEqual([]);
  });

  /**
   * ⚠⚠ **RATIONAL AND NON-CUBIC — the two axes no drawing can supply.**
   *
   * Measured across every DXF on this machine: **10,194 splines, all degree 3,
   * not one rational.** That is a property of the population, not of the
   * sampling — no corpus drawn from real files will ever exercise the quotient
   * rule, however large it gets. Draft's session measured it first and I
   * confirmed it independently.
   *
   * ⚠ The kernel's own correctness here is NOT the gap: `test/oracle` already
   * checks these cases against geomdl, including `extreme-weights` at degree 3
   * and a degree-7 curve. What has never been checked is whether **Draft's
   * evaluator agrees with this one** on them — and it cannot be, from Draft's
   * data, at any effort.
   *
   * So the cases are the geomdl-verified ones, run through both engines. ⚠ A
   * disagreement here means one of the two is wrong about rational curves and
   * geomdl already says which.
   */
  it.skipIf(!available)("⚠⚠ agrees with Draft on RATIONAL and non-cubic splines — which no drawing contains", async () => {
    const { bsplinePointAt } = await loadDraft();
    let checked = 0;
    let rationalChecked = 0;
    let nonCubicChecked = 0;
    let worst = 0;
    let worstAt = "";

    for (const oc of ORACLE_CASES as readonly OracleCase[]) {
      // Draft's BSpline is planar; the oracle cases carry z and these are all 0.
      if (oc.controls.some((pt) => pt[2] !== 0)) continue;
      const spline: DraftBSpline = {
        degree: oc.degree,
        controls: oc.controls.map((pt) => ({ x: pt[0], y: pt[1] })),
        knots: oc.knots,
        ...(oc.weights === undefined ? {} : { weights: oc.weights }),
      };
      const c = kernelCurve(spline, tol());
      if (!c.ok) throw new Error(`${oc.name}: ${c.refusal.key}`);
      const isRational = oc.weights !== undefined && oc.weights.some((w) => w !== 1);

      const [lo, hi] = domainOf(c.value);
      for (const f of [0, 0.2, 0.5, 0.8, 1]) {
        const u = lo + (hi - lo) * f;
        const theirs = bsplinePointAt(spline, u);
        if (theirs === null) continue;
        const mine = pointAtUnchecked(c.value, u);
        const scale = Math.max(1, Math.hypot(theirs.x, theirs.y));
        const err = Math.hypot(mine.x - theirs.x, mine.y - theirs.y) / scale;
        if (err > worst) { worst = err; worstAt = `${oc.name} at ${f}`; }
        checked++;
        if (isRational) rationalChecked++;
        if (oc.degree !== 3) nonCubicChecked++;
      }
    }

    /**
     * ⚠ Counted separately, because "the comparison ran" is not the claim —
     * the claim is that it ran on the two things real data cannot provide. A
     * pass with rationalChecked at zero would be this file lying about its own
     * subject.
     */
    /**
     * ⚠⚠ **EXACT, not `toBeGreaterThan`, and the difference is not pedantry.**
     *
     * These bounds were 40 / 15 / 15 against actual values of **55 / 25 / 25** —
     * roughly a quarter of the coverage could vanish from `ORACLE_CASES` and
     * every one of them would still pass, silently. `ORACLE_CASES` is a fixed
     * list in this repository; it does not grow by accident, so an exact pin
     * costs nothing and forces whoever edits it to state what the coverage
     * became.
     *
     * ⚠ Measured 2026-09-06, after the genus incident, where an exact
     * non-vacuity count of 24 turned out to be a FINDING — the loose version
     * would have passed and said nothing.
     *
     * ⚠⚠ **55 -> 75 on 2026-09-07**, and the pin did exactly what it is for: it
     * failed, and stating what changed is the price of moving it. Four REAL
     * degree-3 curves from real drawings entered `ORACLE_CASES`, at five
     * samples each. **The rational and non-cubic subsets are deliberately
     * unchanged at 25 and 25** — real drawing data contains neither, so nothing
     * a person has drawn can ever raise those two, and a commit that appears to
     * raise them is measuring something other than what it thinks.
     */
    expect(checked, "the comparison did not run").toBe(75);
    expect(rationalChecked, "NO rational case was compared — the whole point of this test").toBe(25);
    expect(nonCubicChecked, "no non-cubic case was compared").toBe(25);
    expect(worst, `worst divergence ${worst.toExponential(2)} at ${worstAt} over ${checked} points`)
      .toBeLessThan(1e-11);
  });

  it.skipIf(!available)("⚠⚠ agrees with Draft's own evaluator on every real spline", async () => {
    const { bsplinePointAt } = await loadDraft();
    let checked = 0;
    let worst = 0;
    let worstAt = "";
    for (const [i, s] of splines.entries()) {
      const c = kernelCurve(s, tol());
      if (!c.ok) throw new Error(`#${i} ${c.refusal.key}`);
      const [lo, hi] = domainOf(c.value);
      for (const f of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) {
        const u = lo + (hi - lo) * f;
        const mine = pointAtUnchecked(c.value, u);
        /**
         * ⚠⚠ **The SAME parameter to both.** I had written that Draft
         * parameterises 0..1 and passed the fraction here — Draft's session
         * measured otherwise: `bsplinePointAt` searches the knot vector
         * directly and every caller maps in before calling it.
         *
         * The old corpus was all domain 0..1, where the fraction and the knot
         * value are the same number, so a wrong mapping agreed to 4e-16. On a
         * domain of 0..11 it puts a caller's 0.5 at 5.5.
         */
        const theirs = bsplinePointAt(s, u);
        if (theirs === null) continue;
        const scale = Math.max(1, Math.hypot(theirs.x, theirs.y));
        const err = Math.hypot(mine.x - theirs.x, mine.y - theirs.y) / scale;
        if (err > worst) { worst = err; worstAt = `#${i} at ${f}`; }
        checked++;
      }
    }
    // ⚠ A loop that ran zero times passes every assertion inside it — and a
    // loop that ran 251 times instead of 301 passes a `> 250` bound while
    // having quietly lost a sixth of its coverage. Exact, for the reason
    // recorded on the rational/non-cubic counts above.
    expect(checked, "the comparison did not run").toBe(301);
    expect(worst, `worst divergence ${worst.toExponential(2)} at ${worstAt} over ${checked} points`)
      .toBeLessThan(1e-12);
  });

  it.skipIf(!available)("⚠ and on the first derivative, which is what offset and fillet use", async () => {
    const { bsplineDeriv } = await loadDraft();
    let checked = 0;
    let worst = 0;
    for (const s of splines) {
      const c = kernelCurve(s, tol());
      if (!c.ok) continue;
      const [lo, hi] = domainOf(c.value);
      for (const f of [0.2, 0.5, 0.8]) {
        const u = lo + (hi - lo) * f;
        const theirs = bsplineDeriv(s, u);
        if (theirs === null) continue;
        const mine = derivativesAtUnchecked(c.value, u).first;
        /**
         * ⚠⚠ **NO chain-rule factor**, and I had one here.
         *
         * Both differentiate against the knot parameter, so there is nothing
         * to convert. The `k^n` factor I wrote — and was pleased with, and
         * warned Draft the corpus could not verify — was correcting for a
         * difference that does not exist. It was invisible on a 0..1 corpus
         * because k = 1.
         */
        const scaled = mine;
        const scale = Math.max(1, Math.hypot(theirs.x, theirs.y));
        worst = Math.max(worst, Math.hypot(scaled.x - theirs.x, scaled.y - theirs.y) / scale);
        checked++;
      }
    }
    // ⚠ Exact — see the rational/non-cubic counts above. Was `> 100` against 129.
    expect(checked).toBe(129);
    expect(worst, `worst first-derivative divergence ${worst.toExponential(2)}`).toBeLessThan(1e-10);
  });
});
