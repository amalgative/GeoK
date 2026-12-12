#!/usr/bin/env node
/**
 * The kernel's gate: what `npm test` cannot tell you.
 *
 * ⚠⚠ **This is not a test runner.** `npm test` already runs in the working
 * tree. On 2026-09-04 we found that six days of "531 green" had been one
 * machine's opinion of one directory with no gate behind it at all — no
 * `.github/workflows`, zero runs on record. GitHub Actions was not the fix
 * either: Draft's drift tests require sibling checkouts that `actions/checkout`
 * structurally cannot provide, so its gate had been asking a runner for the
 * impossible since 2026-08-29, and the red was correct and unread.
 *
 * This gate answers what the working tree cannot: **does the COMMITTED state
 * build and pass from a clean checkout?** It clones HEAD into a temp directory
 * and runs there, catching the class the working tree hides — a file the tests
 * need that was never committed, a stale `node_modules`, a `files` field that
 * ships the wrong set. This repository has been bitten by that last one once:
 * `npm pack` would have shipped the oracle, and only a fresh clone showed it.
 *
 * ⚠⚠ **What it does NOT buy, stated so nobody quotes it as more.** Same
 * machine, same OS, same Node, same npm cache. It is NOT an independent
 * witness. `verdict.machine` records the hostname for exactly that reason: a
 * green here means "green on this box, from a clean checkout", and only the
 * second half is new information.
 *
 *   node tools/gate.mjs           run the gate on HEAD
 *   node tools/gate.mjs --prove   prove EVERY step can go red, before trusting one
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir, hostname } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = process.cwd();
const PROVE = process.argv.includes("--prove");

const sh = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts });

function step(name, fn) {
  const t = Date.now();
  try {
    // ⚠ `fn()` FIRST. Inlining it into a later property of this literal put
    // the work after the clock read — object properties evaluate in order —
    // and every step reported 0.0s while npm was plainly taking seconds.
    const detail = String(fn() ?? "").slice(0, 400);
    return { name, ok: true, seconds: (Date.now() - t) / 1000, detail };
  } catch (e) {
    const out = `${e.stdout ?? ""}${e.stderr ?? ""}`.trim() || e.message;
    /**
     * ⚠⚠⚠ **A gate that could not RUN is not a gate that found a problem, and
     * until 2026-09-10 this reported both as `RED`.**
     *
     * Draft's PM ran it from a session whose PATH lacked `~/.local/bin`, so
     * every step died `spawnSync npm ENOENT` — and the summary line said
     * `RED @amalgative/geometry-kernel`, which reads as *your code is broken*.
     * They were right to stop and ask rather than `--no-verify` past it, and
     * right that the message had misled them about which thing was wrong.
     *
     * ⛔ **An instrument that fails AS the fault it is looking for.** The whole
     * of this repository's testing discipline is that a check which cannot run
     * must not be mistaken for a check that passed — and the same is true in
     * the other direction. `BROKEN` still exits non-zero, because failing
     * closed is right; it just stops blaming the commit.
     */
    const cannotRun = e.code === "ENOENT" || /spawnSync \S+ ENOENT/.test(out);
    return {
      name, ok: false, broken: cannotRun,
      seconds: (Date.now() - t) / 1000, detail: out.slice(-2500),
    };
  }
}

