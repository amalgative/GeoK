import { describe, expect, it } from "vitest";

import { SWEEP_COVERAGE, SWEEP_TOLERANCES, sweepAt } from "./boundaryLimitedSweep";

const FULL = process.env.KERNEL_FULL === "1";
const WHY =
  "full sweep runs at pre-push via npm run gate, unless the hook is bypassed — KERNEL_FULL=1 npm test to run it here";

/**
 * The two coarse passes of the `facesBoundaryLimited` sweep. See
 * `boundaryLimitedSweep.ts` for what the field is and why the sweep is split.
 *
 * ⚠ These two cost ~1 s of the sweep's 36 s and carry no information the third
 * pass does not — which is an argument for deleting them that was CONSIDERED and
 * rejected: they are nearly free, and "this field is inert at coarse tolerances
 * too" is part of the claim. Dropping them would save 3% and narrow the sweep.
 */
describe("⚠ facesBoundaryLimited is inert — COARSE SWEEP", () => {
  /**
   * ⚠⚠ The guard that makes splitting safe. A sweep spread over three files has
   * no single place showing the whole tolerance list, so deleting a file would
   * silently drop a tolerance. This fails if the declared coverage stops adding
   * up to `SWEEP_TOLERANCES`.
   */
  it("⚠⚠ the three sweep files cover every tolerance, with none counted twice", () => {
    const covered = Object.values(SWEEP_COVERAGE).flat();
    expect([...covered].sort((a, b) => a - b), "a tolerance was dropped or duplicated").toEqual(
      [...SWEEP_TOLERANCES].sort((a, b) => a - b),
    );
    expect(new Set(covered).size, "a tolerance is swept twice").toBe(covered.length);
  });

  it.skipIf(!FULL)(`0 limited at τ=0.5 and τ=0.05, and nothing misses [${WHY}]`, () => {
    const r = sweepAt(SWEEP_COVERAGE["boundaryLimited.sweepCoarse.test.ts"]);
    expect(r.imports, "the fixture set changed size").toBe(38);
    expect(r.missed, `now misses: ${r.missedNames.join(", ")}`).toBe(0);
    expect(r.limited, `now fires on: ${r.fired.join(", ")}`).toBe(0);
  }, 30_000);
});
