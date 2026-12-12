/**
 * The surface oracle case list — the curve oracle, one dimension up.
 *
 * ⚠⚠ **Until this file, NO surface in this kernel was checked against an
 * independent implementation.** The 2e-16-against-geomdl figure quoted around
 * this repository is a CURVE figure. Surfaces were checked
 * against analytic closed forms, against the STEP corpus, and against their own
 * defining equations — all arithmetic, all valuable, and none of them a second
 * implementation of the evaluation algorithm.
 *
 * ⚠ Found by Draft asking which of the seventeen surface exports were covered
 * and to what standard, immediately before building a drafter-facing feature on
 * them.
 *
 * ## ⚠⚠ The failure a curve suite structurally cannot have
 *
 * **A surface has two parameters and they can be swapped.** Every case below
 * whose two directions differ — in degree, in knot vector, in control-net
 * dimension — would catch a transposition that a symmetric case cannot see. A
 * suite of square bicubic patches on `[0,1]²` would agree with an evaluator that
 * had `u` and `v` the wrong way round throughout.
 */

import type { NurbsSurface } from "../../src/nurbs/surface";

export interface SurfaceOracleCase {
  readonly name: string;
  /** What this case is FOR — printed on failure. */
  readonly why: string;
  readonly degreeU: number;
  readonly degreeV: number;
  /** `controls[i][j]` — `i` indexes `u`, `j` indexes `v`. */
  readonly controls: readonly (readonly (readonly [number, number, number])[])[];
  readonly knotsU: readonly number[];
  readonly knotsV: readonly number[];
  readonly weights?: readonly (readonly number[])[];
  readonly params: readonly (readonly [number, number])[];
}

const R2 = Math.SQRT1_2;

/**
 * Parameters worth asking about in one direction: both domain ends, every
 * distinct interior knot, a whisker either side of each, and a non-round
 * interior grid.
 *
 * ⚠ The same reasoning as the curve list's `paramsFor` — a value AT a knot and
 * one just below take different branches of the span search and must still agree
 * to within the surface's continuity there.
 */
function alongOne(degree: number, knots: readonly number[], count: number): number[] {
  const lo = knots[degree];
  const hi = knots[count];
  const out = new Set<number>([lo, hi]);
  const span = hi - lo;
  for (const k of knots) {
    if (k <= lo || k >= hi) continue;
    out.add(k);
    out.add(k - span * 1e-7);
    out.add(k + span * 1e-7);
  }
  for (const f of [0.09, 0.41, 0.73]) out.add(lo + span * f);
  return [...out].filter((u) => u >= lo && u <= hi).sort((a, b) => a - b);
}

function withParams(c: Omit<SurfaceOracleCase, "params">): SurfaceOracleCase {
  const us = alongOne(c.degreeU, c.knotsU, c.controls.length);
  const vs = alongOne(c.degreeV, c.knotsV, c.controls[0].length);
  const params: [number, number][] = [];
  for (const u of us) for (const v of vs) params.push([u, v]);
  return { ...c, params };
}

/** A flat patch's control net, `nu × nv`, spanning `[0,w] × [0,h]` at height `z`. */
const grid = (nu: number, nv: number, w: number, h: number, z = 0) =>
  Array.from({ length: nu }, (_, i) =>
    Array.from({ length: nv }, (_, j): [number, number, number] => [
      (w * i) / (nu - 1),
      (h * j) / (nv - 1),
      z,
    ]),
  );

