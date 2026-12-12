import { describe, expect, it } from "vitest";

import { ORACLE_CASES } from "../oracle/cases";
import { nurbsCurve, domainOf, type NurbsCurve } from "../../src/nurbs/curve";
import { pointAt } from "../../src/nurbs/evaluate";
import { tessellate, tessellateRange } from "../../src/nurbs/tessellate";
import { tolerance, type Tolerance } from "../../src/core/tolerance";
import { distanceToSegment } from "../../src/core/vec";
import { v3 } from "../../src/core/vec";

/**
 * The tessellation tolerance, checked by MEASURING the thing it
 * promises rather than by counting the points it produced.
 *
 * The subdivision decides where to split by probing three parameters per
 * interval — `tessellate.ts` says so and says why that is a sampled test rather
 * than a bound. This file is the other end of that admission: it re-measures
 * every retained chord at 65 parameters, far denser than the splitter looked,
 * and asserts the promise held. A tessellator whose probe set was too sparse
 * fails here rather than in a drawing.
 */

function tol(tessellation: number): Tolerance {
  const t = tolerance(1e-9, tessellation);
  if (!t.ok) throw new Error("unreachable");
  return t.value;
}

function build(input: (typeof ORACLE_CASES)[number], t: Tolerance): NurbsCurve {
  const built = nurbsCurve(
    {
      degree: input.degree,
      controls: input.controls.map((p) => v3(p[0], p[1], p[2])),
      knots: input.knots,
      ...(input.weights === undefined ? {} : { weights: input.weights }),
    },
    t,
  );
  if (!built.ok) throw new Error(`${input.name}: ${built.refusal.key}`);
  return built.value;
}

/** The worst distance from the true curve to the polyline standing in for it. */
function worstDeviation(c: NurbsCurve, samples: readonly { u: number; p: ReturnType<typeof v3> }[]): number {
  let worst = 0;
  for (let i = 0; i + 1 < samples.length; i++) {
    const a = samples[i];
    const b = samples[i + 1];
    for (let k = 1; k < 64; k++) {
      const u = a.u + ((b.u - a.u) * k) / 64;
      const p = pointAt(c, u);
      if (!p.ok) throw new Error("unreachable");
      worst = Math.max(worst, distanceToSegment(p.value, a.p, b.p));
    }
  }
  return worst;
}

describe("tessellation", () => {
  // A tolerance relative to each curve's own size, so `circle-tiny` and
  // `circle-huge-offset` are asked for the same FIDELITY rather than the same
  // absolute number — which for the tiny one would be coarser than the curve.
  const scaleOf = (input: (typeof ORACLE_CASES)[number]): number => {
    const xs = input.controls.map((p) => Math.hypot(p[0], p[1], p[2]));
    return Math.max(...xs, 1e-12);
  };

  for (const input of ORACLE_CASES) {
    it(`${input.name} stays inside the chord tolerance it was given`, () => {
      const limit = scaleOf(input) * 1e-4;
      const t = tol(limit);
      const c = build(input, t);

      const result = tessellate(c, t);
      expect(result.ok, `${input.name} tessellation refused`).toBe(true);
      if (!result.ok) throw new Error("unreachable");

      expect(worstDeviation(c, result.value.samples), `${input.name}`).toBeLessThanOrEqual(limit);
    });
  }

  it("puts a sample at every domain end and every interior knot", () => {
    // The knots are where a curve can have a corner. A tessellation that
    // interpolated across one would round it off and no deviation test would
    // catch it, because the chord it skipped was never a chord.
    const input = ORACLE_CASES.find((c) => c.name === "repeated-interior-knot-c0")!;
    const t = tol(1e-3);
    const c = build(input, t);
    const result = tessellate(c, t);
    if (!result.ok) throw new Error("unreachable");

    const [lo, hi] = domainOf(c);
    const us = result.value.samples.map((s) => s.u);
    expect(us[0]).toBe(lo);
    expect(us[us.length - 1]).toBe(hi);
    for (const k of c.knots) {
      if (k > lo && k < hi) expect(us, `knot ${k}`).toContain(k);
    }
  });

  it("returns more points as the tolerance tightens, and stays monotone in u", () => {
    const input = ORACLE_CASES.find((c) => c.name === "circle-rational-quadratic")!;
    const counts = [1e-2, 1e-4, 1e-6].map((limit) => {
      const t = tol(limit);
      const result = tessellate(build(input, t), t);
      if (!result.ok) throw new Error("unreachable");
      const us = result.value.samples.map((s) => s.u);
      for (let i = 1; i < us.length; i++) expect(us[i]).toBeGreaterThan(us[i - 1]);
      return result.value.samples.length;
    });
    expect(counts[1]).toBeGreaterThan(counts[0]);
    expect(counts[2]).toBeGreaterThan(counts[1]);
  });
});

