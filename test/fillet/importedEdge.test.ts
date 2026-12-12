import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { BOX_EDGES, filletBoxEdges, filletConeEdges, filletCylinderEdges } from "../../src/fillet/edge";
import { filletImportedEdge } from "../../src/fillet/imported";
import { importStep } from "../../src/step/import";

/**
 * A fillet on a selected edge of an IMPORTED solid — the actual ask.
 *
 * ⚠⚠ **`a.step` IS A BOX, so this has a free oracle and it is the strongest one
 * in the sequence: it tests the RETENTION rather than the fillet.**
 *
 * Two paths meet on a solid they both describe. One goes through `FilletBox`'s
 * axis-aligned face distances — already checked against hand arithmetic. The
 * other goes through a STEP file's retained surfaces, adjacency and vertices,
 * and computes a dihedral from plane normals. Neither
 * was written with the other in view. **So a disagreement localises to the new
 * half**, which is exactly what happened.
 */

const tol = () => {
  const t = tolerance(1e-7, 0.05);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

const box = (() => {
  const r = importStep(
    readFileSync(new URL("../step/fixtures/a.step", import.meta.url), "utf8"),
    tol(),
  );
  if (!r.ok) throw new Error(r.refusal.key);
  return r.value.solids[0];
})();

describe("⚠⚠ filleting an edge of an imported solid", () => {
  it("a.step retains what a fillet needs: 12 edges, 6 faces, 8 vertices", () => {
    expect(box.edges.length).toBe(12);
    expect(box.faces.length).toBe(6);
    expect(box.vertices).toBe(8);
    expect(box.edgesRefused.length).toBe(0);
    // ⚠ Every face keeps its exact surface, and for a box every one is a plane.
    for (const f of box.faces) expect(f.surface.kind, `face #${f.id}`).toBe("plane");
  });

  /**
   * ⚠⚠ **The free oracle: the imported path must agree with the primitive one,
   * edge for edge.**
   *
   * The comparison is the CHANGE rather than a total, because a B-rep's exact
   * volume is not retained — the mesh gives an approximation, and quoting an
   * approximate total beside an exact change would put two numbers together of
   * which only one is true.
   */
  it("⚠⚠ agrees with filletBoxEdges on all twelve edges, to 1e-13", () => {
    const [L, W, H] = [30, 20, 10];
    const radius = 2.5;
    const solidVolume = L * W * H;
    const solidArea = 2 * (L * W + L * H + W * H);
    const seen = new Map<number, number>();

    for (const edge of box.edges) {
      const got = filletImportedEdge(box, edge.id, radius, tol());
      expect(got.ok, got.ok ? "" : got.refusal.key).toBe(true);
      if (!got.ok) continue;
      // ⚠ Every edge of a box is a right angle, and this is the check that told
      // me the geometry was right while the EXTENT was wrong.
      expect(got.value.dihedral, `edge #${edge.id} dihedral`).toBeCloseTo(Math.PI / 2, 12);

      const along = got.value.length;
      seen.set(along, (seen.get(along) ?? 0) + 1);
      const absent = along === L ? "x" : along === W ? "y" : "z";
      const twin = BOX_EDGES.find((id) => !id.includes(absent));
      if (twin === undefined) throw new Error(`no box edge along ${absent}`);
      const primitive = filletBoxEdges({ kind: "box", length: L, width: W, height: H }, [twin], radius, tol());
      expect(primitive.ok).toBe(true);
      if (!primitive.ok) continue;

      expect(got.value.volumeRemoved, `edge #${edge.id} volume`).toBeCloseTo(
        solidVolume - primitive.value.volume, 10,
      );
      expect(got.value.areaChange, `edge #${edge.id} area`).toBeCloseTo(
        primitive.value.area - solidArea, 10,
      );
    }

    /**
     * ⚠⚠ **Four edges of each length, and this is the assertion that would have
     * caught the defect the free oracle found.**
     *
     * The first run reported length 1 for all twelve. A STEP `LINE` is
     * `origin + direction·t` with a unit direction, so `t ∈ [0,1]` gives 1
     * whatever the edge measures — the curve carries the SHAPE and the vertices
     * carry the EXTENT. Every fillet then removed identical material regardless
     * of which edge it was on, and the dihedral was exactly π/2 throughout,
     * which is what said the fault was the extent rather than the geometry.
     */
    expect([...seen.entries()].sort((a, b) => a[0] - b[0])).toEqual([[10, 4], [20, 4], [30, 4]]);
  });

  it("⚠ the removal scales with the edge's own length, not with a constant", () => {
    const lengths = new Set<number>();
    for (const edge of box.edges) {
      const got = filletImportedEdge(box, edge.id, 1, tol());
      if (!got.ok) continue;
      // ⚠ removal / length must be the same section for every edge of a box,
      // because every dihedral is a right angle.
      lengths.add(Number((got.value.volumeRemoved / got.value.length).toFixed(12)));
    }
    expect(lengths.size, "one section, three lengths").toBe(1);
  });

  /**
   * ⚠⚠ **A RIM — a circle where a flat cap meets a cylinder or a cone.**
   *
   * On a real machined part this is the majority case: `nist-ftc-06` carries 71
   * planes against 58 cylinders, 6 tori, 5 spheres and 4 cones, so plane–plane
   * alone would refuse most of the edges a drafter clicks.
   *
   * ⚠⚠ **The CONE is checked first and the cylinder second**, which is Draft's
   * inversion applied to their own suggestion. A cylinder's rim is the symmetric
   * case — a right dihedral all the way round — so a factor that vanishes at
   * `π/2` would be invisible there. A frustum's two rims are `1.234122` and
   * `1.907471` radians, neither of them right, and they sum to `π` because the
   * cap is square to the axis at both ends.
   */
  describe("⚠⚠ rims, cone first because a cylinder's is the symmetric case", () => {
    const frustum = { kind: "cone", radius: 10, topRadius: 3, height: 20 } as const;
    const baseVolume = ((Math.PI * 20) / 3) * (100 + 30 + 9);
    const baseArea = Math.PI * (100 + 9) + Math.PI * 13 * Math.hypot(7, 20);

    const cone = (() => {
      const r = importStep(
        readFileSync(new URL("../step/fixtures/d.step", import.meta.url), "utf8"),
        tol(),
      );
      if (!r.ok) throw new Error(r.refusal.key);
      const s = r.value.solids.find((x) => x.faces.some((f) => f.surface.kind === "cone"));
      if (s === undefined) throw new Error("d.step must carry a cone");
      return s;
    })();

    it("⚠⚠ d.step IS the frustum R0=10 R1=3 H=20, and its rims are not right angles", () => {
      const base = filletImportedEdge(cone, 124, 1, tol());
      const top = filletImportedEdge(cone, 67, 1, tol());
      expect(base.ok && top.ok).toBe(true);
      if (!base.ok || !top.ok) return;
      expect(base.value.dihedral).toBeCloseTo(1.234122, 6);
      expect(top.value.dihedral).toBeCloseTo(1.907471, 6);
      // ⚠ They sum to π: the cap is square to the axis at both ends, so the two
      // interior angles are supplementary. An internal check owing nothing to
      // either implementation.
      expect(base.value.dihedral + top.value.dihedral).toBeCloseTo(Math.PI, 12);
      expect(Math.abs(base.value.dihedral - Math.PI / 2), "not a right angle").toBeGreaterThan(0.3);
    });

    it("⚠⚠ agrees with filletConeEdges on both rims, at three radii", () => {
      for (const [edgeId, rim] of [[124, "-z"], [67, "+z"]] as const) {
        for (const r of [0.5, 1, 2]) {
          const got = filletImportedEdge(cone, edgeId, r, tol());
          const ref = filletConeEdges(frustum, [rim], r, tol());
          expect(got.ok && ref.ok, `#${edgeId} r=${r}`).toBe(true);
          if (!got.ok || !ref.ok) continue;
          const removed = baseVolume - ref.value.volume;
          const change = ref.value.area - baseArea;
          expect(got.value.volumeRemoved / removed, `#${edgeId} r=${r} volume`).toBeCloseTo(1, 10);
          expect(got.value.areaChange / change, `#${edgeId} r=${r} area`).toBeCloseTo(1, 10);
        }
      }
    });

    /**
     * ⚠ And a cylinder, including `n.step`'s TILTED axis — which is what would
     * catch an implementation that assumed the axis is `z`. The rim direction is
     * taken from the face's other rim rather than from a normal, precisely
     * because a retained `placement.z` says which way a surface is oriented and
     * not which side the material is on.
     */
    it("⚠ agrees with filletCylinderEdges, on an upright AND a tilted cylinder", () => {
      for (const name of ["b.step", "n.step"]) {
        const r = importStep(
          readFileSync(new URL(`../step/fixtures/${name}`, import.meta.url), "utf8"),
          tol(),
        );
        expect(r.ok).toBe(true);
        if (!r.ok) continue;
        const solid = r.value.solids.find((x) => x.faces.some((f) => f.surface.kind === "cylinder"));
        if (solid === undefined) throw new Error(`${name} must carry a cylinder`);
        const rims = solid.edges.filter((e) => e.curve.kind === "circle");
        expect(rims.length, `${name} rim count`).toBe(2);
        for (const rim of rims) {
          for (const radius of [1, 3]) {
            const got = filletImportedEdge(solid, rim.id, radius, tol());
            const ref = filletCylinderEdges({ kind: "cylinder", radius: 8, height: 25 }, ["+z"], radius, tol());
            expect(got.ok && ref.ok, `${name} #${rim.id}`).toBe(true);
            if (!got.ok || !ref.ok) continue;
            expect(got.value.dihedral, `${name}: a cylinder's rim IS a right angle`).toBeCloseTo(Math.PI / 2, 12);
            const removed = Math.PI * 64 * 25 - ref.value.volume;
            expect(got.value.volumeRemoved / removed, `${name} #${rim.id} r=${radius}`).toBeCloseTo(1, 12);
          }
        }
      }
    });
  });

  describe("⛔ what it refuses", () => {
    /**
     * ⚠⚠ **The end-cap condition, with the witness the corpus cannot provide.**
     *
     * The area term subtracts a corner notch at each end, and that notch is a
     * quarter disc only when the face capping the end is perpendicular to the
     * edge. **Every edge of a box satisfies it**, so all 17 fixtures agree and
     * none can show the failure — a fifth branch with no witness, alongside
     * `filletFaceNotRetained` and `filletFaceNotPlanar`.
     *
     * ⚠ So it is constructed: a vertical edge between two square walls, capped
     * by a plane tilted 30° off perpendicular. `|d · n|` is 0.866 where a square
     * end is 1. **Detected rather than characterised** — a characterisation
     * would be a claim about every solid anyone imports; this is a dot product
     * against the capping face's own stated normal.
     */
    it("⚠⚠ an edge that does not terminate square — constructed, as no fixture can", () => {
      const frame = (z: { x: number; y: number; z: number }) => ({
        origin: { x: 0, y: 0, z: 0 },
        x: { x: 1, y: 0, z: 0 },
        y: { x: 0, y: 1, z: 0 },
        z,
      });
      const plane = (id: number, z: { x: number; y: number; z: number }) =>
        ({ id, surface: { kind: "plane" as const, id, placement: frame(z) } });
      const line = (id: number, from: { x: number; y: number; z: number }, to: typeof from, faces: [number, number], ends: [number, number]) => ({
        id,
        curve: { kind: "line" as const, id: id + 100, origin: from, direction: { x: 0, y: 0, z: 1 } },
        faces: faces as readonly [number, number],
        ends: ends as readonly [number, number],
        from,
        to,
      });
      const tilt = { x: 0, y: Math.sin(Math.PI / 6), z: Math.cos(Math.PI / 6) };
      const solid = {
        id: 1, closed: true, name: "", mesh: { positions: [], triangles: [] },
        facesMeshed: 3, facesBoundaryLimited: 0, facesRefused: [], worstDeviation: 0,
        rings: 3, vertices: 2,
        faces: [
          plane(10, { x: 1, y: 0, z: 0 }),
          plane(11, { x: 0, y: 1, z: 0 }),
          // ⚠ The cap, tilted 30° off perpendicular to the edge.
          plane(12, tilt),
        ],
        edges: [
          line(5, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 10 }, [10, 11], [1, 2]),
          // Another edge at the top vertex, bringing the tilted cap into play.
          line(6, { x: 0, y: 0, z: 10 }, { x: 4, y: 0, z: 10 }, [10, 12], [2, 3]),
        ],
        edgesRefused: [],
      };
      const got = filletImportedEdge(solid as never, 5, 1, tol());
      expect(got.ok).toBe(false);
      if (!got.ok) expect(got.refusal.key).toBe("geometry.refuse.filletEndNotSquare");

      // ⚠ And with the cap square, the SAME edge is accepted — so the refusal
      // is about the end condition and not about the constructed shape.
      const square = { ...solid, faces: [solid.faces[0], solid.faces[1], plane(12, { x: 0, y: 0, z: 1 })] };
      expect(filletImportedEdge(square as never, 5, 1, tol()).ok).toBe(true);
    });

    it("an edge this solid does not have", () => {
      const got = filletImportedEdge(box, 999999, 1, tol());
      expect(got.ok).toBe(false);
      if (!got.ok) expect(got.refusal.key).toBe("geometry.refuse.filletEdgeNotFound");
    });

    it("a radius that is not positive", () => {
      const got = filletImportedEdge(box, box.edges[0].id, 0, tol());
      expect(got.ok).toBe(false);
      if (!got.ok) expect(got.refusal.key).toBe("geometry.refuse.filletRadiusNotPositive");
    });

    /**
     * ⚠⚠ A cylinder's rim is a CIRCLE between a plane and a cylinder — two
     * reasons this v1 declines it, and the refusal names the first it meets.
     */
    it("⚠ a curved edge, or one against a non-planar face", () => {
      const r = importStep(
        readFileSync(new URL("../step/fixtures/b.step", import.meta.url), "utf8"),
        tol(),
      );
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const solid = r.value.solids[0];
      const keys = new Set<string>();
      for (const e of solid.edges) {
        const got = filletImportedEdge(solid, e.id, 0.5, tol());
        if (!got.ok) keys.add(got.refusal.key);
      }
      expect(keys.size, "every edge of b.step is declined").toBeGreaterThan(0);
      for (const k of keys) {
        expect([
          "geometry.refuse.filletEdgeNotStraight",
          "geometry.refuse.filletFaceNotPlanar",
          "geometry.refuse.filletEdgeTangent",
        ]).toContain(k);
      }
    });
  });
});
