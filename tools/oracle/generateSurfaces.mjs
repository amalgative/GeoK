/**
 * Regenerate the checked-in SURFACE oracle golden.
 *
 * ⚠⚠ **The same harness as `generate.mjs`, retargeted.** Until this file no
 * surface in this kernel had been checked against an independent
 * implementation; the figures quoted around the repository were all curve
 * figures. Draft asked which of the seventeen surface exports were covered
 * immediately before building on them, and the honest answer was that none had
 * a second implementation behind it.
 *
 *   npm run oracle:surfaces        write test/oracle/surface.golden.json
 *   npm run oracle:surfaces:check fail if the committed golden is stale
 *
 * **The golden is committed and the oracle is not run in the test suite**, which
 * is the same arrangement Draft uses for `npm run dxf:oracle`. The reason is not
 * speed: it is that a suite which regenerates its own expectations cannot fail.
 * If the oracle ran inline, a change to this kernel that also changed how the
 * harness called geomdl would produce a matching pair of wrong numbers and a
 * green tick. Committing the numbers makes divergence a diff a human reads.
 *
 * ⚠⚠ **This golden is load-bearing in another repository.** Draft compares its
 * own NURBS evaluator against this file rather than against this package, so
 * that the two are each pinned to geomdl instead of to each other. Regenerating
 * it from anything but geomdl would turn Draft's drift gate into a sibling
 * comparison that passes for ever. `test/oracle/nurbs.oracle.test.ts` asserts
 * the provenance; do not route around it.
 *
 * `--check` is the other half — it catches a case list edited without
 * regenerating, which would otherwise test the new curves against the old
 * answers and, for any case whose name survived, silently test nothing.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { SURFACE_ORACLE_CASES as ORACLE_CASES } from "../../test/oracle/surfaceCases.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");
const python = join(repo, "tools", ".venv", "bin", "python");
const goldenPath = join(repo, "test", "oracle", "surface.golden.json");

const check = process.argv.includes("--check");

const work = mkdtempSync(join(tmpdir(), "surface-oracle-"));
try {
  const inPath = join(work, "cases.json");
  const outPath = join(work, "golden.json");
  writeFileSync(inPath, JSON.stringify({ cases: ORACLE_CASES }, null, 1));

  execFileSync(python, [join(here, "surface_oracle.py"), inPath, outPath], { stdio: "inherit" });

  // The case definitions travel INTO the golden, not just their results. A
  // golden that carries the curve it describes can be diffed against the case
  // list by anyone reading the file, and cannot be quietly re-pointed at a
  // different curve by an edit that keeps the name.
  const produced = JSON.parse(readFileSync(outPath, "utf8"));
  produced.cases = produced.cases.map((c, i) => ({
    ...c,
    input: ORACLE_CASES[i],
  }));
  const text = `${JSON.stringify(produced, null, 1)}\n`;

  if (check) {
    let existing;
    try {
      existing = readFileSync(goldenPath, "utf8");
    } catch {
      console.error("no golden committed — run: npm run oracle:generate");
      process.exit(1);
    }
    if (existing !== text) {
      console.error(
        "the committed oracle golden does not match what geomdl produces now.\n" +
          "either the case list changed and needs regenerating, or the oracle moved.\n" +
          "run: npm run oracle:generate, and READ the diff before committing it.",
      );
      process.exit(1);
    }
    console.log(`oracle golden is current — ${produced.cases.length} cases`);
  } else {
    writeFileSync(goldenPath, text);
    console.log(`wrote ${goldenPath} — ${produced.cases.length} cases`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
