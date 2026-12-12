/**
 * A mutation sweep over the SEAM SELF-WELD in `src/nurbs/trimmedMesh.ts` —
 * `seamWeld`, which hands a face its own `u = uLo` edge samples for its
 * `u = uHi` edge when its outline encloses a seam.
 *
 * ⚠ Standalone rather than folded into `tools/mutate.mjs`, as
 * `tools/mutate-seam.mjs` is. Folding all three in is the right eventual home.
 *
 * ⚠⚠ Written to survive an interrupt, exactly as `mutate-seam.mjs` is: the
 * original is restored from a backup OUTSIDE the repository in a `finally` and
 * on every signal. `git checkout --` is not the fallback — in a shared checkout
 * HEAD may be a peer's commit rather than the state this run started from.
 * Run it from the repository root.
 *
 *     node tools/mutate-seam-weld.mjs
 *
 * ⚠⚠⚠ A `run()` that cannot tell a FAILED suite from one that never ran would
 * report fake kills, so this one requires a `Tests` summary line with a
 * non-zero count before it will call anything killed. A sweep is only as
 * trustworthy as its ability to be wrong out loud.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MESH = "src/nurbs/trimmedMesh.ts";
/** ⚠ The backup goes OUTSIDE the repository — see the header. */
const BACKUP = { [MESH]: join(tmpdir(), "trimmedMesh.ts.seam-weld-backup") };

/**
 * ⚠ The files that assert anything about welding or about a meshed seam, not
 * the whole tier. `sphereShell` is the one that measures the crack; the other
 * five are here to catch a mutant that welds the seam at the cost of something
 * else — `weld.test.ts` in particular owns the two-FACE weld this shares its
 * machinery with.
 */
let TESTS = [
  "test/nurbs/sphereShell.test.ts",
  "test/nurbs/trimmedMesh.test.ts",
  "test/nurbs/weld.test.ts",
  "test/nurbs/trimmedMeshTolerance.test.ts",
  "test/nurbs/closedShell.test.ts",
  "test/nurbs/solidSide.test.ts",
  "test/nurbs/shellAssembly.test.ts",
];

const ARGS = process.argv.slice(2);
const ONLY = ARGS.find((a) => a.startsWith("--only="))?.slice(7);
const OVERRIDE = ARGS.filter((a) => a.startsWith("--tests=")).map((a) => a.slice(8));
if (OVERRIDE.length > 0) TESTS.splice(0, TESTS.length, ...OVERRIDE);

const MUTANTS = [
  {
    name: "edgePointAt: interpolate the far end rather than taking it (line)",
    from: "    if (s === 1) return v2(e.to.x, e.to.y);\n",
    to: "",
  },
  {
    name: "edgePointAt: interpolate the far end rather than taking it (arc)",
    from: "  const angle = s === 1 ? e.to : e.from + (e.to - e.from) * s;",
    to: "  const angle = e.from + (e.to - e.from) * s;",
  },
  {
    name: "edgePointAt: take the NEAR end from `to` instead of interpolating",
    from: "    if (s === 1) return v2(e.to.x, e.to.y);",
    to: "    if (s === 0) return v2(e.to.x, e.to.y);",
  },
  {
    name: "seamWeld: no self-weld at all — the crack restored",
    from: "  const seams = seamsOf(t.surface);\n  if (seams.length === 0) return ok(caller);",
    to: "  const seams = seamsOf(t.surface);\n  if (seams.length === 0) return ok(caller);\n  if (seams.length > 0) return ok(caller);",
  },
  {
    name: "edgeAt: ignore the seam's AXIS and always read u",
    from: '      const a = along === "u" ? e.from.x : e.from.y;\n      const b = along === "u" ? e.to.x : e.to.y;',
    to: "      const a = e.from.x;\n      const b = e.to.x;",
  },
  {
    name: "edgeAt: a NEAR bound instead of an exact one",
    from: "      if (a === value && b === value) found.push(i);",
    to: "      if (Math.abs(a - value) < 1e-9 && Math.abs(b - value) < 1e-9) found.push(i);",
  },
  {
    name: "edgeAt: take the FIRST match rather than requiring exactly one",
    from: "    return found.length === 1 ? found[0] : null;",
    to: "    return found.length >= 1 ? found[0] : null;",
  },
  {
    name: "seamWeld: overwrite the CALLER's entry rather than yielding to it",
    from: "    if (caller?.has(hiIdx) === true || caller?.has(loIdx) === true) continue;",
    to: "    if (false) continue;",
  },
  {
    name: "seamWeld: adopt the lo edge's samples WITHOUT reversing them",
    from: "    merged.set(hiIdx, reversedSamples(taken.value[loIdx]));",
    to: "    merged.set(hiIdx, taken.value[loIdx]);",
  },
  {
    /**
     * ⚠⚠⚠ **Predicted to survive as geometrically equivalent, and it is — but
     * it is KILLED, by a test that deliberately records the choice.**
     *
     * The two seam edges are one locus, so it does not matter which adopts the
     * other's points: under this mutant the meshed seam still has 65 distinct
     * points rather than 96, measured. What changes is WHOSE points they are,
     * and `weld.test.ts` asserts they are the `u = uLo` walk's — `expected 34
     * to be 65` is this mutant's failure, the same 34 the unwelded control
     * reports.
     *
     * ⚠ So this kill is not evidence that the direction is load-bearing. It is
     * evidence that it is WRITTEN DOWN. A change that flips it should update
     * that assertion rather than read it as a defect, and the prediction I
     * wrote here before running the sweep — "a kill would mean something else
     * depends on which side is authoritative" — was wrong for exactly the
     * reason a rationale is not a measurement.
     */
    name: "seamWeld: weld the other way round — lo adopts hi",
    from: "    merged.set(hiIdx, reversedSamples(taken.value[loIdx]));",
    to: "    merged.set(loIdx, reversedSamples(taken.value[hiIdx]));",
  },
];

