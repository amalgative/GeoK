import { describe, expect, it } from "vitest";

import { shellDefects, type ShellDefect } from "../../src/mesh/defects";
import type { Mesh } from "../../src/mesh/mesh";
import type { Vec3 } from "../../src/core/vec";

/**
 * ⚠⚠⚠ The gap a healing-scope measurement found: the kernel could report that
 * a solid was not watertight and NOTHING else about it. Injected into a clean
 * solid, a gap of 1e-18, a gap of 5 mm and a missing face all came back
 * as `cracked = 1, unshared = 4` — every defect detected, no defect identified.
 *
 * These tests pin what is now distinguishable, and — as importantly — where the
 * line between measuring and judging is drawn. Non-manifold is decided here
 * because use count settles it. Gap-versus-missing is NOT, because deciding it
 * needs a budget this module has no business owning.
 */

const v = (x: number, y: number, z: number): Vec3 => ({ x, y, z });

/** Two triangles meeting along one edge, with the second pair offset by `d`. */
function twoQuads(d: number): Mesh {
  const positions = [
    v(0, 0, 0),
    v(1, 0, 0),
    v(0, 1, 0),
    // the second triangle's copy of the shared edge, displaced by d in z
    v(0, 0, d),
    v(1, 0, d),
    v(0, -1, d),
  ];
  return { positions, triangles: [[0, 1, 2] as const, [3, 4, 5] as const] };
}

const open = (ds: readonly ShellDefect[]): Extract<ShellDefect, { kind: "openEdge" }>[] =>
  ds.filter((x): x is Extract<ShellDefect, { kind: "openEdge" }> => x.kind === "openEdge");

describe("⚠⚠ shellDefects measures a crack instead of counting it", () => {
  it("⚠⚠⚠ recovers the gap SIZE, which is the number healing turns on", () => {
    // The same topology at four scales. Before this module every one of them
    // was the same observation.
    //
    // ⚠ All four are well below the 1 mm edge length, deliberately. My first
    // version used 5 and failed, and the FAILURE was right: at a 5 mm
    // separation between 1 mm triangles the nearest open edge is the
    // triangle's own sibling at 1 mm, not its counterpart at 5 mm. That is
    // the behaviour pinned in the next test, and it is the signal that a
    // separation has stopped being a weldable gap.
    for (const d of [1e-18, 1e-12, 1e-7, 1e-3]) {
      const found = open(shellDefects(twoQuads(d)));
      const shared = found.filter((x) => x.nearest !== null && x.nearest.distance <= d * 1.0001);
      expect(shared.length, `no partner found at ${d}`).toBeGreaterThan(0);
      expect(shared[0]!.nearest!.distance).toBeCloseTo(d, 20);
    }
  });

  it("⚠⚠ past the feature size the counterpart stops being the nearest thing", () => {
    /**
     * The crossover, pinned because it is the whole point. A caller compares
     * `nearest.distance` against the file's stated accuracy to decide whether
     * to weld. When the two halves are further apart than the model's own
     * features, the nearest open edge is no longer the counterpart at all —
     * so the distance reported is a sibling's, and it is large. Either way the
     * caller's comparison gives the right answer, and neither answer required
     * this module to pick a threshold.
     */
    const found = open(shellDefects(twoQuads(5)));
    for (const e of found) {
      expect(e.nearest).not.toBeNull();
      // Never 5: the sibling edge at 1 is closer than the counterpart at 5.
      expect(e.nearest!.distance).toBeLessThan(5);
      expect(e.nearest!.distance).toBeGreaterThanOrEqual(1);
    }
  });

  it("⚠ a gap of exactly zero is not a defect at all", () => {
    // Identical coordinates weld, so the edge is used twice and is healthy.
    const found = shellDefects(twoQuads(0));
    expect(found.filter((x) => x.kind === "openEdge").every((x) => x.nearest !== null)).toBe(true);
    // The SHARED edge specifically must not appear: it is used by both.
    const onShared = open(found).filter(
      (x) => x.edge.a.z === 0 && x.edge.b.z === 0 && x.edge.a.y === 0 && x.edge.b.y === 0,
    );
    expect(onShared.length, "the welded edge was reported as open").toBe(0);
  });

  it("⚠⚠ non-manifold is decided HERE, because use count settles it", () => {
    // Three triangles on one edge — no judgement call, no tolerance.
    const mesh: Mesh = {
      positions: [v(0, 0, 0), v(1, 0, 0), v(0, 1, 0), v(0, -1, 0), v(0, 0, 1)],
      triangles: [
        [0, 1, 2] as const,
        [0, 1, 3] as const,
        [0, 1, 4] as const,
      ],
    };
    const nm = shellDefects(mesh).filter((x) => x.kind === "nonManifold");
    expect(nm.length).toBe(1);
    expect(nm[0]!.kind === "nonManifold" && nm[0]!.uses).toBe(3);
  });

  it("⚠ missing material has NO partner, which is how it differs from a gap", () => {
    // One lone triangle: three open edges, and the only candidates are its own
    // other two, which are a whole edge-length away rather than a gap away.
    const mesh: Mesh = {
      positions: [v(0, 0, 0), v(10, 0, 0), v(0, 10, 0)],
      triangles: [[0, 1, 2] as const],
    };
    const found = open(shellDefects(mesh));
    expect(found.length).toBe(3);
    // Every "nearest" is at model scale, not at rounding scale.
    for (const e of found) expect(e.nearest!.distance).toBeGreaterThan(1);
  });

  it("⚠ face ids are carried through when the caller supplies attribution", () => {
    const mesh = twoQuads(1e-9);
    const found = open(shellDefects(mesh, (t) => (t === 0 ? 17 : 331)));
    expect(found.length).toBeGreaterThan(0);
    const ids = new Set(found.flatMap((x) => x.faces));
    expect([...ids].sort((a, b) => a - b)).toEqual([17, 331]);
  });

  it("⚠ and without attribution the geometry still locates the defect", () => {
    const found = open(shellDefects(twoQuads(1e-9)));
    expect(found.length).toBeGreaterThan(0);
    for (const e of found) expect(e.faces).toEqual([]);
  });

  it("a watertight mesh reports nothing", () => {
    // A tetrahedron: every edge used exactly twice.
    const mesh: Mesh = {
      positions: [v(0, 0, 0), v(1, 0, 0), v(0, 1, 0), v(0, 0, 1)],
      triangles: [
        [0, 2, 1] as const,
        [0, 1, 3] as const,
        [0, 3, 2] as const,
        [1, 2, 3] as const,
      ],
    };
    expect(shellDefects(mesh)).toEqual([]);
  });
});