export const SURFACE_ORACLE_CASES: readonly SurfaceOracleCase[] = [
  withParams({
    name: "bilinear-plane",
    why: "The simplest possible patch — degree 1 in both. Every derivative is constant and the second partials are exactly zero, so an evaluator that returns noise instead of zero has nowhere to hide.",
    degreeU: 1,
    degreeV: 1,
    controls: grid(2, 2, 7, 3),
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
  }),
  withParams({
    name: "asymmetric-degrees",
    why: "⚠⚠ Degree 1 in u and degree 3 in v, on a 2×5 net over DIFFERENT knot domains. A u/v transposition is a compile error for the net and a wrong answer for everything else — this is the case a square bicubic patch cannot catch.",
    degreeU: 1,
    degreeV: 3,
    controls: [
      [[0, 0, 0], [0, 2, 1], [0, 4, -1], [0, 6, 2], [0, 8, 0]],
      [[5, 0, 1], [5, 2, -2], [5, 4, 3], [5, 6, -1], [5, 8, 1]],
    ],
    knotsU: [0, 0, 1, 1],
    knotsV: [2, 2, 2, 2, 3.5, 5, 5, 5, 5],
  }),
  withParams({
    name: "rational-cylinder-quarter",
    why: "A quarter cylinder: rational quadratic around, linear along. The weights are √½ on the middle column only, so a weight applied to the wrong index moves the surface off the circle rather than merely reshaping it.",
    degreeU: 2,
    degreeV: 1,
    controls: [
      [[1, 0, 0], [1, 0, 4]],
      [[1, 1, 0], [1, 1, 4]],
      [[0, 1, 0], [0, 1, 4]],
    ],
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0, 0, 1, 1],
    weights: [[1, 1], [R2, R2], [1, 1]],
  }),
  withParams({
    name: "bicubic-interior-knots",
    why: "⚠ Degree 3 both ways with an interior knot in each — the shape real data is made of. All 10,194 splines in a working drawing set are degree 3, and a surface built from them will land here.",
    degreeU: 3,
    degreeV: 3,
    controls: [
      [[0, 0, 0], [0, 1, 1], [0, 2, -1], [0, 3, 0], [0, 4, 2]],
      [[1, 0, 1], [1, 1, 3], [1, 2, 0], [1, 3, -2], [1, 4, 1]],
      [[2, 0, -1], [2, 1, 0], [2, 2, 4], [2, 3, 1], [2, 4, -1]],
      [[3, 0, 0], [3, 1, -2], [3, 2, 1], [3, 3, 3], [3, 4, 0]],
      [[4, 0, 2], [4, 1, 1], [4, 2, -1], [4, 3, 0], [4, 4, 1]],
    ],
    knotsU: [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
    knotsV: [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
  }),
  withParams({
    name: "repeated-interior-knot-v",
    why: "⚠⚠ A knot of multiplicity 2 in v ONLY, so the surface drops to C1 along one family of isocurves and stays C2 along the other. An evaluator that shares one span search between the directions gets this wrong in exactly one of them.",
    degreeU: 2,
    degreeV: 3,
    controls: [
      [[0, 0, 0], [0, 1, 2], [0, 2, -1], [0, 3, 1], [0, 4, 0], [0, 5, 2]],
      [[2, 0, 1], [2, 1, -1], [2, 2, 3], [2, 3, 0], [2, 4, 1], [2, 5, -1]],
      [[4, 0, -1], [4, 1, 2], [4, 2, 0], [4, 3, 2], [4, 4, -2], [4, 5, 1]],
    ],
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0, 0, 0, 0, 0.4, 0.4, 1, 1, 1, 1],
  }),
  withParams({
    name: "offset-domains-both",
    why: "Knot domains of [3, 8] in u and [-2, 1] in v — what a STEP B_SPLINE_SURFACE actually states. geomdl normalises both onto [0,1] and the harness maps back, so this case tests that map in two directions at once, with different scales so a single shared factor cannot pass.",
    degreeU: 2,
    degreeV: 2,
    controls: [
      [[0, 0, 0], [0, 2, 1], [0, 4, 0]],
      [[3, 0, 1], [3, 2, -2], [3, 4, 1]],
      [[6, 0, 0], [6, 2, 1], [6, 4, 0]],
    ],
    knotsU: [3, 3, 3, 8, 8, 8],
    knotsV: [-2, -2, -2, 1, 1, 1],
  }),
  withParams({
    name: "extreme-weights",
    why: "⚠ Weights spanning four orders — 1e-3 to 1e2 — on a rational biquadratic. The denominator varies by five orders across the patch, which is where a projection that divides at the wrong moment loses its digits.",
    degreeU: 2,
    degreeV: 2,
    controls: [
      [[0, 0, 0], [0, 1, 2], [0, 2, 0]],
      [[1, 0, 3], [1, 1, -4], [1, 2, 3]],
      [[2, 0, 0], [2, 1, 2], [2, 2, 0]],
    ],
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0, 0, 0, 1, 1, 1],
    weights: [
      [1, 1e-3, 1],
      [1e2, 1, 1e-2],
      [1, 1e1, 1],
    ],
  }),
  withParams({
    name: "collapsed-row-pole",
    why: "⚠⚠ An entire control ROW at one point — a pole, the way a revolved sphere ends. `∂S/∂v` vanishes identically along that edge and the normal is undefined there. This is the configuration that produced sixteen coincident vertices one ulp apart and a non-manifold sphere, recorded in `tessellateSurface`.",
    degreeU: 2,
    degreeV: 2,
    controls: [
      [[0, 0, 5], [0, 0, 5], [0, 0, 5]],
      [[3, 0, 2], [3, 3, 2], [0, 3, 2]],
      [[5, 0, 0], [5, 5, 0], [0, 5, 0]],
    ],
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0, 0, 0, 1, 1, 1],
  }),
];

/** The same case as a `NurbsSurface`, for the side under test. */
export const surfaceOf = (c: SurfaceOracleCase): Omit<NurbsSurface, "tolerance"> => ({
  degreeU: c.degreeU,
  degreeV: c.degreeV,
  controls: c.controls.map((row) => row.map(([x, y, z]) => ({ x, y, z }))),
  knotsU: [...c.knotsU],
  knotsV: [...c.knotsV],
  ...(c.weights === undefined ? {} : { weights: c.weights.map((r) => [...r]) }),
});
