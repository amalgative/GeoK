import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const run = (): string =>
  execFileSync("node", [join(ROOT, "tools", "scale-triage.mjs")], { encoding: "utf8" });

const counts = (out: string) => {
  const total = out.match(/comparison sites in src\/: (\d+)/);
  const band = out.match(/(\d+) against modelling/);
  const un = out.match(/(\d+) named a tolerance this scan cannot classify — (\d+) UNADJUDICATED/);
  if (!total || !band || !un) throw new Error(`triage output not parseable:\n${out}`);
  return {
    total: Number(total[1]),
    band: Number(band[1]),
    unresolved: Number(un[1]),
    unadjudicated: Number(un[2]),
  };
};

/**
 * ⚠⚠ **The triage tool IS the count, so something has to check the tool.**
 *
 * `tools/scale-triage.mjs` reports how many flat-tolerance comparisons sit in
 * the range where a real drawing can reach them. Nothing verified that number,
 * and hand-counting 57 sites would only produce a second number by the same
 * fallible method.
 *
 * ⚠ Draft's suggestion, which tests the DETECTOR rather than the total: plant a
 * site, confirm the count rises by exactly one, remove it. A tool that finds a
 * comparison it has never seen is a tool that is looking; a total that matches
 * a hand count is two guesses agreeing.
 */
