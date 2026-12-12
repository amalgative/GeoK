import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { importStep } from "../../src/step/import";

const DIR = join(import.meta.dirname, "fixtures");

const tol = (tessellation: number) => {
  const t = tolerance(1e-9, tessellation);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/**
 * ⚠⚠ **A field that has never once been non-zero, pinned so that the day it is,
 * somebody sees it.**
 *
 * `facesBoundaryLimited` counts faces where refinement stopped because nothing
 * was left it was allowed to split. It distinguishes two causes of one symptom
 * that need opposite responses: a boundary-limited face will NOT improve if the
 * caller asks for a finer tolerance, and an iteration-capped one will.
 *
 * ⚠ It is inert. Every fixture at four tolerances: **0 of 76 imports**,
 * including the ONE that missed the requested tolerance — and it missed for the
 * other reason, which is exactly the distinction this field exists to draw. It
 * has never had to draw it.
 *
 * ⚠⚠ Corrected 2026-09-18. This paragraph said **44**, the test title beside it
 * said **68**, and the assertion the two were describing said **76** — three
 * numbers for one quantity, none of them read by anything. The counts are now
 * asserted per tolerance in the three sweep files, where a wrong one fails.
 *
 * What would make it fire is a face whose over-tolerance triangles have only
 * boundary edges — a triangular face on a strongly curved surface, all three
 * edges on the boundary, no interior edge to bisect. None of the eleven
 * fixtures has one, and nine came from the same preprocessor.
 *
 * ⚠⚠ Kept rather than removed, on Draft's argument: *consuming a signal that
 * cannot currently fire is still right, because the alternative is discarding
 * what is offered and rediscovering its absence later — which is exactly how it
 * came to be missing.* This test is the difference between "inert and known"
 * and "inert and assumed".
 *
 * **If this test fails, that is not a regression.** It means a fixture now
 * reaches the case, and the right response is to look at it and rewrite this
 * comment — not to make the number zero again.
 */
/**
 * ⚠⚠ **The full sweep runs at pre-push, not in the inner loop.**
 *
 * Measured: this file and `test/fillet/mesh.test.ts` were **30.6 s of a 41.5 s
 * suite — 74% of every run for 2.9% of the tests** — and either one alone set a
 * ~23 s floor that sixteen cores cannot cross, because a single test does not
 * split across workers. Profiling found **no waste to remove**: 83% of this
 * test is its finest tolerance, which is exactly where a boundary-limited face
 * would appear. So this is relocation, not optimisation, and nothing is lost.
 *
 * ⚠ `tools/gate.mjs` sets `KERNEL_FULL=1`, and the pre-push hook runs the gate.
 * **The condition on relocating these was that they be gated to something that
 * actually runs** — an env flag nothing reliably sets is deletion with a comment
 * on it.
 */
describe("⚠ the sentinel that stays in the inner loop", () => {
  /**
   * ⚠⚠ **The skip above is only honest while something sets `KERNEL_FULL`.**
   *
   * If that line leaves `tools/gate.mjs`, the full sweeps stop running and
   * **nothing else fails to say so** — the suite goes green faster and the bound
   * is no longer proved anywhere. *"A justified skip stops being re-asked"*, and
   * an env flag nothing sets is deletion with a comment on it.
   *
   * This asserts the un-skipping mechanism exists, from the file that depends on
   * it. It reads the source rather than the behaviour because the behaviour is
   * exactly what cannot be observed from inside a run that was not gated.
   *
   * ⚠⚠ **The limit of this guard, stated because a guard's unstated limits are a
   * claim:** it proves the gate WOULD run the sweeps, not that the gate ran. A
   * push with `--no-verify` skips the hook, the flag stays in `gate.mjs`, this
   * test stays green, and **the sweeps quietly stop happening.** The guarantee is
   * "every push **that runs the hook**". Today that is every push — two people
   * push this repository and neither bypasses — but that is a fact about people,
   * not about the code, and it is the part that can change without anything here
   * failing.
   */
  it("⚠⚠ tools/gate.mjs still sets KERNEL_FULL, or these sweeps run nowhere", () => {
    const gate = readFileSync(new URL("../../tools/gate.mjs", import.meta.url), "utf8");
    expect(
      /KERNEL_FULL:\s*"1"/.test(gate),
      "tools/gate.mjs no longer sets KERNEL_FULL — the full sweeps in boundaryLimited.sweepCoarse/Mid/Fine.test.ts and in test/fillet/mesh.test.ts are now skipped everywhere, including at pre-push",
    ).toBe(true);
  });

  /**
   * ⚠⚠ **What this does NOT cover, stated so a green inner loop is not read as
   * a proof of the bound:** it checks ONE fixture at ONE tolerance. It cannot
   * see a fixture that starts boundary-limiting, a tolerance level that starts
   * missing, or the import count changing. **It is a tripwire that says go and
   * run the real one, not the assertion.**
   *
   * `h.step` at 0.0005 is chosen because it is the single informative sample in
   * the sweep: it is the ONE import of 68 that misses its requested tolerance,
   * which the full test pins as `missed === 1`. Every other fixture reports
   * `met = true` and would notice less.
   */
  /**
   * ⚠⚠⚠ **Does the mesh's OUTLINE follow the curve it stands for?** Nothing
   * asked until `worstEdgeDeviation` existed, and the answer matters more than
   * it sounds.
   *
   * `worstSurfaceDeviation` measures triangles against the SURFACE. A boundary
   * chord that cuts a corner stays close to the surface while missing the true
   * EDGE, so a face can meet its tolerance over an outline that does not follow
   * its own trim curve — **wrong geometry, not slow geometry**, and the report
   * would have agreed it had been met.
   *
   * ⚠ Measured across the corpus: **0 of 76 imports exceed tolerance**, worst
   * 0.9999×. So "the curve path's bound is protecting the face mesher" is now a
   * measurement rather than an inference.
   *
   * ⚠⚠ **And the same sweep says there is no slack to reallocate.** `h.step`
   * and `n.step` reach **1.000× of tolerance on the EDGE measure** at their
   * finest level — the trim curves are spending the whole budget too, exactly
   * as the refiner is. The two consumers are each at their limit against the
   * same number. **An allocation cannot take from one and give to the other;
   * there is nothing spare on either side.**
   *
   * ⚠ This is the tripwire for that work: if a future change spends the curve
   * path's margin, this fires, and it fires on the property that matters rather
   * than on a point count.
   */
  it("⚠⚠⚠ the mesh's outline follows its trim curves — the property nothing measured", () => {
    let worst = 0;
    let checked = 0;
    for (const name of readdirSync(DIR).filter((f) => f.endsWith(".step"))) {
      for (const asked of [0.05, 0.005]) {
        const r = importStep(readFileSync(join(DIR, name), "utf8"), tol(asked));
        if (!r.ok) continue;
        checked++;
        const ratio = r.value.report.worstEdgeDeviation / asked;
        expect(ratio, `${name} at ${asked}: the outline left its curve`).toBeLessThanOrEqual(1);
        worst = Math.max(worst, ratio);
      }
    }
    expect(checked).toBeGreaterThan(30);
    // ⚠ And it is not idly passing: the worst case is right at the budget.
    expect(worst).toBeGreaterThan(0.9);
  });

  /**
   * ⚠⚠⚠ **The face refiner keeps NO headroom, and that is why the tessellation
   * point surplus cannot be closed on the curve side.**
   *
   * It stops as soon as it meets the tolerance, so it spends the whole budget by
   * construction. Measured here: `e.step` lands at **1.00×** of what was asked
   * at two separate tolerances. Nothing is left over for the trim curves that
   * bound the same faces.
   *
   * ⚠ That is the real cause of a regression this repository already recorded
   * and mis-explained. A tighter — and *sound* — bound on curve flatness was
   * built, worked exactly (1,401 → 1,025 points), and was reverted because
   * four imports began missing tolerance.
   * The hypothesis on file was that the bound was invalid because it measured to
   * the LINE where the criterion measures to the SEGMENT. **Refuted by
   * measurement: 0 of 16,428 control points in this corpus project outside their
   * chord, so the two distances are the same number everywhere.** The bound was
   * sound; the budget was already gone.
   *
   * ⚠⚠ So this pins the headroom rather than the point count. **If a future
   * refiner leaves itself a margin, this test fails — and that failure is the
   * signal that the surplus has become closable**, which is exactly the event
   * nobody would otherwise notice.
   */
  it("⚠⚠⚠ the refiner spends the ENTIRE tolerance budget, leaving nothing for its boundary", () => {
    const file = readFileSync(new URL("fixtures/e.step", import.meta.url), "utf8");
    /**
     * ⚠ 0.05 and 0.005, NOT 0.0005 — and the reason is cost, not relevance.
     * The finest level takes **26.5 s on its own**, which is inside the 30 s
     * ceiling on an idle box and not inside it under worker contention: the
     * config's own note records this suite stretching **7.5×** that way, and
     * this test failed the gate exactly once by it before being trimmed.
     * ⚠⚠ It buys nothing either — the headroom it measures is 0.9999×, the
     * same number 0.005 gives in a twentieth of the time.
     */
    for (const asked of [0.05, 0.005]) {
      const r = importStep(file, tol(asked));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.report.metRequestedTolerance, `e.step at ${asked}`).toBe(true);
      const used = r.value.report.worstSurfaceDeviation / asked;
      // ⚠ At the budget, not merely inside it — 0.99 to 1.00 rather than "< 1".
      expect(used, `e.step at ${asked} used ${used.toFixed(4)} of its budget`).toBeGreaterThan(0.99);
      expect(used).toBeLessThanOrEqual(1);
    }
  });

  it("h.step at the finest tolerance: still boundary-limited nowhere, still the one miss", () => {
    const r = importStep(readFileSync(join(DIR, "h.step"), "utf8"), tol(0.0005));
    if (!r.ok) throw new Error(r.refusal.key);
    expect(r.value.report.facesBoundaryLimited, "h.step began boundary-limiting").toBe(0);
    expect(r.value.report.metRequestedTolerance, "h.step is the known tolerance miss").toBe(false);
  }, 30_000);
});

/**
 * ⚠⚠ **The full sweep moved out of this file on 2026-09-18**, into
 * `boundaryLimited.sweepCoarse/Mid/Fine.test.ts` with the shared body in
 * `boundaryLimitedSweep.ts`.
 *
 * It was one test doing 76 imports and had the thinnest margin in the suite —
 * 42,849 ms in-suite against its own 60,000 ms limit, **1.40x**, where a 2.5x
 * margin was measured to fail at 3x oversubscription. vitest parallelises FILES and nothing smaller, so splitting was the only structural
 * remedy available; the cost itself is irreducible and the profile proving that
 * is in the helper.
 */
