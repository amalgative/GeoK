import { describe, expect, it } from "vitest";

import { draftCurve, draftSpan } from "../../src/adapters/draft";
import { nurbsCurve, type NurbsCurveInput } from "../../src/nurbs/curve";
import { arcLength } from "../../src/nurbs/length";
import { RefusalError } from "../../src/core/refusal";
import { tolerance, type Tolerance } from "../../src/core/tolerance";
import { v3 } from "../../src/core/vec";

/**
 * The Draft seam.
 *
 * Draft's design calls `Curve`'s four methods "the highest-leverage four functions in the
 * project": anything satisfying them gets Draft's intersection, TRIM, EXTEND,
 * FILLET, CHAMFER, offset and Intersection snap. This file is the check that
 * they are satisfied in the sense Draft means, not merely in the sense
 * TypeScript can see — a `deriv` returning the right SHAPE and the wrong
 * derivative type-checks perfectly.
 */

function tol(modelling = 1e-11, tessellation = 1e-6): Tolerance {
  const t = tolerance(modelling, tessellation);
  if (!t.ok) throw new Error("unreachable");
  return t.value;
}

const r2 = Math.SQRT1_2;

/** The rational circle, with a knot domain that is NOT [0, 1]. */
const circleOverTwoToFive: NurbsCurveInput = {
  degree: 2,
  controls: [
    v3(1, 0, 0), v3(1, 1, 0), v3(0, 1, 0), v3(-1, 1, 0), v3(-1, 0, 0),
    v3(-1, -1, 0), v3(0, -1, 0), v3(1, -1, 0), v3(1, 0, 0),
  ],
  knots: [2, 2, 2, 2.75, 2.75, 3.5, 3.5, 4.25, 4.25, 5, 5, 5],
  weights: [1, r2, 1, r2, 1, r2, 1, r2, 1],
};

function build(input: NurbsCurveInput, t: Tolerance) {
  const c = nurbsCurve(input, t);
  if (!c.ok) throw new Error(`build refused: ${c.refusal.key}`);
  return c.value;
}