describe("the scale triage counts something real", () => {
  /**
   * ⚠⚠ **Plants REAL SOURCE, in several shapes, and checks WHICH BUCKET each
   * lands in.**
   *
   * Draft found their committed version of this gate planting a fabricated row
   * straight into the classifier, bypassing the scanner — so it tested the
   * bucketing and not the reading, and would have passed on the exact defect it
   * was written for. This one writes into a real file and runs the real tool,
   * but the first version had a subtler form of the same fault: it planted one
   * shape, containing the literal word `modelling`, which is the shape the
   * scanner is built to find. It never tested a tolerance hiding behind another
   * name, and that is the blindness the unresolved bucket exists for.
   *
   * ⚠⚠ Demonstrated: restoring the scanner's original `tol\.`-only pattern as a
   * mutation makes it report **55 sites instead of 64 — nine missing — while
   * still printing "0 UNADJUDICATED"**. A scanner that cannot see a site does
   * not file it as unresolved; it reports nothing, and every check written
   * about the buckets passes. Only a planted site catches that, and only if the
   * plant is a shape the scanner might be blind to.
   */
  it("⚠⚠ sees real source in every shape a tolerance can be written", () => {
    const target = join(ROOT, "src", "area", "area.ts");
    const original = readFileSync(target, "utf8");
    const before = counts(run());

    /** Each plant, and the bucket it must land in. */
    const plants = [
      {
        why: "a Tolerance object, the shape the scanner was built for",
        code: "export const __p1 = (d: number, t: { modelling: number }): boolean => d < t.modelling;",
        bucket: "band" as const,
      },
      {
        why: "a bare parameter, which the first scanner could not see at all",
        code: "export const __p2 = (d: number, modelling: number): boolean => d < modelling;",
        bucket: "band" as const,
      },
      {
        why: "a tolerance behind another name — must surface as UNRESOLVED, not vanish",
        code: "export const __p3 = (d: number, eps: number): boolean => d < eps;",
        bucket: "unresolved" as const,
      },
      {
        why: "a local const, named so the scanner cannot follow it",
        code: "export const __p4 = (d: number, limit: number): boolean => d <= limit;",
        bucket: "unresolved" as const,
      },
    ];

    try {
      for (const plant of plants) {
        writeFileSync(target, `${original}\n// planted by scaleTriage.test.ts\n${plant.code}\n`);
        const after = counts(run());
        if (plant.bucket === "band") {
          expect(after.total, plant.why).toBe(before.total + 1);
          expect(after.band, plant.why).toBe(before.band + 1);
        } else {
          // ⚠ The point of the unresolved bucket: a name the scanner cannot
          // classify must become VISIBLE and unadjudicated, never silently
          // absent. A tool that drops it reports the same totals as a clean run.
          expect(after.total, plant.why).toBe(before.total);
          expect(after.unadjudicated, plant.why).toBeGreaterThan(0);
        }
      }
    } finally {
      writeFileSync(target, original);
    }
    expect(readFileSync(target, "utf8")).toBe(original);
  });

  /**
   * ⚠⚠ **The bucket that must be empty because someone looked, not because
   * nothing could see into it.**
   *
   * Draft found this hole in their own tool and told me to check mine. Theirs
   * binned names it could not follow into the scale-free pile, where a count
   * reads as coverage; mine dropped them entirely, which is quieter and no
   * better. Either way a site nobody examined reads as a site with no problem.
   *
   * ⚠ So every comparison naming a tolerance the scan cannot classify is listed
   * by hand in `ADJUDICATED`, with a reason, and this gate requires nothing to
   * be left over. One of the entries there records a FALSE POSITIVE of the
   * detector rather than deleting it — tuning a pattern until a site disappears
   * is how a detector goes quietly blind.
   */
  /**
   * ⚠⚠ **Verified not to be a tautology, by mutation rather than by reading.**
   *
   * Draft found their equivalent gate was one: it required the unresolved
   * bucket to be EMPTY, and nothing proved the bucket could ever receive
   * anything. Forcing `unresolved = []` passed every check they had.
   *
   * Run here, both directions:
   *
   *     unresolved forced to []        → 2 of 3 tests fail
   *     every site classed RELATIVE    → 2 of 3 tests fail
   *
   * The `> 0` floor and the named-file floor below are what catch the first;
   * the bucket-placement plants catch the second. ⚠ Neither would be caught by
   * a check that only asserts the bucket is empty, which is what this was
   * before Draft's message.
   */
  it("⚠⚠ leaves no comparison unadjudicated", () => {
    const out = run();
    const m = out.match(/(\d+) named a tolerance this scan cannot classify — (\d+) UNADJUDICATED/);
    expect(m, "the triage must report an unresolved bucket at all").not.toBeNull();
    if (!m) return;
    expect(Number(m[1]), "the bucket should not be empty — that would mean the scan stopped looking").toBeGreaterThan(0);
    expect(Number(m[2]), "every unclassifiable site needs a hand-written verdict").toBe(0);

    /**
     * ⚠⚠ The floor NAMES FILES rather than counting them — Draft's correction.
     * A count floor is satisfied by any six sites, so a rename that made the
     * scanner miss these and pick up six others would pass. These are the files
     * that genuinely hide a tolerance behind a name, and one of them,
     * `area/bulge.ts`, holds a real in-band site that no count I published ever
     * contained.
     */
    for (const file of ["area/bulge.ts", "nurbs/tessellate.ts", "step/refineFace.ts"]) {
      expect(out, `${file} must still be seen to hide a named tolerance`).toContain(file);
    }

    // ⚠ And an adjudication whose code has moved under it is reported, not
    // silently trusted. Draft named this hole in their own table; it is closed
    // here only as far as "still about the same code", not "still correct".
    const staleLine = out.match(/(\d+) STALE adjudication/);
    expect(staleLine, "the triage must report staleness at all").not.toBeNull();
    expect(Number(staleLine?.[1]), "an adjudication has gone stale").toBe(0);
    expect(out, "every adjudication must record the premise it was written about").not.toContain(
      "with NO premise recorded",
    );
  });

  it("classifies every site into exactly one bucket", () => {
    const out = run();
    const { total, band } = counts(out);
    const rel = Number(out.match(/(\d+) RELATIVE/)?.[1]);
    const far = Number(out.match(/(\d+) against tessellation/)?.[1]);
    expect(rel + far + band).toBe(total);
    // ⚠ A tool reporting zero in-band sites would pass every other check here
    // while having stopped working. The band is not empty and should not be.
    expect(band).toBeGreaterThan(0);
  });
});
