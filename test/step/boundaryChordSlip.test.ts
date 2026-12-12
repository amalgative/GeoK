import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { dist, v2, v3 } from "../../src/core/vec";
import { nurbsSurface, surfacePointAt } from "../../src/nurbs/surface";
import { readContext } from "../../src/step/context";
import { meshFace, readFaceRings } from "../../src/step/face";
import { distanceToNurbs } from "../../src/step/invert";
import { parseStepFile, type StepFile } from "../../src/step/parse";
import { refineFace } from "../../src/step/refineFace";

/**
 * ⚠⚠⚠ **A trimming chord measured through its PARAMETERS reads its tangential
 * slip as distance, and refinement can never remove it.**
 *
 * A surface with no closed-form distance was measured by the gap between a
 * flat point and the surface at its interpolated `(u, v)`. On a boundary chord
 * that gap is mostly ALONG the edge wherever the parameter runs unevenly
 * along it, and a boundary edge is never split: the triangle holding it is
 * re-measured every round, its apex is bisected halfway onto the chord, and
 * the face runs out of rounds with a zero-area triangle lying on its boundary.
 * `linkrods.step` face 17221 at 1e-3: 4.481× reported, a chord whose true
 * distance is 0.297×.
 *
 * Both faces below are EXACT in truth — a plane and a cylinder, each written
 * with an uneven parameter — so any deviation reported is the measure's.
 */

const file = (text: string): StepFile => {
  const parsed = parseStepFile(text);
  if (!parsed.ok) throw new Error(parsed.refusal.key);
  return parsed.value;
};
const at = (f: StepFile, tess: number) => {
  const t = tolerance(1e-7, tess);
  if (!t.ok) throw new Error("tolerance");
  const c = readContext(f, t.value);
  if (!c.ok) throw new Error(c.refusal.key);
  return c.value;
};

