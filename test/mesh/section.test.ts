import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { v3, type Vec3 } from "../../src/core/vec";
import { loopArea } from "../../src/area/area";
import { shell, shellVolume } from "../../src/nurbs/shell";
import { tessellateSurface } from "../../src/nurbs/surface";
import { sliceAt, trimByPlane } from "../../src/mesh/section";
import { meshBoolean } from "../../src/mesh/csg";
import { silhouette } from "../../src/mesh/silhouette";
import type { Mesh } from "../../src/mesh/csg";
import { sphere } from "../nurbs/quadrics";

/**
 * ⚠ The mesh, or a thrown failure naming why there is not one.
 *
 * `tessellateSurface` no longer returns a mesh with a flag beside it: the mesh
 * is on the `met: true` variant only, so reaching it is a decision. In a test
 * the right decision is almost always "a shortfall is a failure", and saying so
 * once here beats narrowing at thirty call sites.
 */
const meshOf = (r: ReturnType<typeof tessellateSurface>) => {
  if (!r.ok) throw new Error(`tessellate refused: ${r.refusal.key}`);
  if (!r.value.met) {
    throw new Error(
      `coarser than asked: ${r.value.coarse.worstDeviation} > ${r.value.asked}`,
    );
  }
  return r.value.mesh;
};