const commit = sh("git", ["rev-parse", "HEAD"]).trim();
const branch = sh("git", ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
/**
 * ⚠ A green gate on HEAD while the tree is dirty is a DIFFERENT claim from a
 * green gate on what you are looking at. Recorded, not hidden, not a failure —
 * gating a commit mid-edit is legitimate.
 */
const dirty = sh("git", ["status", "--porcelain"]).trim().split("\n").filter(Boolean).length;

const STEPS = ["clone", "npm ci", "tsc", "vitest", "npm pack"];

function run(inject = null) {
  const work = mkdtempSync(join(tmpdir(), "kernel-gate-"));
  const checkout = join(work, "geometry-kernel");
  /**
   * ⚠⚠ **`KERNEL_FULL` is what makes relocating the two slow tests honest.**
   *
   * `test/step/boundaryLimited.test.ts` and `test/fillet/mesh.test.ts` hold the
   * full sweeps that prove `facesBoundaryLimited` is inert and that no box
   * configuration crosses the million-triangle cap. They were **30.6 s of a
   * 41.5 s suite — 74% of every run for 2.9% of the tests** — so they are
   * skipped in the inner loop and run HERE, on every push.
   *
   * ⚠ The condition on moving them was that they be gated to something that
   * actually runs. **This line is that something.** An env flag nothing sets is
   * deletion with a comment on it, and if this line is ever removed the sweeps
   * stop running with nothing failing to say so — so `test/step/boundaryLimited.test.ts`
   * asserts from the far side that this line is still here.
   */
  const env = {
    ...process.env,
    npm_config_fund: "false",
    npm_config_audit: "false",
    KERNEL_FULL: "1",
  };
  const steps = [];
  let counts = null;
  let retained = null;
  try {
    steps.push(step("clone", () => {
      // Materialises ONLY tracked content: an untracked file the tests depend
      // on is absent here, which is the entire point of the exercise.
      sh("git", ["clone", "--quiet", "--local", "--no-hardlinks", "--depth", "1", "--branch", branch, REPO, checkout]);
      return sh("git", ["-C", checkout, "rev-parse", "HEAD"]).trim().slice(0, 12);
    }));
    if (inject) inject(checkout);

    steps.push(step("npm ci", () =>
      sh("npm", ["ci", "--prefer-offline", "--no-progress"], { cwd: checkout, env })
        .split("\n").filter((l) => l.trim()).pop()));

    steps.push(step("tsc", () => sh("npx", ["tsc", "--noEmit"], { cwd: checkout, env }) || "clean"));

    steps.push(step("vitest", () => {
      const out = join(work, "vitest.json");
      sh("npx", ["vitest", "run", "--reporter=json", `--outputFile=${out}`], { cwd: checkout, env });
      const r = JSON.parse(readFileSync(out, "utf8"));
      counts = { total: r.numTotalTests, passed: r.numPassedTests, failed: r.numFailedTests, skipped: r.numPendingTests };
      // ⚠ A suite that ran almost nothing and passed is not a pass. The count
      // collapsing is the signal, exactly as in tools/mutate.mjs.
      if (counts.total < 400) throw new Error(`only ${counts.total} tests ran — the suite did not assemble`);
      return `${counts.passed}/${counts.total} passed`;
    }));

    steps.push(step("npm pack", () => {
      const json = JSON.parse(sh("npm", ["pack", "--dry-run", "--json"], { cwd: checkout, env }));
      const files = json[0].files.map((f) => f.path);
      // The oracle is a test dependency and must never ship.
      const leaked = files.filter((f) => /^(test|tools)\//.test(f) || /oracle|\.venv|geomdl/i.test(f));
      if (leaked.length) throw new Error(`would ship ${leaked.length}: ${leaked.slice(0, 6).join(", ")}`);
      return `${files.length} files, ${(json[0].unpackedSize / 1024).toFixed(1)} KB`;
    }));
  } finally {
    /**
     * ⚠⚠ **A gate that deletes its own evidence when it fails is a gate that
     * teaches people to re-run it.** This unconditionally removed the work
     * directory, so a RED run left nothing but the word RED — and when the
     * suite went RED once in four runs on an unchanged commit, there was no
     * report to read and the only available move was to run it again until it
     * passed. That is the worst possible habit to build around a gate.
     *
     * Kept only on failure, and the path is printed, so the next RED is
     * diagnosable the first time it happens.
     */
    if (steps.every((s) => s.ok)) {
      rmSync(work, { recursive: true, force: true });
    } else {
      retained = work;
    }
  }
  return {
    steps, counts, retained,
    ok: steps.every((s) => s.ok),
    broken: steps.some((s) => s.broken),
    failedAt: steps.find((s) => !s.ok)?.name ?? null,
  };
}

function show(r, label = "") {
  /**
   * ⚠⚠ **The dirty-tree caveat is printed BEFORE the verdict, and it moved here
   * because printing it after did not work.** It sat below the step list for
   * weeks, correctly worded — *"this verdict is about HEAD, not your tree"* —
   * and on 2026-09-06 this session read the GREEN headline, committed on the
   * strength of it, and pushed into a RED pre-push hook. The caveat was on the
   * screen and was true.
   *
   * ⚠ **A qualifier that arrives after the conclusion is a qualifier that has
   * already lost.** The word GREEN is the whole message at a glance; anything
   * that narrows it has to arrive first or it is decoration.
   */
  if (!label && dirty) {
    console.log(`\n⚠ ${dirty} uncommitted change(s) — the verdict below is about HEAD, NOT your tree.`);
  }
  const verdict = r.ok ? "GREEN" : r.broken ? "BROKEN" : "RED";
  console.log(`${label ? "\n" : ""}${verdict}  ${label || `@amalgative/geometry-kernel  ${commit.slice(0, 8)} (${branch})`}`);
  for (const s of r.steps) {
    const mark = s.ok ? "ok  " : s.broken ? "----" : "FAIL";
    console.log(`  ${mark} ${s.name.padEnd(10)} ${s.seconds.toFixed(1).padStart(5)}s  ${s.ok ? s.detail.split("\n")[0] : ""}`);
    if (!s.ok) console.log(s.detail.split("\n").slice(-6).map((l) => `         ${l}`).join("\n"));
  }
  if (!r.ok && r.broken) {
    console.log(`\n  ⛔ The gate could not RUN — this says nothing about ${commit.slice(0, 8)}.`);
    console.log(`     A tool it needs was not on PATH. node/npm/npx live wherever`);
    console.log(`     \`command -v node\` says; a shell without that directory on PATH`);
    console.log(`     cannot start any step. Fix the PATH and re-run; do NOT read this`);
    console.log(`     as a failing suite, and do NOT --no-verify past it on that reading.`);
  }
  /**
   * ⚠ The evidence line promises `vitest.json has the failing assertions`. When
   * the gate could not RUN there are no assertions — vitest never started — and
   * a reader sent to look for them finds an empty directory and doubts the
   * message rather than the PATH. Same defect as the verdict itself, one line
   * further down.
   */
  if (r.retained) {
    console.log(r.broken
      ? `\n  ⚠ working directory kept: ${r.retained}  (no vitest run — nothing was measured)`
      : `\n  ⚠ evidence kept: ${r.retained}  (vitest.json has the failing assertions)`);
  }
}

if (PROVE) {
  /**
   * ⚠⚠ **The positive control, one scenario per step.**
   *
   * A gate whose first verdict is green has told you nothing: you have not
   * seen it fail, so you do not know it can. Today a scanner written here
   * returned a clean zero over this repository and the zero was worthless —
   * pointed at a known specimen it missed it entirely.
   *
   * ⚠ And "something went red" is not enough. As tools/mutate.mjs puts it: a
   * survivor is a gap in the test, a MISDIRECTED KILL is worse. Each scenario
   * therefore names the step it must break, and a failure landing anywhere
   * else is reported as a failure of the control.
   *
   * `clone` has no scenario: breaking it means breaking git itself, and its
   * failure mode is not silent.
   */
  const edit = (rel, fn) => (co) => {
    const p = join(co, rel);
    writeFileSync(p, fn(readFileSync(p, "utf8")));
  };
  const scenarios = [
    ["tsc", "a type error in committed source",
      edit("src/core/refusal.ts", (s) => `${s}\nexport const BROKEN: number = "not a number";\n`)],
    ["vitest", "an assertion that cannot hold",
      edit("test/core/tolerance.test.ts", (s) => s.replace(/^import /m, "it('gate control: must fail', () => { expect(1).toBe(2); });\nimport "))],
    ["vitest", "the suite collapses to almost nothing",
      // ⚠ Deleting files, not breaking an import: a bad import is a TYPE error
      // and tsc catches it first, so that scenario never reached the guard it
      // was written for. This is the shape tools/mutate.mjs calls a baseline
      // collapse — a suite that ran 12 tests and passed is not a pass.
      (co) => {
        const all = execFileSync("find", ["test", "-name", "*.test.ts"], { cwd: co, encoding: "utf8" })
          .trim().split("\n").filter(Boolean);
        for (const f of all.slice(2)) rmSync(join(co, f));
      }],
    ["npm pack", "the oracle added to the shipped set",
      edit("package.json", (s) => {
        const p = JSON.parse(s); p.files = [...p.files, "tools"]; return JSON.stringify(p, null, 2);
      })],
  ];

  let controlOk = true;
  for (const [expected, what, inject] of scenarios) {
    const r = run(inject);
    const hit = r.steps.find((x) => x.name === expected && !x.ok);
    const also = r.steps.filter((x) => !x.ok && x.name !== expected).map((x) => x.name);
    const good = Boolean(hit);
    // ⚠ Other steps going red too is DEFENCE IN DEPTH, not a misdirected kill:
    // package.json is also checked by test/packaging.test.ts. Reported, not failed.
    console.log(`${good ? "ok  " : "BAD "} control: ${what.padEnd(38)} expected RED at ${expected}, got ${good ? `RED at ${expected}` : (r.ok ? "GREEN" : `RED only at ${r.failedAt}`)}${also.length ? `  (also red: ${also.join(", ")})` : ""}`);
    if (!good) { controlOk = false; show(r, `control: ${what}`); }
  }
  /**
   * ⚠⚠⚠ **The control for BROKEN, which is a different claim from RED.**
   *
   * Every scenario above proves a step can FAIL. None proves the gate can tell
   * *"the suite found a problem"* from *"I could not start"* — and until
   * 2026-09-10 it could not: Draft's PM ran it from a session without
   * `~/.local/bin` on PATH, every step died `spawnSync npm ENOENT`, and the
   * headline said `RED`, which reads as a broken commit.
   *
   * ⛔ **A verdict nobody has watched fire is a verdict you do not know works.**
   * This one cannot be provoked by editing a file, so it is provoked the way it
   * actually happens: a child process with the tools taken off PATH.
   */
  {
    // ⚠ The child exits non-zero ON PURPOSE — BROKEN fails closed — so
    // execFileSync throws and the output is on the error, not the return.
    // Reading only the return value here would have made this control pass by
    // finding neither word in an empty string.
    let stripped = "";
    try {
      stripped = execFileSync(process.execPath, [fileURLToPath(import.meta.url)], {
        cwd: REPO, encoding: "utf8",
        env: { PATH: "/usr/bin:/bin", HOME: process.env.HOME },
      });
    } catch (e) {
      stripped = `${e.stdout ?? ""}${e.stderr ?? ""}`;
    }
    const said = (t) => stripped.split("\n").some((l) => l.startsWith(t));
    const good = said("BROKEN") && !said("RED");
    controlOk &&= good;
    console.log(`${good ? "ok  " : "BAD "} control: ${"the tools are not on PATH".padEnd(38)} expected BROKEN, got ${said("BROKEN") ? "BROKEN" : said("RED") ? "RED — it blamed the commit" : "neither"}`);
  }
  console.log(controlOk
    ? "\nEvery step can go red, each fails where it should, and a gate that cannot run says so. The gate is a gate."
    : "\n⚠⚠ A control did not behave. Do NOT trust a green from this gate until it does.");
  process.exit(controlOk ? 0 : 2);
}

const r = run();
const verdict = {
  repo: "@amalgative/geometry-kernel", commit, branch,
  ok: r.ok, broken: r.broken, failedAt: r.failedAt, steps: r.steps, counts: r.counts,
  dirtyFiles: dirty,
  machine: hostname(),
  independence: "clean checkout of HEAD; SAME machine, OS, Node and npm cache as the working tree",
  finished: new Date().toISOString(),
};
mkdirSync(join(REPO, ".gate"), { recursive: true });
writeFileSync(join(REPO, ".gate/verdict.json"), `${JSON.stringify(verdict, null, 2)}\n`);
show(r);
console.log(`  ⚠ ${verdict.independence}`);
process.exit(r.ok ? 0 : 1);
