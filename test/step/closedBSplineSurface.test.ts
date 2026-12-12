import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { v3 } from "../../src/core/vec";
import { nurbsSurface } from "../../src/nurbs/surface";
import { importStep } from "../../src/step/import";
import { nurbsPeriods } from "../../src/step/surface";

/**
 * ⚠⚠⚠ **A face on a CLOSED B-spline surface, crossing its seam.**
 *
 * Found on `610_DC_Jack.step`, face #797: a rational B-spline closed
 * in `v`, whose one ring runs across `v = hi ≡ lo`. `surfacePeriods` gave a
 * B-spline no period, so neither `continueFrom` nor the Newton inverse could
 * keep the ring continuous there; the worst triangle spanned the whole period
 * and the face met its tolerance at **280×** (5e-2), or refused
 * `polygonNotSimple` (5e-3). Measured 2026-09-23. That file is measurement
 * material and never a fixture, so this is the same shape BUILT here, smaller.
 *
 * The surface is a cylinder of radius 10 and height 20 written as a rational
 * B-spline: degree 1 along the axis (`u ∈ [0, 1]`), a nine-point rational
 * quadratic circle around it (`v ∈ [0, 4]`, a quarter turn per knot span).
 * ⚠ The period is **4, not 2π**, so a fix that assumed angles would fail here;
 * and the file's `v_closed` flag says `.F.`, as six real faces in the corpus
 * do on surfaces that close exactly, so a fix that trusted the flag would fail
 * too. The face is the half of the cylinder from 270° through 0° to 90°, and it
 * carries no pcurves, so its loop comes from the inverse.
 */
const R = 10;
const H = 20;

function halfCylinderAcrossTheSeam(): string {
  const w = Math.SQRT1_2;
  const ring = [
    [R, 0],
    [R, R],
    [0, R],
    [-R, R],
    [-R, 0],
    [-R, -R],
    [0, -R],
    [R, -R],
    [R, 0],
  ];
  const f = (x: number): string => (Number.isInteger(x) ? `${x}.` : `${x}`);
  const lines: string[] = [];
  const add = (id: number, body: string): void => {
    lines.push(`#${id} = ${body};`);
  };
  // Control net: row 0 at z = 0, row 1 at z = H; ids 100.. and 120..
  const row = (base: number, z: number): string[] =>
    ring.map(([x, y], j) => {
      add(base + j, `CARTESIAN_POINT('',(${f(x)},${f(y)},${f(z)}))`);
      return `#${base + j}`;
    });
  const r0 = row(100, 0);
  const r1 = row(120, H);
  const weights = ring.map((_, j) => (j % 2 ? f(w) : "1.")).join(",");
  add(
    50,
    `( BOUNDED_SURFACE() B_SPLINE_SURFACE(1,2,((${r0.join(",")}),(${r1.join(",")})),` +
      `.UNSPECIFIED.,.F.,.F.,.F.) B_SPLINE_SURFACE_WITH_KNOTS((2,2),(3,2,2,2,3),(0.,1.),` +
      `(0.,1.,2.,3.,4.),.UNSPECIFIED.) GEOMETRIC_REPRESENTATION_ITEM() ` +
      `RATIONAL_B_SPLINE_SURFACE(((${weights}),(${weights}))) REPRESENTATION_ITEM('') SURFACE() )`,
  );

  add(1, `SHELL_BASED_SURFACE_MODEL('',(#2))`);
  add(2, `OPEN_SHELL('',(#10))`);
  add(10, `ADVANCED_FACE('',(#11),#50,.T.)`);
  add(11, `FACE_OUTER_BOUND('',#12,.T.)`);
  add(12, `EDGE_LOOP('',(#13,#14,#15,#16))`);
  add(13, `ORIENTED_EDGE('',*,*,#21,.T.)`);
  add(14, `ORIENTED_EDGE('',*,*,#22,.T.)`);
  add(15, `ORIENTED_EDGE('',*,*,#23,.F.)`);
  add(16, `ORIENTED_EDGE('',*,*,#24,.T.)`);
  // Vertices: 270° and 90° at the bottom (V1, V2) and at the top (V4, V3).
  add(31, `VERTEX_POINT('',#41)`);
  add(32, `VERTEX_POINT('',#42)`);
  add(33, `VERTEX_POINT('',#43)`);
  add(34, `VERTEX_POINT('',#44)`);
  add(41, `CARTESIAN_POINT('',(0.,${f(-R)},0.))`);
  add(42, `CARTESIAN_POINT('',(0.,${f(R)},0.))`);
  add(43, `CARTESIAN_POINT('',(0.,${f(R)},${f(H)}))`);
  add(44, `CARTESIAN_POINT('',(0.,${f(-R)},${f(H)}))`);
  // Both arcs run counter-clockwise from 270° to 90° — THROUGH 0°, the seam.
  add(21, `EDGE_CURVE('',#31,#32,#61,.T.)`);
  add(23, `EDGE_CURVE('',#34,#33,#62,.T.)`);
  add(22, `EDGE_CURVE('',#32,#33,#63,.T.)`);
  add(24, `EDGE_CURVE('',#34,#31,#64,.T.)`);
  add(61, `CIRCLE('',#71,${f(R)})`);
  add(62, `CIRCLE('',#72,${f(R)})`);
  add(71, `AXIS2_PLACEMENT_3D('',#81,#85,#86)`);
  add(72, `AXIS2_PLACEMENT_3D('',#82,#85,#86)`);
  add(81, `CARTESIAN_POINT('',(0.,0.,0.))`);
  add(82, `CARTESIAN_POINT('',(0.,0.,${f(H)}))`);
  add(85, `DIRECTION('',(0.,0.,1.))`);
  add(86, `DIRECTION('',(1.,0.,0.))`);
  add(87, `DIRECTION('',(0.,0.,-1.))`);
  add(63, `LINE('',#42,#88)`);
  add(64, `LINE('',#44,#89)`);
  add(88, `VECTOR('',#85,${f(H)})`);
  add(89, `VECTOR('',#87,${f(H)})`);
  add(
    90,
    `( GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#94)) ` +
      `GLOBAL_UNIT_ASSIGNED_CONTEXT((#91,#92,#93)) REPRESENTATION_CONTEXT('','') )`,
  );
  add(91, `( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) )`);
  add(92, `( NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.) )`);
  add(93, `( NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT() )`);
  add(94, `UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-07),#91,'distance_accuracy_value','')`);
  add(95, `MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(#1),#90)`);
  return [
    "ISO-10303-21;",
    "HEADER;",
    "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('closed-bspline','2026-09-23T00:00:00',(''),(''),'','','');",
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));",
    "ENDSEC;",
    "DATA;",
    ...lines,
    "ENDSEC;",
    "END-ISO-10303-21;",
  ].join("\n");
}