const tol = (tess = 0.05) => {
  const t = tolerance(1e-9, tess);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/** A welded tessellated sphere — see `curved.test.ts` for why the weld. */
/**
 * ⚠⚠ **τ=0.02, tightened from 0.05 on 2026-09-07.** The area assertions below
 * want the section within 2% of `π(r²−z²)`, and 0.05 delivered that only while
 * `tessellateSurface` coupled its two grid directions and overshot. Decoupled it
 * meets 0.05 exactly (deviation 4.97e-2) and the section at z=3 lands at 2.1%.
 * **0.02 is the tolerance this file's own assertion implies**; asking for it is
 * the honest form of a dependency that was previously met by accident.
 */
const ball = (r: number, tess = 0.02): Mesh => {
  const t = tol(tess);
  const sm = meshOf(tessellateSurface(sphere(r, 0, t), t));
  const index = new Map<string, number>();
  const vertices: Vec3[] = [];
  const remap: number[] = [];
  for (const p of sm.positions) {
    const key = `${p.x},${p.y},${p.z}`;
    let i = index.get(key);
    if (i === undefined) {
      i = vertices.length;
      vertices.push(p);
      index.set(key, i);
    }
    remap.push(i);
  }
  return {
    vertices,
    triangles: sm.triangles
      .map(([a, b, c]) => [remap[a], remap[b], remap[c]] as [number, number, number])
      .filter(([a, b, c]) => a !== b && b !== c && c !== a),
  };
};

const volumeOf = (m: Mesh): number => {
  const s = shell(m.vertices, m.triangles.map((t) => ({ loop: [...t] })));
  if (!s.ok) throw new Error(`not closed: ${s.refusal.key}`);
  return shellVolume(s.value);
};

/**
 * ⚠⚠ **Two of the four operations Draft calls `manifold` for, and neither is a
 * boolean of two bodies** — which is why the mesh boolean did not cover them.
 *
 * ⚠ Fixtures are a TESSELLATED SPHERE, not an axis-aligned box cut by an
 * axis-aligned plane. That fixture cannot see anything and has cost this
 * repository five separate findings; Draft's PM asked for the sphere by name.
 */
describe("sliceAt and trimByPlane", () => {
  describe("the section of a sphere is a circle, and its area is known", () => {
    it("cuts one loop of area π(r² − z²) at every height", () => {
      const S = ball(5);
      for (const z of [0, 1, 2, 3, 4]) {
        const r = sliceAt(S, { normal: v3(0, 0, 1), offset: z }, tol());
        expect(r.ok, `z=${z}`).toBe(true);
        if (!r.ok) continue;
        expect(r.value, `z=${z}`).toHaveLength(1);
        const area = Math.abs(loopArea(r.value[0]));
        const exact = Math.PI * (25 - z * z);
        // ⚠ UNDER, always: a polygon inscribed in a circle. The error is the
        // tessellation, and it is the same ~1% the sphere's own volume shows.
        expect(area, `z=${z}`).toBeLessThan(exact);
        expect((exact - area) / exact, `z=${z}`).toBeLessThan(0.02);
      }
    });

    /**
     * ⚠⚠ **The equator, which the first version returned EMPTY.** A whole ring
     * of the tessellation's vertices sits exactly at `z = 0`, so no triangle
     * "spans" the plane under a strict `> 0 / < 0` test and the section came
     * back with zero loops where the answer is a circle of area 78.54.
     * Counting an on-plane vertex with one side consistently fixes it with no
     * epsilon anywhere.
     */
    it("sections a plane that passes exactly through a ring of vertices", () => {
      const r = sliceAt(ball(5), { normal: v3(0, 0, 1), offset: 0 }, tol());
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value).toHaveLength(1);
      expect(Math.abs(loopArea(r.value[0]))).toBeGreaterThan(77);
    });

    it("returns no loops for a plane that misses the body", () => {
      const r = sliceAt(ball(5), { normal: v3(0, 0, 1), offset: 99 }, tol());
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value).toHaveLength(0);
    });

    it("refuses a plane with no direction", () => {
      const r = sliceAt(ball(5), { normal: v3(0, 0, 0), offset: 0 }, tol());
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.sectionPlaneDegenerate");
    });
  });

  describe("trimming leaves a closed solid of known volume", () => {
    /**
     * A spherical cap of height `h` on a sphere of radius `R` encloses
     * `πh²(3R − h)/3`. Cutting at `z` keeps everything below, so `h = R + z`.
     */
    it("matches the spherical-cap volume at every height", () => {
      const S = ball(5);
      for (const z of [0, 2, 4]) {
        const r = trimByPlane(S, { normal: v3(0, 0, 1), offset: z });
        expect(r.ok, `z=${z}`).toBe(true);
        if (!r.ok) continue;
        const v = volumeOf(r.value);
        const h = 5 + z;
        const exact = (Math.PI * h * h * (3 * 5 - h)) / 3;
        expect(v, `z=${z}`).toBeLessThan(exact);
        expect((exact - v) / exact, `z=${z}`).toBeLessThan(0.02);
      }
    });

    /**
     * ⚠⚠ **The check that is EXACT whatever the tessellation.** The two halves
     * of a cut sum to the whole body — a statement about the trim rather than
     * about the mesh, in the way inclusion–exclusion is for the boolean.
     * Comparing against the analytic cap measures the sphere's tessellation and
     * reports it as trim error; this does not.
     */
    it("⚠⚠ the two halves of a cut sum to the whole body, exactly", () => {
      const S = ball(5);
      const whole = volumeOf(S);
      /**
       * ⚠⚠ `z = 0` is INCLUDED, and it was excluded an hour ago as a
       * limitation. Cutting exactly through the equator ring refused in one
       * direction and closed in the other, and I recorded that as an asymmetry
       * in the chaining. It was not: **the segments were wrong in both
       * directions and one got away with it** — 32 zero-length segments and
       * every real equator edge found twice, so every endpoint had degree 4
       * where a closed chain needs 2. `+z` chained by luck of visiting order.
       */
      for (const z of [-3, 0, 1, 3]) {
        const below = trimByPlane(S, { normal: v3(0, 0, 1), offset: z });
        const above = trimByPlane(S, { normal: v3(0, 0, -1), offset: -z });
        expect(below.ok && above.ok, `z=${z}`).toBe(true);
        if (!below.ok || !above.ok) continue;
        const sum = volumeOf(below.value) + volumeOf(above.value);
        expect(Math.abs(sum - whole) / whole, `z=${z}`).toBeLessThan(1e-9);
      }
    });

    it("keeps the trimmed body wound outward", () => {
      const r = trimByPlane(ball(5), { normal: v3(0, 0, 1), offset: 2 });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(volumeOf(r.value)).toBeGreaterThan(0);
    });

    it("refuses a trim that removes the whole body", () => {
      const r = trimByPlane(ball(5), { normal: v3(0, 0, 1), offset: -99 });
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.trimRemovedEverything");
    });

    /**
     * ⚠ A tilted plane, because an axis-aligned one classifies every vertex
     * exactly and cannot see an interpolation error. The two-halves identity
     * still holds exactly.
     */
    it("holds for a plane that is not axis-aligned", () => {
      const S = ball(5);
      const n = v3(0.3, -0.5, 0.81);
      const below = trimByPlane(S, { normal: n, offset: 1 });
      const above = trimByPlane(S, { normal: v3(-n.x, -n.y, -n.z), offset: -1 });
      expect(below.ok && above.ok).toBe(true);
      if (!below.ok || !above.ok) return;
      const sum = volumeOf(below.value) + volumeOf(above.value);
      expect(Math.abs(sum - volumeOf(S)) / volumeOf(S)).toBeLessThan(1e-9);
    });
  });
});

/**
 * ⚠⚠ **Both refused a non-finite input only from 2026-09-06, and before that
 * they ANSWERED.**
 *
 * Triggered rather than read: a NaN in one mesh vertex gave `sliceAt` a loop and
 * `trimByPlane` the whole mesh back, and a NaN in the plane's OFFSET made
 * `trimByPlane` refuse `trimRemovedEverything` — **a wrong diagnosis**, pointing
 * the reader at a plane position that was fine. `silhouette` was the only one of
 * the kernel's four mesh entry points that guarded this; `finiteMesh` is now the
 * single check all four share.
 */
