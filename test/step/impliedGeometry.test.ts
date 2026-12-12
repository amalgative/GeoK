import { describe, expect, it } from "vitest";

import { tolerance, type Tolerance } from "../../src/core/tolerance";
import { pointAtUnchecked } from "../../src/nurbs/evaluate";
import { domainOf } from "../../src/nurbs/curve";
import { readContext, type StepContext } from "../../src/step/context";
import { curvePointAt, readCurve, type StepCurve } from "../../src/step/geometry";
import { importStep } from "../../src/step/import";
import { parseStepFile, type StepFile } from "../../src/step/parse";
import { readSurface } from "../../src/step/surface";

/**
 * Curve and surface entities that foreign writers emit and this reader used to
 * refuse — `TRIMMED_CURVE` and the implied-knot B-splines `QUASI_UNIFORM_*`,
 * `UNIFORM_*` and `BEZIER_*` — plus the loss reported for geometry outside
 * every body.
 *
 * ⚠⚠ **Every fixture here is CONSTRUCTED, and every check is an equality with
 * the long form the entity abbreviates.** A trimmed arc must mesh to exactly
 * the triangles of the plain arc it restates; a quasi-uniform curve must BE the
 * explicitly-knotted curve with the knots ISO 10303-42 implies. An equality
 * cannot be passed by a reader that is nearly right, which a tolerance can.
 *
 * ⚠ The files that found these gaps are measurement material only and are not
 * copied here. What they taught is: every `TRIMMED_CURVE` in them is an
 * `EDGE_CURVE`'s geometry over a `CIRCLE`, trims at the edge's own vertices
 * (worst gap 9.5e-16), `.T.`; and every implied-knot entity is single-span —
 * so neither the multi-span knot VALUES nor `.F.` were exercised by them, and
 * both are pinned here instead.
 */

