import { describe, expect, it } from "vitest";

import golden from "./nurbs.golden.json";
import { ORACLE_CASES, type OracleCase } from "./cases";
import { nurbsCurve } from "../../src/nurbs/curve";
import { derivativesAt } from "../../src/nurbs/evaluate";
import { tolerance } from "../../src/core/tolerance";
import { dist, length as norm, v3, type Vec3 } from "../../src/core/vec";

/**
 * The oracle suite for T0.
 *
 * ⚠ **The standing instruction for reading a failure here:** oracle divergence
 * that gets explained away is the first early-failure signal to watch for, and
 * the argument is that T2's disagreement rate is the best available predictor of
 * T5's. So the thresholds below are single numbers with
 * stated reasons, not per-case allowances: a case that needs its own number is a
 * case that has told you something.
 */

/**
 * How the two implementations are compared — and ⚠ **what the number is divided
 * by**, which is half of what it means.
 *
 * **The denominator is the largest magnitude the ORACLE reaches for THAT ORDER
 * anywhere on that curve.** A point is divided by the largest `|C|`, a first
 * derivative by the largest `|C'|`, a second by the largest `|C''|` — each
 * quantity by its own scale, never by the geometry's.
 *
 * ⚠ **State this beside any figure quoted elsewhere.** Draft's session measured
 * the same eleven cases and reported 2.13e-9 where this reports 8.7e-14 — five
 * orders apart, and neither wrong. They divided a second derivative by the
 * drawing's extent; this divides it by the largest second derivative. On the
 * `extreme-weights` curve `|C''|` reaches 8.157e7 while the geometry is 7
 * across, so the same absolute error of 1.49e-8 reads as 2.13e-9 one way and
 * 1.83e-16 the other. Nothing about a drawing bounds a derivative's magnitude,
 * so dividing one by the drawing's extent flatters or punishes it according to
 * the weights; that is why this file normalises by the quantity itself, and why
 * the convention has to travel with the number.
 *
 * A second derivative that passes through zero cannot be compared relatively
 * against ITSELF at a sample — the denominator vanishes and every implementation
 * "fails" — which is why the denominator is the maximum over the case rather
 * than the value at the sample. And comparing absolutely would let
 * `circle-huge-offset`, whose derivatives run to 1e9, pass on an error a metre
 * wide while `circle-tiny` failed on nothing.
 */
function scaleOf(values: readonly Vec3[]): number {
  return values.reduce((m, v) => Math.max(m, norm(v)), 0);
}

/**
 * Error as a fraction of case scale — or, where the oracle is identically zero,
 * as an absolute.
 *
 * ⚠ **The zero case is not a division-by-zero workaround, it is a stricter
 * test.** `degree1-polyline` has a second derivative that is zero everywhere and
 * exactly zero, because `dersBasisFuns` fills the rows above the degree rather
 * than computing them. Anything but a bit-exact zero from this kernel means that
 * row was computed after all, by a recursion running one order past where its
 * knot differences are defined — so the assertion that catches it is `error < a
 * small number` with no denominator, and the small number is met only by zero.
 */
const relative = (error: number, scale: number): number => (scale === 0 ? error : error / scale);

const asVec = (a: number[]): Vec3 => v3(a[0], a[1], a[2]);

/**
 * The agreement this kernel claims against geomdl, as a fraction of case scale.
 *
 * **Measured, then set with headroom — not chosen and then met.** The table
 * printed by this file's last `it` is the measurement. As of the first commit
 * every case agrees to between 0 and 6.7e-14, which is double-precision
 * round-off and the only agreement two correct implementations of the same
 * maths can have. The single worst is `circle-huge-offset`, whose derivatives
 * are differences of numbers near 6e6, and its 6.7e-14 is cancellation in the
 * doubles rather than disagreement about the geometry.
 *
 * 1e-12 is that worst figure with about fifteen times room. ⚠ It is deliberately
 * NOT loose: the thing to watch is divergence that gets explained away, and a
 * threshold set far above the measurement is how a real regression arrives
 * silently. If a change makes this fail, the first question is what
 * changed in the maths — not what the number should be raised to.
 */
const AGREEMENT = 1e-12;

interface CaseReport {
  readonly name: string;
  readonly point: number;
  readonly first: number;
  readonly second: number;
}

