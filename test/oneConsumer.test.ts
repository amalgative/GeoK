import { describe, expect, it } from "vitest";

import { boundsOf } from "../src/area/split";
import { tolerance } from "../src/core/tolerance";
import { distanceToSegmentAt, v2, v3 } from "../src/core/vec";
import {
  meridianPoint, profileArea, profilePerimeter, revolvedArea, revolvedVolume, type Meridian,
} from "../src/fillet/revolve";
import { basisFunsInto, dersBasisFunsInto, findSpan, inDomain, type KnotVector } from "../src/nurbs/basis";
import { nurbsCurve } from "../src/nurbs/curve";

/**
 * ⚠⚠⚠ **A SECOND QUESTION, NOT A SECOND CALLER.**
 *
 * A census found what this file acts on: 42 exported functions in
 * `src/` have exactly one caller, and 30 of them are named by no test at all —
 * so **their single caller's fixtures are the entire specification of what they
 * do, and that caller's tests decide which of their properties anybody has ever
 * checked.**
 *
 * `offsetPolytopeMesh` is why the question exists. One caller, the pyramid; the
 * caller's tests assert volume convergence and outward normals — **the
 * properties that converge** — and it ships a mesh that is not watertight.
 *
 * ⚠ **The fix for that class is not a second call site.** Adding one would
 * exercise the same shapes twice. It is a second QUESTION: a property, a
 * degenerate input, or a value outside the range the one caller happens to
 * produce.
 *
 * ⚠⚠ **Every question here is currently ACQUITTING, and that is the result
 * rather than a disappointment.** 31 asked, 31 passed. The leak was the
 * exception and not the species — which is a thing to have measured rather than
 * assumed in either direction. They stay asked because a property that holds
 * today is not a property that holds tomorrow.
 */

const tol = () => {
  const t = tolerance(1e-9, 0.05);
  if (!t.ok) throw new Error(t.refusal.key);
  return t.value;
};

