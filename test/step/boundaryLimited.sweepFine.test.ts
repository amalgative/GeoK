import { describe, expect, it } from "vitest";

import { SWEEP_COVERAGE, sweepAt } from "./boundaryLimitedSweep";

const FULL = process.env.KERNEL_FULL === "1";
const WHY =
  "full sweep runs at pre-push via npm run gate, unless the hook is bypassed — KERNEL_FULL=1 npm test to run it here";

/**
 * The τ=0.0005 pass — 29,909 ms of the sweep's 36 s, and the only one that
 * carries information: the single tolerance miss lives here.
 *
 * ⚠⚠ **120 s, and the reason is measured rather than assumed.** This pass is
 * ~30 s isolated and ~35.6 s in-suite, and a 2.5x margin was measured to fail
 * at 3x oversubscription. 120 s is **3.4x** on the in-suite figure. ⚠ The cost
 * cannot be reduced — see `boundaryLimitedSweep.ts` for the profile that killed
 * every cheap remedy — so a limit is the right instrument here, unlike cases
 * where the answer was to make the test cheaper.
 */
describe("⚠ facesBoundaryLimited is inert — FINE SWEEP", () => {
  it.skipIf(!FULL)(
    `0 limited at τ=0.0005, and the one tolerance miss is NOT this cause [${WHY}]`,
    () => {
      const r = sweepAt(SWEEP_COVERAGE["boundaryLimited.sweepFine.test.ts"]);
      expect(r.imports, "the fixture set changed size").toBe(19);
      /**
       * ⚠⚠ The single miss in the whole corpus, now localised to the tolerance
       * that produces it — which the combined sweep could not say. It misses for
       * the OTHER cause, which is exactly the distinction `facesBoundaryLimited`
       * exists to draw, and `limited === 0` below is what says so.
       */
      expect(r.missedNames, "which fixture misses, and at which tolerance").toEqual([
        "h.step at τ=0.0005",
      ]);
      expect(r.limited, `now fires on: ${r.fired.join(", ")}`).toBe(0);
    },
    120_000,
  );
});
