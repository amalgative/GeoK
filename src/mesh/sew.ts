import { type Result, ok, refuse } from "../core/refusal";
import type { Vec3 } from "../core/vec";
import type { Mesh } from "./mesh";
import { shellDefects, type ShellDefect } from "./defects";

/**
 * Close a shell's gaps by merging vertices that are within a budget.
 *
 * ⚠⚠⚠ **The budget is the CALLER'S and there is no default.** This is the first
 * code here that moves geometry rather than measuring it, and every healing
 * horror story starts with an epsilon somebody chose on the library's side.
 * `shellDefects` supplies the distances; `ImportReport.statedUncertainty`
 * supplies the file's own claim about its accuracy; the decision belongs to
 * whoever holds both, which is never this function.
 *
 * ⚠⚠ **It refuses rather than repairing something it was not asked to repair.**
 * Two ways a plausible budget does damage, both of them quiet:
 *
 * - **Chaining.** Merging is transitive: A within `d` of B and B within `d` of
 *   C drags A and C together even when they are `2d` apart. On a dense mesh a
 *   chain can walk across a feature. So the groups are measured after forming
 *   and a group wider than the budget is a refusal, not a merge.
 * - **Collapse.** A budget larger than a real feature merges two corners of one
 *   triangle. Dropping the degenerate result is what most healers do and it is
 *   how a thin wall silently disappears.
 *
 * ⚠ A budget of exactly 0 is legal and means *weld only what is already
 * identical* — the behaviour the mesh pipeline has always had. It is the
 * honest way to ask "is this watertight without healing?".
 */
export interface Sewn {
  readonly mesh: Mesh;
  /** Vertices that merged into an earlier one. Zero means nothing moved. */
  readonly merged: number;
  /** Edges used once before sewing, and after. */
  readonly openBefore: number;
  readonly openAfter: number;
  /**
   * What is still wrong once the budget has been spent.
   *
   * ⚠ Empty is the only honest measure of success. A caller that sews and does
   * not re-ask has bought a watertight-looking body, which is the thing this
   * module exists to avoid selling.
   */
  readonly remaining: readonly ShellDefect[];
}

const dist = (u: Vec3, w: Vec3): number => Math.hypot(u.x - w.x, u.y - w.y, u.z - w.z);

/** Edges used exactly once, by welded-vertex id. */
function openEdgeCount(tris: readonly (readonly [number, number, number])[]): number {
  const STRIDE = 2 ** 26;
  const uses = new Map<number, number>();
  for (const [a, b, c] of tris) {
    if (a === b || b === c || c === a) continue;
    for (const [x, y] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const key = x < y ? x * STRIDE + y : y * STRIDE + x;
      uses.set(key, (uses.get(key) ?? 0) + 1);
    }
  }
  let open = 0;
  for (const n of uses.values()) if (n !== 2) open++;
  return open;
}

export function sewShell(mesh: Mesh, budget: number): Result<Sewn> {
  if (!Number.isFinite(budget) || budget < 0) {
    return refuse("geometry.refuse.sewBudgetNotUsable", { budget: String(budget) });
  }

  const n = mesh.positions.length;
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (i: number): number => {
    let r = i;
    while (parent[r] !== r) r = parent[r]!;
    while (parent[i] !== r) {
      const next = parent[i]!;
      parent[i] = r;
      i = next;
    }
    return r;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };

  /**
   * Candidate pairs, by an x-sweep. Same bound as `shellDefects`: sorted by x,
   * stop once the x-gap alone exceeds the budget, because |Δx| ≤ |Δp|.
   */
  const order = Array.from({ length: n }, (_, i) => i).sort(
    (p, q) => mesh.positions[p]!.x - mesh.positions[q]!.x,
  );
  for (let k = 0; k < order.length; k++) {
    const i = order[k]!;
    const pi = mesh.positions[i]!;
    for (let j = k + 1; j < order.length; j++) {
      const o = order[j]!;
      if (mesh.positions[o]!.x - pi.x > budget) break;
      if (dist(pi, mesh.positions[o]!) <= budget) union(i, o);
    }
  }

  /**
   * ⚠⚠ The chaining check. Measured after the groups form, because that is the
   * only point at which the question can be asked: a pair is within budget by
   * construction, and a GROUP is not.
   */
  const members = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    const list = members.get(r);
    if (list === undefined) members.set(r, [i]);
    else list.push(i);
  }
  for (const list of members.values()) {
    if (list.length < 3) continue;
    let worst = 0;
    let at: [number, number] = [list[0]!, list[0]!];
    for (let a = 0; a < list.length; a++) {
      for (let b = a + 1; b < list.length; b++) {
        const d = dist(mesh.positions[list[a]!]!, mesh.positions[list[b]!]!);
        if (d > worst) {
          worst = d;
          at = [list[a]!, list[b]!];
        }
      }
    }
    if (worst > budget) {
      return refuse("geometry.refuse.sewChainWiderThanBudget", {
        budget: String(budget),
        width: String(worst),
        vertices: `${at[0]},${at[1]}`,
      });
    }
  }

  // Renumber the survivors, keeping the lowest index of each group.
  const remap = new Int32Array(n).fill(-1);
  const positions: Vec3[] = [];
  for (let i = 0; i < n; i++) {
    const r = find(i);
    if (remap[r] === -1) {
      remap[r] = positions.length;
      positions.push(mesh.positions[r]!);
    }
    remap[i] = remap[r]!;
  }

  const triangles: (readonly [number, number, number])[] = [];
  let collapsed = 0;
  for (const [a, b, c] of mesh.triangles) {
    const t = [remap[a]!, remap[b]!, remap[c]!] as const;
    if (t[0] === t[1] || t[1] === t[2] || t[2] === t[0]) {
      // ⚠ Only counts when the triangle was NOT already degenerate: a mesh that
      // arrives with slivers is not evidence that this budget made them.
      if (a !== b && b !== c && c !== a) collapsed++;
      continue;
    }
    triangles.push(t);
  }
  if (collapsed > 0) {
    return refuse("geometry.refuse.sewCollapsesTriangle", {
      budget: String(budget),
      triangles: String(collapsed),
    });
  }

  /**
   * ⚠⚠ "Before" has to be counted against EXACT coordinate welding, not against
   * raw indices. The mesh pipeline already treats two vertices with identical
   * coordinates as one — `unsharedEdgeCount` and `shellDefects` both do — so
   * counting raw indices here would report every duplicated corner of a healthy
   * body as open, and `openBefore` would be a large number with no meaning
   * beside `openAfter`. The two must answer the same question.
   */
  const exact = new Map<string, number>();
  const exactAt = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const p = mesh.positions[i]!;
    const k = `${p.x},${p.y},${p.z}`;
    let id = exact.get(k);
    if (id === undefined) {
      id = exact.size;
      exact.set(k, id);
    }
    exactAt[i] = id;
  }
  const before = openEdgeCount(
    mesh.triangles.map(([a, b, c]) => [exactAt[a]!, exactAt[b]!, exactAt[c]!] as const),
  );
  const sewn: Mesh = { positions, triangles };
  return ok({
    mesh: sewn,
    merged: n - positions.length,
    openBefore: before,
    openAfter: openEdgeCount(triangles),
    remaining: shellDefects(sewn),
  });
}
