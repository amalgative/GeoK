import { describe, expect, it } from "vitest";

import { v3, type Vec3 } from "../../src/core/vec";
import { shell, shellArea, shellVolume } from "../../src/nurbs/shell";

const build = (vertices: readonly Vec3[], loops: readonly (readonly number[])[]) => {
  const r = shell(vertices, loops.map((loop) => ({ loop })));
  if (!r.ok) throw new Error(`shell: ${r.refusal.key}`);
  return r.value;
};

/**
 * A unit cube of side `s`, faces wound counter-clockwise seen from OUTSIDE.
 * V = 8, E = 12, F = 6, so χ = 2 and the volume is exactly `s³`.
 */
const cube = (s = 1) => ({
  vertices: [
    v3(0, 0, 0), v3(s, 0, 0), v3(s, s, 0), v3(0, s, 0),
    v3(0, 0, s), v3(s, 0, s), v3(s, s, s), v3(0, s, s),
  ],
  loops: [
    [0, 3, 2, 1], // bottom, seen from below
    [4, 5, 6, 7], // top
    [0, 1, 5, 4], // −y
    [1, 2, 6, 5], // +x
    [2, 3, 7, 6], // +y
    [3, 0, 4, 7], // −x
  ],
});

/**
 * A regular tetrahedron. V = 4, E = 6, F = 4, so χ = 2.
 *
 * ⚠⚠ These windings were written INSIDE OUT the first time, and every
 * combinatorial check passed: each edge was still walked exactly twice in
 * opposite directions, χ was still 2, the genus still 0. The signed volume came
 * back as −8/3 — right magnitude, wrong sign — which is the whole argument for
 * not wrapping it in `Math.abs`. The topology cannot tell an inside-out shell
 * from a correct one, because it genuinely is a valid closed shell; only the
 * geometry can, and only if the sign survives.
 */
const tetra = {
  vertices: [v3(1, 1, 1), v3(1, -1, -1), v3(-1, 1, -1), v3(-1, -1, 1)],
  loops: [
    [0, 1, 2],
    [0, 3, 1],
    [0, 2, 3],
    [1, 3, 2],
  ],
};

/**
 * A torus as a quad grid, `nu × nv` faces wrapping in both directions.
 * V = nu·nv, E = 2·nu·nv, F = nu·nv, so χ = 0 and the genus is 1 — exactly.
 */
const torus = (nu: number, nv: number, R = 3, r = 1) => {
  const vertices: Vec3[] = [];
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      const a = (2 * Math.PI * i) / nu;
      const b = (2 * Math.PI * j) / nv;
      vertices.push(v3((R + r * Math.cos(b)) * Math.cos(a), (R + r * Math.cos(b)) * Math.sin(a), r * Math.sin(b)));
    }
  }
  const at = (i: number, j: number) => ((i % nu) + nu) % nu * nv + (((j % nv) + nv) % nv);
  const loops: number[][] = [];
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      loops.push([at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)]);
    }
  }
  return { vertices, loops };
};

