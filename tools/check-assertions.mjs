/**
 * ⚠ `toBeCloseTo(expected, digits)` is an ABSOLUTE check: |diff| < 10^-digits/2.
 * On a LARGE expected value that is strict. On a SMALL one it is nearly
 * vacuous — toBeCloseTo(1e-6, 6) passes for anything within 5e-7, i.e. ±50%.
 *
 * Draft's point was that probes display at a precision chosen before knowing
 * what you are looking for. The same is true of assertions, and this finds the
 * ones that cannot see a large relative error.
 */
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";
const files = execSync("find test -name '*.test.ts'", { encoding: "utf8" }).trim().split("\n");
let flagged = 0, checked = 0;
for (const f of files) {
  const src = readFileSync(f, "utf8");
  src.split("\n").forEach((line, i) => {
    const m = line.match(/toBeCloseTo\(\s*([-\d.eE+*/ ]+?)\s*,\s*(\d+)\s*\)/);
    if (!m) return;
    const expected = Number(eval(m[1]));            // literal arithmetic only
    const digits = Number(m[2]);
    if (!Number.isFinite(expected) || expected === 0) return;
    checked++;
    const slack = 0.5 * 10 ** -digits;
    const rel = slack / Math.abs(expected);
    if (rel > 1e-3) {
      flagged++;
      console.log(`${f}:${i + 1}  expected ${m[1]} with ${digits} digits -> tolerates ${(rel * 100).toFixed(1)}% relative`);
      console.log(`    ${line.trim().slice(0, 110)}`);
    }
  });
}
console.log(`\n${checked} literal toBeCloseTo assertions read; ${flagged} tolerate more than 0.1% relative error`);

/**
 * ⚠⚠ **What this CANNOT see, stated because a clean result invites the belief
 * that it covered everything.**
 *
 * Only assertions whose expected value is a literal can be judged; anything
 * computed from a variable is skipped, and those are the majority. Run
 * `grep -rc "toBeCloseTo(" test/` against the count above to see the gap.
 *
 * It also says nothing about `toBeLessThan`, `toEqual`, or an assertion that
 * is simply absent. A test with no assertion at all is invisible here and is
 * the looser failure.
 */
const total = Number(execSync(`grep -rho "toBeCloseTo(" test/ | wc -l`, { encoding: "utf8" }).trim());
console.log(`⚠ ${checked} of ${total} toBeCloseTo calls had a literal expectation and could be read at all.`);
if (checked < total) console.log(`  The other ${total - checked} compute their expectation and are NOT covered by this check.`);
process.exit(flagged > 0 ? 1 : 0);