describe("⚠ a non-finite coordinate is refused before anything is computed", () => {
  const cube = (): Mesh => ({
    vertices: [
      v3(-1, -1, -1), v3(1, -1, -1), v3(1, 1, -1), v3(-1, 1, -1),
      v3(-1, -1, 1), v3(1, -1, 1), v3(1, 1, 1), v3(-1, 1, 1),
    ],
    triangles: [
      [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4],
      [2, 3, 7], [2, 7, 6], [1, 2, 6], [1, 6, 5], [0, 4, 7], [0, 7, 3],
    ],
  });
  const t = () => {
    const r = tolerance(1e-9, 1e-6);
    if (!r.ok) throw new Error("tolerance");
    return r.value;
  };

  it.each([Number.NaN, Number.POSITIVE_INFINITY])("a %p in a mesh vertex", (v) => {
    const m = cube();
    const bad: Mesh = { vertices: [v3(v, 0, 0), ...m.vertices.slice(1)], triangles: m.triangles };
    for (const r of [
      sliceAt(bad, { normal: v3(0, 0, 1), offset: 0 }, t()),
      trimByPlane(bad, { normal: v3(0, 0, 1), offset: 0 }),
    ]) {
      expect(r.ok).toBe(false);
      if (r.ok) continue;
      expect(r.refusal.key).toBe("geometry.refuse.coordinateNotFinite");
    }
  });

  it("⚠⚠ a NaN OFFSET, which used to be reported as trimRemovedEverything", () => {
    const r = trimByPlane(cube(), { normal: v3(0, 0, 1), offset: Number.NaN });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.key).toBe("geometry.refuse.coordinateNotFinite");
    expect(r.refusal.params?.operand).toBe("plane offset");
  });
});

/**
 * ⚠⚠ **Four entry points, one input, four different answers — the same shape of
 * defect as the NaN sweep above, found the same way and on the same day.**
 *
 * An empty mesh is not a body. It cannot be trimmed, sliced, boolean'd or
 * silhouetted, because all four of those presuppose one. Measured before this
 * test existed:
 *
 *     meshBoolean   refuse meshNotClosed "no triangles"   ⚠ right
 *     trimByPlane   refuse trimRemovedEverything          ⚠⚠ wrong CAUSE
 *     sliceAt       ok([])                                ⚠⚠ wrong ANSWER
 *     silhouette    ok({area: 0, exact: true})            ⚠⚠ worst of the four
 *
 * ⚠ The two `ok`s are worse than the wrong refusal, and this is the reason the
 * check is shared rather than repeated: an empty loop list is what a plane that
 * MISSES a body returns, and a zero silhouette area is what a body seen edge-on
 * returns. Both are legitimate answers elsewhere, so neither can be told apart
 * from success by the caller — which is `loopArea`'s translation defect exactly,
 * in a different file.
 */
describe("⚠⚠ an empty mesh is not a body, and all four entry points now say so", () => {
  const empty: Mesh = { vertices: [], triangles: [] };
  const noTriangles: Mesh = { vertices: [v3(0, 0, 0), v3(1, 0, 0), v3(0, 1, 0)], triangles: [] };
  const plane = { normal: v3(0, 0, 1), offset: 0 };

  for (const [label, mesh] of [
    ["with nothing in it", empty],
    ["⚠ with vertices but no triangles — points are not a surface", noTriangles],
  ] as const) {
    it(`sliceAt refuses ${label}`, () => {
      const r = sliceAt(mesh, plane, tol());
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.meshNotClosed");
      expect(r.refusal.params?.reason).toBe("no triangles");
    });

    it(`trimByPlane refuses ${label}, and NOT as trimRemovedEverything`, () => {
      const r = trimByPlane(mesh, plane);
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.meshNotClosed");
      // ⚠ The plane is fine. Naming it was the defect.
      expect(r.refusal.key).not.toBe("geometry.refuse.trimRemovedEverything");
    });

    it(`⚠⚠ silhouette refuses ${label} rather than claiming an EXACT area of 0`, () => {
      const r = silhouette(mesh, v3(0, 0, 1), tol());
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.meshNotClosed");
    });

    it(`meshBoolean refuses ${label}, as it always did`, () => {
      const r = meshBoolean(mesh, mesh, "union", tol());
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.meshNotClosed");
      expect(r.refusal.params?.reason).toBe("no triangles");
    });
  }

  // ⚠ `trimRemovedEverything` stays reachable for the thing it actually names —
  // a plane that removed a body that was genuinely there. That is asserted by
  // "refuses a trim that removes the whole body" above, on `ball(5)`, and this
  // change narrows the key to that case rather than retiring it.
});
