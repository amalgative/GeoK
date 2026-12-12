import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { secondFormOf, seedGrid } from "../../src/step/metricSeed";
import { surfaceAt, type StepSurface } from "../../src/step/surface";
import { parseStepFile } from "../../src/step/parse";
import { readContext } from "../../src/step/context";
import { meshFace } from "../../src/step/face";
import { importStep, unsharedEdgeCount } from "../../src/step/import";
import { readSurface } from "../../src/step/surface";
import { instancesOf, recordNamed, refAt } from "../../src/step/model";
import { tolerance } from "../../src/core/tolerance";
import { cross, dot, scale, sub, v2, v3, type Vec3 } from "../../src/core/vec";

const frame = { origin: v3(0, 0, 0), x: v3(1, 0, 0), y: v3(0, 1, 0), z: v3(0, 0, 1) };
const tol = { modelling: 1e-7, tessellation: 5e-3 } as const;

/**
 * The second fundamental form, NUMERICALLY: second differences of `surfaceAt`
 * projected on the unit normal. Independent of `secondFormOf`'s closed forms,
 * which are what everything in `metricSeed.ts` stands on.
 */
function secondFormNumerically(s: StepSurface, u: number, v: number): { L: number; M: number; N: number } {
  const h = 1e-4;
  const P = (a: number, b: number): Vec3 => surfaceAt(s, a, b);
  const d2 = (a: Vec3, b: Vec3, c: Vec3): Vec3 => scale(sub(sub(a, scale(b, 2)), scale(c, -1)), 1 / (h * h));
  const Su = scale(sub(P(u + h, v), P(u - h, v)), 1 / (2 * h));
  const Sv = scale(sub(P(u, v + h), P(u, v - h)), 1 / (2 * h));
  const n = cross(Su, Sv);
  const unit = scale(n, 1 / Math.hypot(n.x, n.y, n.z));
  const Suu = d2(P(u + h, v), P(u, v), P(u - h, v));
  const Svv = d2(P(u, v + h), P(u, v), P(u, v - h));
  const Suv = scale(
    sub(sub(P(u + h, v + h), P(u + h, v - h)), sub(P(u - h, v + h), P(u - h, v - h))),
    1 / (4 * h * h),
  );
  return { L: dot(Suu, unit), M: dot(Suv, unit), N: dot(Svv, unit) };
}

describe("⚠⚠ secondFormOf agrees with the surface it describes", () => {
  const surfaces: StepSurface[] = [
    { kind: "sphere", id: 1, placement: frame, radius: 9 },
    { kind: "cylinder", id: 2, placement: frame, radius: 4 },
    { kind: "cone", id: 3, placement: frame, radius: 5, semiAngle: Math.PI / 6 },
    { kind: "torus", id: 4, placement: frame, major: 10, minor: 3 },
    // A revolution of a circle in the x–z plane: a torus by another route,
    // whose form comes from the profile's derivatives, not a closed formula.
    {
      kind: "revolution",
      id: 5,
      curve: {
        kind: "circle",
        id: 50,
        placement: { origin: v3(10, 0, 0), x: v3(1, 0, 0), y: v3(0, 0, 1), z: v3(0, -1, 0) },
        radius: 3,
      },
      origin: v3(0, 0, 0),
      axis: v3(0, 0, 1),
    },
  ];
  for (const s of surfaces) {
    it(`${s.kind}: |L| and N match, and M is zero`, () => {
      const form = secondFormOf(s, tol);
      expect(form).not.toBeNull();
      if (form === null) return;
      // ⚠ v = 2.5 on the torus is its inner half, where L < 0: a saddle. The
      // metric takes |L|, which is what this compares.
      for (const [u, v] of [[0.3, 0.2], [1.1, -0.7], [2.0, 2.5]]) {
        const numeric = secondFormNumerically(s, u, v);
        expect(Math.abs(Math.abs(numeric.L) - form.L(v))).toBeLessThan(1e-5 * Math.max(1, form.L(v)));
        expect(Math.abs(Math.abs(numeric.N) - form.N(v))).toBeLessThan(1e-5 * Math.max(1, form.N(v)));
        expect(Math.abs(numeric.M)).toBeLessThan(1e-5);
      }
    });
  }
});

