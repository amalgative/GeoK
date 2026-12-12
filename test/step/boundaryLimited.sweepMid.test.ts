import { describe, expect, it } from "vitest";

import { SWEEP_COVERAGE, sweepAt } from "./boundaryLimitedSweep";

const FULL = process.env.KERNEL_FULL === "1";
const WHY =
  "full sweep runs at pre-push via npm run gate, unless the hook is bypassed — KERNEL_FULL=1 npm test to run it here";

/** The τ=0.005 pass. See `boundaryLimitedSweep.ts`. Measured 5,041 ms. */
describe("⚠ facesBoundaryLimited is inert — MID SWEEP", () => {
  it.skipIf(!FULL)(`0 limited at τ=0.005, and nothing misses [${WHY}]`, () => {
    const r = sweepAt(SWEEP_COVERAGE["boundaryLimited.sweepMid.test.ts"]);
    expect(r.imports, "the fixture set changed size").toBe(19);
    expect(r.missed, `now misses: ${r.missedNames.join(", ")}`).toBe(0);
    expect(r.limited, `now fires on: ${r.fired.join(", ")}`).toBe(0);
  }, 30_000);
});