const meshArea = (mesh: {
  positions: readonly { x: number; y: number; z: number }[];
  triangles: readonly (readonly [number, number, number])[];
}): number => {
  let area = 0;
  const P = mesh.positions;
  for (const [a, b, c] of mesh.triangles) {
    const u = [P[b].x - P[a].x, P[b].y - P[a].y, P[b].z - P[a].z];
    const v = [P[c].x - P[a].x, P[c].y - P[a].y, P[c].z - P[a].z];
    area += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
  }
  return area;
};

/**
 * The worst distance from the mesh to the cylinder, measured INDEPENDENTLY of
 * the kernel: 136 barycentric samples per triangle, each against the exact
 * radius. The face is the curved wall only, so `|R − r|` is the distance.
 */
const trueWorst = (mesh: {
  positions: readonly { x: number; y: number; z: number }[];
  triangles: readonly (readonly [number, number, number])[];
}): number => {
  const P = mesh.positions;
  const n = 15;
  let worst = 0;
  for (const [a, b, c] of mesh.triangles) {
    for (let i = 0; i <= n; i++) {
      for (let j = 0; j <= n - i; j++) {
        const w0 = i / n;
        const w1 = j / n;
        const w2 = 1 - w0 - w1;
        const x = P[a].x * w0 + P[b].x * w1 + P[c].x * w2;
        const y = P[a].y * w0 + P[b].y * w1 + P[c].y * w2;
        worst = Math.max(worst, Math.abs(R - Math.hypot(x, y)));
      }
    }
  }
  return worst;
};

/**
 * The mesh's area projected onto the cylinder's radial direction: each
 * triangle's area times `|n · r̂|` at its centroid. Overlapping or folded
 * triangles count twice; a tilted sliver counts only its shadow.
 */
const projectedArea = (mesh: {
  positions: readonly { x: number; y: number; z: number }[];
  triangles: readonly (readonly [number, number, number])[];
}): number => {
  const P = mesh.positions;
  let area = 0;
  for (const [a, b, c] of mesh.triangles) {
    const u = [P[b].x - P[a].x, P[b].y - P[a].y, P[b].z - P[a].z];
    const v = [P[c].x - P[a].x, P[c].y - P[a].y, P[c].z - P[a].z];
    const normX = u[1] * v[2] - u[2] * v[1];
    const normY = u[2] * v[0] - u[0] * v[2];
    const cx = (P[a].x + P[b].x + P[c].x) / 3;
    const cy = (P[a].y + P[b].y + P[c].y) / 3;
    area += Math.abs(normX * cx + normY * cy) / Math.hypot(cx, cy) / 2;
  }
  return area;
};

