import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { parseStepFile } from "../../src/step/parse";
import { instancesOf, recordNamed, refAt } from "../../src/step/model";
import { readContext } from "../../src/step/context";
import { readSurface, surfaceAt, type StepSurface } from "../../src/step/surface";
import { uvAlongSurface } from "../../src/step/invert";
import { importStep } from "../../src/step/import";
import { readFaceRings } from "../../src/step/face";
import { surfaceJetAt } from "../../src/nurbs/surface";
import { tolerance } from "../../src/core/tolerance";
import { add, cross, dot, scale, sub, v3, type Vec3 } from "../../src/core/vec";

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const tol = () => {
  const t = tolerance(1e-7, 0.05);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/**
 * ⚠⚠⚠ **SURFACE_GAP: one rule for how far an edge may lie off its surface.**
 *
 * Before 2026-09-23 the two inverse paths disagreed about the same fact. The
 * analytic path never checked, so an edge 2.5e-3 off a plane was delivered
 * (`SMB_DO_214AA.stp`), and one 3 mm off a torus meshed (`screw.step`). The
 * B-spline path refused above the MODELLING tolerance, so an edge 2.03e-5 off
 * refused its face (`linkrods.step`, whose own stated accuracy is 2e-5). Now
 * both accept a gap up to the TESSELLATION tolerance and refuse beyond it.
 *
 * ⚠ Each case below sits on one side of the budget with a factor of 20 to
 * spare, so it tests which side of the line a gap falls, not where the line is.
 */
describe("⚠⚠⚠ an edge off its surface: accepted within the tessellation budget, refused beyond it", () => {
  const plane: StepSurface = {
    kind: "plane",
    id: 1,
    placement: {
      origin: v3(0, 0, 0),
      x: v3(1, 0, 0),
      y: v3(0, 1, 0),
      z: v3(0, 0, 1),
    },
  };

  it("⚠⚠ a PLANE accepts a point 2.5e-3 off it, which it used to accept without checking", () => {
    const r = uvAlongSurface(plane, [v3(3, 4, 2.5e-3)], tol());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value[0].x).toBe(3);
    expect(r.value[0].y).toBe(4);
  });

  it("⚠⚠⚠ a PLANE refuses a point 1 off it, which it used to accept without checking", () => {
    const r = uvAlongSurface(plane, [v3(3, 4, 1)], tol());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.key).toBe("geometry.refuse.surfaceInversionDidNotConverge");
    // ⚠ The residual is the gap itself, so the drafter's sentence ("sits
    // {residual} away from it") names the right number.
    expect(Number(r.refusal.params?.residual)).toBe(1);
  });

  /** The first B-spline face of `e.step`, and a point at the middle of its domain. */
  const nurbs = () => {
    const file = parseStepFile(fixture("e.step"));
    if (!file.ok) throw new Error(file.refusal.key);
    const ctx = readContext(file.value, tol());
    if (!ctx.ok) throw new Error(ctx.refusal.key);
    for (const inst of instancesOf(file.value, "ADVANCED_FACE")) {
      const rec = recordNamed(inst, "ADVANCED_FACE");
      if (rec === null) continue;
      const sid = refAt(inst, rec, 2);
      if (!sid.ok) continue;
      const s = readSurface(file.value, sid.value, ctx.value);
      if (!s.ok || s.value.kind !== "nurbs") continue;
      const n = s.value.surface;
      const u = (n.knotsU[n.degreeU] + n.knotsU[n.knotsU.length - 1 - n.degreeU]) / 2;
      const v = (n.knotsV[n.degreeV] + n.knotsV[n.knotsV.length - 1 - n.degreeV]) / 2;
      const jet = surfaceJetAt(n, u, v);
      const normal = cross(jet.du, jet.dv);
      const length = Math.hypot(normal.x, normal.y, normal.z);
      return { surface: s.value, u, v, at: jet.point, normal: scale(normal, 1 / length) };
    }
    throw new Error("e.step has no B-spline face");
  };

  it("⚠⚠⚠ a B-SPLINE accepts a point 2.5e-3 off it along the normal, and finds the foot", () => {
    // ⚠ This is what refused `linkrods.step`'s faces: Newton converged to a
    // true foot point, and the answer was thrown away because the POINT was
    // off the surface, not because the solve failed.
    const f = nurbs();
    const r = uvAlongSurface(f.surface, [add(f.at, scale(f.normal, 2.5e-3))], tol());
    expect(r.ok, r.ok ? "" : r.refusal.key).toBe(true);
    if (!r.ok) return;
    expect(Math.abs(r.value[0].x - f.u)).toBeLessThan(1e-6);
    expect(Math.abs(r.value[0].y - f.v)).toBeLessThan(1e-6);
    const back = surfaceAt(f.surface, r.value[0].x, r.value[0].y);
    expect(Math.hypot(back.x - f.at.x, back.y - f.at.y, back.z - f.at.z)).toBeLessThan(1e-6);
  });

  it("⚠⚠ a B-SPLINE refuses a point 1 off it along the normal", () => {
    const f = nurbs();
    const r = uvAlongSurface(f.surface, [add(f.at, scale(f.normal, 1))], tol());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.key).toBe("geometry.refuse.surfaceInversionDidNotConverge");
  });
});