const tol = (): Tolerance => {
  const t = tolerance(1e-7, 0.05);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/**
 * A complete part-21 file around `data`: a product, a millimetre context as
 * `#90`, and whatever entities the case needs. `#10` is the representation and
 * names `#11` as its one item.
 */
const file = (data: string): string => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));
ENDSEC;
DATA;
#1 = APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#2);
#2 = APPLICATION_CONTEXT('core data for automotive mechanical design processes');
#3 = SHAPE_DEFINITION_REPRESENTATION(#4,#10);
#4 = PRODUCT_DEFINITION_SHAPE('','',#5);
#5 = PRODUCT_DEFINITION('design','',#6,#9);
#6 = PRODUCT_DEFINITION_FORMATION('','',#7);
#7 = PRODUCT('fixture','fixture','',(#8));
#8 = PRODUCT_CONTEXT('',#2,'mechanical');
#9 = PRODUCT_DEFINITION_CONTEXT('part definition',#2,'design');
${data}
#90 = ( GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#94))
  GLOBAL_UNIT_ASSIGNED_CONTEXT((#91,#92,#93)) REPRESENTATION_CONTEXT('','') );
#91 = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );
#92 = ( NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.) );
#93 = ( NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT() );
#94 = UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-07),#91,'distance_accuracy_value','');
ENDSEC;
END-ISO-10303-21;
`;

/**
 * A quarter disc of radius 10 in `z = 0`, facing `+z`: the line `O → B`, the
 * arc `B → C` through `(7.07, 7.07)`, and the line `C → O`. `arc` supplies
 * `#30` — the arc edge's geometry — and anything it needs, from `#31` up.
 * `#32` is the `+x` direction, for arcs to use.
 */
const quarterDisc = (arc: string, surface = "#16 = PLANE('',#17);", lines?: string): string =>
  file(`#10 = MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(#11),#90);
#11 = SHELL_BASED_SURFACE_MODEL('',(#12));
#12 = OPEN_SHELL('',(#13));
#13 = ADVANCED_FACE('',(#14),#16,.T.);
#14 = FACE_OUTER_BOUND('',#15,.T.);
#15 = EDGE_LOOP('',(#20,#21,#22));
${surface}
#17 = AXIS2_PLACEMENT_3D('',#18,#19,#32);
#18 = CARTESIAN_POINT('',(0.,0.,0.));
#19 = DIRECTION('',(0.,0.,1.));
#20 = ORIENTED_EDGE('',*,*,#23,.T.);
#21 = ORIENTED_EDGE('',*,*,#24,.T.);
#22 = ORIENTED_EDGE('',*,*,#25,.T.);
#23 = EDGE_CURVE('',#26,#27,#40,.T.);
#24 = EDGE_CURVE('',#27,#28,#30,.T.);
#25 = EDGE_CURVE('',#28,#26,#44,.T.);
#26 = VERTEX_POINT('',#18);
#27 = VERTEX_POINT('',#50);
#28 = VERTEX_POINT('',#51);
#32 = DIRECTION('',(1.,0.,0.));
${arc}
${lines ?? `#40 = LINE('',#18,#41);
#41 = VECTOR('',#32,10.);
#44 = LINE('',#51,#45);
#45 = VECTOR('',#46,10.);
#46 = DIRECTION('',(0.,-1.,0.));`}
#50 = CARTESIAN_POINT('',(10.,0.,0.));
#51 = CARTESIAN_POINT('',(0.,10.,0.));`);

/** The arc as a plain `CIRCLE` about `+z` — the long form every variant restates. */
const PLAIN_ARC = `#30 = CIRCLE('',#31,10.);
#31 = AXIS2_PLACEMENT_3D('',#18,#19,#32);`;

/** The same arc as a `TRIMMED_CURVE` over that circle, `.T.`. */
const TRIMMED_WITH = `#30 = TRIMMED_CURVE('',#33,(#50),(#51),.T.,.CARTESIAN.);
#33 = CIRCLE('',#31,10.);
#31 = AXIS2_PLACEMENT_3D('',#18,#19,#32);`;

/**
 * The same arc as a `TRIMMED_CURVE` `.F.` over a circle about `−z` — whose own
 * direction is CLOCKWISE seen from `+z`, so only the sense flag makes the edge
 * run `B → C` the short way.
 */
const TRIMMED_AGAINST = `#30 = TRIMMED_CURVE('',#33,(#50),(#51),.F.,.CARTESIAN.);
#33 = CIRCLE('',#34,10.);
#34 = AXIS2_PLACEMENT_3D('',#18,#35,#32);
#35 = DIRECTION('',(0.,0.,-1.));`;

function parsed(text: string): { file: StepFile; context: StepContext } {
  const f = parseStepFile(text);
  if (!f.ok) throw new Error(`fixture must parse: ${f.refusal.key}`);
  const c = readContext(f.value, tol());
  if (!c.ok) throw new Error(`fixture must have a context: ${c.refusal.key}`);
  return { file: f.value, context: c.value };
}

function curveOf(text: string, id: number): StepCurve {
  const { file: f, context } = parsed(text);
  const c = readCurve(f, id, context);
  if (!c.ok) throw new Error(`#${id} must read: ${c.refusal.key}`);
  return c.value;
}

/** Import, requiring every face meshed; returns the one body's mesh. */
function meshOf(text: string) {
  const r = importStep(text, tol());
  if (!r.ok) throw new Error(`must import: ${r.refusal.key}`);
  expect(r.value.report.facesRefused, JSON.stringify(r.value.report.refusals)).toBe(0);
  expect(r.value.solids.length).toBe(1);
  const mesh = r.value.solids[0]!.mesh;
  expect(mesh.triangles.length).toBeGreaterThan(0);
  return mesh;
}

/** Bit-for-bit, positions and triangles. `===` so that `-0` and `0` agree. */
function expectSameMesh(a: ReturnType<typeof meshOf>, b: ReturnType<typeof meshOf>): void {
  expect(a.triangles).toEqual(b.triangles);
  expect(a.positions.length).toBe(b.positions.length);
  let differing = 0;
  a.positions.forEach((p, i) => {
    const q = b.positions[i]!;
    if (p.x !== q.x || p.y !== q.y || p.z !== q.z) differing++;
  });
  expect(differing, "positions that differ").toBe(0);
}

const area = (mesh: ReturnType<typeof meshOf>): number => {
  let sum = 0;
  for (const [i, j, k] of mesh.triangles) {
    const a = mesh.positions[i]!, b = mesh.positions[j]!, c = mesh.positions[k]!;
    const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
    const vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
    sum += 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  }
  return sum;
};

describe("⚠⚠ TRIMMED_CURVE as an edge's geometry", () => {
  it("`.T.` meshes to exactly the triangles of the plain arc it restates", () => {
    expectSameMesh(meshOf(quarterDisc(TRIMMED_WITH)), meshOf(quarterDisc(PLAIN_ARC)));
  });

  it("⚠⚠ `.F.` over the reversed circle meshes to exactly the plain arc too", () => {
    expectSameMesh(meshOf(quarterDisc(TRIMMED_AGAINST)), meshOf(quarterDisc(PLAIN_ARC)));
  });

  it("⚠⚠ …because `.F.` is read as the REVERSED basis, not the basis", () => {
    /**
     * The basis alone runs clockwise from `B`, so at a quarter turn it is at
     * `(7.07, −7.07)`: reading it bare would walk the edge the long way round,
     * through `(−10, 0)`, and bound the 270° complement of this face. The
     * reversed curve is the plain arc's own circle — same frame — so it is at
     * `(7.07, +7.07)`.
     */
    const text = quarterDisc(TRIMMED_AGAINST);
    const basis = curveOf(text, 33);
    const read = curveOf(text, 30);
    const plain = curveOf(quarterDisc(PLAIN_ARC), 30);
    const q = Math.PI / 4;
    expect(curvePointAt(basis, q).y).toBeCloseTo(-10 * Math.SQRT1_2, 12);
    expect(curvePointAt(read, q).y).toBeCloseTo(10 * Math.SQRT1_2, 12);
    for (const t of [0, 0.3, 1, 2.5, 4]) {
      const a = curvePointAt(read, t), b = curvePointAt(plain, t);
      expect([a.x, a.y, a.z]).toEqual([b.x, b.y, b.z]);
    }
  });

  it("the area is the quarter disc's, as a chordal polygon: (π/4)·r² less the segments", () => {
    // Every arc sample is ON the circle, so the mesh is the inscribed polygon:
    // n chords over π/2 enclose ½·r²·n·sin(π/(2n)) in the sector.
    const mesh = meshOf(quarterDisc(TRIMMED_AGAINST));
    const onArc = mesh.positions.filter((p) => Math.abs(Math.hypot(p.x, p.y) - 10) < 1e-9).length;
    const n = onArc - 1;
    expect(n).toBeGreaterThan(1);
    expect(area(mesh)).toBeCloseTo(0.5 * 100 * n * Math.sin(Math.PI / (2 * n)), 9);
  });

  it("a B-spline basis `.F.` is the same point set traversed the other way, weights included", () => {
    // A rational quadratic: a quarter circle of radius 10 from C to B. ⚠ The
    // weights are the symmetric `(1, √½, 1)` reparameterised by `c = 2`, to
    // `(1, 2√½, 4)` — same circle — because SYMMETRIC weights are their own
    // reverse, and a reader that forgot to reverse them passed on those.
    const spline = `#30 = TRIMMED_CURVE('',#33,(#50),(#51),.F.,.CARTESIAN.);
#33 = ( BOUNDED_CURVE() B_SPLINE_CURVE(2,(#51,#36,#50),.CIRCULAR_ARC.,.F.,.F.)
  B_SPLINE_CURVE_WITH_KNOTS((3,3),(0.,1.),.UNSPECIFIED.) CURVE()
  GEOMETRIC_REPRESENTATION_ITEM() RATIONAL_B_SPLINE_CURVE((1.,1.4142135623730951,4.))
  REPRESENTATION_ITEM('') );
#36 = CARTESIAN_POINT('',(10.,10.,0.));`;
    const text = quarterDisc(spline);
    const basis = curveOf(text, 33);
    const read = curveOf(text, 30);
    if (basis.kind !== "bspline" || read.kind !== "bspline") throw new Error("both must be splines");
    const [lo, hi] = domainOf(basis.curve);
    expect(domainOf(read.curve)).toEqual([lo, hi]);
    for (const t of [0, 0.1, 0.25, 0.5, 0.8, 1]) {
      const a = pointAtUnchecked(read.curve, t), b = pointAtUnchecked(basis.curve, lo + hi - t);
      expect(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)).toBeLessThan(1e-12);
      expect(Math.hypot(a.x, a.y) - 10).toBeCloseTo(0, 12);
    }
    // And the face it bounds is the quarter disc, not its complement.
    const mesh = meshOf(text);
    expect(area(mesh)).toBeGreaterThan(0.99 * 25 * Math.PI);
    expect(area(mesh)).toBeLessThan(25 * Math.PI);
  });
});

/**
 * ⚠ The implied knots, each against the explicitly-knotted instance it
 * abbreviates. ISO 10303-42's `default_b_spline_knots`: with `k` the upper
 * control-point index, quasi-uniform is `0 … k−d+1` with the ends `d+1` deep,
 * uniform is `−d … k+1` once each, piecewise Bézier is `0 … k/d` with the
 * interior `d` deep. **Integers, not normalised** — every case here has more
 * than one span so that a normalising reader would fail.
 */
describe("⚠⚠ implied-knot B-spline curves equal their explicit forms", () => {
  const points = `#10 = SHAPE_REPRESENTATION('',(#30),#90);
#31 = CARTESIAN_POINT('',(0.,0.,0.));
#32 = CARTESIAN_POINT('',(1.,2.,0.));
#33 = CARTESIAN_POINT('',(3.,3.,1.));
#34 = CARTESIAN_POINT('',(5.,1.,0.));
#35 = CARTESIAN_POINT('',(6.,0.,2.));`;
  const same = (implied: string, explicit: string): void => {
    const a = curveOf(file(`${points}\n#30 = ${implied};`), 30);
    const b = curveOf(file(`${points}\n#30 = ${explicit};`), 30);
    if (a.kind !== "bspline" || b.kind !== "bspline") throw new Error("both must be splines");
    expect(a.curve.knots).toEqual(b.curve.knots);
    expect(a.curve.controls).toEqual(b.curve.controls);
    expect(a.curve.weights).toEqual(b.curve.weights);
    expect(a.curve.degree).toBe(b.curve.degree);
  };
  const net = "(#31,#32,#33,#34,#35)";

  it("QUASI_UNIFORM_CURVE, simple", () => {
    same(
      `QUASI_UNIFORM_CURVE('',2,${net},.UNSPECIFIED.,.F.,.F.)`,
      `B_SPLINE_CURVE_WITH_KNOTS('',2,${net},.UNSPECIFIED.,.F.,.F.,(3,1,1,3),(0.,1.,2.,3.),.UNSPECIFIED.)`,
    );
  });

  it("⚠ QUASI_UNIFORM_CURVE, complex and RATIONAL — the layout a foreign writer uses", () => {
    const weights = "RATIONAL_B_SPLINE_CURVE((1.,0.5,2.,0.5,1.))";
    same(
      `( BOUNDED_CURVE() B_SPLINE_CURVE(2,${net},.UNSPECIFIED.,.F.,.F.) CURVE()
  GEOMETRIC_REPRESENTATION_ITEM() QUASI_UNIFORM_CURVE() ${weights} REPRESENTATION_ITEM('') )`,
      `( BOUNDED_CURVE() B_SPLINE_CURVE(2,${net},.UNSPECIFIED.,.F.,.F.)
  B_SPLINE_CURVE_WITH_KNOTS((3,1,1,3),(0.,1.,2.,3.),.UNSPECIFIED.) CURVE()
  GEOMETRIC_REPRESENTATION_ITEM() ${weights} REPRESENTATION_ITEM('') )`,
    );
  });

  it("UNIFORM_CURVE", () => {
    same(
      `UNIFORM_CURVE('',2,${net},.UNSPECIFIED.,.F.,.F.)`,
      `B_SPLINE_CURVE_WITH_KNOTS('',2,${net},.UNSPECIFIED.,.F.,.F.,(1,1,1,1,1,1,1,1),(-2.,-1.,0.,1.,2.,3.,4.,5.),.UNSPECIFIED.)`,
    );
  });

  it("BEZIER_CURVE — two quadratic segments", () => {
    same(
      `BEZIER_CURVE('',2,${net},.UNSPECIFIED.,.F.,.F.)`,
      `B_SPLINE_CURVE_WITH_KNOTS('',2,${net},.UNSPECIFIED.,.F.,.F.,(3,2,3),(0.,1.,2.),.UNSPECIFIED.)`,
    );
  });

  it("⚠ a BEZIER_CURVE that is not whole segments is refused, not rounded", () => {
    const { file: f, context } = parsed(file(`${points}\n#30 = BEZIER_CURVE('',3,${net},.UNSPECIFIED.,.F.,.F.);`));
    const read = readCurve(f, 30, context);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.refusal.key).toBe("geometry.refuse.stepDegenerateGeometry");
  });
});

describe("⚠⚠ implied-knot B-spline surfaces equal their explicit forms", () => {
  // A 4 × 3 net: quadratic in u (two spans), linear in v (two spans).
  const grid: string[] = ["#10 = SHAPE_REPRESENTATION('',(#30),#90);"];
  const rows: string[] = [];
  for (let i = 0; i < 4; i++) {
    const row: string[] = [];
    for (let j = 0; j < 3; j++) {
      const id = 31 + i * 3 + j;
      grid.push(`#${id} = CARTESIAN_POINT('',(${i}.,${j}.,${(i * j) % 3}.));`);
      row.push(`#${id}`);
    }
    rows.push(`(${row.join(",")})`);
  }
  const net = `(${rows.join(",")})`;
  const same = (implied: string, explicit: string): void => {
    const read = (entity: string) => {
      const { file: f, context } = parsed(file(`${grid.join("\n")}\n#30 = ${entity};`));
      const s = readSurface(f, 30, context);
      if (!s.ok) throw new Error(`#30 must read: ${s.refusal.key}`);
      if (s.value.kind !== "nurbs") throw new Error("must be a NURBS surface");
      return s.value.surface;
    };
    const a = read(implied), b = read(explicit);
    expect(a.knotsU).toEqual(b.knotsU);
    expect(a.knotsV).toEqual(b.knotsV);
    expect(a.controls).toEqual(b.controls);
    expect(a.weights).toEqual(b.weights);
  };

  it("QUASI_UNIFORM_SURFACE, simple", () => {
    same(
      `QUASI_UNIFORM_SURFACE('',2,1,${net},.UNSPECIFIED.,.F.,.F.,.F.)`,
      `B_SPLINE_SURFACE_WITH_KNOTS('',2,1,${net},.UNSPECIFIED.,.F.,.F.,.F.,(3,1,3),(2,1,2),(0.,1.,2.),(0.,1.,2.),.UNSPECIFIED.)`,
    );
  });

  it("⚠ QUASI_UNIFORM_SURFACE, complex and RATIONAL", () => {
    const w = "RATIONAL_B_SPLINE_SURFACE(((1.,1.,1.),(0.5,0.5,0.5),(2.,2.,2.),(1.,1.,1.)))";
    same(
      `( BOUNDED_SURFACE() B_SPLINE_SURFACE(2,1,${net},.UNSPECIFIED.,.F.,.F.,.F.)
  GEOMETRIC_REPRESENTATION_ITEM() QUASI_UNIFORM_SURFACE() ${w} REPRESENTATION_ITEM('') SURFACE() )`,
      `( BOUNDED_SURFACE() B_SPLINE_SURFACE(2,1,${net},.UNSPECIFIED.,.F.,.F.,.F.)
  B_SPLINE_SURFACE_WITH_KNOTS((3,1,3),(2,1,2),(0.,1.,2.),(0.,1.,2.),.UNSPECIFIED.)
  GEOMETRIC_REPRESENTATION_ITEM() ${w} REPRESENTATION_ITEM('') SURFACE() )`,
    );
  });

  it("UNIFORM_SURFACE and BEZIER_SURFACE", () => {
    same(
      `UNIFORM_SURFACE('',2,1,${net},.UNSPECIFIED.,.F.,.F.,.F.)`,
      `B_SPLINE_SURFACE_WITH_KNOTS('',2,1,${net},.UNSPECIFIED.,.F.,.F.,.F.,(1,1,1,1,1,1,1),(1,1,1,1,1),(-2.,-1.,0.,1.,2.,3.,4.),(-1.,0.,1.,2.,3.),.UNSPECIFIED.)`,
    );
    // A Bézier in u needs k = 3 divisible by the degree, so degree 3 here.
    same(
      `BEZIER_SURFACE('',3,1,${net},.UNSPECIFIED.,.F.,.F.,.F.)`,
      `B_SPLINE_SURFACE_WITH_KNOTS('',3,1,${net},.UNSPECIFIED.,.F.,.F.,.F.,(4,4),(2,1,2),(0.,1.),(0.,1.,2.),.UNSPECIFIED.)`,
    );
  });
});

describe("⚠ a face built from implied-knot entities meshes exactly as the explicit one", () => {
  /**
   * The quarter disc again, on a flat quasi-uniform patch — 3 × 3, bilinear,
   * `u` and `v` both in `[0, 2]` — with quasi-uniform lines for its two
   * straight edges: the shape of a foreign writer's face, and two spans in each
   * direction so that the knot VALUES matter to the parameterisation.
   */
  const patch = (surface: string, line: (from: string, to: string) => string): string =>
    quarterDisc(
      PLAIN_ARC,
      `#16 = ${surface};
#60 = CARTESIAN_POINT('',(-1.,-1.,0.)); #61 = CARTESIAN_POINT('',(-1.,5.,0.)); #62 = CARTESIAN_POINT('',(-1.,11.,0.));
#63 = CARTESIAN_POINT('',(5.,-1.,0.)); #64 = CARTESIAN_POINT('',(5.,5.,0.)); #65 = CARTESIAN_POINT('',(5.,11.,0.));
#66 = CARTESIAN_POINT('',(11.,-1.,0.)); #67 = CARTESIAN_POINT('',(11.,5.,0.)); #68 = CARTESIAN_POINT('',(11.,11.,0.));`,
      `#40 = ${line("#18", "#50")};
#44 = ${line("#51", "#18")};`,
    );
  const NET = "((#60,#61,#62),(#63,#64,#65),(#66,#67,#68))";

  it("QUASI_UNIFORM_SURFACE and QUASI_UNIFORM_CURVE against WITH_KNOTS", () => {
    const implied = meshOf(
      patch(
        `QUASI_UNIFORM_SURFACE('',1,1,${NET},.PLANE_SURF.,.F.,.F.,.U.)`,
        (a, b) => `QUASI_UNIFORM_CURVE('',1,(${a},${b}),.POLYLINE_FORM.,.F.,.U.)`,
      ),
    );
    const explicit = meshOf(
      patch(
        `B_SPLINE_SURFACE_WITH_KNOTS('',1,1,${NET},.PLANE_SURF.,.F.,.F.,.U.,(2,1,2),(2,1,2),(0.,1.,2.),(0.,1.,2.),.UNSPECIFIED.)`,
        (a, b) => `B_SPLINE_CURVE_WITH_KNOTS('',1,(${a},${b}),.POLYLINE_FORM.,.F.,.U.,(2,2),(0.,1.),.UNSPECIFIED.)`,
      ),
    );
    expectSameMesh(implied, explicit);
  });
});

/**
 * ⚠⚠ **A curve that wraps itself is refused, not recursed into.** `TRIMMED_CURVE`
 * reads its basis and `SURFACE_CURVE` its 3D curve; either pointed at itself
 * used to recurse until the stack overflowed and throw out of `readCurve`.
 */
describe("⚠⚠ a curve that contains itself", () => {
  for (const [name, entity] of [
    [
      "TRIMMED_CURVE",
      "#30 = TRIMMED_CURVE('',#30,(#50),(#51),.T.,.CARTESIAN.);\n#50 = CARTESIAN_POINT('',(0.,0.,0.));\n#51 = CARTESIAN_POINT('',(1.,0.,0.));",
    ],
    ["SURFACE_CURVE", "#30 = SURFACE_CURVE('',#30,(),.CURVE_3D.);"],
  ] as const) {
    it(`${name} naming itself refuses stepUnsupportedCurve`, () => {
      const { file: f, context } = parsed(file(`#10 = SHAPE_REPRESENTATION('',(),#90);\n${entity}`));
      const c = readCurve(f, 30, context);
      expect(c.ok).toBe(false);
      if (!c.ok) expect(c.refusal.key).toBe("geometry.refuse.stepUnsupportedCurve");
    });
  }
});

describe("⚠⚠ geometry outside every body is reported as lost", () => {
  const wire = `#40 = CARTESIAN_POINT('',(0.,0.,0.));
#41 = CARTESIAN_POINT('',(10.,0.,0.));
#42 = B_SPLINE_CURVE_WITH_KNOTS('',1,(#40,#41),.POLYLINE_FORM.,.F.,.U.,(2,2),(0.,1.),.UNSPECIFIED.);`;

  it("a file that is ONLY a wireframe is ok, has nothing, and SAYS it left something out", () => {
    const r = importStep(
      file(`#10 = GEOMETRICALLY_BOUNDED_WIREFRAME_SHAPE_REPRESENTATION('',(#11),#90);
#11 = GEOMETRIC_CURVE_SET('',(#42,#40));
${wire}`),
      tol(),
    );
    if (!r.ok) throw new Error(r.refusal.key);
    expect(r.value.solids.length).toBe(0);
    expect(r.value.curves.length).toBe(0);
    expect(r.value.report.lost).toEqual(["step.lost.looseGeometry"]);
  });

  it("⚠ beside a body it is reported too", () => {
    const text = quarterDisc(PLAIN_ARC).replace(
      "#10 = MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(#11),#90);",
      "#10 = MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(#11,#80),#90);\n#80 = GEOMETRIC_SET('',(#50));",
    );
    const r = importStep(text, tol());
    if (!r.ok) throw new Error(r.refusal.key);
    expect(r.value.report.facesMeshed).toBe(1);
    expect(r.value.report.lost).toContain("step.lost.looseGeometry");
  });

  it("⚠ an EMPTY representation is not a loss — nothing was there to lose", () => {
    const empty = importStep(file("#10 = SHAPE_REPRESENTATION('',(),#90);"), tol());
    if (!empty.ok) throw new Error(empty.refusal.key);
    expect(empty.value.report.lost).toEqual([]);
    const emptySet = importStep(
      file("#10 = GEOMETRICALLY_BOUNDED_WIREFRAME_SHAPE_REPRESENTATION('',(#11),#90);\n#11 = GEOMETRIC_CURVE_SET('',());"),
      tol(),
    );
    if (!emptySet.ok) throw new Error(emptySet.refusal.key);
    expect(emptySet.value.report.lost).toEqual([]);
  });

  it("a body alone does not report it", () => {
    const r = importStep(quarterDisc(PLAIN_ARC), tol());
    if (!r.ok) throw new Error(r.refusal.key);
    expect(r.value.report.lost).not.toContain("step.lost.looseGeometry");
  });
});