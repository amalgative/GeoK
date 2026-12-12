import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { readContext } from "../../src/step/context";
import { meshFace, readFaceRings } from "../../src/step/face";
import { importStep } from "../../src/step/import";
import { parseStepFile, type StepFile } from "../../src/step/parse";

/**
 * ⚠⚠⚠ **A pole reached by two edges is ONE point in space and TWO in
 * parameter space, and the ring must keep both.**
 *
 * `readLoop` drops each edge's last point because the next edge starts where
 * it ended. At a pole the next edge starts at the same POINT but at a
 * different `u`, so dropping the first spelling turned the boundary into a uv
 * diagonal across the face. A boundary edge is never split, so on a swept
 * surface (measured through its uv) the face stalled: `SOT23.stp`'s eight
 * sphere octants reported 3.53× the tolerance at 1e-3 for all 24 rounds, and
 * at 5e-4 missed it in truth (1.11×, exact sphere check) because the false
 * worst starved refinement of the real one.
 *
 * ⚠ And with no parameter curve the pole was also given the wrong `u`: an edge
 * whose curve STARTS on the axis took `u = 0` in `uvOnSwept`. On the cone
 * below that put the apex at `u = 2π`, the ring enclosed three quarters of the
 * cone rather than one, and the mesh came out 4.9× the face's area with 78
 * vertices outside it.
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
 * A sphere octant of radius 10 as a SURFACE_OF_REVOLUTION (a circle turned
 * about z), `x ≤ 0, y ≥ 0, z ≥ 0`, no parameter curves: the shape of
 * `SOT23.stp`'s faces. Face #65.
 */
const OCTANT = file(`${header}#10 = CARTESIAN_POINT('',(0.,0.,0.));
#11 = DIRECTION('',(0.,0.,1.));
#12 = DIRECTION('',(1.,0.,0.));
#13 = DIRECTION('',(0.,1.,0.));
#14 = DIRECTION('',(-1.,0.,0.));
#20 = AXIS2_PLACEMENT_3D('',#10,#13,#12);
#21 = CIRCLE('',#20,10.);
#22 = AXIS1_PLACEMENT('',#10,#11);
#23 = SURFACE_OF_REVOLUTION('',#21,#22);
#30 = CARTESIAN_POINT('',(0.,10.,0.));
#31 = CARTESIAN_POINT('',(-10.,0.,0.));
#32 = CARTESIAN_POINT('',(0.,0.,10.));
#33 = VERTEX_POINT('',#30);
#34 = VERTEX_POINT('',#31);
#35 = VERTEX_POINT('',#32);
#40 = AXIS2_PLACEMENT_3D('',#10,#11,#12);
#41 = CIRCLE('',#40,10.);
#42 = AXIS2_PLACEMENT_3D('',#10,#13,#14);
#43 = CIRCLE('',#42,10.);
#44 = AXIS2_PLACEMENT_3D('',#10,#12,#13);
#45 = CIRCLE('',#44,10.);
#50 = EDGE_CURVE('',#33,#34,#41,.T.);
#51 = EDGE_CURVE('',#34,#35,#43,.T.);
#52 = EDGE_CURVE('',#33,#35,#45,.T.);
#60 = ORIENTED_EDGE('',*,*,#50,.T.);
#61 = ORIENTED_EDGE('',*,*,#51,.T.);
#62 = ORIENTED_EDGE('',*,*,#52,.F.);
#63 = EDGE_LOOP('',(#60,#61,#62));
#64 = FACE_OUTER_BOUND('',#63,.T.);
#65 = ADVANCED_FACE('',(#64),#23,.T.);
${footer}`);

/**
 * A quarter of a 45° cone as a revolved LINE, apex at the origin, height 10,
 * `x ≤ 0, y ≥ 0`, no parameter curves. Both generators are written FROM the
 * apex, so each edge's first sample is on the axis. Face #55.
 */
