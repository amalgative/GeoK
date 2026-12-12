import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { v3, type Vec3 } from "../../src/core/vec";
import { domainOf, nurbsCurve } from "../../src/nurbs/curve";
import { pointAt } from "../../src/nurbs/evaluate";

const tol = () => {
  const t = tolerance(1e-12, 1e-9);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/**
 * ⚠⚠ **Böhm knot insertion, written here from the published algorithm and
 * deliberately NOT `src/nurbs/bezier.ts`.**
 *
 * This kernel has its own decomposition. Using it would test de Boor against
 * de Boor-plus-the-kernel's-own-Böhm, where a shared error survives both — and
 * the whole value of the Bernstein route is the independence it buys. Draft's
 * session raised exactly this before I could get it wrong.
 *
 * `Q_i = α_i P_i + (1 − α_i) P_{i−1}` for `k−p+1 ≤ i ≤ k`, with
 * `α_i = (u − U_i) / (U_{i+p} − U_i)`.
 */
function insertKnot(p: number, U: readonly number[], P: readonly Vec3[], u: number) {
  let k = -1;
  for (let i = p; i < U.length - p - 1; i++) {
    if (U[i] <= u && u < U[i + 1]) {
      k = i;
      break;
    }
  }
  if (k < 0) throw new Error(`no span contains u=${u}`);
  const Q: Vec3[] = [];
  for (let i = 0; i <= k - p; i++) Q.push(P[i]);
  for (let i = k - p + 1; i <= k; i++) {
    const a = (u - U[i]) / (U[i + p] - U[i]);
    Q.push(v3(
      a * P[i].x + (1 - a) * P[i - 1].x,
      a * P[i].y + (1 - a) * P[i - 1].y,
      a * P[i].z + (1 - a) * P[i - 1].z,
    ));
  }
  for (let i = k; i < P.length; i++) Q.push(P[i]);
  return { U: [...U.slice(0, k + 1), u, ...U.slice(k + 1)], P: Q };
}

/** Insert every interior knot to full multiplicity — the curve as Béziers. */
function decompose(p: number, U0: readonly number[], P0: readonly Vec3[]) {
  let U = [...U0];
  let P = [...P0];
  let inserted = 0;
  for (;;) {
    const lo = U[p];
    const hi = U[U.length - p - 1];
    const next = U.slice(p + 1, U.length - p - 1).find(
      (u) => u > lo && u < hi && U.filter((x) => x === u).length < p,
    );
    if (next === undefined) break;
    ({ U, P } = insertKnot(p, U, P, next));
    inserted++;
  }
  return { U, P, inserted };
}

const choose = (n: number, k: number): number => {
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return Math.round(r);
};

const bernstein = (C: readonly Vec3[], t: number) => {
  const n = C.length - 1;
  let x = 0;
  let y = 0;
  let z = 0;
  for (let i = 0; i <= n; i++) {
    const b = choose(n, i) * (1 - t) ** (n - i) * t ** i;
    x += b * C[i].x;
    y += b * C[i].y;
    z += b * C[i].z;
  }
  return { x, y, z };
};

/**
 * ⚠⚠ **The last oracle-only path, closed with a closed form.**
 *
 * `bernstein.test.ts` checks every degree against the Bernstein sum — but only
 * for **Béziers**, which by definition have no interior knots. That left one
 * line genuinely resting on agreement rather than proof: **non-cubic curves
 * with interior knots**, carried by geomdl at 1e-12 and Draft at 2.30e-16.
 *
 * ⚠ Böhm's algorithm closes it. Inserting every interior knot to full
 * multiplicity gives **the same curve** expressed as a chain of Béziers, each
 * of which has a closed form. So a general B-spline can be checked without an
 * oracle after all.
 *
 * Measured, degrees 2–5 with three and four genuine spans:
 *
 *     degree 2, 4 spans -> 4 segments, worst 1.36e-15
 *     degree 3, 4 spans -> 4 segments, worst 1.99e-15
 *     degree 4, 4 spans -> 4 segments, worst 2.13e-15
 *     degree 5, 4 spans -> 4 segments, worst 3.23e-15
 *
 * ⚠⚠ **Agreement between two implementations is evidence that they do the same
 * thing. A closed form is evidence that one of them is right.** That is the
 * distinction this file exists to move a path across.
 */
describe("⚠⚠ B-splines with interior knots, against Bernstein via Böhm", () => {
  /** Degree `p` over `spans` genuine knot intervals — multiplicity 1 inside. */
  const make = (p: number, spans: number) => {
    const controls = Array.from({ length: p + spans }, (_, i) =>
      v3(i, (i % 3) - 1 + 0.41 * i, Math.cos(i * 1.3)),
    );
    const knots = [
      ...Array<number>(p + 1).fill(0),
      ...Array.from({ length: spans - 1 }, (_, i) => i + 1),
      ...Array<number>(p + 1).fill(spans),
    ];
    return { controls, knots };
  };

  for (const p of [2, 3, 4, 5]) {
    for (const spans of [3, 4]) {
      it(`degree ${p} over ${spans} spans matches its Bézier decomposition`, () => {
        const { controls, knots } = make(p, spans);

        /**
         * ⚠ Draft's second caution, asserted rather than assumed: a curve whose
         * interior knots are ALREADY at full multiplicity is a Bézier chain and
         * proves nothing new. These must have real continuity to cross.
         */
        const interior = knots.slice(p + 1, knots.length - p - 1);
        expect(interior.length, "no interior knots — this would be a plain Bézier").toBeGreaterThan(0);
        for (const u of interior) {
          expect(knots.filter((x) => x === u).length, `knot ${u} is already full`).toBe(1);
        }

        const c = nurbsCurve({ degree: p, knots, controls }, tol());
        expect(c.ok, c.ok ? "" : c.refusal.key).toBe(true);
        if (!c.ok) return;

        const dec = decompose(p, knots, controls);
        // ⚠ And the decomposition must have DONE something. A no-op returns the
        // original control points and every comparison below then passes
        // trivially — the `[]`-shaped failure this repository keeps finding.
        expect(dec.inserted, "decomposition inserted nothing").toBeGreaterThan(0);
        const segments = (dec.P.length - 1) / p;
        expect(segments, "segment count").toBe(spans);

        const [lo, hi] = domainOf(c.value);
        let worst = 0;
        let compared = 0;
        for (let s = 0; s < segments; s++) {
          const seg = dec.P.slice(s * p, s * p + p + 1);
          const a = dec.U[p + s * p];
          const b = dec.U[p + s * p + p];
          if (!(b > a)) continue;
          for (let k = 0; k <= 40; k++) {
            const t = k / 40;
            const u = a + (b - a) * t;
            if (u < lo || u > hi) continue;
            const got = pointAt(c.value, u);
            expect(got.ok, `refused at u=${u}`).toBe(true);
            if (!got.ok) return;
            const want = bernstein(seg, t);
            compared++;
            worst = Math.max(
              worst,
              Math.hypot(got.value.x - want.x, got.value.y - want.y, got.value.z - want.z),
            );
          }
        }
        /**
         * ⚠⚠ **`41 * spans` exactly — 41 samples (`k = 0…40`) per span, and
         * that is a stronger claim than any bound.** Two `continue`s guard this
         * loop, and an exact count equal to the full grid says **neither ever
         * fired**: every span was non-degenerate and every sample landed inside
         * the domain. A `> 100` bound passed while saying nothing about either.
         *
         * ⚠ Derived rather than literal, because the literal (123 at 3 spans,
         * 164 at 4) hides the structure that makes it checkable. Measured
         * 2026-09-06 — see `tools/loose-controls.mjs`.
         */
        expect(compared, `p=${p}, ${spans} spans: the comparison did not run`).toBe(41 * spans);
        expect(worst, `degree ${p}, ${spans} spans: worst ${worst.toExponential(2)}`)
          .toBeLessThan(1e-13);
      });
    }
  }
});
