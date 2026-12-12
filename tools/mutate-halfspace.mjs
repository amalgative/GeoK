/**
 * A mutation sweep over src/nurbs/halfSpaceCut.ts against its own test file.
 *
 * ⚠ A standalone sweep, separate from the declared mutant list in
 * tools/mutate.mjs — not because the two should stay apart; folding it in is
 * the right eventual home.
 *
 * ⚠⚠ It is written to survive an interrupt: the original is restored from a
 * backup in a `finally` and on every signal. Run it from the repository root.
 *
 *     node tools/mutate-halfspace.mjs
 *
 * Measured 2026-09-18 at `b85f761`: 10 of 10 killed, after two fixtures were
 * added for the two that survived first.
 *
 * ⚠⚠ **Eight of those ten are gone from here on 2026-09-19, and not because
 * they stopped mattering.** `seamsOf` moved to `src/nurbs/surface.ts` beside
 * `degenerateBounds`, and `cutAcrossSeam` was deleted when `traceCrossing`
 * stopped deleting the end it existed to restore. Their mutants — and four new
 * ones for the guard that replaced them — are in `tools/mutate-seam.mjs`. ⚠ A
 * mutant whose `find` no longer matches reports nothing at all rather than
 * failing loudly, so moving them was the alternative to retiring them silently.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TARGET = "src/nurbs/halfSpaceCut.ts";
/**
 * ⚠ The backup goes OUTSIDE the repository. A crash between mutating and
 * restoring leaves the working tree mutated, and `git checkout --` reverts to
 * HEAD — which in a shared checkout may be a peer's commit rather than the
 * state this run started from.
 */
const BACKUP = join(tmpdir(), "halfSpaceCut.ts.mutation-backup");
const TEST = "test/nurbs/halfSpaceCut.test.ts";

const MUTANTS = [
  {
    name: "divideTrim: compute the outside with intersect",
    from: '  const outside = areaBoolean(trim, region, "subtract", tol);',
    to: '  const outside = areaBoolean(trim, region, "intersect", tol);',
  },
  {
    name: "divideTrim: subtract the wrong way round",
    from: '  const outside = areaBoolean(trim, region, "subtract", tol);',
    to: '  const outside = areaBoolean(region, trim, "subtract", tol);',
  },
];

copyFileSync(TARGET, BACKUP);
const restore = () => copyFileSync(BACKUP, TARGET);
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(sig, () => {
    restore();
    process.exit(1);
  });
}

const results = [];
try {
  // ⚠ The baseline FIRST: a sweep whose unmutated run is red measures nothing.
  const base = run();
  console.log(`baseline: ${base.ok ? "green" : "RED — the sweep below means nothing"}`);
  if (!base.ok) {
    console.log(base.out.slice(-2000));
    process.exit(1);
  }
  for (const m of MUTANTS) {
    const src = readFileSync(BACKUP, "utf8");
    const hits = src.split(m.from).length - 1;
    if (hits !== 1) {
      results.push(`ANCHOR x${hits}  ${m.name}`);
      continue;
    }
    writeFileSync(TARGET, src.replace(m.from, m.to));
    const r = run();
    results.push(`${r.ok ? "SURVIVED" : "killed  "}  ${m.name}${r.ok ? "" : `  (${r.first})`}`);
    restore();
  }
} finally {
  restore();
}
console.log("\n── results ──");
for (const r of results) console.log(r);
console.log(
  `\n${results.filter((r) => r.startsWith("killed")).length}/${MUTANTS.length} killed, ` +
    `${results.filter((r) => r.startsWith("SURVIVED")).length} survived, ` +
    `${results.filter((r) => r.startsWith("ANCHOR")).length} anchor failures`,
);

function run() {
  try {
    const out = execFileSync("npx", ["vitest", "run", TEST], { encoding: "utf8", stdio: "pipe" });
    return { ok: !/Tests .*failed/.test(out), out, first: "" };
  } catch (e) {
    const out = `${e.stdout ?? ""}${e.stderr ?? ""}`;
    const m = out.match(/× (.+?) \d+ms/);
    return { ok: false, out, first: m ? m[1].trim().slice(0, 60) : "non-zero exit" };
  }
}
