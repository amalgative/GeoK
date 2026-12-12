import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { v2 } from "../../src/core/vec";
import { filletSolid } from "../../src/fillet/fillet";
import { filletMesh } from "../../src/fillet/mesh";
import type { Mesh } from "../../src/mesh/mesh";

const tol = () => {
  const t = tolerance(1e-12, 5e-6);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/** A square rotated about its own centre, optionally moved off the origin. */
const squareAt = (degrees: number, halfDiagonal: number, at = 0) =>
  [0, 90, 180, 270].map((a) => {
    const th = ((a + degrees) * Math.PI) / 180;
    return v2(at + halfDiagonal * Math.cos(th), at + halfDiagonal * Math.sin(th));
  });

/**
 * ⚠ By INDEX, not position — the same property `mesh.test.ts` argues for. Every
 * edge of a closed mesh belongs to exactly two triangles.
 */
function openEdges(m: Mesh): number {
  const count = new Map<string, number>();
  for (const [a, b, c] of m.triangles) {
    for (const [x, y] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      const k = x < y ? `${x},${y}` : `${y},${x}`;
      count.set(k, (count.get(k) ?? 0) + 1);
    }
  }
  return [...count.values()].filter((v) => v !== 2).length;
}

const ORIENTATIONS = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 60, 75, 90];

/**
 * ⚠⚠ **This file pinned a defect before it fixed one, and the sequence is the
 * point.**
 *
 * A filleted square extrusion used to mesh at some rotations and refuse
 * `polygonNotSimple` at others — the same shape, radius and tolerance, turned.
 * Seven of these fourteen orientations refused. `filletSolid` accepted all
 * fourteen and returned a volume, so the exact path and the mesh path
 * disagreed, and Draft calls both inside one function.
 *
 * The cause: at `d = r` a convex corner's arc radius reaches zero and its
 * samples collapse onto the centre, so the cap ring arrives holding two or
 * three vertices at one place. `cross` is exactly zero across a coincident
 * pair, the convexity test rejected every such ear, and a ring whose every
 * remaining vertex was one of a pair had no ear at all.
 *
 * ⚠ Whether the collapse landed on identical doubles depended on the ANGLE,
 * which is why rotation decided it. The pairs were 1.18e-19 apart, not equal.
 *
 * ⚠⚠ **The obvious fix was wrong and this suite proved it before it shipped.**
 * Deduplicating the ring by position made all fourteen mesh and cracked all
 * fourteen — 6 to 30 open edges each — because the cap then held fewer vertices
 * than the ring beneath it. The long comment above that dedupe in `mesh.ts` had
 * predicted exactly that from a measurement taken when it was written, and
 * `extrude-thin-web` caught it independently. The real fix cuts the degenerate
 * ear and emits a zero-area triangle, so the edge between the twins still
 * belongs to two triangles.
 *
 * So both properties are asserted here, together. Meshing without
 * watertightness was available and was the wrong answer.
 */
describe("a filleted extrusion meshes the same however it is turned", () => {
  it("filletSolid accepts every orientation", () => {
    for (const deg of ORIENTATIONS) {
      const r = filletSolid({ kind: "extrusion", loop: squareAt(deg, 1000), height: 100 }, 0.001, tol());
      expect(r.ok, `${deg}° must be a valid solid`).toBe(true);
    }
  });

  it("⚠⚠ and so does the mesh path — all fourteen, watertight", () => {
    const failures: string[] = [];
    for (const deg of ORIENTATIONS) {
      const m = filletMesh({ kind: "extrusion", loop: squareAt(deg, 1000), height: 100 }, 0.001, tol());
      if (!m.ok) {
        failures.push(`${deg}°: ${m.refusal.key}`);
        continue;
      }
      const open = openEdges(m.value.mesh);
      if (open !== 0) failures.push(`${deg}°: ${open} open edges`);
    }
    expect(failures, failures.join("; ")).toEqual([]);
  });

  /**
   * ⚠ The threshold that decides "same point" is scaled to the ring's own
   * coordinates rather than written as a constant, so this has to hold wherever
   * the drawing sits. A survey grid puts every coordinate near 1e6 as a matter
   * of course — the axis that produced `loopArea` returning zero.
   */
  it("⚠ and holds seven orders of magnitude from the origin", () => {
    const failures: string[] = [];
    for (const at of [0, 1e3, 1e5, 1e6, 1e7]) {
      for (const deg of [0, 17, 45]) {
        const m = filletMesh(
          { kind: "extrusion", loop: squareAt(deg, 1000, at), height: 100 },
          0.001,
          tol(),
        );
        if (!m.ok) {
          failures.push(`at ${at}, ${deg}°: ${m.refusal.key}`);
          continue;
        }
        const open = openEdges(m.value.mesh);
        if (open !== 0) failures.push(`at ${at}, ${deg}°: ${open} open edges`);
      }
    }
    expect(failures, failures.join("; ")).toEqual([]);
  }, 30_000);
});
