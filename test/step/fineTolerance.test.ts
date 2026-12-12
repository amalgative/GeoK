import { readFileSync } from "node:fs";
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
 * ⚠⚠ **The importer threw at a tolerance the fixtures had never asked for.**
 *
 * The whole STEP suite ran at 0.05 and 0.005. `d.step` imports cleanly at both,
 * and at 0.0005 it THREW `RangeError: Maximum call stack size exceeded` —
 * the reader owes a refusal, never an exception, so a caller asking for a finer
 * mesh got a crash instead of an answer. It now returns 4.69e-4, meeting the
 * request: the crash was hiding a code path that works.
 *
 * ⚠ The cause was not recursion, which is what that message reads like.
 * `concatMeshes` did `positions.push(...mesh.positions)`, and a spread passes
 * every element as a separate ARGUMENT; past the engine's argument limit the
 * call throws. It appears only once one face's mesh is large enough, which is
 * exactly what a fine tolerance produces and no fixture had reached.
 *
 * ⚠ This is the third axis of the same kind — after coordinate magnitude and
 * knot domain — and the same shape: the fixtures were written at whatever
 * tolerance was convenient to check by eye.
 *
 * ⚠⚠ **And the price, measured on NIST's 144-face part rather than described:**
 *
 *     tessellation 0.05    import    400 ms
 *     tessellation 1e-6    import 19,642 ms      ⚠ 49×
 *
 * A micron tessellation on a hundred-face part is not a tolerance, it is a
 * decision about time — and the same figures are now beside `importStep` itself,
 * where a developer lowering the constant will meet them.
 *
 * ⚠ Only `d.step` at 0.0005 is pinned here, and that is deliberate. The full
 * sweep — every fixture across five tolerances — lives in
 * `tools/step/sweep-tolerance.mjs`, because at 5e-5 a single fixture takes
 * 10-20 SECONDS and the pre-push gate has to stay fast enough to run on every
 * push. A slow gate gets skipped, and a skipped gate catches nothing.
 */
describe("⚠ the importer at a tolerance finer than the fixtures were written for", () => {
  it("d.step at τ=0.0005 returns a Result rather than throwing", () => {
    const src = readFileSync(join(DIR, "d.step"), "utf8");
    // ⚠ The assertion is that it does not THROW. Refusing would be a fine
    // answer; a RangeError escaping the kernel is not.
    expect(() => importStep(src, tol(0.0005))).not.toThrow();
    const r = importStep(src, tol(0.0005));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.report.worstSurfaceDeviation).toBeLessThan(0.0005);
  }, 30_000);
});