const header = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#1 = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );
#2 = ( NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.) );
#3 = ( GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNIT_ASSIGNED_CONTEXT((#1,#2)) REPRESENTATION_CONTEXT('','') );
`;
const footer = `ENDSEC;
END-ISO-10303-21;
`;

/**
 * The square `[0, 10]²` in `z = 0` as a degree-2 B-spline whose `x` runs
 * 0, 1, 10 over its control points: `x(½) = 3`, so the bottom chord's
 * midpoint (5, 0, 0) is 2 from the surface at its parameter midpoint and 0
 * from the surface. Face #56.
 */
const FLAT = file(`${header}#10 = CARTESIAN_POINT('',(0.,0.,0.));
#11 = CARTESIAN_POINT('',(0.,10.,0.));
#12 = CARTESIAN_POINT('',(1.,0.,0.));
#13 = CARTESIAN_POINT('',(1.,10.,0.));
#14 = CARTESIAN_POINT('',(10.,0.,0.));
#15 = CARTESIAN_POINT('',(10.,10.,0.));
#16 = B_SPLINE_SURFACE_WITH_KNOTS('',2,1,((#10,#11),(#12,#13),(#14,#15)),.UNSPECIFIED.,.F.,.F.,.F.,(3,3),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.);
#20 = VERTEX_POINT('',#10);
#21 = VERTEX_POINT('',#14);
#22 = VERTEX_POINT('',#15);
#23 = VERTEX_POINT('',#11);
#30 = DIRECTION('',(1.,0.,0.));
#31 = DIRECTION('',(0.,1.,0.));
#32 = VECTOR('',#30,1.);
#33 = VECTOR('',#31,1.);
#34 = LINE('',#10,#32);
#35 = LINE('',#14,#33);
#36 = LINE('',#11,#32);
#37 = LINE('',#10,#33);
#40 = EDGE_CURVE('',#20,#21,#34,.T.);
#41 = EDGE_CURVE('',#21,#22,#35,.T.);
#42 = EDGE_CURVE('',#23,#22,#36,.T.);
#43 = EDGE_CURVE('',#20,#23,#37,.T.);
#50 = ORIENTED_EDGE('',*,*,#40,.T.);
#51 = ORIENTED_EDGE('',*,*,#41,.T.);
#52 = ORIENTED_EDGE('',*,*,#42,.F.);
#53 = ORIENTED_EDGE('',*,*,#43,.F.);
#54 = EDGE_LOOP('',(#50,#51,#52,#53));
#55 = FACE_OUTER_BOUND('',#54,.T.);
#56 = ADVANCED_FACE('',(#55),#16,.T.);
${footer}`);

/**
 * A quarter cylinder, radius 10 and height 10, as a SURFACE_OF_REVOLUTION of
 * a straight line written as a degree-2 B-spline with `z` running 0, 1, 10.
 * The meridian edges are single chords with the same slip. Face #56.
 */
const TURNED = file(`${header}#10 = CARTESIAN_POINT('',(0.,0.,0.));
#11 = DIRECTION('',(0.,0.,1.));
#12 = DIRECTION('',(1.,0.,0.));
#14 = CARTESIAN_POINT('',(10.,0.,0.));
#15 = CARTESIAN_POINT('',(10.,0.,1.));
#16 = CARTESIAN_POINT('',(10.,0.,10.));
#17 = B_SPLINE_CURVE_WITH_KNOTS('',2,(#14,#15,#16),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.);
#18 = AXIS1_PLACEMENT('',#10,#11);
#19 = SURFACE_OF_REVOLUTION('',#17,#18);
#20 = CARTESIAN_POINT('',(0.,10.,0.));
#21 = CARTESIAN_POINT('',(0.,10.,10.));
#22 = VERTEX_POINT('',#14);
#23 = VERTEX_POINT('',#20);
#24 = VERTEX_POINT('',#21);
#25 = VERTEX_POINT('',#16);
#30 = AXIS2_PLACEMENT_3D('',#10,#11,#12);
#31 = CIRCLE('',#30,10.);
#32 = CARTESIAN_POINT('',(0.,0.,10.));
#33 = AXIS2_PLACEMENT_3D('',#32,#11,#12);
#34 = CIRCLE('',#33,10.);
#35 = VECTOR('',#11,1.);
#36 = LINE('',#20,#35);
#37 = LINE('',#14,#35);
#40 = EDGE_CURVE('',#22,#23,#31,.T.);
#41 = EDGE_CURVE('',#23,#24,#36,.T.);
#42 = EDGE_CURVE('',#25,#24,#34,.T.);
#43 = EDGE_CURVE('',#22,#25,#37,.T.);
#50 = ORIENTED_EDGE('',*,*,#40,.T.);
#51 = ORIENTED_EDGE('',*,*,#41,.T.);
#52 = ORIENTED_EDGE('',*,*,#42,.F.);
#53 = ORIENTED_EDGE('',*,*,#43,.F.);
#54 = EDGE_LOOP('',(#50,#51,#52,#53));
#55 = FACE_OUTER_BOUND('',#54,.T.);
#56 = ADVANCED_FACE('',(#55),#19,.T.);
${footer}`);

describe("⚠⚠⚠ a boundary chord's slip is not a deviation", () => {
  it("⚠⚠ a flat B-spline face is met, not stalled at 40× on its bottom chord", () => {
    const tess = 5e-2;
    const m = meshFace(FLAT, 56, at(FLAT, tess));
    if (!m.ok) throw new Error(m.refusal.key);
    // Every vertex is on z = 0, so the truth is exactly zero.
    expect(m.value.mesh.positions.every((p) => p.z === 0)).toBe(true);
    // Was 2.0 (40× τ), all 24 rounds, 120 triangles.
    expect(m.value.worstDeviation).toBeLessThanOrEqual(tess);
  });

  it("⚠⚠ and so is a cylinder turned from an unevenly parametrised line", () => {
    const tess = 5e-2;
    const m = meshFace(TURNED, 56, at(TURNED, tess));
    if (!m.ok) throw new Error(m.refusal.key);
    // Was 2.0 reported (40× τ) against a true 0.963 τ. The walk ran only
    // between the limit and twice it, and a boundary chord is never split.
    expect(m.value.worstDeviation).toBeLessThanOrEqual(tess);
    const P = m.value.mesh.positions;
    let worst = 0;
    for (const [a, b, c] of m.value.mesh.triangles) {
      for (const [w0, w1] of [[1 / 3, 1 / 3], [0.5, 0.5], [0.5, 0], [0, 0.5]]) {
        const w2 = 1 - w0 - w1;
        const r = Math.hypot(P[a].x * w0 + P[b].x * w1 + P[c].x * w2, P[a].y * w0 + P[b].y * w1 + P[c].y * w2);
        worst = Math.max(worst, 10 - r);
      }
    }
    // ⚠ And the report is not BELOW the truth at the points both measure.
    expect(m.value.worstDeviation).toBeGreaterThanOrEqual(worst - 1e-12);
  });
});

describe("⚠⚠ distanceToNurbs", () => {
  const rings = readFaceRings(FLAT, 56, at(FLAT, 5e-2));
  if (!rings.ok) throw new Error(rings.refusal.key);
  const surface = rings.value.surface;
  if (surface.kind !== "nurbs") throw new Error(surface.kind);

  it("finds the true distance from a seed that is only tangentially wrong", () => {
    // (5, 0, 0.3) is 0.3 above the plane; at the seed u = ½ the surface is at x = 3.
    expect(distanceToNurbs(surface.surface, v3(5, 0, 0.3), v2(0.5, 0))).toBeCloseTo(0.3, 9);
  });

  it("⚠ never reports less than the truth, from any seed", () => {
    const p = v3(5, 5, 0.3);
    for (const seed of [v2(0, 0), v2(1, 1), v2(0.5, 0.5), v2(-3, 7), v2(0.9, 0.1)]) {
      expect(distanceToNurbs(surface.surface, p, seed)).toBeGreaterThanOrEqual(0.3 - 1e-12);
    }
  });

  it("⚠ and never EXTRAPOLATES past the patch: beyond its edge the nearest point is the edge", () => {
    // 5 past x = 10 and 0.3 up: nearest patch point is (10, 5, 0).
    expect(distanceToNurbs(surface.surface, v3(15, 5, 0.3), v2(0.5, 0.5))).toBeCloseTo(Math.hypot(5, 0.3), 9);
  });

  /**
   * ⚠⚠ **A seed past a CLOSED direction's seam is WRAPPED, not clamped.** A
   * ring across the seam of a closed B-spline is continuous in parameter
   * space, so a triangle there interpolates a parameter past `hi`. Clamped,
   * the seed sits on the seam and every step towards the foot is clamped back:
   * the walk measures the distance to the SEAM. The cylinder of
   * `closedBSplineSurface.test.ts`: radius 10, closed in `v` with period 4.
   */
  it("⚠⚠ wraps a seed past the seam of a closed direction by its period", () => {
    const t = tolerance(1e-7, 5e-2);
    if (!t.ok) throw new Error("tolerance");
    const w = Math.SQRT1_2;
    const ring = [
      [1, 0],
      [1, 1],
      [0, 1],
      [-1, 1],
      [-1, 0],
      [-1, -1],
      [0, -1],
      [1, -1],
      [1, 0],
    ];
    const cylinder = nurbsSurface(
      {
        degreeU: 1,
        degreeV: 2,
        controls: [0, 20].map((z) => ring.map(([x, y]) => v3(10 * x, 10 * y, z))),
        knotsU: [0, 0, 1, 1],
        knotsV: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4],
        weights: [0, 1].map(() => ring.map((_, j) => (j % 2 ? w : 1))),
      },
      t.value,
    );
    if (!cylinder.ok) throw new Error(cylinder.refusal.key);
    // 0.3 outside the wall at v = 0.2, just past the seam at v = 0 ≡ 4.
    const foot = surfacePointAt(cylinder.value, 0.5, 0.2);
    const out = Math.hypot(foot.x, foot.y);
    const p = v3((foot.x * (out + 0.3)) / out, (foot.y * (out + 0.3)) / out, foot.z);
    expect(dist(p, foot)).toBeCloseTo(0.3, 12);
    // Seeded at the UNWRAPPED spelling, v = 4.2.
    const periods = { u: null, v: 4 };
    expect(distanceToNurbs(cylinder.value, p, v2(0.5, 4.2), periods)).toBeCloseTo(0.3, 9);
    // ⚠ Without the period the same seed measures the seam: 3.030, ten
    // times the truth. Still an upper bound, and no measure at all.
    expect(distanceToNurbs(cylinder.value, p, v2(0.5, 4.2))).toBeGreaterThan(3);
  });
});

/**
 * ⚠⚠⚠ **A B-spline chord whose worst point is OFF its midpoint.**
 *
 * `linkrods.step` face 18165 at 5e-3: an edge read 0.94τ at its midpoint and
 * 1.01τ at 0.375 along it, and the face reported its tolerance met. Three
 * things stood between the climb and that point, each measured here to be
 * load-bearing on its own:
 *
 * 1. the climb ran from `CLIMB_FROM` (0.95) of the limit, so a midpoint at
 *    0.93τ was never climbed at all;
 * 2. a B-spline had no signed distance, so it took the unsigned route, whose
 *    climb runs only where the quadratic fit finds no interior peak;
 * 3. the climb started at the CENTROID, and from there it must beat the
 *    midpoint in one step to move at all.
 *
 * The surface is the graph `z = (1 − |x|)·E·3y(1 − y)²` over `[−1, 1]²`,
 * a ridge along `x = 0` whose height peaks at `y = ⅓`, and the patch is two
 * triangles sharing the chord from `(0, 0)` to `(0, 1)` under the ridge. That
 * chord's vertical gap is `E·3y(1 − y)²`: `0.375E` at its midpoint and `4E/9`
 * at `y = ⅓`, 1.185× more. The limit is set so the midpoint reads 0.93τ or
 * 0.97τ; the truth there is 1.10τ or 1.15τ.
 */
describe("⚠⚠⚠ a B-spline chord whose worst point is off its midpoint", () => {
  const E = 0.01;
  const g = (y: number): number => E * 3 * y * (1 - y) ** 2;
  for (const ratio of [0.93, 0.97]) {
    it(`⚠⚠ is climbed and split when its midpoint reads ${ratio}τ`, () => {
      const tau = g(0.5) / ratio;
      const t = tolerance(1e-7, tau);
      if (!t.ok) throw new Error("tolerance");
      const row = (x: number, s: number) => [0, 1 / 3, 2 / 3, 1].map((y, j) => v3(x, y, j === 1 ? s * E : 0));
      const net = nurbsSurface(
        {
          degreeU: 1,
          degreeV: 3,
          controls: [row(-1, 0), row(0, 1), row(1, 0)],
          knotsU: [0, 0, 0.5, 1, 1],
          knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
        },
        t.value,
      );
      if (!net.ok) throw new Error(net.refusal.key);
      const surface = { kind: "nurbs" as const, id: 1, surface: net.value, periods: { u: null, v: null } };
      const parameters = [v2(0.5, 0), v2(0.5, 1), v2(1, 0.5), v2(0, 0.5)];
      const positions = parameters.map((p) => surfacePointAt(net.value, p.x, p.y));
      const r = refineFace(
        positions,
        parameters,
        [
          [0, 2, 1],
          [0, 1, 3],
        ],
        new Set(["0,2", "1,2", "1,3", "0,3"]),
        surface,
        t.value,
        100_000,
      );
      expect(r.worstDeviation).toBeLessThanOrEqual(tau);
      // ⚠⚠ Measured here by the VERTICAL gap to the graph, an upper bound on
      // the distance, at 91 points of every triangle: whatever it says is
      // within the limit is within it in truth. Before the fix the patch came
      // back as its two triangles, met, with the chord 1.10τ off at y = ⅓.
      const P = r.mesh.positions;
      const n = 12;
      let worst = 0;
      for (const [a, b, c] of r.mesh.triangles) {
        for (let i = 0; i <= n; i++) {
          for (let j = 0; j <= n - i; j++) {
            const w0 = i / n;
            const w1 = j / n;
            const w2 = 1 - w0 - w1;
            const x = P[a].x * w0 + P[b].x * w1 + P[c].x * w2;
            const y = P[a].y * w0 + P[b].y * w1 + P[c].y * w2;
            const z = P[a].z * w0 + P[b].z * w1 + P[c].z * w2;
            worst = Math.max(worst, Math.abs(z - (1 - Math.abs(x)) * g(y)));
          }
        }
      }
      expect(worst).toBeLessThanOrEqual(tau);
    });
  }
});
