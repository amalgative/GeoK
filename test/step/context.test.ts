import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { SI_PREFIX } from "../../src/step/context";
import { importStep } from "../../src/step/import";

/**
 * The SI prefix table — ISO 10303-41's `si_prefix`.
 *
 * ⚠⚠ **This is a structural check standing in for fifteen fixtures that will
 * never exist.** Only `MILLI` and `CENTI` are exercised by a file; mapping
 * `KILO` to 999 broke no test at all before this existed, while breaking
 * `MILLI` broke twelve. A file in kilometres would be read with whatever this
 * table says and nothing downstream would disagree.
 *
 * ⚠ It is honest about its reach: it catches a value that is not a power of
 * ten, a duplicate exponent, and a missing or invented prefix. It would NOT
 * catch `CENTI: 1e-1` — a plausible wrong exponent — and neither would anything
 * else here. That is stated rather than left for a reader to assume the check
 * is stronger than it is.
 */
describe("the SI prefix table", () => {
  it("is exactly ISO 10303-41's enumeration, with nothing missing or invented", () => {
    expect(Object.keys(SI_PREFIX).sort()).toEqual(
      [
        "ATTO", "CENTI", "DECA", "DECI", "EXA", "FEMTO", "GIGA", "HECTO",
        "KILO", "MEGA", "MICRO", "MILLI", "NANO", "PETA", "PICO", "TERA",
      ].sort(),
    );
  });

  it("maps every prefix to a distinct power of ten", () => {
    const exponents = Object.entries(SI_PREFIX).map(([name, factor]) => {
      const e = Math.log10(factor);
      // ⚠ A power of ten to within floating point: 1e-1 is not exactly 0.1.
      expect(Math.abs(e - Math.round(e)), `${name} is not a power of ten`).toBeLessThan(1e-9);
      return Math.round(e);
    });
    expect(new Set(exponents).size, "two prefixes share an exponent").toBe(exponents.length);
  });

  it("orders as the decimal system does, which a transposed pair would break", () => {
    const order = ["ATTO", "FEMTO", "PICO", "NANO", "MICRO", "MILLI", "CENTI", "DECI",
      "DECA", "HECTO", "KILO", "MEGA", "GIGA", "TERA", "PETA", "EXA"];
    const factors = order.map((k) => SI_PREFIX[k]);
    for (let i = 1; i < factors.length; i++) {
      expect(factors[i], `${order[i]} is not larger than ${order[i - 1]}`).toBeGreaterThan(
        factors[i - 1],
      );
    }
  });
});

/**
 * ⚠⚠ **A unit is a finite, positive number of millimetres, or it is refused.**
 * Found by an adversarial audit on 2026-09-23, editing `a-inch.step`'s factor:
 * `0.` imported ok with ZERO triangles and `met: true`; `-25.4` delivered a
 * mirrored solid with `met: true`; `1.E400` gave non-finite positions. And a
 * conversion unit whose base is itself recursed until the stack overflowed,
 * THROWING out of a function that returns a `Result`.
 */
describe("⚠⚠ a unit that is not a length is refused, not applied", () => {
  const inch = readFileSync(new URL("./fixtures/a-inch.step", import.meta.url), "utf8");
  const tol = { modelling: 1e-7, tessellation: 5e-2 } as const;
  const withFactor = (f: string): string => inch.replace("LENGTH_MEASURE(25.4),#3463", `LENGTH_MEASURE(${f}),#3463`);

  it("⚠ the edit reaches the file, and 25.4 still imports", () => {
    // ⚠ Vacuity guard: if the anchor ever stops matching, every case below
    // would import the untouched file and pass for the wrong reason.
    expect(withFactor("99.")).not.toBe(inch);
    const r = importStep(withFactor("25.4"), tol);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.report.lengthUnit.millimetres).toBeCloseTo(25.4, 12);
  });

  for (const factor of ["0.", "-25.4"]) {
    it(`⚠⚠ factor ${factor} refuses stepUnknownUnit`, () => {
      const r = importStep(withFactor(factor), tol);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.refusal.key).toBe("geometry.refuse.stepUnknownUnit");
    });
  }

  // ⚠ An overflowed factor never reaches the unit guard: `numberAt` refuses
  // the REAL itself (see `notFinite.test.ts`). Asserted so the path is known.
  it("⚠⚠ factor 1.E400 is refused as a number before it is a unit", () => {
    const r = importStep(withFactor("1.E400"), tol);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.refusal.params).toMatchObject({ expected: "a finite number" });
  });

  it("⚠⚠ a unit whose base is itself refuses instead of throwing", () => {
    const cyclic = inch.replace("LENGTH_MEASURE(25.4),#3463", "LENGTH_MEASURE(25.4),#346");
    expect(cyclic).not.toBe(inch);
    const r = importStep(cyclic, tol);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.refusal.key).toBe("geometry.refuse.stepUnknownUnit");
  });
});