const S = Math.SQRT1_2;
const CONE = file(`${header}#10 = CARTESIAN_POINT('',(0.,0.,0.));
#11 = DIRECTION('',(0.,0.,1.));
#12 = DIRECTION('',(1.,0.,0.));
#13 = DIRECTION('',(${S},0.,${S}));
#14 = VECTOR('',#13,1.);
#15 = LINE('',#10,#14);
#16 = AXIS1_PLACEMENT('',#10,#11);
#17 = SURFACE_OF_REVOLUTION('',#15,#16);
#20 = CARTESIAN_POINT('',(0.,10.,10.));
#21 = CARTESIAN_POINT('',(-10.,0.,10.));
#22 = VERTEX_POINT('',#20);
#23 = VERTEX_POINT('',#21);
#24 = VERTEX_POINT('',#10);
#30 = CARTESIAN_POINT('',(0.,0.,10.));
#31 = AXIS2_PLACEMENT_3D('',#30,#11,#12);
#32 = CIRCLE('',#31,10.);
#33 = DIRECTION('',(-${S},0.,${S}));
#34 = VECTOR('',#33,1.);
#35 = LINE('',#10,#34);
#36 = DIRECTION('',(0.,${S},${S}));
#37 = VECTOR('',#36,1.);
#38 = LINE('',#10,#37);
#40 = EDGE_CURVE('',#22,#23,#32,.T.);
#41 = EDGE_CURVE('',#24,#23,#35,.T.);
#42 = EDGE_CURVE('',#24,#22,#38,.T.);
#50 = ORIENTED_EDGE('',*,*,#40,.T.);
#51 = ORIENTED_EDGE('',*,*,#41,.F.);
#52 = ORIENTED_EDGE('',*,*,#42,.T.);
#53 = EDGE_LOOP('',(#50,#51,#52));
#54 = FACE_OUTER_BOUND('',#53,.T.);
#55 = ADVANCED_FACE('',(#54),#17,.T.);
${footer}`);

/**
 * A whole cone, a revolved LINE from the apex, with a flat top: one seam edge
 * walked up and back down, so its loop goes once round the revolution and
 * CLOSES on its apex a whole period from where it started — `(−2π, 0)` against
 * `(0, 0)`. The shape of the audit's `rev_touch_axis.step`, whose closing
 * diagonal folded the mesh (an edge used four times) once the walk in
 * `refineFace` stopped hiding it. Face #17; a closed shell.
 */
