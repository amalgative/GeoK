/**
 * A mutation sweep over the SEAM logic — `seamsOf` and `seamBetween` in
 * `src/nurbs/surface.ts`, and the guard in `src/nurbs/traceCrossing.ts` that
 * stops a cut across a seam arriving with one end deleted.
 *
 * ⚠ Standalone rather than an entry in the DECLARED mutant list in
 * `tools/mutate.mjs`, exactly as `tools/mutate-halfspace.mjs` is — folding both
 * in is the right eventual home.
 *
 * ⚠⚠ It is written to survive an interrupt: the originals are restored from
 * backups in a `finally` and on every signal. A crash between mutating and
 * restoring otherwise leaves the working tree mutated, and `git checkout --`
 * reverts to HEAD — which in a shared checkout may be a peer's commit rather
 * than the state this run started from. Run it from the repository root.
 *
 *     node tools/mutate-seam.mjs
 *
 * ⚠ It runs `tsc --noEmit` on the baseline only. A mutant that fails to compile
 * still RUNS under vitest (esbuild strips types), so a type error cannot
 * manufacture a kill here — but a baseline that does not compile means the
 * sweep is measuring something other than the code that ships.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SURFACE = "src/nurbs/surface.ts";
const TRACE = "src/nurbs/traceCrossing.ts";
/** ⚠ The backups go OUTSIDE the repository — see the header. */
const BACKUP = { [SURFACE]: join(tmpdir(), "surface.ts.seam-backup"), [TRACE]: join(tmpdir(), "traceCrossing.ts.seam-backup") };

/**
 * ⚠⚠ Four test files, not the whole tier, and the trade is stated rather than
 * assumed: these are the four that assert anything about a seam. A mutant that
 * breaks something elsewhere in `nurbs/` is reported by the gate and not here.
 */
let TESTS = [
  "test/nurbs/closedShell.test.ts",
  "test/nurbs/sphereShell.test.ts",
  "test/nurbs/halfSpaceCut.test.ts",
  "test/nurbs/traceCrossing.test.ts",
];

/**
 * ⚠ `--only=<substring>` runs the matching mutants alone, and `--tests=<glob>`
 * replaces the four files above. Both exist because a SURVIVOR is re-run more
 * often than a sweep is: the first question about one is always "does anything
 * ELSE catch it", and re-running all twelve to ask it wastes half an hour.
 */
const ARGS = process.argv.slice(2);
const ONLY = ARGS.find((a) => a.startsWith("--only="))?.slice(7);
const OVERRIDE = ARGS.filter((a) => a.startsWith("--tests=")).map((a) => a.slice(8));
if (OVERRIDE.length > 0) TESTS.splice(0, TESTS.length, ...OVERRIDE);