describe("⚠⚠⚠ a face across the seam of a CLOSED B-spline surface", () => {
  for (const tau of [5e-2, 5e-3]) {
    it(`⚠⚠ meshes whole and within ${tau}, at the half-cylinder's area`, () => {
      const t = tolerance(1e-7, tau);
      if (!t.ok) throw new Error("tolerance");
      const r = importStep(halfCylinderAcrossTheSeam(), t.value);
      if (!r.ok) throw new Error(r.refusal.key);
      const report = r.value.report;
      expect(report.facesRefused, JSON.stringify(report.refusals)).toBe(0);
      // ⚠ Before the fix this face refused `polygonNotSimple` at both
      // tolerances: the ring jumped a whole period at the seam.
      const mesh = r.value.solids[0].mesh;
      // ⚠⚠ Within the tolerance IN TRUTH, measured here against the radius.
      const truth = trueWorst(mesh);
      expect(truth).toBeLessThanOrEqual(tau);
      // ⚠⚠ **This was a DEFECT PINNED, and it went red when the measure was
      // made honest.** The B-spline was measured to the surface at the
      // INTERPOLATED parameter, and on this rational circle that point slips
      // along the rim from the foot of the perpendicular: reported 1.023τ
      // and 1.061τ against a true 0.963τ and 0.987τ, with 408 and 2,732
      // triangles. Walked to the nearest point (`distanceToNurbs`) it meets
      // its tolerance with 32 and 100. Measured 2026-09-23.
      expect(report.worstSurfaceDeviation).toBeLessThanOrEqual(tau);
      expect(report.metRequestedTolerance).toBe(true);
      // ⚠⚠ And the honest measure never reads BELOW the truth.
      expect(report.worstSurfaceDeviation).toBeGreaterThanOrEqual(truth);
      // ⚠ An inscribed mesh of the half cylinder, πRH: close to it, and its
      // area projected RADIALLY onto the cylinder below it. A triangle across
      // the period would cut through the axis and could not stay within 1%.
      // ⚠⚠ Projected as well as raw: a mesh with every vertex on a cylinder
      // can exceed its area (Schwarz's lantern), and this one did at 5e-3
      // while the report over-read — 628.369 against πRH = 628.319, every
      // triangle facing the same way and the projected area 628.247 — because
      // refinement spent its rounds on slivers along the rim.
      const exact = Math.PI * R * H;
      const area = meshArea(mesh);
      expect(projectedArea(mesh)).toBeLessThanOrEqual(exact);
      expect(area).toBeLessThanOrEqual(exact);
      expect(area / exact).toBeGreaterThan(0.99);
      // ⚠ And every vertex on the cylinder, on the HALF the face is: x ≥ 0.
      for (const p of mesh.positions) {
        expect(Math.abs(Math.hypot(p.x, p.y) - R)).toBeLessThanOrEqual(tau);
        expect(p.x).toBeGreaterThanOrEqual(-1e-9);
      }
    });
  }
});

describe("⚠⚠ nurbsPeriods: a B-spline's period comes from its geometry", () => {
  const tol = (() => {
    const t = tolerance(1e-7, 5e-2);
    if (!t.ok) throw new Error("tolerance");
    return t.value;
  })();
  const w = Math.SQRT1_2;
  const circle = [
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
  const cylinder = (r: number, h: number) =>
    nurbsSurface(
      {
        degreeU: 1,
        degreeV: 2,
        controls: [0, h].map((z) => circle.map(([x, y]) => v3(r * x, r * y, z))),
        knotsU: [0, 0, 1, 1],
        knotsV: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4],
        weights: [0, 1].map(() => circle.map((_, j) => (j % 2 ? w : 1))),
      },
      tol,
    );

  it("⚠⚠ is hi − lo in the closed direction, not 2π, and null in the open one", () => {
    const s = cylinder(10, 20);
    if (!s.ok) throw new Error(s.refusal.key);
    expect(nurbsPeriods(s.value)).toEqual({ u: null, v: 4 });
  });

  it("⚠⚠ is null for a direction whose rims coincide only because it is COLLAPSED", () => {
    // A cylinder shorter than the modelling tolerance: its two `u` rims are
    // 5e-8 apart, inside 1e-7, and nothing about it wraps round in `u`.
    const s = cylinder(10, 5e-8);
    if (!s.ok) throw new Error(s.refusal.key);
    expect(nurbsPeriods(s.value).u).toBeNull();
    expect(nurbsPeriods(s.value).v).toBe(4);
  });

  it("⚠ is null once the circle is opened by more than the tolerance", () => {
    const open = nurbsSurface(
      {
        degreeU: 1,
        degreeV: 2,
        controls: [0, 20].map((z) =>
          circle.map(([x, y], j) => v3(10 * x, 10 * y + (j === circle.length - 1 ? 1e-3 : 0), z)),
        ),
        knotsU: [0, 0, 1, 1],
        knotsV: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4],
        weights: [0, 1].map(() => circle.map((_, j) => (j % 2 ? w : 1))),
      },
      tol,
    );
    if (!open.ok) throw new Error(open.refusal.key);
    expect(nurbsPeriods(open.value)).toEqual({ u: null, v: null });
  });
});