const WHOLE_CONE_TEXT = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));
ENDSEC;
DATA;
#1 = APPLICATION_PROTOCOL_DEFINITION('international standard', 'automotive_design',2000,#2);
#2 = APPLICATION_CONTEXT( 'core data for automotive mechanical design processes');
#3 = SHAPE_DEFINITION_REPRESENTATION(#4,#10);
#4 = PRODUCT_DEFINITION_SHAPE('','',#5);
#5 = PRODUCT_DEFINITION('design','',#6,#9);
#6 = PRODUCT_DEFINITION_FORMATION('','',#7);
#7 = PRODUCT('', '','',(#8));
#8 = PRODUCT_CONTEXT('',#2,'mechanical');
#9 = PRODUCT_DEFINITION_CONTEXT('part definition',#2,'design');
#10 = ADVANCED_BREP_SHAPE_REPRESENTATION('',(#11,#15),#61);
#11 = AXIS2_PLACEMENT_3D('',#12,#13,#14);
#12 = CARTESIAN_POINT('',(0.,0.,0.));
#13 = DIRECTION('',(0.,0.,1.));
#14 = DIRECTION('',(1.,0.,-0.));
#15 = MANIFOLD_SOLID_BREP('',#16);
#16 = CLOSED_SHELL('',(#17,#52));
#17 = ADVANCED_FACE('',(#18),#41,.T.);
#18 = FACE_BOUND('',#19,.T.);
#19 = EDGE_LOOP('',(#20,#33,#40));
#20 = ORIENTED_EDGE('',*,*,#21,.T.);
#21 = EDGE_CURVE('',#22,#24,#26,.T.);
#22 = VERTEX_POINT('',#23);
#23 = CARTESIAN_POINT('',(0.,0.,0.));
#24 = VERTEX_POINT('',#25);
#25 = CARTESIAN_POINT('',(2.,0.,6.));
#26 = LINE('',#23,#70);
#33 = ORIENTED_EDGE('',*,*,#34,.F.);
#34 = EDGE_CURVE('',#24,#24,#35,.T.);
#35 = CIRCLE('',#36,2.);
#36 = AXIS2_PLACEMENT_3D('',#37,#38,#39);
#37 = CARTESIAN_POINT('',(0.,0.,6.));
#38 = DIRECTION('',(0.,0.,1.));
#39 = DIRECTION('',(1.,0.,-0.));
#40 = ORIENTED_EDGE('',*,*,#21,.F.);
#41 = SURFACE_OF_REVOLUTION('',#42,#49);
#42 = LINE('',#23,#70);
#49 = AXIS1_PLACEMENT('',#50,#51);
#50 = CARTESIAN_POINT('',(0.,0.,0.));
#51 = DIRECTION('',(0.,0.,1.));
#52 = ADVANCED_FACE('',(#53),#56,.T.);
#53 = FACE_BOUND('',#54,.T.);
#54 = EDGE_LOOP('',(#55));
#55 = ORIENTED_EDGE('',*,*,#34,.T.);
#56 = PLANE('',#57);
#57 = AXIS2_PLACEMENT_3D('',#58,#59,#60);
#58 = CARTESIAN_POINT('',(0.,0.,6.));
#59 = DIRECTION('',(0.,0.,1.));
#60 = DIRECTION('',(1.,0.,-0.));
#61 = ( GEOMETRIC_REPRESENTATION_CONTEXT(3)  GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#65)) GLOBAL_UNIT_ASSIGNED_CONTEXT( (#62,#63,#64)) REPRESENTATION_CONTEXT('Context #1', '3D Context with UNIT and UNCERTAINTY') );
#62 = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );
#63 = ( NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.) );
#64 = ( NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT() );
#65 = UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-07),#62, 'distance_accuracy_value','confusion accuracy');
#66 = PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(#7));
#70 = VECTOR('',#71,1.);
#71 = DIRECTION('',(0.316227766016838,0.,0.948683298050514));
${footer}`;
const WHOLE_CONE = file(WHOLE_CONE_TEXT);

/** The ring points that are the given 3D point, in ring order. */
const spellingsOf = (f: StepFile, face: number, tess: number, isPole: (p: { x: number; y: number; z: number }) => boolean) => {
  const rings = readFaceRings(f, face, at(f, tess));
  if (!rings.ok) throw new Error(rings.refusal.key);
  const ring = rings.value.rings[0];
  return ring.xyz.flatMap((p, i) => (isPole(p) ? [ring.uv[i]] : []));
};

describe("⚠⚠⚠ a pole keeps both of its parameter spellings", () => {
  it("⚠⚠ on the parameter-curve route: every sphere octant of c.step", () => {
    const f = file(readFileSync(new URL("./fixtures/c.step", import.meta.url), "utf8"));
    // The octants' poles, found from the rings rather than listed: a ring point
    // at |v| = π/2 on a SPHERICAL_SURFACE.
    let faces = 0;
    for (const face of [461, 491, 678, 784, 1290, 1296, 1309, 1315]) {
      const rings = readFaceRings(f, face, at(f, 5e-2));
      if (!rings.ok) throw new Error(rings.refusal.key);
      expect(rings.value.surface.kind).toBe("sphere");
      const ring = rings.value.rings[0];
      const poles = ring.uv.flatMap((q, i) => (Math.abs(Math.abs(q.y) - Math.PI / 2) < 1e-9 ? [i] : []));
      // Was ONE: the second edge's spelling replaced the first's.
      expect(poles, `face ${face}`).toHaveLength(2);
      const [a, b] = poles;
      expect((b - a + ring.uv.length) % ring.uv.length === 1 || (a - b + ring.uv.length) % ring.uv.length === 1).toBe(true);
      expect(ring.xyz[a]).toEqual(ring.xyz[b]);
      expect(Math.abs(ring.uv[a].x - ring.uv[b].x)).toBeCloseTo(Math.PI / 2, 9);
      faces++;
    }
    expect(faces).toBe(8);
  });

  it("⚠⚠ on the inverse route: a revolved circle's pole, at u = π and u = π/2", () => {
    const at0 = (p: { x: number; y: number; z: number }) => p.x === 0 && p.y === 0 && p.z === 10;
    const us = spellingsOf(OCTANT, 65, 5e-2, at0).map((q) => q.x);
    expect(us).toHaveLength(2);
    expect(us.map((u) => u.toFixed(9)).sort()).toEqual([(Math.PI / 2).toFixed(9), Math.PI.toFixed(9)].sort());
  });

  it("⚠⚠ and an edge that STARTS on the axis takes its u from the edge, not 0", () => {
    const apex = (p: { x: number; y: number; z: number }) => p.x === 0 && p.y === 0 && p.z === 0;
    const us = spellingsOf(CONE, 55, 5e-2, apex).map((q) => q.x);
    // Was ONE spelling, at u = 2π: outside the face's [π/2, π].
    expect(us).toHaveLength(2);
    expect(us.map((u) => u.toFixed(9)).sort()).toEqual([(Math.PI / 2).toFixed(9), Math.PI.toFixed(9)].sort());
  });

  it("⚠⚠ and a loop that goes once round closes on its apex a whole period away", () => {
    const apex = (p: { x: number; y: number; z: number }) => p.x === 0 && p.y === 0 && p.z === 0;
    const us = spellingsOf(WHOLE_CONE, 17, 5e-2, apex).map((q) => q.x);
    // Was ONE: the ring closed on a diagonal across the whole period.
    expect(us).toHaveLength(2);
    expect(Math.abs(us[0] - us[1])).toBeCloseTo(2 * Math.PI, 9);
  });
});

describe("⚠⚠⚠ and the faces those rings bound are meshed to their tolerance", () => {
  it("⚠⚠ the sphere octant meets 5e-2 by the sphere's own equation, as reported", () => {
    const tess = 5e-2;
    const m = meshFace(OCTANT, 65, at(OCTANT, tess));
    if (!m.ok) throw new Error(m.refusal.key);
    // Was 15.0× reported, 1.50× in truth: a real miss behind a false one.
    expect(m.value.worstDeviation).toBeLessThanOrEqual(tess);
    const P = m.value.mesh.positions;
    let worst = 0;
    let samples = 0;
    for (const [a, b, c] of m.value.mesh.triangles) {
      for (let i = 0; i <= 8; i++) {
        for (let j = 0; i + j <= 8; j++) {
          const [w0, w1] = [i / 8, j / 8];
          const w2 = 1 - w0 - w1;
          const r = Math.hypot(
            P[a].x * w0 + P[b].x * w1 + P[c].x * w2,
            P[a].y * w0 + P[b].y * w1 + P[c].y * w2,
            P[a].z * w0 + P[b].z * w1 + P[c].z * w2,
          );
          worst = Math.max(worst, 10 - r);
          samples++;
        }
      }
    }
    expect(samples).toBeGreaterThan(1000);
    // ⚠ 1% over is the sampling here, not the mesh: this samples 45 points a
    // triangle where the importer samples its own few. Measured 0.990 of τ.
    expect(worst).toBeLessThanOrEqual(tess * 1.01);
  });

  it("⚠⚠ the whole cone imports closed and to its tolerance", () => {
    for (const tess of [5e-2, 5e-3]) {
      const r = importStep(WHOLE_CONE_TEXT, { modelling: 1e-7, tessellation: tess });
      if (!r.ok) throw new Error(r.refusal.key);
      // Was 41.6× and 400× reported: the closing diagonal is a boundary edge.
      expect(r.value.report.metRequestedTolerance, `τ=${tess}`).toBe(true);
      expect(r.value.report.closedShellsWithCracks, `τ=${tess}`).toBe(0);
      expect(r.value.report.facesRefused, `τ=${tess}`).toBe(0);
    }
  });

  it("⚠⚠ the cone quarter is a quarter: no vertex outside it, and its area", () => {
    const tess = 5e-2;
    const m = meshFace(CONE, 55, at(CONE, tess));
    if (!m.ok) throw new Error(m.refusal.key);
    expect(m.value.worstDeviation).toBeLessThanOrEqual(tess);
    const P = m.value.mesh.positions;
    // Was 78 vertices outside, at u between π and 2π.
    expect(P.filter((p) => p.x > 1e-9 || p.y < -1e-9)).toEqual([]);
    let area = 0;
    for (const [a, b, c] of m.value.mesh.triangles) {
      const u = [P[b].x - P[a].x, P[b].y - P[a].y, P[b].z - P[a].z];
      const v = [P[c].x - P[a].x, P[c].y - P[a].y, P[c].z - P[a].z];
      area += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
    }
    // A quarter of the lateral area π·r·slant, r = 10, slant = 10√2: 111.07.
    // Was 548. ⚠ Within 1% rather than under it: a slivered mesh can
    // over-measure a curved face (see `refineFace`), and 110.63 is measured.
    const exact = (Math.PI * 10 * 10 * Math.SQRT2) / 4;
    expect(Math.abs(area - exact)).toBeLessThan(exact * 0.01);
  });
});
