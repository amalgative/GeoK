import type { Vec3 } from "../core/vec";
import type { Mesh } from "./mesh";

/**
 * What is wrong with a shell that did not come out watertight, in enough
 * detail to choose a remedy.
 *
 * ⚠⚠⚠ **This module measures and does not judge.** `unsharedEdgeCount` answers
 * *"is this mesh watertight?"* with a number, which is the right answer to that
 * question and useless for *"is this repairable, and how?"* — injected into a
 * clean solid, a gap of 1e-18, a gap of 5 mm and a missing face all produce
 * `cracked = 1, unshared = 4`.
 *
 * ⚠⚠ **There is deliberately no tolerance parameter here, and that is the whole
 * design.** Healing's reputation is built on silently moving geometry until a
 * check goes green, and every such remedy starts with an epsilon someone chose.
 * The distance to the nearest candidate partner is REPORTED; whether it is
 * small enough to weld is the caller's decision, and the caller has something
 * to compare it against that this module does not: the file's own
 * `distance_accuracy_value`, carried on `ImportReport.statedUncertainty`.
 *
 * ⚠ Which means the split is not "classified" vs "unclassified". Non-manifold
 * is decided here, exactly, because edge use count settles it with no
 * judgement. Gap-versus-missing-material is NOT decided here, because it
 * cannot be without a budget this module has no business owning.
 */

/** An edge, by its two endpoints, in model space. */
export interface DefectEdge {
  readonly a: Vec3;
  readonly b: Vec3;
}

export type ShellDefect =
  | {
      readonly kind: "nonManifold";
      readonly edge: DefectEdge;
      /** How many triangles use it. Always > 2 — two is healthy. */
      readonly uses: number;
      /** Face ids, when the caller supplied attribution. Empty otherwise. */
      readonly faces: readonly number[];
    }
  | {
      readonly kind: "openEdge";
      readonly edge: DefectEdge;
      readonly faces: readonly number[];
      /**
       * The closest other open edge, and how far away it is **in model units**.
       *
       * ⚠ This is the number healing turns on. A partner at 1e-15 is the same
       * edge written twice and welding it is arithmetic; a partner at 5 mm is
       * a modelling error and welding it invents geometry. Null when this edge
       * has no counterpart at all, which is what missing material looks like.
       */
      readonly nearest: {
        readonly distance: number;
        readonly faces: readonly number[];
      } | null;
    };

/** Distance between two segments **as candidate spellings of one edge**. */
function edgeAgreement(p: DefectEdge, q: DefectEdge): number {
  const d = (u: Vec3, v: Vec3): number => Math.hypot(u.x - v.x, u.y - v.y, u.z - v.z);
  /**
   * ⚠ Best of the two orientations, worst of the two endpoints. An edge and
   * its reverse are the same edge — adjacent faces traverse a shared edge in
   * opposite directions, so the reversed pairing is the one that matches — and
   * taking the WORSE endpoint is what makes this a statement about the whole
   * edge rather than about one lucky end.
   */
  return Math.min(Math.max(d(p.a, q.a), d(p.b, q.b)), Math.max(d(p.a, q.b), d(p.b, q.a)));
}

/**
 * Every edge of `mesh` that is not used exactly twice, described.
 *
 * `faceOfTriangle` maps a triangle index to the id of the face it was meshed
 * from, when the caller has that; without it the defects are still located
 * geometrically and `faces` comes back empty.
 *
 * ⚠⚠ Vertices are welded by EXACT coordinate equality, deliberately and to
 * match `unsharedEdgeCount` — two instruments that disagreed about what counts
 * as a crack would be worse than either alone. It also happens to be what makes
 * this work: a seam written twice, 1e-18 apart, stays two open edges 1e-18
 * apart, and that distance is the finding.
 */