it("⚠⚠ a profile NOT in a plane through the axis is left unseeded", () => {
  // A skew line revolves into a hyperboloid, whose parameter lines are not
  // lines of curvature: M ≠ 0, which the diagonal metric cannot express.
  const skew: StepSurface = {
    kind: "revolution",
    id: 6,
    curve: { kind: "line", id: 60, origin: v3(5, 0, 0), direction: v3(0, 1, 1) },
    origin: v3(0, 0, 0),
    axis: v3(0, 0, 1),
  };
  expect(secondFormOf(skew, tol)).toBeNull();
});

describe("⚠⚠ seedGrid", () => {
  const sphere = secondFormOf({ kind: "sphere", id: 1, placement: frame, radius: 9 }, tol)!;
  const quad = [v2(0, 0), v2(1, 0), v2(1, 1), v2(0, 1)];

  it("⚠ seeds only strictly inside the face", () => {
    const seeds = seedGrid([quad], sphere, 5e-3, 100_000);
    expect(seeds.length).toBeGreaterThan(0);
    for (const p of seeds) {
      expect(p.x > 0 && p.x < 1 && p.y > 0 && p.y < 1).toBe(true);
    }
  });

  it("⚠ seeds nothing on a surface straight along v: a cylinder's strips are optimal", () => {
    const cylinder = secondFormOf({ kind: "cylinder", id: 2, placement: frame, radius: 4 }, tol)!;
    expect(seedGrid([quad], cylinder, 5e-3, 100_000)).toEqual([]);
  });

  it("⚠⚠ seeds NOTHING rather than a part when the budget is exceeded", () => {
    // At τ = 1e-5 an uncapped grid overflowed a Map in `meshSize.test.ts`.
    const all = seedGrid([quad], sphere, 5e-3, 100_000).length;
    expect(seedGrid([quad], sphere, 5e-3, all - 1)).toEqual([]);
  });
});

/**
 * ⚠⚠⚠ **The wiring, and what it buys.** `c.step`'s fillet corners are sphere
 * octants. At 5e-3 each took ~852 triangles from boundary-only slivers; seeded
 * in the metric each takes 348. This fails if `meshRings` stops seeding.
 */
describe("⚠⚠⚠ meshRings seeds sphere faces in the metric", () => {
  it("⚠⚠ c.step's sphere corners are meshed well under the old count, within tolerance", () => {
    const file = parseStepFile(readFileSync(new URL("./fixtures/c.step", import.meta.url), "utf8"));
    if (!file.ok) throw new Error(file.refusal.key);
    const t = tolerance(1e-7, 5e-3);
    if (!t.ok) throw new Error("tolerance");
    const ctx = readContext(file.value, t.value);
    if (!ctx.ok) throw new Error(ctx.refusal.key);
    let spheres = 0;
    for (const face of instancesOf(file.value, "ADVANCED_FACE")) {
      const rec = recordNamed(face, "ADVANCED_FACE");
      const sid = rec === null ? null : refAt(face, rec, 2);
      if (!sid?.ok) continue;
      const surface = readSurface(file.value, sid.value, ctx.value);
      if (!surface.ok || surface.value.kind !== "sphere") continue;
      const meshed = meshFace(file.value, face.id, ctx.value);
      expect(meshed.ok).toBe(true);
      if (!meshed.ok) continue;
      spheres++;
      expect(meshed.value.worstDeviation).toBeLessThanOrEqual(5e-3);
      expect(meshed.value.mesh.triangles.length, `face #${face.id}`).toBeLessThan(500);
    }
    expect(spheres).toBe(8);
  });
});

/**
 * ⚠⚠⚠ **Surfaces of revolution too.** They were 17.8% of all triangles across
 * the corpus at 5e-3, the largest unseeded share. `h.step`'s face 32, a
 * SURFACE_OF_REVOLUTION, took 4,096 triangles at 5e-2 (75,672 at 5e-3); seeded
 * it takes 1,326 (12,324). A 10-point nearest-point check finds no revolution
 * face over tolerance. This fails if revolutions stop being seeded.
 */
