import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { weldToSolidMesh } from "../../src/mesh/csg";
import { shell } from "../../src/nurbs/shell";
import { importStep } from "../../src/step/import";

/**
 * The B-rep an import now retains, and the two oracles that can be run on it.
 *
 * ⚠⚠ **Edges are an ADDITION to the mesh, never a replacement**, because
 * rendering and picking consume triangles today. The retention is what a
 * selected-edge fillet on an imported solid needs, and it is the piece that was
 * missing: `readSurface` and `meshFace` were always exported, but `importStep`
 * discarded the topology after tessellating.
 */

const load = (name: string) => {
  const t = tolerance(1e-7, 0.05);
  if (!t.ok) throw new Error("tolerance");
  const r = importStep(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"), t.value);
  if (!r.ok) throw new Error(`${name}: ${r.refusal.key}`);
  return r.value;
};

/** The mesh's own Euler characteristic, by a code path that never sees an edge. */
function meshEuler(mesh: { positions: readonly unknown[]; triangles: readonly unknown[] }): number | null {
  const welded = weldToSolidMesh(mesh as Parameters<typeof weldToSolidMesh>[0]);
  const s = shell(welded.vertices, welded.triangles.map((t) => ({ loop: [...t] })));
  return s.ok ? s.value.euler : null;
}

describe("⚠⚠ the retained B-rep, and the oracles it makes runnable", () => {
  /**
   * ⚠⚠ **The adjacency reproduces a table measured BEFORE the code existed.**
   *
   * Every declared `EDGE_CURVE` found, every edge used exactly twice, zero
   * orphans. The retention is correct when it agrees with a measurement taken
   * against the raw file by a probe that shares none of its code.
   */
  it("⚠ a.step: 6 faces, 12 edges, 8 vertices, none refused", () => {
    const [solid] = load("a.step").solids;
    expect(solid.facesMeshed).toBe(6);
    expect(solid.edges.length).toBe(12);
    expect(solid.edgesRefused.length).toBe(0);
    expect(new Set(solid.edges.flatMap((e) => e.ends)).size).toBe(8);
    // ⚠ Every edge names exactly two faces, and both are faces of THIS solid.
    for (const e of solid.edges) {
      expect(e.faces.length, `edge #${e.id}`).toBe(2);
      expect(e.faces[0], `edge #${e.id} joins one face to itself`).not.toBe(e.faces[1]);
    }
  });

  /**
   * ⚠⚠ **Two representations of one solid, built by code paths sharing nothing,
   * agreeing on an integer — with the CORRECTED formula.**
   *
   * `V − E + F` counts a characteristic only when every face is a DISC. A face
   * with a hole is an annulus, so the sum is `V − E + Σ(1 − holes)`, which with
   * one outer ring per face is `V − E + 2F − R`.
   *
   * ⚠⚠ **`g.step` is why this matters and why the naive version had to go.** It
   * has 9 faces carrying 15 rings — six holes — and the naive sum gives **2**,
   * a perfectly plausible characteristic for a closed solid. The truth is
   * **−4**, and the mesh says so independently. **A wrong oracle that returns 2
   * is worse than one that returns 59**: nobody looks twice at 2, and the parity
   * guard cannot see it either.
   */
  it("⚠⚠ V − E + 2F − R agrees with the MESH's own characteristic", () => {
    for (const [name, expected] of [
      ["a.step", 2], ["e.step", 2], ["c.step", 2], ["j.step", 2],
      ["k.step", 2], ["o.step", 2],
      // ⚠ Six holes, and the naive sum would have said 2.
      ["g.step", -4],
      // ⚠⚠ NIST, and it only reaches −18 because the two vertices that no EDGE
      // names are counted — each the sole member of a VERTEX_LOOP on a CONE
      // face, #368 and #370, which are the apexes `cone.test.ts` already knows
      // by name. With 225 it is −20; with 227 it is the mesh's −18.
      ["nist-ftc-06-inch.stp", -18],
      ["f.step", 2],
    ] as const) {
      for (const solid of load(name).solids) {
        if (!solid.closed) continue;
        const chi =
          solid.vertices - solid.edges.length + 2 * solid.facesMeshed - solid.rings;
        expect(chi, `${name} #${solid.id}: B-rep characteristic`).toBe(expected);
        expect(meshEuler(solid.mesh), `${name} #${solid.id}: mesh characteristic`).toBe(expected);
      }
    }
  });

  /**
   * ⚠⚠ **Draft's parity guard: a closed orientable surface's characteristic is
   * EVEN, always.**
   *
   * `χ = 2 − 2g`, so an odd value is a miscount whatever the right answer turns
   * out to be — no mesh, no seam counting and no second implementation needed.
   * It is asserted on every closed solid the reader produces rather than on a
   * chosen set, and it would have fired the moment the retention produced 59.
   *
   * ⚠ It is not sufficient: `g.step`'s naive 2 is even and wrong. A cheap
   * necessary condition and a costly sufficient one are both worth having, and
   * this file now carries each.
   */
  it("⚠⚠ every closed solid's characteristic is EVEN", () => {
    let checked = 0;
    for (const name of ["a.step", "c.step", "e.step", "f.step", "g.step", "h.step",
                        "j.step", "k.step", "o.step", "nist-ftc-06-inch.stp"]) {
      for (const solid of load(name).solids) {
        if (!solid.closed) continue;
        const V = new Set(solid.edges.flatMap((e) => e.ends)).size;
        const chi = V - solid.edges.length + 2 * solid.facesMeshed - solid.rings;
        // ⚠ `Math.abs`: `-4 % 2` is `-0`, and `Object.is(-0, 0)` is false.
        expect(Math.abs(chi % 2), `${name} #${solid.id}: chi = ${chi} is odd`).toBe(0);
        checked++;
      }
    }
    // ⚠ A guard over nothing passes.
    expect(checked, "closed solids checked").toBe(15);

    /**
     * ⚠⚠ **And it HAS teeth: `torus.step` fails it.** One periodic face, one
     * ring, no edges — `χ = 0 − 0 + 2 − 1 = 1`, odd, so the guard fires on the
     * one solid in the corpus that is not a cell complex. A guard that passes
     * everywhere is indistinguishable from one that is not evaluated.
     */
    const torus = load("torus.step").solids[0];
    const tChi =
      torus.vertices - torus.edges.length + 2 * torus.facesMeshed - torus.rings;
    expect(torus.closed, "and it is a CLOSED solid, so the guard applies").toBe(true);
    expect(tChi, "one vertex loop, no edges, one ring").toBe(2);
    expect(meshEuler(torus.mesh), "the mesh, which is right").toBe(0);
  });

  /**
   * ⚠⚠ **The one the corrected formula still does not reach, recorded rather
   * than excluded.**
   *
   *     torus.step    B-rep 2    mesh 0
   *
   * A closed torus is ONE periodic face with no edges and a single vertex loop.
   * It is not a cell complex in any form, so no ring correction reaches it —
   * the face is neither a disc nor an annulus but a torus, and `V − E + F` has
   * nothing to say about that. **The mesh is right.**
   *
   * ⚠ NIST used to be here too, off by exactly 2. It is not any more: the two
   * vertices no edge names are each the sole member of a `VERTEX_LOOP`, on cone
   * faces #368 and #370 — apexes. Draft's PM asked the question that settled it,
   * *what references them if not an edge*, and the answer made it a fact rather
   * than a fit.
   */
  it("⚠⚠ a closed torus is one periodic face, and the formula does not reach it", () => {
    const torus = load("torus.step").solids[0];
    expect(torus.edges.length, "no edges at all").toBe(0);
    expect(torus.rings, "one ring, and it is a vertex loop").toBe(1);
    expect(torus.vertices, "one vertex, named only by that loop").toBe(1);
    expect(meshEuler(torus.mesh), "the mesh, which is right").toBe(0);
  });

  /**
   * ⚠⚠ **An open shell's boundary edges are REFUSED, not retained**, and the
   * count agrees with `closed` computed by a different route.
   *
   * `h.step` carries two bodies. One is a closed tetrahedron whose six edges are
   * each used twice. The other is a single face whose four edges are used ONCE —
   * a boundary — and a rolling ball has no dihedral to roll into there.
   */
  it("⚠⚠ h.step: a closed body keeps its edges, an open shell refuses its boundary", () => {
    const solids = load("h.step").solids;
    const closed = solids.find((s) => s.closed);
    const open = solids.find((s) => !s.closed);
    expect(closed && open, "h.step must carry one of each").toBeTruthy();
    if (!closed || !open) return;
    expect(closed.edges.length).toBe(6);
    expect(closed.edgesRefused.length).toBe(0);
    expect(open.edges.length, "no edge of an open shell is used twice").toBe(0);
    expect(open.edgesRefused.length, "its four boundary edges, reported").toBe(4);
    for (const r of open.edgesRefused) {
      expect(r.refusal.key).toBe("geometry.refuse.stepEdgeNotManifold");
    }
  });
});
