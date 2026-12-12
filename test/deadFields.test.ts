import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every field of every exported interface, and whether anything ever fills it.
 *
 * ⚠⚠ **An exported field that is never written is a stronger defect than an
 * exported function that is never tested. A function nobody tested might work;
 * a field nobody writes is guaranteed not to.** Draft's PM's sentence, and it is
 * the reason this file exists.
 *
 * ## ⚠ What prompted it, and it had already reached two consumers
 *
 * `FaceMesh` returned `edges: new Map()` at all four of its return sites, never
 * populated it, and **did not declare it on the interface** — so `tsc` never
 * mentioned it. A Draft session put it in the five-field shape they proposed for
 * a Draft entity; I replied that I was adopting it. **Both of us believed in a
 * boundary that was an empty Map**, and it was caught only because they measured
 * 150 faces instead of reading one.
 *
 * ⚠⚠ That is the worst shape a defect can take. Not absent, not wrong — EMPTY.
 * A face with no boundary is not an error anywhere downstream: it snaps to
 * nothing and silhouettes as nothing, and every type checks out.
 *
 * ⚠ It was also the SECOND thing two sessions agreed on and neither checked.
 * Agreement between two readers is not evidence; it is the condition under which
 * nobody looks.
 */

const SRC = new URL("../src/", import.meta.url).pathname;

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : [],
  );

/**
 * ⚠⚠ **Declared and deliberately never built HERE.** Draft's §16.11 shear and
 * taper are on `FilletExtrusion` **only so they can be refused**: Draft's params
 * carry them, the adapter casts, and a tapered solid filleted as a straight
 * prism would be given a confident wrong number. Present and refused is the
 * honest state, and `fillet.ts` reads both at exactly one site to do it.
 *
 * ⚠ Anything else appearing here is a finding. Add to this list only with the
 * reason, and only when the field is read somewhere that acts on its absence.
 */
const DECLARED_TO_BE_REFUSED = new Set(["FilletExtrusion.slide", "FilletExtrusion.taper"]);

describe("⚠⚠ no exported field is declared and never filled", () => {
  it("every interface field is constructed somewhere, or is listed as refused", () => {
    const files = walk(SRC);
    const all = files.map((f) => readFileSync(f, "utf8")).join("\n");

    const orphans: string[] = [];
    let fields = 0;
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const block of text.matchAll(/export interface (\w+)\s*\{([\s\S]*?)\n\}/g)) {
        const [, name, body] = block;
        for (const decl of body.matchAll(/^\s*readonly\s+(\w+)\??:/gm)) {
          const field = decl[1];
          fields++;
          // ⚠ The lookbehind excludes the DECLARATIONS themselves, so no
          // subtraction is needed — and getting that wrong is what made the
          // first version of this sweep report 30 false positives including
          // `Shell.genus`, which is built two lines from where it is declared.
          const explicit = new RegExp(`(?<!readonly )(?<!\\w)\\b${field}:\\s`).test(all);
          const shorthand = new RegExp(`[{,]\\s*${field}\\s*[,}]`).test(all);
          const assigned = new RegExp(`\\.${field}\\s*=[^=]`).test(all);
          if (!explicit && !shorthand && !assigned) orphans.push(`${name}.${field}`);
        }
      }
    }

    // ⚠ A sweep over nothing passes, so the field count is pinned too.
    expect(fields, "declared fields swept").toBeGreaterThan(200);
    expect(new Set(orphans)).toEqual(DECLARED_TO_BE_REFUSED);
  });
});