/**
 * `a.step`, a box, with its first PLANE moved `by` along its own normal. The
 * face's edges do not move, so they now lie `by` off their surface: a file
 * that contradicts itself by exactly that much, and nowhere else.
 */
function planeMovedOff(by: number): string {
  const src = fixture("a.step");
  const entity = new Map<string, string>();
  for (const m of src.matchAll(/#(\d+)\s*=\s*([^;]*);/g)) entity.set(m[1], m[2]);
  const plane = src.match(/#\d+\s*=\s*PLANE\('[^']*',#(\d+)\)/);
  if (!plane) throw new Error("a.step has no PLANE");
  const place = entity.get(plane[1])!.match(/^AXIS2_PLACEMENT_3D\('([^']*)',#(\d+),#(\d+),#(\d+)\)$/);
  if (!place) throw new Error("unexpected placement");
  const read = (id: string) =>
    entity.get(id)!.match(/\(([^()]*)\)\)$/)![1].split(",").map(Number);
  const origin = read(place[2]);
  const axis = read(place[3]);
  const id = Math.max(...[...entity.keys()].map(Number)) + 1;
  const moved = origin.map((x, i) => x + by * axis[i]).join(",");
  return src
    .replace(
      new RegExp(`#${plane[1]}(\\s*)=\\s*AXIS2_PLACEMENT_3D\\('[^']*',#${place[2]},`),
      `#${plane[1]}$1= AXIS2_PLACEMENT_3D('${place[1]}',#${id},`,
    )
    .replace(/ENDSEC;(\s*END-ISO)/, `#${id} = CARTESIAN_POINT('',(${moved}));\nENDSEC;$1`);
}

/**
 * `a.step` with its first PLANE replaced by one through two opposite corners
 * of its face and a third corner moved `by` along the normal. By symmetry the
 * fourth corner lands the other way, so the face's edges lie off the new plane
 * by 0 at two corners and by about `by` at the other two. Returns the exact
 * corner gap, measured against the new plane.
 */
function planePivoted(by: number): { text: string; corner: number } {
  const src = fixture("a.step");
  const file = parseStepFile(src);
  if (!file.ok) throw new Error(file.refusal.key);
  const ctx = readContext(file.value, tol());
  if (!ctx.ok) throw new Error(ctx.refusal.key);
  const plane = src.match(/#(\d+)\s*=\s*PLANE\('[^']*',#(\d+)\)/);
  if (!plane) throw new Error("a.step has no PLANE");
  const face = instancesOf(file.value, "ADVANCED_FACE").find((inst) => {
    const rec = recordNamed(inst, "ADVANCED_FACE");
    const sid = rec === null ? null : refAt(inst, rec, 2);
    return sid?.ok === true && String(sid.value) === plane[1];
  });
  if (!face) throw new Error("no face on the first plane");
  const rings = readFaceRings(file.value, face.id, ctx.value);
  if (!rings.ok) throw new Error(rings.refusal.key);
  const [a, b, c] = rings.value.rings[0].xyz;
  const d = rings.value.rings[0].xyz[3];
  if (rings.value.rings[0].xyz.length !== 4) throw new Error("expected a quad");
  const old = (rings.value.surface as { placement: { z: Vec3 } }).placement.z;
  const lifted = add(b, scale(old, by));
  const ac = sub(c, a);
  let z = cross(ac, sub(lifted, a));
  z = scale(z, 1 / Math.hypot(z.x, z.y, z.z));
  if (dot(z, old) < 0) z = scale(z, -1);
  const x = scale(ac, 1 / Math.hypot(ac.x, ac.y, ac.z));
  const corner = Math.max(Math.abs(dot(sub(b, a), z)), Math.abs(dot(sub(d, a), z)));
  const entity = Math.max(...[...src.matchAll(/#(\d+)\s*=/g)].map((m) => Number(m[1]))) + 1;
  const [pid, zid, xid] = [entity, entity + 1, entity + 2];
  const f = (v: Vec3) => `${v.x},${v.y},${v.z}`;
  const text = src
    .replace(
      new RegExp(`#${plane[2]}(\\s*)=\\s*AXIS2_PLACEMENT_3D\\([^;]*\\)`),
      `#${plane[2]}$1= AXIS2_PLACEMENT_3D('',#${pid},#${zid},#${xid})`,
    )
    .replace(
      /ENDSEC;(\s*END-ISO)/,
      `#${pid} = CARTESIAN_POINT('',(${f(a)}));\n#${zid} = DIRECTION('',(${f(z)}));\n` +
        `#${xid} = DIRECTION('',(${f(x)}));\nENDSEC;$1`,
    );
  // ⚠ Checked, because a rewrite that matches nothing returns the file
  // unchanged and every assertion below would then be about the original box.
  if (text === src || !text.includes(`#${plane[2]} = AXIS2_PLACEMENT_3D('',#${pid},`)) {
    throw new Error("the plane's placement was not rewritten");
  }
  return { text, corner };
}

/**
 * ⚠⚠⚠ **An accepted gap is REPORTED.** `Ring.surfaceGap` joins the face's
 * `worstDeviation`, because boundary vertices that far off the surface are part
 * of the mesh that figure describes.
 *
 * ⚠⚠ Mutation-checked, and the first case here does NOT catch a deleted fold:
 * the mesher samples points inside each triangle, and an edge pushed off whole
 * shows at full size there. Only the pivoted case does; without the fold it
 * reports 0.00999997, half the corner's gap.
 */
describe("⚠⚠⚠ a face whose edges lie off its surface, end to end", () => {
  it("⚠⚠⚠ 0.02 off, inside the budget: the face meshes, the box stays closed, and the report says 0.02", () => {
    const original = importStep(fixture("a.step"), tol());
    const moved = importStep(planeMovedOff(0.02), tol());
    expect(original.ok && moved.ok).toBe(true);
    if (!original.ok || !moved.ok) return;
    // A box of planes has no chord error, so the gap is the only deviation.
    expect(original.value.report.worstSurfaceDeviation).toBe(0);
    expect(moved.value.report.facesRefused).toBe(0);
    expect(moved.value.report.closedShellsWithCracks).toBe(0);
    expect(moved.value.report.worstSurfaceDeviation).toBeGreaterThan(0.02 - 1e-9);
    expect(moved.value.report.worstSurfaceDeviation).toBeLessThan(0.02 + 1e-9);
  });

  /**
   * ⚠⚠⚠ **The case the fold exists for, and the one above cannot reach.**
   * The mesher's own figure samples points INSIDE triangles, so a whole edge
   * pushed off shows at full size without the fold, and a mutant deleting it
   * survived the case above. A plane pivoted on one diagonal of the face puts
   * two corners about ±0.02 off and nothing else as far: points inside the
   * triangles see about half of it. `SOD_323.stp` is this shape (1.9e-7
   * sampled, 3.8e-7 at the vertex).
   */
  it("⚠⚠⚠ pivoted on a diagonal, the report names the CORNER's gap, not half of it", () => {
    const { text, corner } = planePivoted(0.02);
    const moved = importStep(text, tol());
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    expect(moved.value.report.facesRefused).toBe(0);
    expect(corner).toBeGreaterThan(0.0199);
    expect(Math.abs(moved.value.report.worstSurfaceDeviation - corner)).toBeLessThan(1e-9);
  });

  it("⚠⚠ 1 off, beyond the budget: the face refuses, and says by how much", () => {
    const moved = importStep(planeMovedOff(1), tol());
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    expect(moved.value.report.facesRefused).toBe(1);
    const refusal = moved.value.report.refusals[0];
    expect(refusal.key).toBe("geometry.refuse.surfaceInversionDidNotConverge");
    expect(Number(refusal.example.params?.residual)).toBeCloseTo(1, 9);
  });
});

/**
 * Every closed circle edge's placement given a NEGATED reference direction, in
 * a new `DIRECTION` entity so a shared one is left alone. The circle is the
 * same set of points; its `t = 0` point moves to the opposite side, and the
 * edge's one vertex, which does not move, is now at `t = π`.
 */
function rotatedClosedCircles(src: string): { text: string; rotated: number } {
  const entity = new Map<string, string>();
  for (const m of src.matchAll(/#(\d+)\s*=\s*([^;]*);/g)) entity.set(m[1], m[2]);
  let next = Math.max(...[...entity.keys()].map(Number)) + 1;
  const added: string[] = [];
  let text = src;
  let rotated = 0;
  for (const m of src.matchAll(/EDGE_CURVE\('[^']*',#(\d+),#(\d+),#(\d+),\.[TF]\.\)/g)) {
    if (m[1] !== m[2]) continue;
    let curve = m[3];
    const wrapped = entity.get(curve)?.match(/^SURFACE_CURVE\('[^']*',#(\d+)/);
    if (wrapped) curve = wrapped[1];
    const circle = entity.get(curve)?.match(/^CIRCLE\('[^']*',#(\d+)/);
    if (!circle) continue;
    const axis = circle[1];
    const place = entity
      .get(axis)
      ?.match(/^AXIS2_PLACEMENT_3D\('([^']*)',#(\d+),#(\d+),#(\d+)\)$/);
    if (!place) continue;
    const direction = entity.get(place[4])?.match(/^DIRECTION\('[^']*',\(([^)]*)\)\)$/);
    if (!direction) continue;
    const negated = direction[1]
      .split(",")
      .map((x) => String(-Number(x)))
      .join(",");
    const id = next++;
    added.push(`#${id} = DIRECTION('',(${negated}));`);
    text = text.replace(
      new RegExp(`#${axis}(\\s*)=\\s*AXIS2_PLACEMENT_3D\\('[^']*',#${place[2]},#${place[3]},#${place[4]}\\)`),
      `#${axis}$1= AXIS2_PLACEMENT_3D('${place[1]}',#${place[2]},#${place[3]},#${id})`,
    );
    rotated++;
  }
  text = text.replace(/ENDSEC;(\s*END-ISO)/, `${added.join("\n")}\nENDSEC;$1`);
  return { text, rotated };
}

function shape(r: ReturnType<typeof importStep>): Record<string, number | string> {
  if (!r.ok) return { refused: r.refusal.key };
  return {
    meshed: r.value.report.facesMeshed,
    refused: r.value.report.facesRefused,
    cracked: r.value.report.closedShellsWithCracks,
    triangles: r.value.solids.reduce((n, s) => n + s.mesh.triangles.length, 0),
    deviation: Math.round(r.value.report.worstSurfaceDeviation * 1e6) / 1e6,
  };
}

/**
 * ⚠⚠⚠ **A closed circle starts at its VERTEX, wherever that is.**
 *
 * `edgeRange` returned `[0, 2π]` for every closed circle, and the endpoint
 * substitution then moved the ring's first and last samples onto the vertex.
 * When the vertex is the `t = 0` point that moves nothing, and it is in every
 * fixture here (182 closed circles, counted). `CAP_50SGV_8_10.stp` edge #4932
 * has its vertex at `t = π`, and both ends of its ring were dragged 6.5, the
 * full diameter, across two faces.
 *
 * ⚠ Metamorphic, like `reversedSense.test.ts`: rotating a circle's
 * parameterisation by π describes the identical solid, so the answer must not
 * change. At the parent commit, `b`, `g` and `f` lose 1, 5 and 4 faces to
 * `polygonNotSimple` under this re-encoding.
 */
describe("⚠⚠⚠ a closed circle whose vertex is not at t = 0", () => {
  it.each(["b.step", "g.step", "f.step"])("⚠⚠ `%s` reads identically either way", (name) => {
    const src = fixture(name);
    const { text, rotated } = rotatedClosedCircles(src);
    expect(rotated, `the re-encoding found no closed circle in ${name}`).toBeGreaterThan(0);
    expect(shape(importStep(text, tol()))).toEqual(shape(importStep(src, tol())));
  });

  it("⚠⚠ `h.step` too, once swept surfaces could be inverted", () => {
    /**
     * ⚠ This was a PINNED REMAINDER until 2026-09-23: with the closed-circle
     * fix, the re-encoding still lost one of `h.step`'s five faces, to
     * `stepNoParameterCurve`. The pin's comment guessed at the pcurve seed and
     * said it had not been checked. The real cause: the face is a
     * SURFACE_OF_REVOLUTION, its pcurve disagreed after the re-encoding, and
     * the inverse had no route for swept surfaces. With `uvOnSwept` it is an
     * equality like the others.
     */
    const src = fixture("h.step");
    const { text, rotated } = rotatedClosedCircles(src);
    expect(rotated).toBe(4);
    // ⚠ Everything but the TRIANGLE COUNT. The re-encoded revolution face
    // takes the inverse route instead of the pcurve route, so its (u, v) are
    // sampled differently and it triangulates differently: 4438 against 4456,
    // measured, the same way `alwaysInvert` gives 4280 against 4274. Same
    // faces, same closure, same deviation.
    const { triangles: _a, ...moved } = shape(importStep(text, tol()));
    const { triangles: _b, ...original } = shape(importStep(src, tol()));
    expect(moved).toEqual(original);
  });
});