describe("the Draft Curve adapter", () => {
  const t = tol();
  const curve = build(circleOverTwoToFive, t);
  const adapted = draftCurve(curve, t);
  if (!adapted.ok) throw new Error(`adapter refused: ${adapted.refusal.key}`);
  const c = adapted.value;

  it("runs u across [0, 1] whatever the knot domain says", () => {
    // Draft's contract: "u ∈ [0,1] across the whole curve". The knots here run 2 to 5, so a
    // curve that leaked its own parameterisation would land at 2 and 5 — or,
    // worse, evaluate the extrapolated polynomial and return something
    // plausible off the end of the circle.
    expect(Math.hypot(c.at(0).x - 1, c.at(0).y)).toBeLessThan(1e-12);
    expect(Math.hypot(c.at(1).x - 1, c.at(1).y)).toBeLessThan(1e-12);
    expect(Math.hypot(c.at(0.5).x + 1, c.at(0.5).y)).toBeLessThan(1e-12);
  });

  it("reports derivatives with respect to Draft's u, not the knot vector's", () => {
    // ⚠ The check that catches a missing `(hi − lo)` and, more importantly, a
    // missing SQUARE on the second derivative — the mistake a suite of
    // normalised [0,1] test curves cannot see. Central differences of `at` are
    // an independent statement about `deriv`: they know nothing about the chain
    // rule this adapter applies, only about the function it applies it to.
    //
    // A C² curve rather than the circle above, and that is not a convenience:
    // the nine-point circle's interior knots sit at multiplicity 2 = degree, so
    // its PARAMETERISATION is only C⁰ there even though its geometry is smooth,
    // and a central difference straddling one measures the kink rather than the
    // derivative. The first version of this test did exactly that and reported
    // a 1e-4 disagreement that was entirely the finite difference's own.
    const smooth = build(
      {
        degree: 3,
        controls: [
          v3(0, 0, 0), v3(1, 3, 0), v3(3, -2, 0), v3(5, 4, 0), v3(7, 1, 0), v3(9, 0, 0),
        ],
        knots: [2, 2, 2, 2, 3, 4, 5, 5, 5, 5],
      },
      t,
    );
    const adaptedSmooth = draftCurve(smooth, t);
    if (!adaptedSmooth.ok) throw new Error(`adapter refused: ${adaptedSmooth.refusal.key}`);
    const c = adaptedSmooth.value;

    // **Richardson-extrapolated central differences.** A plain central
    // difference is second-order, so at a usable step it disagrees with the
    // truth by ~1e-7 on this curve — which is far below a wrong chain-rule
    // factor and still too coarse to be worth asserting on, because the number
    // being asserted would be mostly the difference's own truncation error.
    // Combining two step sizes cancels the leading term and leaves the
    // measurement about this adapter rather than about calculus.
    const richardson = (f: (h: number) => { x: number; y: number }) => {
      const coarse = f(2e-3);
      const fine = f(1e-3);
      return { x: (4 * fine.x - coarse.x) / 3, y: (4 * fine.y - coarse.y) / 3 };
    };

    let worstFirst = 0;
    let worstSecond = 0;
    for (let i = 1; i < 20; i++) {
      const u = i / 20;
      const here = c.at(u);

      const fdFirst = richardson((h) => {
        const before = c.at(u - h);
        const after = c.at(u + h);
        return { x: (after.x - before.x) / (2 * h), y: (after.y - before.y) / (2 * h) };
      });
      const fdSecond = richardson((h) => {
        const before = c.at(u - h);
        const after = c.at(u + h);
        return {
          x: (after.x - 2 * here.x + before.x) / (h * h),
          y: (after.y - 2 * here.y + before.y) / (h * h),
        };
      });

      const first = c.deriv(u);
      const second = c.deriv2(u);
      worstFirst = Math.max(
        worstFirst,
        Math.hypot(first.x - fdFirst.x, first.y - fdFirst.y) / Math.hypot(first.x, first.y),
      );
      worstSecond = Math.max(
        worstSecond,
        Math.hypot(second.x - fdSecond.x, second.y - fdSecond.y) / Math.hypot(second.x, second.y),
      );
    }

    // Measured, then set with headroom, as in the oracle suite: these land at
    // about 1.5e-13 and 1.1e-10. A missing domain-width factor would show up as a
    // relative error near 0.67 and a missing square as one near 8, so the gap
    // between what is asserted and what would fail is eight orders of magnitude.
    expect(worstFirst).toBeLessThan(1e-10);
    expect(worstSecond).toBeLessThan(1e-7);
  });

  it("samples within the chord tolerance it is handed, tagged with Draft's u", () => {
    for (const chord of [1e-2, 1e-4]) {
      const samples = c.samples(chord);
      expect(samples[0].u).toBe(0);
      expect(samples[samples.length - 1].u).toBe(1);
      for (let i = 1; i < samples.length; i++) {
        expect(samples[i].u).toBeGreaterThan(samples[i - 1].u);
      }
      // On a unit circle the sagitta of a chord is measurable directly, so this
      // checks the promise rather than the sample count.
      for (let i = 1; i < samples.length; i++) {
        const a = samples[i - 1].p;
        const b = samples[i].p;
        const midChord = Math.hypot((a.x + b.x) / 2, (a.y + b.y) / 2);
        expect(1 - midChord).toBeLessThanOrEqual(chord);
      }
    }
  });

  it("throws a keyed refusal rather than returning a polyline that misses", () => {
    // The one throwing path in the package (see `RefusalError`), and the reason
    // it is a throw: Draft's signature has nowhere to put a reason.
    let caught: unknown;
    try {
      c.samples(0);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(RefusalError);
    expect((caught as RefusalError).refusal.key).toBe("geometry.refuse.toleranceNotPositive");
  });

  it("refuses a curve that does not lie in Draft's plane", () => {
    const spatial = build(
      {
        degree: 3,
        controls: [v3(0, 0, 0), v3(1, 2, 0), v3(3, 1, 0.5), v3(5, 0, 0)],
        knots: [0, 0, 0, 0, 1, 1, 1, 1],
      },
      t,
    );
    const refused = draftCurve(spatial, t);
    expect(refused.ok).toBe(false);
    if (refused.ok) throw new Error("unreachable");
    expect(refused.refusal.key).toBe("geometry.refuse.notPlanarXY");
    // The reason names the offending control point, so a caller can say
    // WHICH one rather than "somewhere in this spline".
    expect(refused.refusal.params?.index).toBe("2");
  });
});

describe("the Draft Span adapter", () => {
  const t = tol();
  const curve = build(circleOverTwoToFive, t);

  it("reports the same length the kernel does", () => {
    const span = draftSpan(curve, t);
    if (!span.ok) throw new Error(`refused: ${span.refusal.key}`);
    const table = arcLength(curve, t);
    if (!table.ok) throw new Error("unreachable");
    expect(span.value.length).toBe(table.value.total);
    expect(Math.abs(span.value.length - 2 * Math.PI)).toBeLessThan(1e-11);
  });

  it("divides a circle into equal arcs, which is what DIVIDE asks for", () => {
    const span = draftSpan(curve, t);
    if (!span.ok) throw new Error(`refused: ${span.refusal.key}`);

    // DIVIDE wants "equal intervals along its true length". On a circle that has
    // an analytic consequence nothing here computed: twelve equal arcs are
    // twelve equal chords, and their tangents turn by exactly 2π/12 each.
    const n = 12;
    const stations = Array.from({ length: n + 1 }, (_, i) =>
      span.value.at((span.value.length * i) / n),
    );

    const chords = stations
      .slice(1)
      .map((s, i) => Math.hypot(s.point.x - stations[i].point.x, s.point.y - stations[i].point.y));
    const expectedChord = 2 * Math.sin(Math.PI / n);
    for (const chord of chords) expect(Math.abs(chord - expectedChord)).toBeLessThan(1e-9);

    for (let i = 1; i <= n; i++) {
      // The tangent of a circle traversed counter-clockwise leads the radius by
      // a quarter turn; unwrapped, the station angles advance by 2π/n.
      const turned = stations[i].angle - stations[0].angle;
      const unwrapped = turned < 0 ? turned + 2 * Math.PI : turned;
      const expectedTurn = ((2 * Math.PI * i) / n) % (2 * Math.PI);
      const error = Math.abs(unwrapped - expectedTurn);
      expect(Math.min(error, Math.abs(error - 2 * Math.PI))).toBeLessThan(1e-8);
    }
  });

  it("clamps a distance past the end, which is Draft's contract and not the kernel's", () => {
    const span = draftSpan(curve, t);
    if (!span.ok) throw new Error(`refused: ${span.refusal.key}`);
    const end = span.value.at(span.value.length);
    const past = span.value.at(span.value.length * 2);
    expect(past.point).toEqual(end.point);

    // …while the kernel underneath refuses the same distance, because there the
    // caller has a channel for a reason.
    const table = arcLength(curve, t);
    if (!table.ok) throw new Error("unreachable");
    const refused = table.value.paramAt(table.value.total * 2);
    expect(refused.ok).toBe(false);
  });
});
