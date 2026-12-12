/**
 * Every STEP fixture across five tessellation tolerances — the sweep the test
 * suite is too slow to carry.
 *
 * ⚠ The suite ran at 0.05 and 0.005 only, and `d.step` threw a RangeError at
 * 0.0005. Two axes had already produced shipped defects this way — coordinate
 * magnitude and knot domain — and this is the third: fixtures get written at
 * whatever tolerance is convenient to eyeball.
 *
 * ⚠ Not in vitest because one fixture at 5e-5 takes 10-20 seconds and the whole
 * suite is 6. The pre-push gate has to stay fast enough that nobody is tempted
 * to skip it.
 *
 *   node --import tsx tools/step/sweep-tolerance.mjs
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { importStep } from "../../src/step/import.ts";
import { tolerance } from "../../src/core/tolerance.ts";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DIR = join(repo, "test", "step", "fixtures");
const TOLERANCES = [0.5, 0.05, 0.005, 0.0005, 0.00005];

let threw = 0;
const grew = [];
console.log("fixture     τ          faces  worst      met    limited  seconds");

for (const f of readdirSync(DIR).filter((n) => n.endsWith(".step")).sort()) {
  const src = readFileSync(join(DIR, f), "utf8");
  let previous = null;
  for (const tess of TOLERANCES) {
    const t = tolerance(1e-9, tess);
    if (!t.ok) throw new Error("tolerance");
    const started = process.hrtime.bigint();
    let r;
    try {
      r = importStep(src, t.value);
    } catch (e) {
      console.log(`${f.padEnd(11)} ${String(tess).padEnd(10)} ⚠⚠ THREW ${e.message}`);
      threw++;
      continue;
    }
    const seconds = Number(process.hrtime.bigint() - started) / 1e9;
    if (!r.ok) {
      console.log(`${f.padEnd(11)} ${String(tess).padEnd(10)} refused ${r.refusal.key}`);
      continue;
    }
    const p = r.value.report;
    console.log(
      `${f.padEnd(11)} ${String(tess).padEnd(10)} ${String(p.facesMeshed).padEnd(6)} ` +
        `${p.worstSurfaceDeviation.toExponential(2).padEnd(10)} ${String(p.metRequestedTolerance).padEnd(6)} ` +
        `${String(p.facesBoundaryLimited).padEnd(8)} ${seconds.toFixed(1)}`,
    );
    /**
     * ⚠⚠ Deviation GROWING as the request gets finer is the finding to chase.
     * Two readings are possible and they need different fixes: refinement is
     * making the mesh worse, or the deviation figure is a SAMPLED maximum that
     * simply looks in more places once there are more triangles. The second
     * would mean `metRequestedTolerance` understates at coarse tolerances,
     * which is the reading that matters, and only an independent measurement
     * of the exact surfaces can tell them apart.
     */
    if (previous !== null && p.worstSurfaceDeviation > previous * 1.05) {
      grew.push(`${f}: ${previous.toExponential(2)} -> ${p.worstSurfaceDeviation.toExponential(2)} at τ=${tess}`);
    }
    previous = p.worstSurfaceDeviation;
  }
}

console.log(`\nthrew: ${threw}`);
if (grew.length > 0) {
  console.log("⚠ reported deviation GREW when a finer tolerance was asked for:");
  for (const g of grew) console.log("  ", g);
  console.log("   An independent measurement of the exact surfaces is needed to tell the two causes apart.");
}
process.exit(threw > 0 ? 1 : 0);
