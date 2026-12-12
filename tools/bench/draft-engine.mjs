/**
 * This kernel's evaluator against Draft's own, on Draft's own spline data.
 *
 * ⚠⚠ **Written because the figure it replaces was not reproducible.**
 * An earlier report claimed "0.79× on points, 0.65× on a full sampling" and no
 * tool in this repository produced either number — they came from a spike whose
 * harness is gone. A performance claim with no reproducible source is not a
 * measurement, and it sat in the tier table for days.
 *
 * ⚠ Interleaved rep by rep rather than run in two blocks: *"a ratio measured
 * minutes apart on a loaded box is noise"*. The statistic is the median
 * of per-rep ratios, which survives a load spike because a spike lands on both
 * sides of one rep.
 *
 * ⚠⚠ The first version of this measured NOTHING. `domainOf` returns an ARRAY and
 * it was unpacked as `{lo, hi}`, so every evaluation was at `NaN` — it timed how
 * fast each engine REJECTS NaN. It produced 0.644× against a true 0.646×.
 * **A wrong measurement that agrees with the right one is the most dangerous
 * kind**, and nothing about the number would have revealed it.
 *
 *   DRAFT_ROOT=<checkout of Amalgative Draft> node --import tsx tools/bench/draft-engine.mjs
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { kernelCurve } from "../../src/adapters/draft.ts";
import { domainOf } from "../../src/nurbs/curve.ts";
import { pointAt } from "../../src/nurbs/evaluate.ts";
import { tolerance } from "../../src/core/tolerance.ts";

const DRAFT = join(process.env.DRAFT_ROOT ?? "", "src/engine/geometry/bspline.ts");
if (!process.env.DRAFT_ROOT || !existsSync(DRAFT)) {
  console.error(`Draft is not at ${DRAFT} — this comparison needs both engines; set DRAFT_ROOT.`);
  process.exit(2);
}
const { bsplinePointAt } = await import(DRAFT);

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const corpus = JSON.parse(readFileSync(join(repo, "test", "adapters", "realSplines.json"), "utf8"));
const t = tolerance(1e-9, 1e-3);
if (!t.ok) throw new Error("tolerance");

const splines = corpus.splines.map((s) => ({
  degree: s.d,
  knots: s.k,
  controls: Array.from({ length: s.c.length / 2 }, (_, i) => ({ x: s.c[i * 2], y: s.c[i * 2 + 1] })),
}));
const built = splines.map((s) => {
  const r = kernelCurve(s, t.value);
  return r.ok ? r.value : null;
});

const REPS = 15;
const PER = 200;
const ratios = [];
let compared = 0;
for (let rep = 0; rep < REPS; rep++) {
  let draft = 0n;
  let kernel = 0n;
  for (let i = 0; i < splines.length; i++) {
    const c = built[i];
    if (c === null) continue;
    const [lo, hi] = domainOf(c);
    let started = process.hrtime.bigint();
    for (let k = 0; k < PER; k++) bsplinePointAt(splines[i], lo + (hi - lo) * (k / (PER - 1)));
    draft += process.hrtime.bigint() - started;
    started = process.hrtime.bigint();
    for (let k = 0; k < PER; k++) pointAt(c, lo + (hi - lo) * (k / (PER - 1)));
    kernel += process.hrtime.bigint() - started;
    if (rep === 0) compared++;
  }
  // ⚠ Three warm-up reps discarded: the first pass through either engine pays
  // for JIT that the comparison is not about.
  if (rep >= 3) ratios.push(Number(kernel) / Number(draft));
}
ratios.sort((a, b) => a - b);
const median = ratios[Math.floor(ratios.length / 2)];

/**
 * ⚠ A correctness check IN the benchmark, because a fast wrong answer is the
 * failure this file could otherwise hide — and it is exactly what the NaN bug
 * produced.
 */
let worst = 0;
for (let i = 0; i < splines.length; i++) {
  const c = built[i];
  if (c === null) continue;
  const [lo, hi] = domainOf(c);
  for (let k = 0; k <= 100; k++) {
    const u = lo + (hi - lo) * (k / 100);
    const a = bsplinePointAt(splines[i], u);
    const b = pointAt(c, u);
    if (!b.ok) throw new Error(`kernel refused a real spline at u=${u}: ${b.refusal.key}`);
    worst = Math.max(worst, Math.hypot(a.x - b.value.x, a.y - b.value.y));
  }
}

console.log(`${compared} real splines from a real architectural drawing, ${corpus.domains} knot domains`);
console.log(`  worst divergence   ${worst.toExponential(3)} drawing units`);
console.log(`  kernel / Draft     ${median.toFixed(3)}×  (median of ${ratios.length} interleaved reps)`);
console.log(`  range              ${ratios[0].toFixed(3)} .. ${ratios[ratios.length - 1].toFixed(3)}`);
console.log(`  ⚠ one machine, ${corpus.splines.length} splines — ${(100 * corpus.splines.length / corpus.ofTotal).toFixed(1)}% of the file`);
