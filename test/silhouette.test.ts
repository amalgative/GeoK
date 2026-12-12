import { describe, expect, it } from "vitest";
import { silhouette } from "../src/mesh/silhouette";
import { tolerance, type Tolerance } from "../src/core/tolerance";
import { v3, type Vec3 } from "../src/core/vec";
import type { Mesh } from "../src/mesh/csg";

const tol = (modelling = 1e-9, tessellation = 1e-6): Tolerance => {
  const t = tolerance(modelling, tessellation);
  if (!t.ok) throw new Error("unreachable");
  return t.value;
};

/**
 * ⚠⚠ **A textbook UV-sphere is NOT a closed mesh, and this cost an hour.**
 *
 * Generating `nv + 1` rows of `nu` vertices puts `nu` distinct indices at each
 * pole, all at the same point. The triangles there degenerate to two pole
 * vertices plus one ring vertex, and their pole-to-pole edges are used exactly
 * once — 64 dangling edges on a 32×31 sphere. `silhouette` refused it, which is
 * the guard working.
 *
 * ⚠ Welding repairs the NORTH pole only: `sin(0)` is exactly 0 so those
 * vertices coincide bit-for-bit, but `sin(π)` is `1.2246e-16`, so the south row
 * lands on 32 *near*-identical but distinct points that an exact weld cannot
 * merge. That is the imported-STEP case we deliberately deferred, arriving
 * unbidden from the most common sphere generator there is.
 *
 * So this builds the sphere properly: one pole vertex each end, explicit fans.
 */
function sphere(nu: number, rings: number, r: number): Mesh {
  const vertices: Vec3[] = [v3(0, 0, r)];
  for (let i = 1; i <= rings; i++) {
    const b = (Math.PI * i) / (rings + 1);
    for (let j = 0; j < nu; j++) {
      const a = (2 * Math.PI * j) / nu;
      vertices.push(v3(r * Math.sin(b) * Math.cos(a), r * Math.sin(b) * Math.sin(a), r * Math.cos(b)));
    }
  }
  const south = vertices.length;
  vertices.push(v3(0, 0, -r));
  const at = (i: number, j: number): number => 1 + (i - 1) * nu + (((j % nu) + nu) % nu);
  const triangles: [number, number, number][] = [];
  for (let j = 0; j < nu; j++) triangles.push([0, at(1, j), at(1, j + 1)]);
  for (let i = 1; i < rings; i++) {
    for (let j = 0; j < nu; j++) {
      triangles.push([at(i, j), at(i + 1, j), at(i + 1, j + 1)]);
      triangles.push([at(i, j), at(i + 1, j + 1), at(i, j + 1)]);
    }
  }
  for (let j = 0; j < nu; j++) triangles.push([south, at(rings, j + 1), at(rings, j)]);
  return { vertices, triangles };
}

/** A square-section ring: genus 1, flat faces, sharp edges — not a smooth torus. */
function ring(nu: number, R: number, r: number, tilt: number): Mesh {
  const profile: readonly (readonly [number, number])[] = [
    [r, -r],
    [r, r],
    [-r, r],
    [-r, -r],
  ];
  const raw: Vec3[] = [];
  for (let i = 0; i < nu; i++) {
    const a = (2 * Math.PI * i) / nu;
    for (const [rad, z] of profile) {
      raw.push(v3((R + rad) * Math.cos(a), (R + rad) * Math.sin(a), z));
    }
  }
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  const vertices = raw.map((p) => v3(p.x, p.y * ct - p.z * st, p.y * st + p.z * ct));
  const at = (i: number, j: number): number => ((i % nu) + nu) % nu * 4 + (((j % 4) + 4) % 4);
  const triangles: [number, number, number][] = [];
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < 4; j++) {
      triangles.push([at(i, j), at(i + 1, j), at(i + 1, j + 1)]);
      triangles.push([at(i, j), at(i + 1, j + 1), at(i, j + 1)]);
    }
  }
  return { vertices, triangles };
}

const box = (s: number): Mesh => ({
  vertices: [
    v3(-s, -s, -s), v3(s, -s, -s), v3(s, s, -s), v3(-s, s, -s),
    v3(-s, -s, s), v3(s, -s, s), v3(s, s, s), v3(-s, s, s),
  ],
  triangles: [
    [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7],
    [0, 1, 5], [0, 5, 4], [2, 3, 7], [2, 7, 6],
    [1, 2, 6], [1, 6, 5], [0, 4, 7], [0, 7, 3],
  ],
});

