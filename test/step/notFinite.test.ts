import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { readCurve } from "../../src/step/geometry";
import { parseStepFile } from "../../src/step/parse";

const FIXTURES = join(import.meta.dirname, "fixtures");

const ctx = () => {
  const t = tolerance(1e-9, 0.05);
  if (!t.ok) throw new Error("tolerance");
  return {
    lengthUnit: { name: "MILLI METRE", millimetres: 1 },
    radiansPerAngleUnit: 1,
    tolerance: t.value,
    statedUncertainty: null,
    loops: "fromFileElseInvert" as const,
    partialBodies: "withhold" as const,
    // ⚠ Hand-built context: a new REQUIRED field on StepContext lands here as a
    // type error rather than as `undefined` at runtime, which is the point of
    // it being required.
    triangleBudget: 100_000,
  };
};

/** `b.step` with one entity's text substituted. */
function patched(from: string, to: string) {
  const src = readFileSync(join(FIXTURES, "b.step"), "utf8");
  expect(src, `b.step no longer contains ${from}`).toContain(from);
  const f = parseStepFile(src.replace(from, to));
  if (!f.ok) throw new Error(f.refusal.key);
  return f.value;
}

/**
 * ⚠⚠ **`!(x > 0)` catches NaN and accepts Infinity, and every length guard in
 * the STEP reader had the wrong half.**
 *
 * NaN loses every comparison it takes part in, so `x > 0` is false and the
 * refusal fires. Infinity is **ordered**, so `x > 0` is true and it sails
 * through. `Number.isNaN` does exactly the reverse. Only `Number.isFinite`
 * catches both.
 *
 * Measured before the fix: a `CIRCLE` whose radius is written `1.E400` — which
 * parses to `Infinity` under IEEE 754, and which a text-mangling exporter or a
 * unit conversion can easily produce — was read as a curve without complaint.
 *
 * ⚠ Found by Draft's session reporting the identical signature on their own
 * solid dimensions, where `Math.min(20, 20, Infinity) / 2` produced a confident
 * maximum fillet radius of **10 for a box of infinite height**, and that number
 * reached a drafter inside a refusal message. Same fault, same direction, two
 * repositories, no shared code.
 *
 * **A check written for the costume rather than the fault catches half of it**,
 * and which half is decided by which comparison the author reached for.
 */
describe("⚠⚠ a length that is not a real number", () => {
  const CASES: [string, string][] = [
    ["Infinity", "1.E400"],
    ["negative Infinity", "-1.E400"],
  ];

  for (const [name, literal] of CASES) {
    it(`a CIRCLE of ${name} radius is refused`, () => {
      const file = patched("#25 = CIRCLE('',#26,8.);", `#25 = CIRCLE('',#26,${literal});`);
      const c = readCurve(file, 25, ctx());
      expect(c.ok, "an infinite radius is not a circle").toBe(false);
      if (c.ok) return;
      // ⚠ `stepDegenerateGeometry` until 2026-09-23, from the radius guard.
      // Since then an overflowed REAL is refused where it is READ (`numberAt`,
      // `src/step/model.ts`), before any reader sees it, so every length,
      // coordinate and factor gets the same answer rather than the ones that
      // happen to have a guard. The radius guard stays for zero and negatives.
      expect(c.refusal.key).toBe("geometry.refuse.stepUnexpectedToken");
      expect(c.refusal.params).toMatchObject({ expected: "a finite number", entity: "CIRCLE" });
    });
  }

  /**
   * ⚠ The control, and it is not decoration: the guard that accepts Infinity
   * accepts every finite radius too, so a test that only checks the bad case
   * passes just as well against `return refuse()` with no condition at all.
   */
  it("⚠ an ordinary radius still reads", () => {
    const file = patched("#25 = CIRCLE('',#26,8.);", "#25 = CIRCLE('',#26,8.);");
    const c = readCurve(file, 25, ctx());
    expect(c.ok, c.ok ? "" : c.refusal.key).toBe(true);
  });

  /**
   * ⚠⚠ **Zero was already caught, and that is exactly why nobody looked.**
   * `!(x > 0)` handles zero and NaN correctly, so the guard passed every test
   * anyone thought to write. The half it missed is the half no fixture had.
   */
  it("⚠ zero is still refused, by the same guard", () => {
    const file = patched("#25 = CIRCLE('',#26,8.);", "#25 = CIRCLE('',#26,0.);");
    const c = readCurve(file, 25, ctx());
    expect(c.ok).toBe(false);
    if (c.ok) return;
    expect(c.refusal.key).toBe("geometry.refuse.stepDegenerateGeometry");
  });
});