export function shellDefects(
  mesh: Mesh,
  faceOfTriangle?: (triangle: number) => number | undefined,
): readonly ShellDefect[] {
  const id = new Map<string, number>();
  const at = new Int32Array(mesh.positions.length);
  for (let i = 0; i < mesh.positions.length; i++) {
    const p = mesh.positions[i]!;
    const k = `${p.x},${p.y},${p.z}`;
    let n = id.get(k);
    if (n === undefined) {
      n = id.size;
      id.set(k, n);
    }
    at[i] = n;
  }

  const STRIDE = 2 ** 26;
  const uses = new Map<number, { count: number; a: number; b: number; faces: Set<number> }>();
  for (let t = 0; t < mesh.triangles.length; t++) {
    const [ia, ib, ic] = mesh.triangles[t]!;
    const p = at[ia]!;
    const q = at[ib]!;
    const r = at[ic]!;
    // A triangle collapsed to a line or a point has no edges to share.
    if (p === q || q === r || r === p) continue;
    const face = faceOfTriangle?.(t);
    for (const [x, y] of [
      [p, q],
      [q, r],
      [r, p],
    ] as const) {
      const key = x < y ? x * STRIDE + y : y * STRIDE + x;
      let e = uses.get(key);
      if (e === undefined) {
        e = { count: 0, a: x, b: y, faces: new Set<number>() };
        uses.set(key, e);
      }
      e.count += 1;
      if (face !== undefined) e.faces.add(face);
    }
  }

  // One representative position per welded vertex id.
  const where = new Array<Vec3>(id.size);
  for (let i = 0; i < mesh.positions.length; i++) where[at[i]!] = mesh.positions[i]!;

  const open: { edge: DefectEdge; faces: readonly number[] }[] = [];
  const found: ShellDefect[] = [];
  for (const e of uses.values()) {
    if (e.count === 2) continue;
    const edge: DefectEdge = { a: where[e.a]!, b: where[e.b]! };
    const faces = [...e.faces].sort((x, y) => x - y);
    if (e.count > 2) found.push({ kind: "nonManifold", edge, uses: e.count, faces });
    else open.push({ edge, faces });
  }

  /**
   * Nearest open partner, by a sweep along x with exact pruning.
   *
   * ⚠⚠⚠ **This was O(n²) and it did not survive its own worst case.** The
   * pathological input is not an exotic one — it is a file whose faces do not
   * share vertices at all, which is precisely what healing exists for. Measured
   * before the sweep: a 12,800-triangle unsewn body did not finish in **ten
   * minutes**. A diagnostic that hangs on the defect it was written to describe
   * is worse than no diagnostic.
   *
   * ⚠ The pruning is exact rather than a cap, and rests on one inequality:
   * displacing both endpoints by at most `d` moves the midpoint by at most
   * `d`, and the midpoint does not depend on which way the edge is traversed.
   * So `|Δx of midpoints| ≤ midpointDistance ≤ edgeAgreement`, and once the
   * x-gap alone reaches the best distance found so far, nothing further along
   * the sweep can beat it. No answer changes; only the work does.
   *
   * ⚠ Still quadratic in the worst case — every midpoint sharing one x — and
   * that is stated rather than hidden. It is not reachable by the unsewn file
   * above, which is what mattered.
   */
  const mid = (e: DefectEdge): Vec3 => ({
    x: (e.a.x + e.b.x) / 2,
    y: (e.a.y + e.b.y) / 2,
    z: (e.a.z + e.b.z) / 2,
  });
  const order = open.map((o, i) => ({ i, m: mid(o.edge) }));
  order.sort((p, q) => p.m.x - q.m.x);
  for (let k = 0; k < order.length; k++) {
    const self = open[order[k]!.i]!;
    const mx = order[k]!.m.x;
    let best: { distance: number; faces: readonly number[] } | null = null;
    for (const step of [1, -1] as const) {
      for (let j = k + step; j >= 0 && j < order.length; j += step) {
        if (best !== null && Math.abs(order[j]!.m.x - mx) >= best.distance) break;
        const other = open[order[j]!.i]!;
        const d = edgeAgreement(self.edge, other.edge);
        if (best === null || d < best.distance) best = { distance: d, faces: other.faces };
      }
    }
    found.push({ kind: "openEdge", edge: self.edge, faces: self.faces, nearest: best });
  }
  return found;
}