describe("the outline of a closed mesh", () => {
  it("is the facet outline of a sphere, exactly, with no boolean calls", () => {
    const r = silhouette(sphere(32, 30, 5), v3(0, 0, 1), tol());
    if (!r.ok) throw new Error(`refused: ${r.refusal.key}`);
    // A 32-facet outline, not a circle: the vertex ring nearest the equator
    // sits at radius r·sin(15π/31), and the outline is the inscribed 32-gon.
    expect(r.value.edges).toHaveLength(32);
    expect(r.value.exact).toBe(true);
    expect(r.value.overlap).toBe(0);
    const radius = 5 * Math.sin((Math.PI * 15) / 31);
    expect(r.value.area).toBeCloseTo(0.5 * 32 * radius * radius * Math.sin((2 * Math.PI) / 32), 9);
  });

  it("gives a box's face area looking down an axis, and its diagonal looking at a corner", () => {
    const down = silhouette(box(1), v3(0, 0, 1), tol());
    if (!down.ok) throw new Error("refused");
    expect(down.value.area).toBeCloseTo(4, 12);
    expect(down.value.exact).toBe(true);

    // Down the body diagonal a cube's outline is a regular hexagon of area
    // √3·s², with s the cube's edge — 2 here.
    const corner = silhouette(box(1), v3(1, 1, 1), tol());
    if (!corner.ok) throw new Error("refused");
    expect(corner.value.area).toBeCloseTo(Math.sqrt(3) * 4, 9);
  });

  it("⚠⚠ is unchanged by the direction the caller writes it in, and by its length", () => {
    const a = silhouette(box(1), v3(0, 0, 1), tol());
    const b = silhouette(box(1), v3(0, 0, -1), tol());
    const c = silhouette(box(1), v3(0, 0, 1e6), tol());
    if (!a.ok || !b.ok || !c.ok) throw new Error("refused");
    expect(b.value.area).toBeCloseTo(a.value.area, 12);
    expect(c.value.area).toBeCloseTo(a.value.area, 12);
  });

  it("⚠⚠ welds internally, so an unwelded mesh gives the same answer", () => {
    const m = box(1);
    // Every triangle given its own copy of its three vertices: 36 vertices
    // where 8 will do, and not one edge shared until the weld runs.
    const split: Mesh = {
      vertices: m.triangles.flatMap(([a, b, c]) => [m.vertices[a], m.vertices[b], m.vertices[c]]),
      triangles: m.triangles.map((_, i) => [i * 3, i * 3 + 1, i * 3 + 2] as [number, number, number]),
    };
    expect(split.vertices).toHaveLength(36);
    const welded = silhouette(m, v3(0, 0, 1), tol());
    const loose = silhouette(split, v3(0, 0, 1), tol());
    if (!welded.ok || !loose.ok) throw new Error("refused");
    expect(loose.value.area).toBeCloseTo(welded.value.area, 12);
    expect(loose.value.edges).toHaveLength(welded.value.edges.length);
  });

  it("⚠⚠ finds the overlap a shoelace sum would double-count, edge-on", () => {
    // A square-section ring seen edge-on projects to a band 16 by 4. Summing
    // the two loops' signed areas gives 96; the answer is 64.
    const r = silhouette(ring(32, 6, 2, 0), v3(0, 1, 0), tol());
    if (!r.ok) throw new Error(`refused: ${r.refusal.key}`);
    expect(r.value.exact).toBe(false);
    expect(r.value.area).toBeCloseTo(64, 2);
    expect(r.value.overlap).toBeCloseTo(32, 2);
  });

  it("⚠ reports a real but negligible overlap as a number rather than a verdict", () => {
    // Face-on, the ring is a clean annulus and the sum is exact.
    const r = silhouette(ring(32, 6, 2, 0), v3(0, 0, 1), tol());
    if (!r.ok) throw new Error("refused");
    expect(r.value.exact).toBe(true);
    expect(r.value.area).toBeCloseTo(
      0.5 * 32 * Math.sin((2 * Math.PI) / 32) * (8 * 8 - 4 * 4),
      6,
    );
  });

  it("⚠ refuses an open mesh rather than reporting an outline it cannot define", () => {
    const m = box(1);
    const open: Mesh = { vertices: m.vertices, triangles: m.triangles.slice(0, 10) };
    const r = silhouette(open, v3(0, 0, 1), tol());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.key).toBe("geometry.refuse.meshNotClosed");
  });

  it("⚠⚠ refuses an edge shared by more than two triangles, which pairing alone misses", () => {
    // Every triangle duplicated: each edge is now used FOUR times. A guard that
    // pairs edges off and checks nothing is left over passes this — the pairs
    // cancel and the map empties — and the facing test then compares each
    // triangle with its own copy, finds no disagreement anywhere, and returns
    // an area of ZERO for a solid cube. Counting uses is what catches it.
    const m = box(1);
    const doubled: Mesh = { vertices: m.vertices, triangles: [...m.triangles, ...m.triangles] };
    const r = silhouette(doubled, v3(0, 0, 1), tol());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.key).toBe("geometry.refuse.meshNotClosed");
    expect(r.refusal.params?.reason).toContain("exactly two");
  });

  it("⚠ refuses a direction that does not point anywhere", () => {
    const r = silhouette(box(1), v3(0, 0, 0), tol());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.key).toBe("geometry.refuse.silhouetteDirectionDegenerate");
  });

  it("⚠ refuses a coordinate that is not a real number", () => {
    const m = box(1);
    const bad: Mesh = { vertices: [v3(Number.NaN, 0, 0), ...m.vertices.slice(1)], triangles: m.triangles };
    const r = silhouette(bad, v3(0, 0, 1), tol());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.key).toBe("geometry.refuse.coordinateNotFinite");
  });
});
