#!/usr/bin/env node
/**
 * `act` over the real workflow, with the result CHECKED rather than inferred
 * from an exit code.
 *
 * ⚠⚠ Draft's session found that asking `act` for an event a workflow does not
 * declare can run nothing and report success. On act 0.2.89 here it exits 1
 * with "Could not find any stages to run" — but that is a fact about this
 * version, and relying on it means the day act changes, or the day a trigger
 * is renamed, this gate passes by doing nothing. A gate whose green means
 * "no work was attempted" is the failure mode this whole project spent a day on.
 *
 * So the run is required to PRODUCE ITS EVIDENCE: the job must report success,
 * and the suite must report a plausible number of tests. Neither can happen
 * without the container actually having run.
 */
import { spawnSync } from "node:child_process";

const r = spawnSync("act", [
  "workflow_dispatch", "-W", ".github/workflows/gate.yml",
  "--container-architecture", "linux/amd64",
], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
const fail = (why) => { console.error(out.split("\n").slice(-25).join("\n")); console.error(`\n⚠ container gate: ${why}`); process.exit(1); };

if (r.error) fail(`act did not run: ${r.error.message}`);
if (r.status !== 0) fail(`act exited ${r.status}`);
if (!/Job succeeded/.test(out)) fail("act exited 0 but no job reported success — nothing ran");

// ⚠ The suite's own count, read out of the container's output. A workflow that
// skipped its test step, or whose test step matched no files, cannot produce
// this line — which is the point of asserting it rather than the exit code.
const m = out.match(/total (\d+)\s+passed (\d+)\s+failed (\d+)\s+skipped (\d+)/);
if (!m) fail("no test summary in the container output — did the vitest step run?");
const [, total, passed, failed, skipped] = m.map(Number);
if (total < 400) fail(`only ${total} tests assembled in the container`);
if (failed > 0) fail(`${failed} failed in the container`);

console.log(`GREEN  container  ${passed}/${total} passed, ${skipped} skipped`);
console.log("  ⚠ a different OS image and no Draft — the only check here with real environment independence");
