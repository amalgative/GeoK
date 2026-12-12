import type { Vec3 } from "../core/vec";

/**
 * A triangle mesh — what T6 turns a STEP file into.
 *
 * ⚠ **A mesh is what this tier produces on purpose, and it is a LOSS.** B-rep
 * import has an honest middle: the surfaces cannot round-trip, but they can be
 * tessellated on the way in and land as meshes, which is what every downstream
 * mesh consumer in Draft already handles. What that costs is the parametric
 * history, and the lossy-degradation rule is exactly the mechanism for saying
 * so. It is not the same thing as supporting the format, and the message must
 * not pretend it is.
 *
 * `ImportReport` in `step/import.ts` is that message, and it is not optional.
 */
export interface Mesh {
  readonly positions: readonly Vec3[];
  /** Indices into `positions`, counter-clockwise seen from outside the solid. */
  readonly triangles: readonly (readonly [number, number, number])[];
}

export const EMPTY_MESH: Mesh = { positions: [], triangles: [] };

/** One mesh from several, renumbering as it goes. */
export function concatMeshes(meshes: readonly Mesh[]): Mesh {
  const positions: Vec3[] = [];
  const triangles: [number, number, number][] = [];
  for (const mesh of meshes) {
    const base = positions.length;
    /**
     * ⚠⚠ A LOOP, not `push(...mesh.positions)`. The spread passes every point
     * as a separate ARGUMENT, and a call with more arguments than the engine
     * allows throws `RangeError: Maximum call stack size exceeded` — which
     * reads like runaway recursion and is nothing of the kind.
     *
     * Measured: `d.step` imports cleanly at tessellation tolerances of 0.5,
     * 0.05 and 0.005, and THREW at 0.0005. The rule is a refusal, never an
     * exception, so a caller asking for a finer mesh got a crash instead of an
     * answer. Every fixture ran at coarse tolerances, so nothing saw it.
     */
    for (const p of mesh.positions) positions.push(p);
    for (const [a, b, c] of mesh.triangles) triangles.push([a + base, b + base, c + base]);
  }
  return { positions, triangles };
}