const MUTANTS = [
  // ── seamsOf: the two conditions it reads off the control net ─────────────
  {
    name: "seamsOf: drop the isolated-knot requirement in u",
    file: SURFACE,
    from: "  if (isolated(s.knotsU, s.degreeU, countU, 0) && isolated(s.knotsU, s.degreeU, countU, 1)) {\n    const lo = s.controls[0];",
    to: "  if (true) {\n    const lo = s.controls[0];",
  },
  {
    name: "seamsOf: accept any weights",
    file: SURFACE,
    from: "    const weights = w === undefined || w[0].every((x, j) => x === w[countU - 1][j]);",
    to: "    const weights = true;",
  },
  {
    name: "seamsOf: compare only the row's FIRST control point",
    file: SURFACE,
    from: "    const points = lo.every((p, j) => p.x === hi[j].x && p.y === hi[j].y && p.z === hi[j].z);",
    to: "    const points = lo[0].x === hi[0].x && lo[0].y === hi[0].y && lo[0].z === hi[0].z;",
  },
  {
    name: "seamsOf: report the u bounds the other way round",
    file: SURFACE,
    from: '    if (points && weights) found.push({ along: "u", lo: d.u[0], hi: d.u[1] });',
    to: '    if (points && weights) found.push({ along: "u", lo: d.u[1], hi: d.u[0] });',
  },
  {
    name: "seamsOf: report nothing at all",
    file: SURFACE,
    from: "  const w = s.weights;\n  const found: Seam[] = [];",
    to: "  const w = s.weights;\n  const found: Seam[] = [];\n  if (s) return found;",
  },
  // ── seamBetween: which pairs of parameters straddle it ────────────────────
  {
    name: "seamBetween: accept ONE end on a bound instead of opposite bounds",
    file: SURFACE,
    from: "    if ((pa === seam.lo && pb === seam.hi) || (pa === seam.hi && pb === seam.lo)) return seam;",
    to: "    if (pa === seam.lo || pa === seam.hi) return seam;",
  },
  {
    name: "seamBetween: a NEAR bound instead of an exact one",
    file: SURFACE,
    from: "    if ((pa === seam.lo && pb === seam.hi) || (pa === seam.hi && pb === seam.lo)) return seam;",
    to: "    if ((Math.abs(pa - seam.lo) < 1e-9 && Math.abs(pb - seam.hi) < 1e-9) || (Math.abs(pa - seam.hi) < 1e-9 && Math.abs(pb - seam.lo) < 1e-9)) return seam;",
  },
  {
    name: "seamBetween: read the wrong parameter for a v seam",
    file: SURFACE,
    from: '    const pb = seam.along === "u" ? b.u : b.v;',
    to: "    const pb = b.u;",
  },
  // ── traceCrossing: the guard itself ───────────────────────────────────────
  {
    name: "traceCrossing: delete the end anyway — the defect restored",
    file: TRACE,
    from: "      points: straddles ? points : points.slice(0, -1),",
    to: "      points: points.slice(0, -1),",
  },
  {
    name: "traceCrossing: never delete the end, seam or not",
    file: TRACE,
    from: "      points: straddles ? points : points.slice(0, -1),",
    to: "      points: points,",
  },
  {
    /**
     * ⚠⚠⚠ **Not a mutant — a REACHABILITY probe wearing a mutant's clothes.**
     * "never delete the end" survives the whole tier, and there are two
     * explanations: the tests do not look, or the branch is never taken. This
     * one throws IF the slice is ever reached with no seam. It SURVIVING means
     * the second explanation, which is a fact about the corpus and not a gap in
     * the tests. Run it with `--only=REACHABILITY`.
     */
    name: "REACHABILITY: throw if the slice is ever taken without a seam",
    file: TRACE,
    from: "      points: straddles ? points : points.slice(0, -1),",
    to: '      points: straddles ? points : (() => { throw new Error("slice reached with no seam"); })(),',
  },
  {
    name: "traceCrossing: ask only the FIRST surface for a seam",
    file: TRACE,
    from: "  const straddles = acrossSeam.s1 !== null || acrossSeam.s2 !== null;",
    to: "  const straddles = acrossSeam.s1 !== null;",
  },
  {
    name: "traceCrossing: ask only the SECOND surface for a seam",
    file: TRACE,
    from: "  const straddles = acrossSeam.s1 !== null || acrossSeam.s2 !== null;",
    to: "  const straddles = acrossSeam.s2 !== null;",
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
  console.log(`baseline: ${base.ok ? "green" : "RED — the sweep below means nothing"}`);
  if (!base.ok) {
    console.log(base.out.slice(-3000));
    process.exit(1);
  }
  for (const m of MUTANTS) {
    if (ONLY !== undefined && !m.name.includes(ONLY)) continue;
    const src = readFileSync(BACKUP[m.file], "utf8");
    const hits = src.split(m.from).length - 1;
    if (hits !== 1) {
      results.push(`ANCHOR x${hits}  ${m.name}`);
      continue;
    }
    writeFileSync(m.file, src.replace(m.from, m.to));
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
  `\n${results.filter((r) => r.startsWith("killed")).length}/${results.length} run, ` +
    `${results.filter((r) => r.startsWith("SURVIVED")).length} survived, ` +
    `${results.filter((r) => r.startsWith("ANCHOR")).length} anchor failures`,
);

function run() {
  try {
    const out = execFileSync("npx", ["vitest", "run", ...TESTS], { encoding: "utf8", stdio: "pipe" });
    return { ok: !/Tests .*failed/.test(out), out, first: "" };
  } catch (e) {
    const out = `${e.stdout ?? ""}${e.stderr ?? ""}`;
    const m = out.match(/× (.+?) \d+ms/);
    return { ok: false, out, first: m ? m[1].trim().slice(0, 70) : "non-zero exit" };
  }
}