describe("⚠⚠ single-consumer helpers, asked something their caller never asks", () => {
  /**
   * ⚠⚠ `revolvedVolume` and `revolvedArea` are called once, by the revolution
   * fillet, which emits QUARTER arcs at profile corners and closes with lines.
   * **A full circle and a half-circle are shapes it never produces** — and both
   * have volumes everybody knows, so they are free oracles that owe nothing to
   * this repository.
   */
  describe("revolve.ts — shapes the revolution fillet never emits", () => {
    const R = 10;
    const r = 3;
    const torus: Meridian[] = [{ kind: "arc", centre: v2(R, 0), radius: r, from: 0, to: 2 * Math.PI }];

    it("⚠⚠ a full circle revolved IS a torus — 2π²Rr²", () => {
      expect(revolvedVolume(torus)).toBeCloseTo(2 * Math.PI ** 2 * R * r ** 2, 8);
    });

    it("⚠ and its surface is 4π²Rr", () => {
      expect(revolvedArea(torus)).toBeCloseTo(4 * Math.PI ** 2 * R * r, 8);
    });

    it("⚠⚠ a half-circle closed on the axis IS a sphere — 4πa³/3", () => {
      const a = 4;
      const sphere: Meridian[] = [
        { kind: "arc", centre: v2(0, 0), radius: a, from: -Math.PI / 2, to: Math.PI / 2 },
        { kind: "line", from: v2(0, a), to: v2(0, -a) },
      ];
      expect(revolvedVolume(sphere)).toBeCloseTo((4 / 3) * Math.PI * a ** 3, 8);
      expect(revolvedArea(sphere)).toBeCloseTo(4 * Math.PI * a ** 2, 8);
    });

    /**
     * ⚠ The caller builds ONE winding. A signed area must change sign with the
     * winding and a perimeter must not — asserting both is what stops this
     * passing for a function that ignores direction entirely.
     */
    it("⚠ profileArea is signed and profilePerimeter is not", () => {
      const sq: Meridian[] = [
        { kind: "line", from: v2(1, 0), to: v2(4, 0) },
        { kind: "line", from: v2(4, 0), to: v2(4, 5) },
        { kind: "line", from: v2(4, 5), to: v2(1, 5) },
        { kind: "line", from: v2(1, 5), to: v2(1, 0) },
      ];
      const reversed = [...sq].reverse().map((m): Meridian =>
        m.kind === "line" ? { kind: "line", from: m.to, to: m.from } : m);
      expect(profileArea(sq)).toBeCloseTo(15, 12);
      expect(profileArea(reversed)).toBeCloseTo(-15, 12);
      expect(profilePerimeter(sq)).toBeCloseTo(16, 12);
      expect(profilePerimeter(reversed)).toBeCloseTo(16, 12);
      // A closed circle, which the caller never emits.
      expect(profilePerimeter(torus)).toBeCloseTo(2 * Math.PI * r, 12);
    });

    it("⚠ meridianPoint at t=0 and t=1, which a midpoint sampler never checks", () => {
      const start = meridianPoint(torus[0], 0);
      const end = meridianPoint(torus[0], 1);
      expect(Math.hypot(start.x - (R + r), start.y)).toBeLessThan(1e-12);
      // A full turn must close back onto its own start.
      expect(Math.hypot(end.x - start.x, end.y - start.y)).toBeLessThan(1e-12);
    });
  });

  /**
   * ⚠ `distanceToSegmentAt` is called once, by a mesher, which passes real
   * edges of real solids. A ZERO-LENGTH segment and points beyond both ends are
   * inputs it never sees.
   */
  describe("vec.ts — the degenerate segment its caller never has", () => {
    it("⚠⚠ a zero-length segment is the distance to that point, not NaN", () => {
      expect(distanceToSegmentAt(3, 4, 0, 0, 0, 0, 0, 0, 0)).toBeCloseTo(5, 12);
    });

    it("⚠ a point beyond either end clamps to that end", () => {
      expect(distanceToSegmentAt(10, 0, 0, 0, 0, 0, 2, 0, 0)).toBeCloseTo(8, 12);
      expect(distanceToSegmentAt(-6, 0, 0, 0, 0, 0, 2, 0, 0)).toBeCloseTo(6, 12);
    });

    it("a point ON the segment is zero", () => {
      expect(distanceToSegmentAt(1, 0, 0, 0, 0, 0, 2, 0, 0)).toBeCloseTo(0, 12);
    });
  });

  it("⚠ boundsOf([]) is null rather than an infinite box", () => {
    expect(boundsOf([])).toBe(null);
  });

  /**
   * ⚠⚠⚠ **PARTITION OF UNITY — the defining property of a B-spline basis, and
   * the one its caller cannot fail to satisfy by accident.**
   *
   * `evaluate.ts` multiplies the basis by control points to build a position. A
   * basis summing to 0.999 would shrink every curve UNIFORMLY and still produce
   * a perfectly plausible curve — every shape test would pass and the oracle
   * comparison would be off by a thousandth everywhere.
   *
   * ⚠ **And non-negativity, which every convex-hull bound in this repository
   * rests on** — including the sampler's, whose entire correctness argument is
   * that a rational Bézier lies inside the hull of its control points. A
   * negative basis breaks that bound silently, **and the sum would still be 1**.
   */
  describe("basis.ts — the two properties the whole NURBS half rests on", () => {
    for (const [degree, knots, label] of [
      [3, [0, 0, 0, 0, 1, 2, 3, 4, 4, 4, 4], "uniform cubic with interior knots"],
      [2, [0, 0, 0, 1, 1, 1], "a single quadratic span"],
      [3, [0, 0, 0, 0, 1, 1, 2, 3, 3, 3, 3], "a REPEATED interior knot — C¹, not C²"],
      [1, [0, 0, 1, 2, 3, 3], "degree 1, where the basis is a hat function"],
    ] as const) {
      it(`Σ basis = 1 and every basis ≥ 0 — ${label}`, () => {
        const count = knots.length - degree - 1;
        const k: KnotVector = { degree, count, knots: [...knots] };
        const N = new Float64Array(degree + 1);
        const left = new Float64Array(degree + 1);
        const right = new Float64Array(degree + 1);
        let worst = 0;
        let lowest = Infinity;
        const lo = knots[degree];
        const hi = knots[count];
        for (let i = 0; i <= 400; i++) {
          const u = lo + ((hi - lo) * i) / 400;
          basisFunsInto(k, findSpan(k, u), u, N, left, right);
          let sum = 0;
          for (let j = 0; j <= degree; j++) {
            sum += N[j];
            lowest = Math.min(lowest, N[j]);
          }
          worst = Math.max(worst, Math.abs(sum - 1));
        }
        expect(worst, `worst |Σ−1| across the domain`).toBeLessThan(1e-12);
        expect(lowest, "a negative basis breaks every convex-hull bound").toBeGreaterThanOrEqual(-1e-15);
      });
    }

    /**
     * ⚠ The derivatives of a partition of unity sum to ZERO at every order —
     * differentiate `Σ N = 1` and the right side vanishes.
     *
     * ⚠⚠ `out` is FLAT, `(order+1) × (degree+1)`, plus four scratch buffers.
     * Order 0 is asserted alongside as a CONTROL: it says the layout is being
     * read the way the function writes it, so a zero sum at orders 1 and 2 is
     * the property holding rather than an index landing in unused memory.
     */
    it("⚠⚠ every derivative order sums to 0, with order 0 as the layout control", () => {
      const degree = 3;
      const knots = [0, 0, 0, 0, 1, 2, 3, 4, 4, 4, 4];
      const count = knots.length - degree - 1;
      const k: KnotVector = { degree, count, knots };
      const wide = degree + 3;
      const ders = new Float64Array(3 * (degree + 1));
      const ndu = new Float64Array(wide * wide);
      const a = new Float64Array(2 * wide);
      const dl = new Float64Array(wide);
      const dr = new Float64Array(wide);
      let worstZero = 0;
      let worstOne = 0;
      for (let i = 1; i < 400; i++) {
        const u = (4 * i) / 400;
        dersBasisFunsInto(k, findSpan(k, u), u, 2, ders, ndu, a, dl, dr);
        let s0 = 0;
        for (let j = 0; j <= degree; j++) s0 += ders[j];
        worstOne = Math.max(worstOne, Math.abs(s0 - 1));
        for (const order of [1, 2]) {
          let s = 0;
          for (let j = 0; j <= degree; j++) s += ders[order * (degree + 1) + j];
          worstZero = Math.max(worstZero, Math.abs(s));
        }
      }
      expect(worstOne, "order 0 must still be the partition of unity").toBeLessThan(1e-12);
      expect(worstZero, "orders 1 and 2 must sum to zero").toBeLessThan(1e-9);
    });
  });

  /**
   * ⚠ `inDomain` is called once. Its caller samples the interior, so the
   * ENDPOINTS and the non-finite are the values it never presents — and a NaN
   * loses every comparison, so `u >= lo && u <= hi` rejects it only because
   * `Number.isFinite` is there first.
   */
  it("⚠⚠ inDomain: both endpoints in, NaN and Infinity out", () => {
    const c = nurbsCurve(
      { degree: 2, controls: [v3(0, 0, 0), v3(1, 1, 0), v3(2, 0, 0)], knots: [0, 0, 0, 1, 1, 1] },
      tol(),
    );
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    expect(inDomain(c.value, 0), "the lower endpoint is IN").toBe(true);
    expect(inDomain(c.value, 1), "the upper endpoint is IN").toBe(true);
    expect(inDomain(c.value, 1 + 1e-12), "just outside is OUT").toBe(false);
    expect(inDomain(c.value, Number.NaN), "NaN is OUT").toBe(false);
    expect(inDomain(c.value, Number.POSITIVE_INFINITY), "Infinity is OUT").toBe(false);
  });
});