describe("⚠⚠⚠ two gaps my first fixtures could not see", () => {
  /**
   * Both were found by mutants surviving, not by review, and both are the same
   * kind of blindness: a fixture that exercises the code without
   * distinguishing it from a broken version.
   */

  it("⚠⚠ the REVERSED pairing — which is the normal case for adjacent faces", () => {
    /**
     * Two faces sharing an edge traverse it in OPPOSITE directions; that is
     * what makes their normals point the same way out of the solid. So the
     * matching endpoint pairing is a↔b, not a↔a.
     *
     * ⚠ My original fixture built both triangles in the same rotational
     * direction, so `max(d(a,a), d(b,b))` happened to be the right answer and
     * a version that never tried the reversed pairing passed every test. Here
     * the same-order pairing is a whole edge length apart and the reversed one
     * is the gap.
     */
    const g = 1e-9;
    const mesh: Mesh = {
      positions: [
        // triangle 1 walks the shared edge P->Q
        v(0, 0, 0),
        v(1, 0, 0),
        v(0, 1, 0),
        // triangle 2 walks it Q->P, displaced by g
        v(1, 0, g),
        v(0, 0, g),
        v(0, -1, g),
      ],
      triangles: [
        [0, 1, 2] as const,
        [3, 4, 5] as const,
      ],
    };
    const found = open(shellDefects(mesh));
    const best = Math.min(...found.map((e) => e.nearest!.distance));
    // Reversed pairing gives g. Same-order pairing gives ~1, the edge length.
    expect(best).toBeCloseTo(g, 15);
    expect(best, "the reversed pairing was not tried").toBeLessThan(1e-6);
  });

  it("⚠⚠ the sweep's pruning is SOUND — checked against brute force", () => {
    /**
     * The x-sweep breaks out once the x-gap alone reaches the best distance so
     * far. Nothing in the earlier tests would notice a bound that is too tight:
     * on small fixtures the best partner is found immediately and an early
     * break costs nothing. A mutant that pruned at a quarter of the bound
     * passed all eight.
     *
     * ⚠ The oracle re-implements the SEARCH, not the metric — deliberately.
     * Sharing the metric is what makes this a test of the sweep; the metric
     * itself is pinned by the reversed-pairing test above, which asserts a
     * known number rather than comparing the code to itself.
     */
    const agreement = (p: { a: Vec3; b: Vec3 }, q: { a: Vec3; b: Vec3 }): number => {
      const d = (u: Vec3, w: Vec3): number => Math.hypot(u.x - w.x, u.y - w.y, u.z - w.z);
      return Math.min(Math.max(d(p.a, q.a), d(p.b, q.b)), Math.max(d(p.a, q.b), d(p.b, q.a)));
    };
    // A deterministic spread of loose triangles at varied x, so the nearest
    // partner is often NOT the next one along the sweep.
    let seed = 12345;
    const rnd = (): number => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let trial = 0; trial < 12; trial++) {
      const positions: Vec3[] = [];
      const triangles: (readonly [number, number, number])[] = [];
      for (let t = 0; t < 14; t++) {
        const base = positions.length;
        const cx = rnd() * 20;
        const cy = rnd() * 20;
        positions.push(v(cx, cy, 0), v(cx + rnd(), cy, 0), v(cx, cy + rnd(), 0));
        triangles.push([base, base + 1, base + 2] as const);
      }
      const found = open(shellDefects({ positions, triangles }));
      expect(found.length).toBeGreaterThan(10);
      for (const e of found) {
        const brute = Math.min(
          ...found.filter((o) => o !== e).map((o) => agreement(e.edge, o.edge)),
        );
        expect(e.nearest!.distance, `sweep missed a nearer partner in trial ${trial}`).toBeCloseTo(
          brute,
          12,
        );
      }
    }
  });
});