for (const [file, path] of Object.entries(BACKUP)) copyFileSync(file, path);
const restore = () => {
  for (const [file, path] of Object.entries(BACKUP)) copyFileSync(path, file);
};
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(sig, () => {
    restore();
    process.exit(1);
  });
}

const results = [];
try {
  // ⚠ The baseline FIRST: a sweep whose unmutated run is red measures nothing.
  try {
    execFileSync("npx", ["tsc", "--noEmit"], { encoding: "utf8", stdio: "pipe" });
    console.log("baseline tsc: clean");
  } catch (e) {
    console.log(`baseline tsc: RED\n${`${e.stdout ?? ""}`.slice(0, 2000)}`);
    process.exit(1);
  }
  const base = run();
  console.log(`baseline: ${base.ok ? `green (${base.ran} tests)` : "RED — the sweep below means nothing"}`);
  if (!base.ok) {
    console.log(base.out.slice(-3000));
    process.exit(1);
  }
  for (const m of MUTANTS) {
    if (ONLY !== undefined && !m.name.includes(ONLY)) continue;
    const src = readFileSync(BACKUP[MESH], "utf8");
    const hits = src.split(m.from).length - 1;
    if (hits !== 1) {
      results.push(`ANCHOR x${hits}  ${m.name}`);
      continue;
    }
    writeFileSync(MESH, src.replace(m.from, m.to));
    const r = run();
    // ⚠⚠ A run that never reached the assertions is NOT a kill. Say so.
    const verdict = r.ok ? "SURVIVED" : r.ran > 0 ? "killed  " : "NO-RUN  ";
    results.push(`${verdict}  ${m.name}${r.ok ? "" : `  (${r.first})`}`);
    restore();
  }
} finally {
  restore();
}
console.log("\n── results ──");
for (const r of results) console.log(r);
console.log(
  `\n${results.filter((r) => r.startsWith("killed")).length} killed, ` +
    `${results.filter((r) => r.startsWith("SURVIVED")).length} survived, ` +
    `${results.filter((r) => r.startsWith("NO-RUN")).length} never ran, ` +
    `${results.filter((r) => r.startsWith("ANCHOR")).length} anchor failures, ` +
    `of ${results.length}`,
);

function run() {
  const summarise = (out) => {
    // ⚠ The tests actually EXECUTED, so a suite that failed to load is not a kill.
    const m = out.match(/Tests\s+(.*)$/m);
    if (!m) return 0;
    return [...m[1].matchAll(/(\d+)\s+(passed|failed)/g)].reduce((n, x) => n + Number(x[1]), 0);
  };
  try {
    const out = execFileSync("npx", ["vitest", "run", ...TESTS], { encoding: "utf8", stdio: "pipe" });
    const ran = summarise(out);
    return { ok: !/Tests .*failed/.test(out) && ran > 0, out, ran, first: "" };
  } catch (e) {
    const out = `${e.stdout ?? ""}${e.stderr ?? ""}`;
    const m = out.match(/× (.+?) \d+ms/);
    return { ok: false, out, ran: summarise(out), first: m ? m[1].trim().slice(0, 70) : "non-zero exit" };
  }
}
