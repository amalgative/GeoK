import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * ⚠⚠ **Every module is reachable from the package entry point, or is named
 * here as deliberately internal.**
 *
 * This exists because a whole tier was not. T5's trimmed surfaces, surface
 * crossings, curve tracing, shells, branch points and end pairing — plus both
 * mesh files — were built, tested, mutation-checked, gated and **never
 * exported**. Draft asked to wire `meshBoolean`, was told it existed, checked
 * the installed package and found zero occurrences.
 *
 * ⚠ `packaging.test.ts` verified that `index.ts` SHIPS. Nothing verified that
 * anything reaches it, and the gap between those two is a whole tier wide.
 * **Built is not delivered.**
 *
 * ⚠ Every entry below removes a module from the check by hand, which is the
 * same filter-that-blinds shape the scale triage carries — so each states why
 * it is internal rather than merely being listed.
 */
const INTERNAL: Readonly<Record<string, string>> = {
  "step/invert.ts":
    "⚠⚠ Built, tested, and DELIBERATELY NOT REACHABLE from the entry point yet. " +
    "It derives a face's trimming loop by inverting the surface, for the AP203 " +
    "files that carry no pcurves — every file in NIST's published corpus. " +
    "Measured 2026-09-06: it meshes NIST's 144-face part at 104 faces with the " +
    "shell cracked, which is a HALF BODY, and Draft ruled that a half body is " +
    "worse than none. `StepContext.loops` defaults to `fromFileOnly` so nothing " +
    "changes for a caller until it is right. This entry is the record that it " +
    "is unfinished rather than forgotten.",
  "core/refusal.ts": "the Result type and key list; re-exported by name from core/index",
  "step/metricSeed.ts":
    "interior seeding and metric Delaunay flips for `meshRings` — an implementation " +
    "detail of STEP face meshing, reached through `meshFace`, not a capability",
  "nurbs/basis.ts": "B-spline basis functions — an implementation detail of evaluation",
  "nurbs/bezier.ts": "Bézier extraction used by length and tessellation, not a capability",
  "area/selfintersect.ts": "reached through areaBoolean, which refuses on its behalf",
  "fillet/revolve.ts": "the revolve mesh helper behind filletMesh",
  "step/token.ts": "the STEP lexer",
  "step/model.ts": "STEP entity records, shaped by the reader that produces them",
  "step/refineFace.ts": "the refinement loop inside face meshing",
};

const sourceFiles = (dir: string, out: string[] = []): string[] => {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (entry.endsWith(".ts")) out.push(path);
  }
  return out;
};

describe("everything built is reachable from the entry point", () => {
  const root = new URL("../src", import.meta.url).pathname;
  const index = readFileSync(join(root, "index.ts"), "utf8");

  it("⚠⚠ exports every module that is not named internal", () => {
    const unreachable: string[] = [];
    for (const file of sourceFiles(root)) {
      const rel = file.slice(root.length + 1);
      if (rel === "index.ts") continue;
      if (rel in INTERNAL) continue;
      const spec = `./${rel.replace(/\.ts$/, "")}`;
      if (!index.includes(`"${spec}"`)) unreachable.push(rel);
    }
    expect(
      unreachable,
      "built and not delivered — export it, or name it internal in INTERNAL with a reason",
    ).toEqual([]);
  });

  /**
   * ⚠ The vacuity guard. An `INTERNAL` entry naming a file that no longer
   * exists is a verdict about nothing, and it would quietly permit a future
   * module of the same name to go unexported.
   */
  it("⚠ names no internal module that has been deleted or moved", () => {
    const present = new Set(sourceFiles(root).map((f) => f.slice(root.length + 1)));
    for (const named of Object.keys(INTERNAL)) {
      expect(present.has(named), `${named} is named internal but does not exist`).toBe(true);
    }
  });

  it("⚠ the internal list is not empty, which would mean the check stopped looking", () => {
    expect(Object.keys(INTERNAL).length).toBeGreaterThan(0);
  });
});
