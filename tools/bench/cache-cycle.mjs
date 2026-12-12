/**
 * Does the Bézier cache actually release?
 *
 * `bezierSegments` memoises into a module-level `WeakMap` keyed on the curve
 * (src/nurbs/bezier.ts:161). The comment above it claims the map "holds no curve
 * alive that the caller has dropped". That claim is the whole reason the cache is
 * considered safe to ship — and it had never been measured.
 *
 * ⚠ It is not a claim about the WeakMap. A WeakMap is weak by construction. It is
 * a claim about EVERY OTHER reference in the kernel: one module-level array, one
 * closure capturing a curve, one entry in a non-weak index, and the WeakMap stays
 * populated because its key is still reachable. The weak container is the part
 * that cannot fail; the surrounding code is the part that can.
 *
 * Draft opens a drawing, closes it, opens another. If a cycle does not return to
 * its baseline the kernel leaks a drawing's worth of geometry per open.
 *
 *   node --expose-gc tools/bench/cache-cycle.mjs [splines] [cycles]
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { nurbsCurve } from "../../src/nurbs/curve.ts";
import { bezierSegments } from "../../src/nurbs/bezier.ts";
import { tessellate } from "../../src/nurbs/tessellate.ts";
import { tolerance } from "../../src/core/tolerance.ts";
import { v3 } from "../../src/core/vec.ts";

if (typeof globalThis.gc !== "function") {
  console.error("run with --expose-gc; without it a heap reading is a guess");
  process.exit(2);
}

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const corpus = JSON.parse(
  readFileSync(join(repo, "test", "adapters", "realSplines.json"), "utf8"),
).splines;

const WANT = Number(process.argv[2] ?? 6740); // a real drawing's actual spline count
const CYCLES = Number(process.argv[3] ?? 4);
const tol = tolerance(1e-6, 1e-4);

/** Settle the heap: gc is advisory, and one call routinely leaves a generation. */
function settle() {
  for (let i = 0; i < 4; i++) globalThis.gc();
  return process.memoryUsage().heapUsed;
}

/**
 * One open/close cycle. The curves are built INSIDE and never returned, so after
 * this returns the only thing that could still reach them is the kernel itself.
 */
function cycle() {
  const curves = [];
  for (let i = 0; i < WANT; i++) {
    const s = corpus[i % corpus.length];
    const pts = [];
    for (let j = 0; j < s.c.length; j += 2) pts.push(v3(s.c[j], s.c[j + 1], 0));
    const c = nurbsCurve({ degree: s.d, knots: s.k, controls: pts }, tol);
    if (!c.ok) throw new Error(`spline ${i} refused: ${c.refusal.key}`);
    curves.push(c.value);
  }
  for (const c of curves) {
    bezierSegments(c);
    tessellate(c, tol);
  }
  const live = settle();
  return { live, n: curves.length };
}

// ⚠ This harness ALREADY printed a green verdict measuring nothing: the first
// run built 0 curves because nurbsCurve takes an object and I passed positionals,
// and `if (!c.ok) continue` swallowed all 6740 refusals into a clean 0.0 MB/cycle.
// The refusal is now thrown, and the count is asserted below — a cache benchmark
// that caches nothing is a benchmark that measured nothing.
const base = settle();
const MB = (b) => (b / 1024 / 1024).toFixed(1);

console.log(`baseline ${MB(base)} MB   ${WANT} splines/cycle, ${CYCLES} cycles\n`);
console.log("cycle   populated    after drop    retained");

const retained = [];
for (let i = 1; i <= CYCLES; i++) {
  const { live, n } = cycle();
  if (n !== WANT) throw new Error(`built ${n} of ${WANT} curves — measuring less than asked`);
  const after = settle();
  retained.push(after - base);
  console.log(
    `  ${i}     ${MB(live).padStart(7)} MB  ${MB(after).padStart(8)} MB  ` +
      `${MB(after - base).padStart(8)} MB   (${n} curves)`,
  );
}

// ── The verdict ─────────────────────────────────────────────────────────────
// A leak is not "retained > 0" — a first cycle legitimately grows the heap with
// code paths, interned strings and JIT state that never come back. A leak is
// retention that GROWS with cycles. So the statistic is the slope after the first.
const slope = (retained[retained.length - 1] - retained[1]) / (CYCLES - 2);
console.log(`\nretention slope after cycle 1: ${MB(slope)} MB/cycle`);
const perCycleBudget = 2 * 1024 * 1024;
if (slope > perCycleBudget) {
  console.log(`\n⚠⚠ LEAK — each open/close retains ~${MB(slope)} MB.`);
  process.exit(1);
}
console.log(
  `\nRELEASES — ${MB(slope)} MB/cycle is within noise; the WeakMap's key is` +
    ` genuinely unreachable once Draft drops the drawing.`,
);