function compare(input: OracleCase, expected: (typeof golden.cases)[number]): CaseReport {
  const tol = tolerance(1e-9, 1e-6);
  expect(tol.ok, "the oracle cases must build a tolerance").toBe(true);
  if (!tol.ok) throw new Error("unreachable");

  const built = nurbsCurve(
    {
      degree: input.degree,
      controls: input.controls.map((p) => v3(p[0], p[1], p[2])),
      knots: input.knots,
      ...(input.weights === undefined ? {} : { weights: input.weights }),
    },
    tol.value,
  );
  expect(built.ok, `${input.name} must be a valid curve`).toBe(true);
  if (!built.ok) throw new Error("unreachable");

  const oraclePoints = expected.samples.map((s) => asVec(s.point));
  const oracleFirst = expected.samples.map((s) => asVec(s.first));
  const oracleSecond = expected.samples.map((s) => asVec(s.second));

  const scales = {
    point: scaleOf(oraclePoints),
    first: scaleOf(oracleFirst),
    second: scaleOf(oracleSecond),
  };

  let worst = { point: 0, first: 0, second: 0 };
  expected.samples.forEach((sample, i) => {
    const got = derivativesAt(built.value, sample.u);
    expect(got.ok, `${input.name} @ u=${sample.u} must evaluate`).toBe(true);
    if (!got.ok) throw new Error("unreachable");
    worst = {
      point: Math.max(worst.point, relative(dist(got.value.point, oraclePoints[i]), scales.point)),
      first: Math.max(worst.first, relative(dist(got.value.first, oracleFirst[i]), scales.first)),
      second: Math.max(
        worst.second,
        relative(dist(got.value.second, oracleSecond[i]), scales.second),
      ),
    };
  });

  return { name: input.name, ...worst };
}

describe("NURBS curve evaluation against geomdl", () => {
  const reports: CaseReport[] = [];

  it("⚠ was generated by geomdl, which another repository is relying on", () => {
    // ⚠⚠ **This assertion protects a test in a DIFFERENT repository.**
    //
    // Draft keeps its own NURBS evaluator (a decision of 2026-09-03) and
    // gates the two against drift by comparing ITS evaluator to THIS committed
    // golden rather than to this kernel. That is the right shape: two
    // implementations compared to each other can drift together and agree all
    // the way down, while two implementations each pinned to geomdl cannot.
    //
    // The arrangement has one failure mode and it is silent. If this golden
    // were ever regenerated from this package's own evaluator instead of from
    // geomdl, Draft's gate would quietly become a sibling comparison and keep
    // passing. Draft guards its side by checking this field; this is the other
    // half, and it lives here because only this repository can keep it true.
    expect(golden.oracle).toContain("geomdl");
  });

  it("has a golden generated from the current case list", () => {
    expect(golden.cases.map((c) => c.name)).toEqual(ORACLE_CASES.map((c) => c.name));
    // The golden carries the curve it describes (see tools/oracle/generate.mjs),
    // so a case edited without regenerating is caught here rather than by
    // testing new geometry against old answers.
    golden.cases.forEach((c, i) => {
      expect(c.input, `${c.name}: golden is stale — npm run oracle:generate`).toEqual(
        JSON.parse(JSON.stringify(ORACLE_CASES[i])),
      );
    });
  });

  for (const input of ORACLE_CASES) {
    const expected = golden.cases.find((c) => c.name === input.name);

    it(`${input.name} — ${input.why}`, () => {
      expect(expected, `no golden for ${input.name}`).toBeDefined();
      const report = compare(input, expected!);
      reports.push(report);
      expect(report.point, `${input.name}: point`).toBeLessThan(input.agreement ?? AGREEMENT);
      expect(report.first, `${input.name}: first derivative`).toBeLessThan(input.agreement ?? AGREEMENT);
      expect(report.second, `${input.name}: second derivative`).toBeLessThan(input.agreement ?? AGREEMENT);
    });
  }

  it("reports the divergence rate to watch", () => {
    const rows = reports
      .slice()
      .sort((a, b) => b.second - a.second)
      .map(
        (r) =>
          `  ${r.name.padEnd(30)} point ${r.point.toExponential(1)}  d1 ${r.first.toExponential(1)}  d2 ${r.second.toExponential(1)}`,
      );
    console.log(`worst relative divergence from geomdl, by case:\n${rows.join("\n")}`);
    expect(reports.length).toBe(ORACLE_CASES.length);
  });
});
