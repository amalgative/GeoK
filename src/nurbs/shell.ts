import { num, ok, refuse, type Result } from "../core/refusal";
import { cross, dot, sub, type Vec3 } from "../core/vec";

/**
 * ⚠⚠ **T5 slice 4: the topology, and it is COMBINATORIAL before it is
 * geometric.**
 *
 * A B-rep is usually introduced as "faces bounded by edges meeting at
 * vertices", which makes it sound like geometry. The invariants that decide
 * whether a shell is a solid are not geometric at all — they are statements
 * about a graph, and they hold whatever the surfaces underneath happen to be:
 *
 * - every edge is traversed **exactly twice, once in each direction**
 * - `V − E + F = 2 − 2g` (Euler–Poincaré)
 * - the divergence theorem gives the enclosed volume from the boundary alone
 *
 * ⚠ That is the whole reason this slice can be built and checked with no
 * oracle, and it is why Draft's argument for tracing curves FIRST was right:
 * these hold whatever the edges look like, so nothing here depends on the
 * intersection curves being finished. The reverse would not have been true.
 *
 * ⚠⚠ **What this slice deliberately does NOT do** is decide whether two
 * vertices at slightly different positions are the same vertex. Slice 3 ends
 * its marched curves about 0.025 short of a branch point at each end, so a
 * B-rep assembled from traced edges would have gaps exactly where it needs
 * shared vertices. Merging by proximity is a tolerance judgement of the kind
 * this repository has spent a long time learning to distrust, so vertices are
 * **identified by index** here and the merging is left to a caller who knows
 * what its geometry means.
 */

/** A face is a closed loop of vertex indices, in order, right-hand outward. */
export interface ShellFace {
  readonly loop: readonly number[];
}

export interface Shell {
  readonly vertices: readonly Vec3[];
  readonly faces: readonly ShellFace[];
  /** Distinct undirected edges. */
  readonly edgeCount: number;
  /** `V − E + F`. Two for a sphere, zero for a torus. */
  readonly euler: number;
  /**
   * Positions in `vertices` that no face mentions.
   *
   * ⚠ Not an error — slack in the caller's array. It is reported because it was
   * INVISIBLE while `euler` counted it, and a torus came back at genus −56.5.
   */
  readonly unreferenced: number;
  /** `(2 − χ) / 2` — zero for a ball, one for a doughnut. */
  readonly genus: number;
}

/** An undirected edge key, orientation-free, so `a→b` and `b→a` agree. */
const undirected = (a: number, b: number): string => (a < b ? `${a}:${b}` : `${b}:${a}`);

/**
 * Assemble a closed shell, refusing anything that is not one.
 *
 * ⚠⚠ **It takes NO TOLERANCE, and the absence is deliberate.** Every
 * operation takes one explicitly, and the reason is that a function deciding
 * for itself what "the same point" means is what kills kernels. Nothing here
 * decides that: every check is a statement about integers — how many times an
 * edge is walked, which way, how many vertices and faces there are. Adding a
 * tolerance parameter to satisfy a convention would advertise a judgement this
 * function does not make, and the first caller to pass a loose one would expect
 * vertices to be merged. They are not; see the note above about slice 3's gap.
 *
 * ⚠⚠ The checks run in a fixed order and the order is the point: a loop that is
 * degenerate cannot be traversed, a traversal that is not paired cannot be
 * oriented, and an unoriented shell has no meaningful Euler characteristic. Each
 * check would give a wrong or arbitrary answer if the one before it had failed,
 * which is the same reasoning `nurbsCurve` uses for validating degree first.
 */