describe("⚠⚠⚠ meshRings seeds surfaces of revolution", () => {
  it("⚠⚠ h.step face 32 is meshed well under the old count, within tolerance", () => {
    const file = parseStepFile(readFileSync(new URL("./fixtures/h.step", import.meta.url), "utf8"));
    if (!file.ok) throw new Error(file.refusal.key);
    const t = tolerance(1e-7, 5e-2);
    if (!t.ok) throw new Error("tolerance");
    const ctx = readContext(file.value, t.value);
    if (!ctx.ok) throw new Error(ctx.refusal.key);
    const meshed = meshFace(file.value, 32, ctx.value);
    expect(meshed.ok).toBe(true);
    if (!meshed.ok) return;
    expect(meshed.value.worstDeviation).toBeLessThanOrEqual(5e-2);
    expect(meshed.value.mesh.triangles.length).toBeLessThan(2000);
  });
});

/**
 * ⚠⚠⚠ **A whole HORN torus (major = minor) cracked its shell at 5e-3.**
 * Found by an audit 2026-09-24: one 3D edge used four times, the seam's own
 * edge beside the pinch `v = π`, where every `u` is one point (the origin).
 *
 * The ear clip joins the seam's two copies there with triangles collapsed in
 * 3D; a metric flip made one of them real, on a diagonal from `(2π, π − δ)`
 * to `(0, π + δ)` that IS the seam edge in 3D; and no metric flip removes it,
 * because at the pinch the metric prefers it. `flipCoincidentEdges` judges it
 * in 3D instead. Constructed: the audit's file, less its product structure
 * and its 1e-15 noise, cracks the same way at HEAD 49082d4.
 */
describe("⚠⚠⚠ a horn torus's pinch does not crack the shell", () => {
  const HORN = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#1 = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );
#2 = ( NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.) );
#3 = ( GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNIT_ASSIGNED_CONTEXT((#1,#2)) REPRESENTATION_CONTEXT('','') );
#4 = ADVANCED_BREP_SHAPE_REPRESENTATION('',(#15),#3);
#10 = CARTESIAN_POINT('',(0.,0.,0.));
#11 = DIRECTION('',(0.,0.,1.));
#12 = DIRECTION('',(1.,0.,0.));
#13 = DIRECTION('',(0.,-1.,0.));
#14 = CARTESIAN_POINT('',(5.,0.,0.));
#15 = MANIFOLD_SOLID_BREP('',#16);
#16 = CLOSED_SHELL('',(#17));
#17 = ADVANCED_FACE('',(#18),#38,.T.);
#18 = FACE_BOUND('',#19,.T.);
#19 = EDGE_LOOP('',(#20,#29,#36,#37));
#20 = ORIENTED_EDGE('',*,*,#21,.F.);
#21 = EDGE_CURVE('',#22,#22,#24,.T.);
#22 = VERTEX_POINT('',#23);
#23 = CARTESIAN_POINT('',(10.,0.,0.));
#24 = CIRCLE('',#25,10.);
#25 = AXIS2_PLACEMENT_3D('',#10,#11,#12);
#29 = ORIENTED_EDGE('',*,*,#30,.F.);
#30 = EDGE_CURVE('',#22,#22,#31,.T.);
#31 = CIRCLE('',#32,5.);
#32 = AXIS2_PLACEMENT_3D('',#14,#13,#12);
#36 = ORIENTED_EDGE('',*,*,#21,.T.);
#37 = ORIENTED_EDGE('',*,*,#30,.T.);
#38 = TOROIDAL_SURFACE('',#25,5.,5.);
ENDSEC;
END-ISO-10303-21;
`;

  // ⚠ 5e-2 never cracked; it is here as the control that the file imports
  // as one closed solid at all.
  for (const tessellation of [5e-2, 5e-3]) {
    it(`⚠⚠ at ${tessellation}: one closed solid, every edge used exactly twice, within tolerance`, () => {
      const imported = importStep(HORN, { modelling: 1e-7, tessellation });
      expect(imported.ok).toBe(true);
      if (!imported.ok) return;
      const { solids, report } = imported.value;
      expect(solids.length).toBe(1);
      expect(solids[0].closed).toBe(true);
      expect(unsharedEdgeCount(solids[0].mesh)).toBe(0);
      expect(report.closedShellsWithCracks).toBe(0);
      expect(report.lost).not.toContain("step.lost.closedShellHasCracks");
      expect(report.metRequestedTolerance).toBe(true);
    });
  }
});