describe("⚠⚠ withinTolerance answers the CALLER's question, not the kernel's", () => {
  /**
   * `coarser(tol, c.tolerance)` is right: a curve built at 1e-3 cannot
   * be sampled at 1e-9, because the geometry was never that good.
   *
   * ⚠⚠ What was wrong is what the flag then REPORTED. It was measured against
   * the effective limit, so that case came back `withinTolerance: true` — the
   * flag asserting a bound that was never met. Draft's session found it at the
   * seam, where it would have rendered every spline in the application at 1e-3
   * regardless of the request: visibly faceted curves at every zoom.
   *
   * ⚠ That is worse than the empty list it replaced. An empty list draws
   * nothing and gets reported in an hour; this draws something plausible and
   * slightly wrong, and nobody reports it.
   */
  const T = (t: number) => {
    const r = tolerance(1e-9, t);
    if (!r.ok) throw new Error("unreachable");
    return r.value;
  };
  const curveAt = (built: number) => {
    const c = nurbsCurve(
      { degree: 3, controls: [[0, 0], [1, 2], [3, -1], [4, 1.5]].map(([x, y]) => v3(x, y, 0)),
        knots: [0, 0, 0, 0, 1, 1, 1, 1] },
      T(built),
    );
    if (!c.ok) throw new Error(c.refusal.key);
    return c.value;
  };

  for (const [built, asked, want] of [
    [1e-3, 1e-3, true],
    [1e-3, 1e-6, false],
    [1e-3, 1e-9, false],
    [1e-6, 1e-9, false],
    [1e-9, 1e-9, true],
  ] as const) {
    it(`built at ${built}, asked for ${asked} -> withinTolerance ${want}`, () => {
      const r = tessellate(curveAt(built), T(asked));
      expect(r.ok).toBe(true);
      if (!r.ok) throw new Error("unreachable");
      expect(r.value.withinTolerance).toBe(want);
      // ⚠ And the points are still returned in every case — the flag reports
      // the shortfall, it does not withhold the answer.
      expect(r.value.samples.length).toBeGreaterThan(2);
    });
  }
});


describe("⚠⚠ the Bézier cache serves the same geometry every time", () => {
  /**
   * `bezierSegments` is memoised per curve — 45% of tessellation, and it
   * depends only on the curve. The failure mode of that cache is not a wrong
   * answer on the first call but a DIFFERENT answer on the second, if anything
   * downstream mutates a segment it was handed by reference.
   *
   * ⚠ Nothing does today: `tessellateRange` filters and `restrict`s into new
   * objects, and `restrict` builds via `subdivide` rather than in place. This
   * asserts it stays true, because the symptom would be geometry that changes
   * under repetition — which no other test in this repository would see, since
   * they all tessellate once.
   */
  const T = (t: number) => {
    const r = tolerance(1e-9, t);
    if (!r.ok) throw new Error("unreachable");
    return r.value;
  };

  it("⚠ tessellating the same curve twice gives identical points", () => {
    const c = nurbsCurve(
      { degree: 3, controls: [[0, 0], [1, 2], [3, -1], [4, 1.5], [6, 0]].map(([x, y]) => v3(x, y, 0)),
        knots: [0, 0, 0, 0, 0.5, 1, 1, 1, 1] },
      T(1e-4),
    );
    if (!c.ok) throw new Error(c.refusal.key);
    const first = tessellate(c.value, T(1e-4));
    const second = tessellate(c.value, T(1e-4));
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) throw new Error("unreachable");
    expect(second.value.samples.length).toBe(first.value.samples.length);
    for (let i = 0; i < first.value.samples.length; i++) {
      // ⚠ toBe, not toBeCloseTo. A cache cannot be allowed to drift AT ALL.
      expect(second.value.samples[i].u).toBe(first.value.samples[i].u);
      expect(second.value.samples[i].p.x).toBe(first.value.samples[i].p.x);
      expect(second.value.samples[i].p.y).toBe(first.value.samples[i].p.y);
    }
  });

  it("⚠ a RANGE tessellation does not disturb the whole-curve one that follows", () => {
    const c = nurbsCurve(
      { degree: 3, controls: [[0, 0], [1, 2], [3, -1], [4, 1.5], [6, 0]].map(([x, y]) => v3(x, y, 0)),
        knots: [0, 0, 0, 0, 0.5, 1, 1, 1, 1] },
      T(1e-4),
    );
    if (!c.ok) throw new Error(c.refusal.key);
    const before = tessellate(c.value, T(1e-4));
    tessellateRange(c.value, 0.2, 0.6, T(1e-4));   // restricts segments in between
    const after = tessellate(c.value, T(1e-4));
    expect(before.ok && after.ok).toBe(true);
    if (!before.ok || !after.ok) throw new Error("unreachable");
    expect(after.value.samples.length).toBe(before.value.samples.length);
    const lastA = after.value.samples[after.value.samples.length - 1];
    const lastB = before.value.samples[before.value.samples.length - 1];
    expect(lastA.p.x).toBe(lastB.p.x);
  });
});
