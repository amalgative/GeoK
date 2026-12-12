import { v2, v3, type Vec3 } from "../../src/core/vec";
import { crossingNear } from "../../src/nurbs/intersect3";
import type { Mesh } from "../../src/mesh/mesh";
import { nurbsSurface } from "../../src/nurbs/surface";
import { traceCrossing } from "../../src/nurbs/traceCrossing";
import { trimLoopsFromCurve } from "../../src/nurbs/trimLoops";
import { trimmedMesh } from "../../src/nurbs/trimmedMesh";
import { trimmedSurface } from "../../src/nurbs/trimmed";
import { RING, RING_W, RING_KNOTS, plane, tol } from "./quadrics";

/**
 * **The cut cone patch, and the exact merge of its two meshed regions.**
 *
 * ⚠⚠ **One copy, for the reason `quadrics.ts` gives in its own header: two
 * would drift.** Two files now make claims about this assembly — that it has no
 * cracks (`shellAssembly.test.ts`) and that capping its rims closes it
 * (`closedShell.test.ts`) — and a second cone built slightly differently in the
 * second file would be a different fixture wearing the first one's name. The
 * second file's whole argument is that it is capping *the mesh the first file
 * measured*, and that is only true if there is one of them.
 *
 * ⚠ These are test fixtures rather than kernel API: `shell.ts` deliberately
 * merges nothing and takes vertices by index, and `merge` below is exactly the
 * caller-side judgement it declines to make — here it is EXACT position
 * equality, which is available only because both regions' boundary samples come
 * from the same traced curve rather than being re-derived on each side.
 */

const t = (e = 1e-3) => tol(1e-11, e);

/** The cone `x² + y² = z²` between `z0` and `z1`, as a closed-in-`u` patch. */
export const conePatch = (z0: number, z1: number) => {
  const r = nurbsSurface(
    {
      degreeU: 2,
      degreeV: 1,
      controls: RING.map(([cx, cy]) => [v3(cx * z0, cy * z0, z0), v3(cx * z1, cy * z1, z1)]),
      weights: RING.map((_, i) => [RING_W[i], RING_W[i]]),
      knotsU: RING_KNOTS,
      knotsV: [0, 0, 1, 1],
    },
    t(),
  );
  if (!r.ok) throw new Error(`cone: ${r.refusal.key}`);
  return r.value;
};

/**
 * ⚠⚠ **Memoised by tolerance, and it is a saving rather than a convenience.**
 *
 * Measured alone on this machine: 2.96 s at `τ = 2e-2`, 4.40 s at `4e-3`,
 * 11.70 s at `1e-3`. `shellAssembly.test.ts` asks for `1e-3` three times and
 * `closedShell.test.ts` asks for `2e-2` twice, so without this the two files
 * spend ~27 s re-deriving meshes they have already derived — which is the
 * duplicated work to look for BEFORE reaching for a longer timeout.
 *
 * ⚠ Safe only because every consumer treats the result as read-only; the `Mesh`
 * it hands back is the same object each time, not a copy.
 */
const cache = new Map<number, readonly Mesh[]>();

/**
 * The two regions the plane `z = x + 4` cuts the patch into, each meshed on its
 * own with no knowledge of the other.
 *
 * ⚠ The cut is a PARABOLA — `y² = 8x + 16` on the cone — and both of its ends
 * land on the top rim at `z = 5`, never on the bottom. That asymmetry is why
 * the two rims below come out as one 48-vertex cycle and one 24-vertex cycle
 * rather than as a matched pair.
 */
export const cutAndMesh = (tess = 1e-3): readonly Mesh[] => {
  const hit = cache.get(tess);
  if (hit) return hit;
  const patch = conePatch(1, 5);
  const cutter = plane([0, 0, 4], [1, 0, 1], [0, 1, 0], 12, t());
  const tt = () => t(tess);
  let seed = null as ReturnType<typeof crossingNear> | null;
  for (const u1 of [0.2, 1.2, 2.2, 3.2]) {
    const s = crossingNear(patch, cutter, { u1, v1: 0.5, u2: 0.5, v2: 0.5 }, t());
    if (s.ok) {
      seed = s;
      break;
    }
  }
  if (seed === null || !seed.ok) throw new Error("no seed");
  const curve = traceCrossing(patch, cutter, seed.value, t(), 400_000);
  if (!curve.ok) throw new Error(curve.refusal.key);
  const loops = trimLoopsFromCurve(patch, curve.value.points.map((p) => v2(p.u1, p.v1)), t());
  if (!loops.ok) throw new Error(loops.refusal.key);
  const meshes = loops.value.loops.map((loop) => {
    const trim = trimmedSurface(patch, { outer: loop, holes: [] }, tt());
    if (!trim.ok) throw new Error(`trim: ${trim.refusal.key}`);
    const m = trimmedMesh(trim.value, tt());
    if (!m.ok) throw new Error(`mesh: ${m.refusal.key}`);
    /**
     * ⚠⚠⚠ **The tolerance must have been MET, and until 2026-09-19 nothing here
     * could ask.** Every consumer of this fixture measures a CONVERGENCE —
     * `closedShell.test.ts` requires its volume ratio to improve across three
     * tolerances, `halfSpaceCut.test.ts` requires the same of two half-spaces —
     * and a mesh that quietly stopped refining makes all of those claims about
     * `DEFAULT_TRIANGLE_BUDGET` rather than about the geometry.
     *
     * ⚠ That is not hypothetical here: the half-space cut work measured a ball
     * whose ratio went **0.99913766 → 0.99912817 as τ tightened** — the wrong
     * way, which an inscribed mesh may not go — with the mesh pinned against the
     * triangle budget at both tolerances. This throw is what makes the cone's
     * sweeps say so instead of averaging it away.
     */
    if (!m.value.met) {
      throw new Error(
        `mesh at τ=${tess}: COARSE, ${m.value.worstDeviation} > ${m.value.asked} ` +
          `(${(m.value.worstDeviation / m.value.asked).toFixed(2)}x), stopped on ${m.value.stoppedBecause}`,
      );
    }
    return m.value.mesh;
  });
  cache.set(tess, meshes);
  return meshes;
};

export interface MergedFaces {
  readonly vertices: readonly Vec3[];
  readonly faces: readonly { readonly loop: readonly number[] }[];
}

/**
 * Merge meshes into one vertex array by EXACT position, and index the faces.
 *
 * ⚠ No tolerance, deliberately: a vertex is shared or it is not. See the header.
 */
export const merge = (meshes: readonly Mesh[]): MergedFaces => {
  const vertices: Vec3[] = [];
  const seen = new Map<string, number>();
  const faces: { loop: number[] }[] = [];
  const at = (p: Vec3): number => {
    const k = `${p.x},${p.y},${p.z}`;
    let i = seen.get(k);
    if (i === undefined) {
      i = vertices.length;
      vertices.push(p);
      seen.set(k, i);
    }
    return i;
  };
  for (const m of meshes) {
    for (const [i, j, k] of m.triangles) {
      faces.push({ loop: [at(m.positions[i]), at(m.positions[j]), at(m.positions[k])] });
    }
  }
  return { vertices, faces };
};
