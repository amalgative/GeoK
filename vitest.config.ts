import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "src/**/*.test.ts"],
    /**
     * ⚠⚠ **A timeout is here to catch a HANG, not to enforce performance**, and
     * the default was doing the second job badly enough to break the first.
     *
     * Vitest's default is 5000 ms — confirmed by probe, not by reading docs:
     * a deliberate 6-second test reports `Test timed out in 5000ms`. The suite
     * ran green for weeks under it and then began going red roughly **once in
     * five full runs**, always on the same test, always with a runner
     * `STACK_TRACE_ERROR` rather than a failed assertion.
     *
     * Measured: `test/mesh/curved.test.ts`'s inclusion–exclusion case takes
     * **1,280 ms alone and reached 9,615 ms** in a parallel run. Nothing about
     * it changed; three BSP booleans on 2,048-triangle bodies are simply slow,
     * and under worker contention the wall clock stretched **7.5×** straight
     * through a ceiling that had 4× of margin.
     *
     * ⚠ The damage was not the red run. It was that a red run with no
     * assertion message and no reproduction invites re-running until it passes,
     * which is the worst habit a team can build around a gate — see the
     * evidence-retention change in `tools/gate.mjs`, made the same day for the
     * same incident.
     *
     * 30 s is ~3× the worst contended time ever observed here, and still short
     * enough that a genuinely hung test is reported promptly rather than
     * hanging CI. It is deliberately GLOBAL: the cause is contention, which
     * every slow test is exposed to, not a property of the one that tripped
     * first.
     *
     * ⚠⚠⚠ **AND THAT "~3×" IS A DATED CLAIM THAT HAS SINCE STOPPED BEING TRUE
     * FOR ONE TEST.** It was measured against `curved.test.ts` at 1,280 ms
     * alone. On 2026-09-10 `test/step/allOrNothing.test.ts`'s withheld-body
     * case measured **9,416 ms alone** — NIST's 144-face part at τ = 0.001 —
     * and at the same 7.5× contention factor that wants ~70 s. It duly failed
     * one full run with no assertion message and passed alone.
     *
     * ⚠ That test carries its own 120 s timeout now; this stays at 30 s, which
     * is still ~3× for everything else. **The margin here is a function of the
     * slowest test, so it is a number to re-measure rather than to trust** —
     * `npx vitest run --reporter=verbose` prints per-test milliseconds.
     */
    testTimeout: 30_000,
  },
});