describe("shell — the topology, checked combinatorially", () => {
  /**
   * ⚠⚠ **Every check here is a closed form or an integer identity, and none of
   * them needs the surfaces to exist.** That is the argument Draft made for
   * tracing curves before building topology, arriving from the other side: the
   * invariants hold whatever the edges look like, so this slice can be finished
   * and proved without a single intersection curve in it.
   */
  describe("Euler–Poincaré, which is exact", () => {
    it("gives χ = 2 and genus 0 for a cube", () => {
      const c = cube();
      const s = build(c.vertices, c.loops);
      expect(s.vertices).toHaveLength(8);
      expect(s.edgeCount).toBe(12);
      expect(s.faces).toHaveLength(6);
      expect(s.euler).toBe(2);
      expect(s.genus).toBe(0);
    });

    it("gives χ = 2 and genus 0 for a tetrahedron", () => {
      const s = build(tetra.vertices, tetra.loops);
      expect(s.edgeCount).toBe(6);
      expect(s.euler).toBe(2);
      expect(s.genus).toBe(0);
    });

    /**
     * ⚠ The case that makes χ mean something. A cube and a tetrahedron both
     * give 2, and so does anything else with no hole — a test that only ever
     * saw genus 0 would pass on an implementation that returned the constant.
     */
    it("gives χ = 0 and genus 1 for a torus, at every grid size", () => {
      for (const [nu, nv] of [[4, 3], [6, 5], [8, 8], [12, 7]]) {
        const t = torus(nu, nv);
        const s = build(t.vertices, t.loops);
        expect(s.vertices, `${nu}×${nv}`).toHaveLength(nu * nv);
        expect(s.edgeCount, `${nu}×${nv}`).toBe(2 * nu * nv);
        expect(s.faces, `${nu}×${nv}`).toHaveLength(nu * nv);
        expect(s.euler, `${nu}×${nv}`).toBe(0);
        expect(s.genus, `${nu}×${nv}`).toBe(1);
      }
    });
  });

  /**
   * ⚠⚠ **The refusals are the point of the slice.** A B-rep that is nearly a
   * solid is not a solid, and the ways it fails are few and nameable — which is
   * why they are refusals with distinct keys rather than one "invalid shell".
   */
  describe("what is not a solid, and what it is told", () => {
    const refusal = (vertices: readonly Vec3[], loops: readonly (readonly number[])[]) => {
      const r = shell(vertices, loops.map((loop) => ({ loop })));
      if (r.ok) throw new Error("expected a refusal");
      return r.refusal.key;
    };

    it("refuses an open sheet, naming the edge that is used once", () => {
      // A cube missing its lid: four edges of the top square are used once.
      const c = cube();
      expect(refusal(c.vertices, c.loops.slice(0, 5))).toBe("geometry.refuse.shellEdgeNotShared");
    });

    /**
     * ⚠⚠ The subtle one. Flipping a single face leaves EVERY edge still used
     * exactly twice — the count is untouched — but four of them are now walked
     * the same way twice. A check that only counted uses would pass this, and
     * the shell would go on to produce normals pointing into the solid on one
     * face out of six.
     */
    it("refuses a shell with one face flipped, which still uses every edge twice", () => {
      const c = cube();
      const flipped = c.loops.map((l, i) => (i === 3 ? [...l].reverse() : l));
      expect(refusal(c.vertices, flipped)).toBe("geometry.refuse.shellFacesDisagree");
    });

    it("refuses three faces meeting along one edge", () => {
      const c = cube();
      // A fin: an extra triangle hanging off an existing edge.
      const extra = [...c.loops, [0, 1, 2]];
      expect(refusal(c.vertices, extra)).toBe("geometry.refuse.shellEdgeNotShared");
    });

    it("refuses a face with too few corners, or a repeated one", () => {
      const c = cube();
      expect(refusal(c.vertices, [[0, 1], ...c.loops])).toBe("geometry.refuse.shellFaceDegenerate");
      expect(refusal(c.vertices, [[0, 1, 0, 2], ...c.loops])).toBe(
        "geometry.refuse.shellFaceDegenerate",
      );
    });

    it("refuses a vertex index that does not exist, before walking anything", () => {
      const c = cube();
      expect(refusal(c.vertices, [[0, 1, 99], ...c.loops])).toBe(
        "geometry.refuse.shellVertexOutOfRange",
      );
      expect(refusal(c.vertices, [[0, 1, -1], ...c.loops])).toBe(
        "geometry.refuse.shellVertexOutOfRange",
      );
    });

    it("refuses a shell with no faces at all", () => {
      expect(refusal([v3(0, 0, 0)], [])).toBe("geometry.refuse.shellHasNoFaces");
    });
  });

  /**
   * ⚠⚠ The divergence theorem measures the topology and the geometry at once:
   * `∮ P·n dA = 3V`, so a shell whose faces wind the wrong way returns an
   * exactly negated volume. That sign is the reason this is not wrapped in
   * `Math.abs` — hiding it would discard the only signal that a shell is inside
   * out while every combinatorial check still passes.
   */
  describe("volume, by the divergence theorem", () => {
    it("gives s³ exactly, at every size", () => {
      for (const s of [1, 2, 0.5, 10, 1e3]) {
        expect(shellVolume(build(cube(s).vertices, cube(s).loops)), `side ${s}`).toBeCloseTo(
          s * s * s,
          6,
        );
      }
    });

    it("gives 6s² for the cube's area", () => {
      for (const s of [1, 2, 7]) {
        expect(shellArea(build(cube(s).vertices, cube(s).loops))).toBeCloseTo(6 * s * s, 9);
      }
    });

    it("gives 8/3 for that tetrahedron, which is its exact volume", () => {
      // Vertices (1,1,1), (1,−1,−1), (−1,1,−1), (−1,−1,1) span a tetrahedron of
      // volume 8/3 — one third of the cube of side 2 it is inscribed in.
      expect(shellVolume(build(tetra.vertices, tetra.loops))).toBeCloseTo(8 / 3, 12);
    });

    /**
     * ⚠ Pappus: a torus of major radius R and minor r encloses `2π²Rr²`. A quad
     * torus under-measures it — the faces are chords — so this checks that the
     * measured volume approaches the exact one from BELOW as the grid refines,
     * which is a statement about the whole sequence rather than any one value.
     */
    it("approaches Pappus's 2π²Rr² from below as the torus is refined", () => {
      const exact = 2 * Math.PI * Math.PI * 3 * 1;
      let previous = 0;
      for (const n of [8, 16, 32, 64]) {
        const t = torus(n, n);
        const v = shellVolume(build(t.vertices, t.loops));
        expect(v, `n=${n}`).toBeLessThan(exact);
        expect(v, `n=${n}`).toBeGreaterThan(previous);
        previous = v;
      }
      expect(exact - previous).toBeLessThan(exact * 0.01);
    });

    /**
     * ⚠⚠ **An inside-out shell passes every combinatorial check and returns a
     * negative volume**, which is exactly what the sign is for. Reversing every
     * face's winding keeps each edge used twice in opposite directions, so the
     * topology is still sound — the shell is simply the boundary of everything
     * except the cube.
     */
    it("returns a negated volume for a shell wound inside out", () => {
      const c = cube(2);
      const inside = build(c.vertices, c.loops.map((l) => [...l].reverse()));
      expect(inside.euler).toBe(2);
      expect(shellVolume(inside)).toBeCloseTo(-8, 9);
    });
  });
});
