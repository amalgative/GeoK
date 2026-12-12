import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { importStep } from "../../src/step/import";
import { tolerance } from "../../src/core/tolerance";

/**
 * ⚠⚠⚠ **An edge on a CLOSED B-spline, with a vertex at the closure.**
 *
 * `lo` and `hi` of a closed spline are one point, and `paramAtPoint` answers
 * only one of them. An edge ending at the closure came back `[π, 0]` where it
 * is `[π, 2π]`: it walked back over its neighbour's arc and the cylinder and
 * its cap refused `polygonNotSimple`, 2 of 3 faces. The fix in `edgeRange`
 * reads an ascending interval that starts at `hi` or ends at `lo` as the
 * other end.
 *
 * Built by an agent, 2026-09-23, from `b.step` (a generated cylinder, r = 8,
 * h = 25). Both CIRCLEs become exact rational quadratic 9-point circles, and
 * the top closed edge is split at the closure point and at the opposite point.
 * The `Hi` variants move the first control point 1e-9 (still closed within
 * 1e-7), so the tie lands on `hi` and the OTHER edge is the ambiguous one.
 * Every variant is also read with every edge's sense reversed. No file in the
 * corpus reaches this branch; it fired 0 times across 55.
 */

function once(src: string, from: RegExp | string, to: string): string {
  const n = src.split(from as string).length - 1;
  if (typeof from === "string" && n !== 1) throw new Error(`expected one ${from}, found ${n}`);
  const out = src.replace(from, to);
  if (out === src) throw new Error(`no match for ${from}`);
  return out;
}
const appendBeforeEndsec = (src: string, lines: string[]): string => {
  const i = src.lastIndexOf("ENDSEC;");
  return src.slice(0, i) + lines.join("\n") + "\n" + src.slice(i);
};

/** An exact circle as a rational quadratic B-spline: 9 controls, knots at quarter turns. */
function splineCircle(id: number, firstPoint: number, z: number, r: number): string[] {
  const w = Math.SQRT1_2;
  const xy = [[r, 0], [r, r], [0, r], [-r, r], [-r, 0], [-r, -r], [0, -r], [r, -r], [r, 0]];
  const ids = xy.map((_, i) => firstPoint + i);
  const h = Math.PI / 2;
  const f = (x: number): string => (Number.isInteger(x) ? `${x}.` : `${x}`);
  return [
    `#${id} = ( BOUNDED_CURVE() B_SPLINE_CURVE(2,(${ids.map((i) => `#${i}`).join(",")}),` +
      `.CIRCULAR_ARC.,.T.,.F.) B_SPLINE_CURVE_WITH_KNOTS((3,2,2,2,3),` +
      `(0.,${f(h)},${f(2 * h)},${f(3 * h)},${f(4 * h)}),.UNSPECIFIED.) CURVE() ` +
      `GEOMETRIC_REPRESENTATION_ITEM() RATIONAL_B_SPLINE_CURVE((` +
      xy.map((_, i) => (i % 2 ? f(w) : "1.")).join(",") +
      `)) REPRESENTATION_ITEM('') );`,
    ...xy.map(([x, y], i) => `#${ids[i]} = CARTESIAN_POINT('',(${f(x)},${f(y)},${f(z)}));`),
  ];
}

function spline(src: string): string {
  // Replace the two CIRCLE entities with references to new spline ids by
  // renaming: keep #25/#80 as the id, rewrite their bodies.
  const top = splineCircle(25, 2001, 25, 8);
  const bot = splineCircle(80, 2011, 0, 8);
  src = once(src, "#25 = CIRCLE('',#26,8.);", top[0]);
  src = once(src, "#80 = CIRCLE('',#81,8.);", bot[0]);
  return appendBeforeEndsec(src, [...top.slice(1), ...bot.slice(1)]);
}

function split(src: string): string {
  // #21 = EDGE_CURVE('',#22,#22,#24,.T.) is the top closed edge.
  src = once(src, "#21 = EDGE_CURVE('',#22,#22,#24,.T.);", "#21 = EDGE_CURVE('',#22,#2100,#24,.T.);");
  // Cylinder loop: #20 = OE(#21,.F.) becomes OE(B,.F.), OE(A,.F.) — B reversed runs #22->V, A reversed V->#22.
  src = once(src, "#19 = EDGE_LOOP('',(#20,#54,#77,#104));", "#19 = EDGE_LOOP('',(#2103,#20,#54,#77,#104));");
  // Top plane loop: OE(A,.T.), OE(B,.T.).
  src = once(src, "#107 = EDGE_LOOP('',(#108));", "#107 = EDGE_LOOP('',(#108,#2104));");
  return appendBeforeEndsec(src, [
    "#2100 = VERTEX_POINT('',#2101);",
    "#2101 = CARTESIAN_POINT('',(-8.,0.,25.));",
    "#2102 = EDGE_CURVE('',#2100,#22,#24,.T.);",
    "#2103 = ORIENTED_EDGE('',*,*,#2102,.F.);",
    "#2104 = ORIENTED_EDGE('',*,*,#2102,.T.);",
  ]);
}

