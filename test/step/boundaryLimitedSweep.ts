import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { tolerance } from "../../src/core/tolerance";
import { importStep } from "../../src/step/import";

const DIR = join(import.meta.dirname, "fixtures");
const FIXTURES = readdirSync(DIR)
  .filter((f) => f.endsWith(".step"))
  .sort();

const tol = (tessellation: number) => {
  const t = tolerance(1e-9, tessellation);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/**
 * ⚠⚠⚠ **The sweep is split across FILES, because vitest parallelises files and
 * nothing smaller.**
 *
 * It used to be one test doing 76 imports, and it had the thinnest margin in the
 * suite: **42,849 ms measured in-suite against its own 60,000 ms limit, 1.40x**,
 * where a margin of **2.5x was measured to fail at 3x oversubscription**. It was the next gate red, named in advance.
 *
 * ⚠⚠ Splitting is the remedy here because the cost is NOT reducible — profiled
 * 2026-09-17, and every cheap hypothesis died:
 *
 *     tolerance   cost        information
 *     0.5           518 ms    0 missed, 0 limited
 *     0.05          525 ms    0 missed, 0 limited
 *     0.005       5,041 ms    0 missed, 0 limited
 *     0.0005     29,909 ms    the ONE miss (h.step), 0 limited
 *
 *     at 0.0005:  e.step 20,246 ms — 68% of the pass — then 2,843 / 2,243 / 1,457
 *
 * `e.step` is not big (18.9 KB against `c.step`'s 63.5 KB, which costs 788 ms)
 * and not a scaling pathology (a flat 13–15x more expensive than `c.step` at
 * EVERY tolerance, both scaling as `1/τ`, which is what chord sag `h²/8R`
 * predicts). Parsing is 0.18% of the cost — 28 ms for all fixtures against
 * 15,536 ms to import them — so caching parsed files saves nothing either. There
 * is no duplicated work to remove, which is the difference from
 * `test/fillet/mesh.test.ts`, where 12 of 25 configurations emitted a
 * byte-identical mesh and grouping took it from 37 s to 11 s.
 *
 * ⚠ **The split also tells you more than the single test did.** The combined
 * version asserted `missed === 1` across all four tolerances, which hid WHICH
 * tolerance produced the miss. Per tolerance, that is now on the record: the
 * three coarse passes miss nothing and only `0.0005` misses, on `h.step`.
 */
export const SWEEP_TOLERANCES = [0.5, 0.05, 0.005, 0.0005] as const;

/**
 * Which file sweeps which tolerances.
 *
 * ⚠⚠ Declared in one place and checked against `SWEEP_TOLERANCES`, so a
 * tolerance cannot be dropped by deleting a file. Splitting a sweep across files
 * is exactly the change that loses coverage silently — there is no longer one
 * place where the whole list is visible — so the list is kept here and asserted.
 */
export const SWEEP_COVERAGE: Readonly<Record<string, readonly number[]>> = {
  "boundaryLimited.sweepCoarse.test.ts": [0.5, 0.05],
  "boundaryLimited.sweepMid.test.ts": [0.005],
  "boundaryLimited.sweepFine.test.ts": [0.0005],
};

export interface SweepResult {
  readonly imports: number;
  readonly missed: number;
  readonly limited: number;
  /** Names the fixtures that fired, so a failure says which rather than how many. */
  readonly fired: readonly string[];
  readonly missedNames: readonly string[];
}

/** Import every fixture at each of `tolerances`, counting what the report says. */
export function sweepAt(tolerances: readonly number[]): SweepResult {
  let imports = 0;
  let missed = 0;
  let limited = 0;
  const fired: string[] = [];
  const missedNames: string[] = [];
  for (const f of FIXTURES) {
    const src = readFileSync(join(DIR, f), "utf8");
    for (const tess of tolerances) {
      const r = importStep(src, tol(tess));
      if (!r.ok) continue;
      imports++;
      if (!r.value.report.metRequestedTolerance) {
        missed++;
        missedNames.push(`${f} at τ=${tess}`);
      }
      if (r.value.report.facesBoundaryLimited > 0) {
        limited++;
        fired.push(`${f} at τ=${tess}`);
      }
    }
  }
  return { imports, missed, limited, fired, missedNames };
}
