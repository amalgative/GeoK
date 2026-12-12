#!/usr/bin/env node
/**
 * ⚠⚠⚠ **Mutants for the tolerance verdict `trimmedMesh` now returns.**
 *
 * A standalone sweep rather than an entry in the declared list in
 * `tools/mutate.mjs`. Same shape as `tools/mutate-halfspace.mjs`.
 *
 * ⚠⚠ **`tsc --noEmit` is run for every mutant BEFORE the tests**, and a mutant
 * that fails to typecheck is reported as `TYPE` rather than counted as a kill.
 * A `noUnusedLocals` error looks exactly like a dead test and has been
 * miscounted here twice.
 *
 * ⚠ The originals are restored in a `finally` and on every signal. A crash
 * mid-run otherwise leaves the repository mutated, and `git checkout --` would
 * revert to HEAD — taking the uncommitted work with it.
 *
 *     node tools/mutate-trimmed-mesh.mjs
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const TRIMMED = join(root, "src/nurbs/trimmedMesh.ts");
const REFINE = join(root, "src/step/refineFace.ts");

/** The test files a mutant must be caught by. */
const TESTS = ["test/nurbs/trimmedMeshTolerance.test.ts"];

/**
 * ⚠ Every anchor is checked for UNIQUENESS before anything is written. `sed`
 * on `return true;` once hit every such line in a 2,600-line file.
 */
/**
 * ⚠⚠⚠ **Three of these need a CAST to compile, and that is the finding rather
 * than an inconvenience.**
 *
 * `TrimmedFaceMesh`'s coarse arm is typed `Exclude<RefinementStop, "tolerance">`,
 * so a version of `trimmedMesh` that reports a met face as coarse — or the
 * reverse — does not typecheck at all: *"Type '\"tolerance\"' is not assignable
 * to type '\"triangleBudget\" | \"noSplittableEdge\" | \"rounds\"'."* The defect
 * is unrepresentable, which is stronger than a test catching it.
 *
 * ⚠ The cast is added anyway, so there is a BEHAVIOURAL kill for whoever writes
 * it with a cast in place. A guard that only the compiler enforces is a guard
 * that one `as` disables.
 */
const MUTANTS = [
  {
    name: "trimmedMesh: every result is met (cast past the type)",
    file: TRIMMED,
    edits: [
      [`if (refined.stoppedBecause === "tolerance") {`, `if (true as boolean) {`],
      [
        `    stoppedBecause: refined.stoppedBecause,`,
        `    stoppedBecause: refined.stoppedBecause as Exclude<RefinementStop, "tolerance">,`,
      ],
    ],
  },
  {
    name: "trimmedMesh: no result is ever met (cast past the type)",
    file: TRIMMED,
    edits: [
      [`if (refined.stoppedBecause === "tolerance") {`, `if (false as boolean) {`],
      [
        `    stoppedBecause: refined.stoppedBecause,`,
        `    stoppedBecause: refined.stoppedBecause as Exclude<RefinementStop, "tolerance">,`,
      ],
    ],
  },
  {
    name: "trimmedMesh: `asked` echoes the deviation instead of the tolerance",
    file: TRIMMED,
    from: `    asked: tol.tessellation,`,
    to: `    asked: refined.worstDeviation,`,
  },
  {
    name: "trimmedMesh: the met arm reports a deviation of zero",
    file: TRIMMED,
    from: `    return ok({ met: true, mesh, worstDeviation: refined.worstDeviation });`,
    to: `    return ok({ met: true, mesh, worstDeviation: 0 });`,
  },
  {
    name: "refineFace: the rounds exit never re-checks the budget",
    file: REFINE,
    from: `    current.length >= triangleBudget ? "triangleBudget" : "rounds",`,
    to: `    "rounds" as RefinementStop,`,
  },
  {
    name: "refineFace: the in-loop budget stop is reported as rounds",
    file: REFINE,
    from: `if (current.length >= triangleBudget) return finish(current, positions, worst, "triangleBudget");`,
    to: `if (current.length >= triangleBudget) return finish(current, positions, worst, "rounds");`,
  },
  {
    name: "refineFace: meeting the tolerance is reported as rounds",
    file: REFINE,
    from: `if (worst <= limit) return finish(current, positions, worst, "tolerance");`,
    to: `if (worst <= limit) return finish(current, positions, worst, "rounds");`,
  },
  {
    name: "refineFace: boundaryLimited is hardcoded false",
    file: REFINE,
    from: `    boundaryLimited: stoppedBecause === "noSplittableEdge",`,
    to: `    boundaryLimited: false,`,
  },
  {
    name: "trimmedMesh: the verdict is recomputed from the deviation (REDUNDANT GUARD)",
    file: TRIMMED,
    edits: [
      [`if (refined.stoppedBecause === "tolerance") {`, `if (refined.worstDeviation <= tol.tessellation) {`],
      [
        `    stoppedBecause: refined.stoppedBecause,`,
        `    stoppedBecause: refined.stoppedBecause as Exclude<RefinementStop, "tolerance">,`,
      ],
    ],
  },
];

/** One-edit mutants are written as `from`/`to`; normalise them to a list. */
for (const m of MUTANTS) {
  if (!m.edits) m.edits = [[m.from, m.to]];
}

const originals = new Map();
for (const f of [TRIMMED, REFINE]) originals.set(f, readFileSync(f, "utf8"));

const restore = () => {
  for (const [f, text] of originals) writeFileSync(f, text);
};
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(sig, () => {
    restore();
    process.exit(1);
  });
}

const run = (cmd, args) => {
  try {
    execFileSync(cmd, args, { cwd: root, stdio: "pipe", encoding: "utf8" });
    return true;
  } catch {
    return false;
  }
};

const typechecks = () => run("node_modules/.bin/tsc", ["--noEmit"]);
const suitePasses = () => run("node_modules/.bin/vitest", ["run", ...TESTS]);

try {
  process.stdout.write("baseline: ");
  if (!typechecks()) throw new Error("baseline does not typecheck");
  if (!suitePasses()) throw new Error("baseline is not green — fix that first");
  console.log("typechecks, green\n");

  const results = [];
  for (const m of MUTANTS) {
    const text = originals.get(m.file);
    let mutated = text;
    let bad = null;
    for (const [from, to] of m.edits) {
      const hits = mutated.split(from).length - 1;
      if (hits !== 1) {
        bad = `ANCHOR x${hits}`;
        break;
      }
      mutated = mutated.replace(from, to);
    }
    if (bad !== null) {
      results.push([m.name, bad]);
      console.log(`  ${bad.padEnd(9)} ${m.name}`);
      continue;
    }
    writeFileSync(m.file, mutated);
    let verdict;
    if (!typechecks()) verdict = "TYPE";
    else verdict = suitePasses() ? "SURVIVED" : "killed";
    restore();
    results.push([m.name, verdict]);
    console.log(`  ${verdict.padEnd(9)} ${m.name}`);
  }

  const killed = results.filter(([, v]) => v === "killed").length;
  console.log(`\n${killed} of ${MUTANTS.length} killed`);
  for (const [name, v] of results) {
    if (v !== "killed") console.log(`  ⚠ ${v}: ${name}`);
  }
} finally {
  restore();
}