/** Verbatim from test/step/reversedSense.test.ts. */
function reversedSense(src: string): string {
  const flipped = new Set<string>();
  const out = src.replace(
    /#(\d+)(\s*=\s*)EDGE_CURVE\('([^']*)',#(\d+),#(\d+),#(\d+),\.T\.\)/g,
    (_m, id: string, eq: string, name: string, v1: string, v2: string, curve: string) => {
      flipped.add(id);
      return `#${id}${eq}EDGE_CURVE('${name}',#${v2},#${v1},#${curve},.F.)`;
    },
  );
  return out.replace(
    /ORIENTED_EDGE\('([^']*)',(\*|#\d+),(\*|#\d+),#(\d+),\.([TF])\.\)/g,
    (m: string, name: string, a: string, b: string, edge: string, o: string) =>
      flipped.has(edge)
        ? `ORIENTED_EDGE('${name}',${a},${b},#${edge},.${o === "T" ? "F" : "T"}.)`
        : m,
  );
}

/**
 * The same, with the top spline's FIRST control point moved 1e-9 off the
 * closure (inside the 1e-7 modelling tolerance, so still closed). Vertex #22
 * is then nearer `hi` than `lo`, and `paramAtPoint` answers `hi`: the
 * ambiguity lands on the edge that STARTS at the closure instead.
 */
const nudged = (src: string): string =>
  once(src, "#2001 = CARTESIAN_POINT('',(8.,0.,25.));", "#2001 = CARTESIAN_POINT('',(8.,1.E-09,25.));");


const fixture = (): string =>
  readFileSync(new URL("./fixtures/b.step", import.meta.url), "utf8");
const tol = () => {
  const t = tolerance(1e-7, 0.05);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};
function shape(r: ReturnType<typeof importStep>): Record<string, number | string> {
  if (!r.ok) return { refused: r.refusal.key };
  let volume = 0;
  for (const s of r.value.solids) {
    for (const [a, b, c] of s.mesh.triangles) {
      const p = s.mesh.positions[a]!;
      const q = s.mesh.positions[b]!;
      const w = s.mesh.positions[c]!;
      volume +=
        (p.x * (q.y * w.z - q.z * w.y) - p.y * (q.x * w.z - q.z * w.x) + p.z * (q.x * w.y - q.y * w.x)) / 6;
    }
  }
  return {
    meshed: r.value.report.facesMeshed,
    refused: r.value.report.facesRefused,
    cracked: r.value.report.closedShellsWithCracks,
    triangles: r.value.solids.reduce((n, s) => n + s.mesh.triangles.length, 0),
    volume: Math.round(volume * 1e6) / 1e6,
    deviation: Math.round(r.value.report.worstSurfaceDeviation * 1e6) / 1e6,
  };
}

describe("⚠⚠⚠ a closed spline split at its closure", () => {
  it("⚠ the instrument: the spline re-encoding is the same cylinder", () => {
    // ⚠ Not the same MESH: splines and circles go through different
    // tessellators. The same SOLID: the volume approaches πr²h from both.
    const s = importStep(spline(fixture()), tol());
    expect(s.ok).toBe(true);
    if (!s.ok) return;
    expect(s.value.report.facesMeshed).toBe(3);
    expect(s.value.report.facesRefused).toBe(0);
    expect(Math.abs((shape(s).volume as number) - Math.PI * 64 * 25)).toBeLessThan(10);
  });

  const reference = () => shape(importStep(spline(fixture()), tol()));
  const cases: [string, (b: string) => string][] = [
    ["split, tie at lo", (b) => split(spline(b))],
    ["split, tie at hi", (b) => split(nudged(spline(b)))],
    ["split, tie at lo, reversed senses", (b) => reversedSense(split(spline(b)))],
    ["split, tie at hi, reversed senses", (b) => reversedSense(split(nudged(spline(b))))],
  ];
  it.each(cases)("⚠⚠⚠ %s reads exactly as the unsplit spline", (_name, make) => {
    expect(shape(importStep(make(fixture()), tol()))).toEqual(reference());
  });

  /**
   * ⚠⚠⚠ **A closed spline whose ONE edge starts away from the spline's start.**
   * The top spline is rotated a quarter turn, so it begins at `(0, 8, 25)`,
   * while its closed edge's single vertex stays at `(8, 0, 25)`. `[lo, hi]`
   * walked from the spline's start, and the endpoint substitution dragged the
   * ring's ends across the cap: delivered **8√2 = 11.31** off at the parent
   * commit. The edge now runs `[t_v, t_v + span]`, tessellated as two pieces
   * across the closure.
   */
  const rotated = (b: string): string => {
    let s = spline(b);
    const pts = [[0, 8], [-8, 8], [-8, 0], [-8, -8], [0, -8], [8, -8], [8, 0], [8, 8], [0, 8]];
    pts.forEach(([x, y], i) => {
      s = once(
        s,
        new RegExp(`#${2001 + i} = CARTESIAN_POINT\\('',\\([^)]*\\)\\);`),
        `#${2001 + i} = CARTESIAN_POINT('',(${x}.,${y}.,25.));`,
      );
    });
    return s;
  };
  it.each([
    ["rotated", (b: string) => rotated(b)],
    ["rotated, reversed senses", (b: string) => reversedSense(rotated(b))],
  ] as [string, (b: string) => string][])("⚠⚠⚠ %s reads exactly as the unsplit spline", (_n, make) => {
    expect(shape(importStep(make(fixture()), tol()))).toEqual(reference());
  });
});
