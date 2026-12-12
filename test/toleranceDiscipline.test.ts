import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * The tolerance rule, executed rather than remembered.
 *
 * > *Tolerance constants appearing outside the model. The first `1e-9` written
 * > inline, rather than passed in, is the beginning of the end. **Grep for it.***
 *
 * This is that grep, run on every commit instead of when someone remembers. It
 * is deliberately a dumb textual scan and not a type-level device: the failure
 * this describes is a number typed into a comparison in a hurry, and the
 * instrument that catches it has to be one that cannot be routed around by a
 * clever signature.
 *
 * ⚠ **A failure here is not a formatting complaint.** It means a function has
 * started deciding for itself what "the same point" means, which is
 * what kills kernels — the question answered inconsistently in forty places.
 * The fix is to take the number as a parameter, never to add it below.
 */

/** Numbers that are tolerances by their magnitude, whatever they are called. */
const TOLERANCE_SHAPED = /(?<![\w.])\d*\.?\d+e-\d+|(?<![\w.])0\.0{4,}\d+/gi;

/**
 * The only literals in `src/` allowed to look like a tolerance, and why.
 *
 * ⚠ **Every entry needs an argument, and the argument is the point.** This is
 * the same instrument as a "what this deliberately does not do" table: a
 * genuine exception is a visible edit someone has to justify, not a number that
 * appeared in a file. A structural constant that happens to be small — an
 * iteration cap, a Gauss node, a sample count — does not match the pattern
 * above and needs no entry at all.
 *
 * ⚠ **Four entries were argued away rather than added when this list was first
 * needed.** Two finite-difference steps became `Math.cbrt(Number.EPSILON)`,
 * which is derived rather than chosen; two angular floors became caps on a
 * sample COUNT, which says what it means. If an entry can be removed by
 * rewriting the code, it should be.
 */
const ALLOWED: Readonly<Record<string, { readonly literals: readonly string[]; readonly why: string }>> = {
  "step/metricSeed.ts": {
    literals: ["1e-4"],
    why:
      "AXIAL_WEIGHT is not a tolerance: nothing is compared against it. It is a " +
      "dimensionless WEIGHT on the axis of a surface that is straight along it " +
      "(cylinder, cone), where the true metric is degenerate and the in-circle " +
      "test needs some tie-break. Measured insensitive: 1e-6, 1e-4 and 1e-2 " +
      "gave the same or nearly the same triangles.",
  },
  "step/context.ts": {
    // The powers of ten that ISO 10303-41's si_prefix names stand for: EXA
    // through ATTO, in the order `SI_PREFIX` declares them.
    literals: [
      "1e18", "1e15", "1e12", "1e9", "1e6", "1e3", "1e2", "1e1",
      "1e-1", "1e-2", "1e-3", "1e-6", "1e-9", "1e-12", "1e-15", "1e-18",
    ],
    why:
      "These are the DEFINITIONS of milli and micro — exact, dimensionless " +
      "conversion factors between one unit and another — and nothing in that " +
      "file compares anything. The pattern matches them because they are " +
      "written in exponent form, which is the one false positive a " +
      "deliberately dumb grep is entitled to.",
  },
};

/** Source with comments removed — the section is about code, not prose. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (entry.endsWith(".ts")) out.push(path);
  }
  return out;
}

describe("no tolerance constants outside the tolerance model", () => {
  const root = new URL("../src", import.meta.url).pathname;

  for (const file of sourceFiles(root)) {
    const relative = file.slice(root.length + 1);

    it(`src/${relative}`, () => {
      const code = stripComments(readFileSync(file, "utf8"));
      const found = [...code.matchAll(TOLERANCE_SHAPED)].map((m) => m[0]);
      const allowed = ALLOWED[relative]?.literals ?? [];
      const offending = found.filter((literal) => !allowed.includes(literal));
      expect(
        offending,
        `src/${relative} writes a tolerance inline. Every operation takes one explicitly.`,
      ).toEqual([]);
    });
  }

  it("finds the source files it claims to be scanning", () => {
    // A scan that silently walked an empty directory would pass forever.
    expect(sourceFiles(root).length).toBeGreaterThan(5);
  });

  it("would catch the literal the rule names", () => {
    // The guard's own guard: if the pattern stopped matching, every file above
    // would pass for the wrong reason and nothing would say so.
    expect([...stripComments("const eps = 1e-9;").matchAll(TOLERANCE_SHAPED)]).toHaveLength(1);
    expect([...stripComments("// a comment about 1e-9").matchAll(TOLERANCE_SHAPED)]).toHaveLength(0);
    expect([...stripComments("const cap = 24;").matchAll(TOLERANCE_SHAPED)]).toHaveLength(0);
    expect([...stripComments("const node = 0.9739065285171717;").matchAll(TOLERANCE_SHAPED)]).toHaveLength(0);
  });
});