export function shell(
  vertices: readonly Vec3[],
  faces: readonly ShellFace[],
): Result<Shell> {
  if (faces.length === 0) {
    return refuse("geometry.refuse.shellHasNoFaces", { vertices: num(vertices.length) });
  }

  for (let f = 0; f < faces.length; f++) {
    const loop = faces[f].loop;
    if (loop.length < 3) {
      return refuse("geometry.refuse.shellFaceDegenerate", {
        face: num(f),
        corners: num(loop.length),
      });
    }
    for (const v of loop) {
      if (!Number.isInteger(v) || v < 0 || v >= vertices.length) {
        return refuse("geometry.refuse.shellVertexOutOfRange", {
          face: num(f),
          index: num(v),
          vertices: num(vertices.length),
        });
      }
    }
    // ⚠ A vertex repeated within one loop makes the face non-simple, and its
    // area and normal both stop being well defined. Refused rather than
    // tolerated, for the same reason a self-crossing area loop is.
    if (new Set(loop).size !== loop.length) {
      return refuse("geometry.refuse.shellFaceDegenerate", {
        face: num(f),
        corners: num(loop.length),
      });
    }
  }

  /**
   * ⚠⚠ **The invariant that decides whether this is a solid at all.** Walk
   * every face's loop in order; each step is a DIRECTED edge. In a closed
   * orientable shell every undirected edge is walked exactly twice, and the two
   * walks go opposite ways — because the two faces sharing it see it from
   * opposite sides.
   *
   * ⚠ Used once means a hole: the shell is a sheet, not a boundary, and it
   * encloses nothing. Used twice the SAME way means the two faces disagree
   * about which side is out, and every normal downstream is a coin toss.
   */
  const walks = new Map<string, { forward: number; backward: number; faces: number[] }>();
  for (let f = 0; f < faces.length; f++) {
    const loop = faces[f].loop;
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % loop.length];
      const key = undirected(a, b);
      const entry = walks.get(key) ?? { forward: 0, backward: 0, faces: [] };
      if (a < b) entry.forward++;
      else entry.backward++;
      entry.faces.push(f);
      walks.set(key, entry);
    }
  }

  for (const [key, entry] of walks) {
    const [a, b] = key.split(":").map(Number);
    const uses = entry.forward + entry.backward;
    if (uses !== 2) {
      return refuse("geometry.refuse.shellEdgeNotShared", {
        from: num(a),
        to: num(b),
        uses: num(uses),
        faces: entry.faces.join(", "),
      });
    }
    if (entry.forward !== 1 || entry.backward !== 1) {
      return refuse("geometry.refuse.shellFacesDisagree", {
        from: num(a),
        to: num(b),
        faces: entry.faces.join(", "),
      });
    }
  }

  /**
   * ⚠⚠ **`V` is the number of vertices the FACES REFERENCE, not the length of
   * the array — and until 2026-09-06 it was the length of the array.**
   *
   * Euler's formula is about the graph the faces form. A position sitting in the
   * array that no face mentions is not a vertex of that graph; counting it adds
   * one to `V` and therefore one to `χ`, for nothing.
   *
   * ⚠ **Measured, and it was a live wrong answer, reported confidently:**
   *
   *     torus.step   V=3364 (stored)  E=9747  F=6498   ->  χ=115   genus **−56.5**
   *     torus.step   V=3249 (used)    E=9747  F=6498   ->  χ=0     genus **1**
   *     d.step#0     V=2112 (stored)                   ->  χ=159   genus **−78.5**
   *
   * A torus has genus 1. It was returning **minus fifty-six and a half** — and
   * the proof below, that `genus` is always a whole number, is *correct*; its
   * premise was not. Orientability makes `χ` even for the graph's own `V`, and
   * this line was not giving it the graph's own `V`.
   *
   * ⚠⚠ The orphans are real and they come from this kernel: 272 of 10,337
   * positions across the STEP corpus — **2.63%** — are referenced by no
   * triangle, all of them near-identical to a vertex that IS referenced. They
   * are the abandoned side of a seam, left in the array when the face's
   * triangles wrapped to the other index. Found by Draft's session counting
   * referenced vertices rather than stored ones, which neither session was
   * doing.
   *
   * ⚠ Reported rather than refused. An unreferenced position is slack in a
   * caller's array, not a defect in the surface, and refusing it would reject
   * every caller who passes a superset. `unreferenced` makes it visible.
   */
  const used = new Set<number>();
  for (const f of faces) for (const i of f.loop) used.add(i);
  const V = used.size;
  const E = walks.size;
  const F = faces.length;
  const euler = V - E + F;

  /**
   * ⚠⚠ **There is no `shellNotOrientable` refusal, and the reason is a proof
   * rather than an oversight.**
   *
   * One was written here first, guarding an odd Euler characteristic — a Klein
   * bottle gives one, a projective plane gives one, and neither is a solid. It
   * is unreachable. The check above requires the winding the caller supplied to
   * walk every edge once in each direction, and a winding with that property
   * IS an orientation; a surface that admits one is orientable by definition,
   * and every closed orientable surface has `χ = 2 − 2g`, which is even.
   *
   * ⚠ So the refusal could not fire, and this repository deletes refusals
   * nobody can trigger — the rule that removed `areaBooleanLostEverything` and
   * `areaBooleanNotBuilt`. The genus below is therefore always a whole number,
   * and it is safe to divide by two without a guard for the same reason
   * `basis.ts` divides by a knot interval without one.
   */
  return ok({
    vertices: [...vertices],
    faces: [...faces],
    edgeCount: E,
    euler,
    genus: (2 - euler) / 2,
    unreferenced: vertices.length - V,
  });
}

/**
 * The volume a shell encloses, by the divergence theorem.
 *
 * ⚠⚠ **Exact for a shell of planar faces, and it is the strongest check T5 has
 * on topology and geometry AT ONCE.** `∇·P = 3`, so `∫∫∫ 3 dV = ∮ P·n dA`, and
 * for a triangle with vertices `a, b, c` the flux term is `a · (b × c) / 6`.
 * Every face is fanned into triangles about its first corner.
 *
 * ⚠ The SIGN carries the orientation the checks above enforced: a shell whose
 * faces all wind the other way gives an exactly negated volume, so this
 * measures the topology as much as the geometry. It is not an absolute value
 * for that reason — a negative result means the shell is inside out, and
 * hiding that behind `Math.abs` would throw away the only signal.
 */
export function shellVolume(s: Shell): number {
  let total = 0;
  for (const face of s.faces) {
    const loop = face.loop;
    const a = s.vertices[loop[0]];
    for (let i = 1; i + 1 < loop.length; i++) {
      const b = s.vertices[loop[i]];
      const c = s.vertices[loop[i + 1]];
      total += dot(a, cross(b, c)) / 6;
    }
  }
  return total;
}

/**
 * The surface area of a shell's faces, fanned the same way.
 *
 * ⚠ Unsigned, unlike the volume: an inside-out shell has the same area, and a
 * signed area would be reporting the orientation twice.
 */
export function shellArea(s: Shell): number {
  let total = 0;
  for (const face of s.faces) {
    const loop = face.loop;
    const a = s.vertices[loop[0]];
    for (let i = 1; i + 1 < loop.length; i++) {
      const ab = sub(s.vertices[loop[i]], a);
      const ac = sub(s.vertices[loop[i + 1]], a);
      const n = cross(ab, ac);
      total += Math.hypot(n.x, n.y, n.z) / 2;
    }
  }
  return total;
}
