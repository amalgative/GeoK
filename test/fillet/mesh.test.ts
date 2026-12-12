import { describe, expect, it } from "vitest";

import { segmentsFor, filletMesh } from "../../src/fillet/mesh";
import type { FilletSolid } from "../../src/fillet/solid";
import { tolerance, type Tolerance } from "../../src/core/tolerance";
import { v2 } from "../../src/core/vec";

/** Triangles for a filleted primitive. */

const tol = (tessellation: number): Tolerance => {
  const t = tolerance(1e-9, tessellation);
  if (!t.ok) throw new Error("unreachable");
  return t.value;
};

describe("the filleted mesh", () => {
  it("puts every vertex on the surface, which is what makes the rest measurable", () => {
    // A vertex off the surface is not a tessellation error and would not shrink
    // with the tolerance. Checked here against the sphere the corner rounds.
    const solid: FilletSolid = { kind: "box", length: 40, width: 30, height: 20 };
    const r = 4;
    const mesh = filletMesh(solid, r, tol(0.05));
    if (!mesh.ok) throw new Error(mesh.refusal.key);
    // Inner box half-extents; every point is `inner + r·n`, so clamping a
    // vertex back into the inner box must leave exactly `r`.
    const h = [40 / 2 - r, 30 / 2 - r, 20 / 2 - r];
    let worst = 0;
    for (const p of mesh.value.mesh.positions) {
      const c = [
        Math.max(-h[0], Math.min(h[0], p.x)),
        Math.max(-h[1], Math.min(h[1], p.y)),
        Math.max(-h[2], Math.min(h[2], p.z - 10)),
      ];
      worst = Math.max(worst, Math.abs(Math.hypot(p.x - c[0], p.y - c[1], p.z - 10 - c[2]) - r));
    }
    expect(worst, `worst vertex off the surface by ${worst.toExponential(3)}`).toBeLessThan(1e-12);
  });

  it("⚠⚠ stays inside the tolerance it was given, measured across whole triangles", () => {
    /**
     * The deviation, measured WITHOUT using the source's own sag function.
     *
     * ⚠⚠ **`octantSag` decides the subdivision count, so a test that reused it
     * would be asking the accused to testify.** This samples each triangle on a
     * barycentric grid and measures every sample against the analytic surface
     * directly — for a rounded box that is `|p − clamp(p)| − r`, since every
     * point of the surface is an inner-box point pushed out by exactly `r`.
     *
     * The first version of this file derived the count from the textbook chord
     * formula with a fudge factor and produced **0.09891 against a requested
     * 0.05**. Two things it missed: the spherified map's widest step is in the
     * middle of the arc rather than at its ends, and a flat triangle inscribed
     * in a sphere is deepest INSIDE the triangle, not on an edge — which is
     * T6's centroid bug arrived at from the other direction.
     */
    for (const [name, L, W, H, r, tau] of [
      ["box-plain", 40, 30, 20, 4, 0.05],
      ["box-cube", 20, 20, 20, 3, 0.05],
      ["box-slab", 100, 80, 6, 2.5, 0.05],
      ["box-fine", 40, 30, 20, 4, 0.005],
    ] as const) {
      const mesh = filletMesh({ kind: "box", length: L, width: W, height: H }, r, tol(tau));
      if (!mesh.ok) throw new Error(mesh.refusal.key);
      const h = [L / 2 - r, W / 2 - r, H / 2 - r];
      const away = (x: number, y: number, z: number): number => {
        const cx = Math.max(-h[0], Math.min(h[0], x));
        const cy = Math.max(-h[1], Math.min(h[1], y));
        const cz = Math.max(-h[2], Math.min(h[2], z - H / 2));
        return Math.abs(Math.hypot(x - cx, y - cy, z - H / 2 - cz) - r);
      };

      const N = 6;
      let worst = 0;
      for (const [a, b, c] of mesh.value.mesh.triangles) {
        const p = mesh.value.mesh.positions[a];
        const q = mesh.value.mesh.positions[b];
        const s2 = mesh.value.mesh.positions[c];
        for (let i = 0; i <= N; i++) {
          for (let j = 0; i + j <= N; j++) {
            const u = i / N;
            const v = j / N;
            const w = 1 - u - v;
            worst = Math.max(
              worst,
              away(p.x * u + q.x * v + s2.x * w, p.y * u + q.y * v + s2.y * w, p.z * u + q.z * v + s2.z * w),
            );
          }
        }
      }
      expect(worst, `${name}: worst deviation ${worst.toFixed(5)} against ${tau}`).toBeLessThanOrEqual(tau);
    }
  }, 30_000);

  it("⚠⚠ a REVOLVED fillet stays inside its tolerance too", () => {
    /**
     * The revolved surfaces, measured by a route that shares no code with them.
     *
     * ⚠⚠ **The test above covers only boxes, and that gap was real**: a mutant
     * that made `revolveMesh` accept its first sweep without re-measuring
     * SURVIVED the whole suite, because nothing fast ever checked a revolved
     * mesh's deviation.
     *
     * A filleted cylinder is the Minkowski sum of an INNER cylinder — radius
     * `R − r`, from `z = r` to `z = H − r` — with a ball of radius `r`. So the
     * distance from any point to its surface is `|d(p, inner) − r|`, and the
     * distance from a point to a solid cylinder is two clamped terms. That is
     * a closed form owing nothing to `offMeridian`, which is the function under
     * suspicion.
     */
    for (const [name, R, H, r, tau] of [
      ["cylinder-plain", 10, 30, 3, 0.05],
      ["cylinder-full-radius", 5, 40, 5, 0.05],
      ["cylinder-squat", 40, 8, 3.5, 0.05],
      ["cylinder-fine", 10, 30, 3, 0.005],
    ] as const) {
      const mesh = filletMesh({ kind: "cylinder", radius: R, height: H }, r, tol(tau));
      if (!mesh.ok) throw new Error(mesh.refusal.key);
      const away = (x: number, y: number, z: number): number => {
        const dr = Math.max(0, Math.hypot(x, y) - (R - r));
        const dz = Math.max(0, Math.max(r - z, z - (H - r)));
        return Math.abs(Math.hypot(dr, dz) - r);
      };
      let worst = 0;
      for (const [a, b, c] of mesh.value.mesh.triangles) {
        const p = mesh.value.mesh.positions[a];
        const q = mesh.value.mesh.positions[b];
        const s2 = mesh.value.mesh.positions[c];
        const N = 5;
        for (let i = 0; i <= N; i++) {
          for (let j = 0; i + j <= N; j++) {
            const u = i / N;
            const v = j / N;
            const w = 1 - u - v;
            worst = Math.max(
              worst,
              away(p.x * u + q.x * v + s2.x * w, p.y * u + q.y * v + s2.y * w, p.z * u + q.z * v + s2.z * w),
            );
          }
        }
      }
      expect(worst, `${name}: worst deviation ${worst.toFixed(5)} against ${tau}`).toBeLessThanOrEqual(tau);
    }
  }, 30_000);

  it("⚠⚠ a filleted PRISM stays inside its tolerance too", () => {
    /**
     * The extruded surfaces, measured by a route that shares no code with them.
     *
     * ⚠⚠ A filleted prism is the Minkowski sum of its ERODED section, extruded
     * from `r` to `H − r`, with a ball of radius `r`. So the distance from any
     * point to its surface is `|d(p, inner) − r|`, and for a rectangle the
     * eroded section is just a smaller rectangle — two clamped terms, owing
     * nothing to the sag bound that chose the subdivision.
     *
     * The bound was wrong twice before this test existed: once by taking the
     * outline's sag and the rim's separately when they add, and once by
     * assuming the widest arc is `r` when a CONCAVE corner's grows to `2r`.
     */
    for (const [name, L, W, H, r, tau] of [
      ["extrude-rectangle", 40, 30, 20, 4, 0.05],
      ["extrude-fine", 40, 30, 20, 4, 0.005],
      ["extrude-squat", 60, 50, 9, 3, 0.05],
    ] as const) {
      const loop = [v2(0, 0), v2(L, 0), v2(L, W), v2(0, W)];
      const mesh = filletMesh({ kind: "extrusion", loop, height: H }, r, tol(tau));
      if (!mesh.ok) throw new Error(mesh.refusal.key);
      const away = (x: number, y: number, z: number): number => {
        const dx = Math.max(0, Math.abs(x - L / 2) - (L / 2 - r));
        const dy = Math.max(0, Math.abs(y - W / 2) - (W / 2 - r));
        const dz = Math.max(0, Math.max(r - z, z - (H - r)));
        return Math.abs(Math.hypot(dx, dy, dz) - r);
      };
      let worst = 0;
      for (const [a, b, c] of mesh.value.mesh.triangles) {
        const p = mesh.value.mesh.positions[a];
        const q = mesh.value.mesh.positions[b];
        const s2 = mesh.value.mesh.positions[c];
        const N = 5;
        for (let i = 0; i <= N; i++) {
          for (let j = 0; i + j <= N; j++) {
            const u = i / N;
            const v = j / N;
            const w = 1 - u - v;
            worst = Math.max(
              worst,
              away(p.x * u + q.x * v + s2.x * w, p.y * u + q.y * v + s2.y * w, p.z * u + q.z * v + s2.z * w),
            );
          }
        }
      }
      expect(worst, `${name}: worst deviation ${worst.toFixed(5)} against ${tau}`).toBeLessThanOrEqual(tau);
    }
  }, 30_000);

  it("⚠⚠ a CONCAVE fillet is refined too, which a convex-only bound misses", () => {
    /**
     * The `extrude-ell` profile has one reflex corner, at (12, 10). Its fillet
     * is a vertical cylinder of radius `r` centred at (14.5, 12.5) — the corner
     * plus `r` along the interior bisector — so every mesh point on it is
     * exactly `r` from that axis, and the check needs nothing from the mesher.
     *
     * ⚠⚠ **A concave arc GROWS as the section erodes**, from `r` at the middle
     * to `2r` at the flat faces, and a bigger radius sags MORE for the same
     * angular step. A sag bound that takes the widest arc to be `r` therefore
     * under-refines exactly the corner a convex-only intuition never looks at.
     * The rectangle test above cannot see it — every arc there is convex.
     */
    const loop = [v2(0, 0), v2(30, 0), v2(30, 10), v2(12, 10), v2(12, 28), v2(0, 28)];
    // ⚠ The last pair is the demanding one: a radius a third of the height, so
    // the concave arc grows to 8 at the flats while the rim stays at 4. A
    // gentler shape leaves enough headroom to hide an under-refined arc.
    /**
     * ⚠⚠ **The fourth number is the EXACT sample count, and it is part of the
     * case rather than a lower bound below.**
     *
     * The control here was `seen > 50` against actuals of **4,542 / 39,038 /
     * 7,122** — a margin of up to 780×. A bound that loose is not a control:
     * this fillet could have lost 99% of its samples and the test would still
     * have reported that it "actually sampled" the concave arc.
     *
     * ⚠ Pinned per case, because `seen` resets each time and one number cannot
     * describe three. Measured 2026-09-06, after an exact non-vacuity count of
     * 24 in `weldToSolid.test.ts` turned out to be a finding.
     */
    for (const [r, H, tau, expectSeen] of [
      [2.5, 12, 0.05, 4542],
      [2.5, 12, 0.005, 39038],
      [4, 10, 0.05, 7122],
    ] as const) {
      const cxy = { x: 12 + r, y: 10 + r };
      const mesh = filletMesh({ kind: "extrusion", loop, height: H }, r, tol(tau));
      if (!mesh.ok) throw new Error(mesh.refusal.key);
      const cx = cxy.x;
      const cy = cxy.y;
      let worst = 0;
      let seen = 0;
      for (const [a, b, c] of mesh.value.mesh.triangles) {
        const p = mesh.value.mesh.positions[a];
        const q = mesh.value.mesh.positions[b];
        const s2 = mesh.value.mesh.positions[c];
        const N = 5;
        for (let i = 0; i <= N; i++) {
          for (let j = 0; i + j <= N; j++) {
            const u = i / N;
            const v = j / N;
            const w = 1 - u - v;
            const x = p.x * u + q.x * v + s2.x * w;
            const y = p.y * u + q.y * v + s2.y * w;
            const z = p.z * u + q.z * v + s2.z * w;
            /**
             * ⚠⚠ **The whole height, not just the straight band.** The first
             * version of this test sampled only `z ∈ [r, H − r]`, where the
             * concave arc's radius is exactly `r` — and a mutant that assumes
             * the widest arc IS `r` survived it, because in that band the
             * assumption is true. The under-refinement is at the FLATS, where
             * erosion grows the arc toward `2r`.
             *
             * The cross-section at height `z` is the outline eroded by `d(z)`,
             * so the concave arc there is a circle of radius `r + d(z)` about
             * the SAME centre — still exact, still owing nothing to the mesher.
             */
            const inset = z < r ? r - Math.sqrt(Math.max(0, r * r - (r - z) ** 2))
              : z > H - r ? r - Math.sqrt(Math.max(0, r * r - (z - (H - r)) ** 2))
              : 0;
            const expected = r + inset;
            const d = Math.hypot(x - cx, y - cy);
            if (d > expected + tau + 1e-9) continue;
            seen += 1;
            worst = Math.max(worst, Math.abs(d - expected));
          }
        }
      }
      expect(seen, `the concave fillet must actually be sampled (r=${r}, tau=${tau})`).toBe(expectSeen);
      expect(worst, `concave fillet off by ${worst.toFixed(5)} against ${tau}`).toBeLessThanOrEqual(tau);
    }
  }, 30_000);

});

/**
 * ⚠⚠ **The mesh path had no way to say it fell short.**
 *
 * Draft's session found this from outside and named it precisely: their fillet
 * path reads `.ok`, `.refusal` and the mesh, and *there is no tolerance signal
 * on that path to ignore*. Not an unread flag — an absent one. Draft asked for a
 * mesh at a tolerance and could not learn whether it got one.
 */
describe("⚠ a fillet mesh says whether it is the mesh that was asked for", () => {
  const t = (tess: number) => {
    const x = tolerance(1e-12, tess);
    if (!x.ok) throw new Error("tolerance");
    return x.value;
  };

  it("an ordinary request converges and says so", () => {
    const m = filletMesh({ kind: "box", length: 10, width: 10, height: 10 }, 2, t(0.05));
    expect(m.ok).toBe(true);
    if (!m.ok) return;
    expect(m.value.withinTolerance).toBe(true);
  });

  /**
   * ⚠⚠ The case that was silent. `segmentsFor` stops at `MAX_SEGMENTS`, so a
   * large box at a fine tolerance comes back CAPPED — measured at 530,444
   * triangles, the same count the request one step coarser produces, because
   * the cap bound both. Two different requests, one answer, and before this
   * flag nothing distinguished them.
   */
  it("⚠⚠ a request the segment cap cannot honour comes back saying so", () => {
    const m = filletMesh({ kind: "box", length: 1000, width: 1000, height: 1000 }, 200, t(0.001));
    expect(m.ok).toBe(true);
    if (!m.ok) return;
    expect(m.value.withinTolerance, "capped by MAX_SEGMENTS, and must admit it").toBe(false);
    expect(m.value.mesh.triangles.length).toBeGreaterThan(0);
    /**
     * ⚠⚠⚠ **60 s, and the cost was measured as irreducible BEFORE the limit was
     * raised — which is the whole difference from the mistake this replaces.**
     *
     * Measured in the 2026-09-17 margin census: **12,790 ms in-suite against a
     * 20,000 ms limit, 1.56x**, the second-thinnest in the suite, where a
     * margin of 2.5x was measured to fail at 3x oversubscription.
     *
     * ⚠ It cannot be made cheaper. This test asks for a mesh the segment cap
     * cannot honour, and "capped" MEANS `n = MAX_SEGMENTS = 256`, which fixes
     * the mesh at `8·256² + 24·256 + 12` = 530,444 triangles by definition. A
     * smaller box does not help: the count depends only on `n`, which is pinned
     * by the sibling test. There is no configuration that is both capped and
     * cheap.
     *
     * ⚠⚠ Contrast with the box matrix twenty lines up, where raising the limit
     * WAS the wrong answer — 12 of its 25 configurations emitted a
     * byte-identical mesh, and grouping took it from 37 s to 11 s. The rule is
     * not "never raise a limit"; it is **profile first, and raise only what the
     * profile says cannot be cut.** 60 s is 4.7x on the in-suite figure and
     * matches what the heavy tests in this file already carry.
     */
  }, 60_000);

  /**
   * ⚠⚠ A refusal rather than a flag, because the alternative is not a coarse
   * mesh — it is no process. Measured before the cap: 4,878,080 triangles at
   * τ=1e-5, and at 1e-6 node died with `Ineffective mark-compacts near heap
   * limit`. Nothing can report an OOM.
   */
  it("⚠⚠ a request that would exhaust memory refuses instead", () => {
    const m = filletMesh({ kind: "cylinder", radius: 10, height: 20 }, 2, t(1e-5));
    expect(m.ok).toBe(false);
    if (m.ok) return;
    expect(m.refusal.key).toBe("geometry.refuse.filletMeshTooLarge");
  }, 20_000);

  /**
   * ⚠⚠ **And it must refuse BEFORE building, which is a different assertion
   * from refusing at all.**
   *
   * The revolve path checked `mesh.triangles.length` once the mesh existed.
   * That refuses correctly right up to the point where building the thing is
   * what exhausts the heap — measured on a filleted cone:
   *
   *     τ=1e-5   refused, after reaching a 535 MB heap
   *     τ=5e-6   refused, after reaching 1007 MB
   *     τ=1e-6   ⚠⚠ dead — Ineffective mark-compacts near heap limit
   *
   * ⚠ **The test above passes in every one of those rows**, including the last
   * one had the process survived to report it. "It refuses" and "it refuses
   * without allocating" are not the same property, and only the second one
   * holds on a machine with less room than this one.
   *
   * ⚠⚠ I had already fixed exactly this on the extrusion path and left it here.
   * Time is the assertion because time is the observable: 1403 ms before,
   * under 5 ms after.
   */
  it("⚠⚠ and refuses without building it first, which is a different property", () => {
    const started = Date.now();
    const m = filletMesh({ kind: "cone", radius: 10, topRadius: 4, height: 20 }, 1, t(1e-6));
    expect(m.ok).toBe(false);
    if (m.ok) return;
    expect(m.refusal.key).toBe("geometry.refuse.filletMeshTooLarge");
    expect(Date.now() - started, "refused only after allocating the mesh").toBeLessThan(1000);
  }, 20_000);
});

/**
 * ⚠⚠ **The other cap site — and it had no test, which a mutant proved.**
 *
 * There are two size checks by design: the revolve path measures each pass, and
 * the segment-count path (box and extrusion) predicts before building. The test
 * above uses a CYLINDER, which takes the revolve path — so the mutant that
 * removed *this* check survived the whole suite. A guard whose test exercises a
 * different guard is a guard with no test.
 *
 * ⚠ Finding that also found a real defect: this check originally measured
 * `mesh.triangles.length` AFTER the mesh was built, which cannot work — building
 * it is what exhausts the heap. A 1024-gon refused correctly and a 4096-gon
 * killed node, past the same cap. It now refuses in 26 ms rather than dying.
 */
describe("⚠ the segment-count mesh path refuses before it allocates", () => {
  const ring = (n: number, R: number) =>
    Array.from({ length: n }, (_, i) => {
      const a = (2 * Math.PI * i) / n;
      return v2(R * Math.cos(a), R * Math.sin(a));
    });
  const fine = () => {
    const t = tolerance(1e-12, 1e-4);
    if (!t.ok) throw new Error("tolerance");
    return t.value;
  };

  it("a 1024-sided extrusion at a fine tolerance refuses by name", () => {
    const m = filletMesh({ kind: "extrusion", loop: ring(1024, 100), height: 50 }, 5, fine());
    expect(m.ok).toBe(false);
    if (m.ok) return;
    expect(m.refusal.key).toBe("geometry.refuse.filletMeshTooLarge");
  }, 20_000);

  /**
   * ⚠⚠ The one that used to kill the process. It must refuse QUICKLY — a check
   * that runs after the allocation is not a check, and the way that shows up is
   * as time spent building the thing it was meant to prevent.
   */
  it("⚠⚠ a 16384-sided extrusion refuses rather than exhausting memory", () => {
    const started = Date.now();
    const m = filletMesh({ kind: "extrusion", loop: ring(16384, 100), height: 50 }, 5, fine());
    expect(m.ok).toBe(false);
    if (m.ok) return;
    expect(m.refusal.key).toBe("geometry.refuse.filletMeshTooLarge");
    // ⚠ Under a second. Before the fix this never returned at all.
    expect(Date.now() - started, "refused only after building it").toBeLessThan(5000);
  }, 20_000);
});

/**
 * ⚠⚠ **A guard was DELETED on the strength of a measurement that depends on
 * another constant, and nothing recorded the dependency.**
 *
 * `capped()` used to check the mesh size on the box and extrusion paths. It was
 * removed as unreachable, on this measurement: *"across 36 combinations of size,
 * fillet fraction and tolerance the largest box mesh is 530,444 triangles
 * against a cap of 1,000,000."*
 *
 * That is true — **and only because `MAX_SEGMENTS` is 256.** Sweeping it:
 *
 *     MAX_SEGMENTS   largest box mesh
 *            128         134,156
 *            256         530,444   ← today
 *            512       2,109,452   ⚠⚠ over the cap, and nothing would refuse
 *           1024       8,413,196
 *
 * So doubling `MAX_SEGMENTS` — a change anyone might make to chase a finer
 * tolerance, and one this repository's own measurements *support*, since 512
 * meets a tolerance 256 misses — **silently removes the box path's only bound
 * on memory.**
 *
 * ⚠ This is the third relationship-between-constants found here, after
 * `MAX_TRIANGLES` sitting 10× below `MAX_MESH_TRIANGLES` and Draft's area
 * epsilon matched to their solid one. Draft named the pattern first:
 * **consistency with a number that is not the same number.** The version here
 * is worse, because the coupling is not even visible — one constant's value is
 * load-bearing for another constant's *absence*.
 */
describe("⚠⚠ the box path's size bound is MAX_SEGMENTS, and that is now asserted", () => {
  /**
   * ⚠⚠ **A matrix, not a case — because the failure is not "the largest mesh"
   * but "any mesh over the cap", and the two have different worst cases.**
   *
   * Draft's session reproduced this from their installed copy and found the
   * exposure one notch worse than I had stated. At `MAX_SEGMENTS = 512`:
   *
   *     1000³, r=100, τ=5e-4    ->  1,616,396 triangles, withinTolerance: TRUE
   *     1000×800×60, r=25, τ=1e-4 -> 2,012,012 triangles, withinTolerance: TRUE
   *
   * ⚠ So the failure mode is **not** an oversized mesh carrying a warning. It is
   * an oversized mesh reported as a **clean success** — twice the cap, no
   * refusal, and `withinTolerance` saying the request was honoured. Both are
   * true, and that is the problem: the segment count *was* sufficient for the
   * tolerance, so the flag is not lying. Nothing in the result describes size.
   *
   * ⚠⚠ A single extreme case would have missed it. The largest mesh this path
   * can produce comes from a tolerance so fine that `segmentsSuffice` returns
   * false — so testing only the extreme finds the one configuration where the
   * flag *does* warn you.
   */
  const BOXES: [number, number, number, number][] = [
    [1e6, 1e6, 1e6, 1e5],
    [1000, 1000, 1000, 100],
    [1000, 800, 60, 25],
    [40, 30, 20, 4],
    [100, 80, 6, 2.5],
  ];
  const FINE = [1e-3, 5e-4, 2e-4, 1e-4, 1e-9];

  /**
   * ⚠⚠ **The full matrix runs at pre-push, not in the inner loop.**
   *
   * This test and `test/step/boundaryLimited.test.ts` were **30.6 s of a 41.5 s
   * suite — 74% of every run for 2.9% of the tests.** Profiling found no waste:
   * the cost spreads evenly across tolerances, and at `1e-9` all five boxes
   * converge to ~950 ms each **because every one is hitting the cap this test
   * exists to assert.** The slowness IS the assertion, so this is relocation
   * rather than optimisation.
   *
   * ⚠ `tools/gate.mjs` sets `KERNEL_FULL=1` and the pre-push hook runs the gate,
   * so the matrix is proved on every push. An env flag nothing reliably sets
   * would be deletion with a comment on it.
   */
  const FULL = process.env.KERNEL_FULL === "1";
  const WHY = "full matrix runs at pre-push via npm run gate, unless the hook is bypassed — KERNEL_FULL=1 npm test to run it here";

  /**
   * ⚠⚠ **What this does NOT cover:** one box at one tolerance. It cannot see a
   * different box configuration crossing the cap, a coarser tolerance
   * regressing, or the matrix's own shape changing. **It is a tripwire, not the
   * bound.** The largest box at the finest tolerance is chosen because it is the
   * configuration nearest the cap.
   */
  it("SENTINEL — the largest box at 1e-9 stays under the million-triangle cap", () => {
    const t = tolerance(1e-12, 1e-9);
    if (!t.ok) throw new Error("tolerance");
    const m = filletMesh({ kind: "box", length: 1e6, width: 1e6, height: 1e6 }, 1e5, t.value);
    if (!m.ok) throw new Error(m.refusal.key);
    expect(m.value.mesh.triangles.length).toBeLessThanOrEqual(1_000_000);
  }, 30_000);

  it.skipIf(!FULL)(`no box configuration produces a mesh over MAX_MESH_TRIANGLES [${WHY}]`, () => {
    const CAP = 1_000_000;
    const predicted = (n: number) => 8 * n * n + 24 * n + 12;

    /**
     * ⚠⚠⚠ **Grouped by segment count, because 12 of the 25 configurations
     * produce the IDENTICAL mesh and building it 12 times measures one number
     * 12 times.**
     *
     * Profiled 2026-09-17, per configuration: twelve of them emit exactly
     * 530,444 triangles — `8·256² + 24·256 + 12`, the count at
     * `MAX_SEGMENTS` — and those twelve cost **30 of the test's 37 seconds**.
     * The matrix reaches only **10 distinct** values of `n` across its 25
     * configurations.
     *
     * ⚠⚠ An earlier note here said *"profiling found no waste: the cost spreads
     * evenly across tolerances, and at 1e-9 all five boxes converge ... the
     * slowness IS the assertion."* That was wrong, and wrong in an instructive
     * way: it profiled along the TOLERANCE axis and concluded the saturation
     * was a property of `τ = 1e-9`. Saturation is a property of `r/τ`, so a
     * large enough radius saturates at a coarse tolerance too — which is why
     * seven configurations outside the `1e-9` column are also at the cap.
     *
     * ⚠ **What is asserted has not been narrowed.** Every one of the 25
     * configurations is still checked against the cap, by its own `n` through
     * the formula; and the formula is still pinned against the real mesher at
     * every distinct `n` the matrix reaches, which is strictly more pinning than
     * the neighbouring test's four hand-written pairs. What is gone is only the
     * rebuilding of a mesh already built.
     *
     * ⚠⚠ `segmentsFor` is imported from the mesher rather than re-derived here.
     * A local copy of that loop would agree with it exactly until one of the two
     * changed, and then this test would be asserting the cap for segment counts
     * the mesher does not use.
     */
    const over: string[] = [];
    const distinct = new Map<number, { L: number; W: number; H: number; r: number; tess: number }>();
    let configurations = 0;
    for (const [L, W, H, r] of BOXES) {
      for (const tess of FINE) {
        const t = tolerance(1e-12, tess);
        if (!t.ok) throw new Error("tolerance");
        configurations++;
        const n = segmentsFor(r, t.value);
        if (predicted(n) > CAP) {
          over.push(`${L}×${W}×${H} r=${r} τ=${tess}: n=${n} predicts ${predicted(n)}`);
        }
        if (!distinct.has(n)) distinct.set(n, { L, W, H, r, tess });
      }
    }
    /**
     * ⚠ Asserted against the cap rather than pinned to a count, because what
     * matters is the RELATIONSHIP. The box path has no size check of its own —
     * it was deleted as unreachable — and `MAX_SEGMENTS = 256` is the only
     * thing making that true. If this ever fails, the check is needed back
     * BEFORE the change that broke it can land.
     */
    expect(over, over.join("; ")).toEqual([]);

    // ⚠ The formula is only a proxy while it agrees with the mesher, so every
    // distinct n the matrix reaches is built for real and compared.
    const mispredicted: string[] = [];
    for (const [n, c] of distinct) {
      const t = tolerance(1e-12, c.tess);
      if (!t.ok) throw new Error("tolerance");
      const m = filletMesh({ kind: "box", length: c.L, width: c.W, height: c.H }, c.r, t.value);
      if (!m.ok) continue;
      const got = m.value.mesh.triangles.length;
      if (got !== predicted(n)) {
        mispredicted.push(`${c.L}×${c.W}×${c.H} r=${c.r} τ=${c.tess}: n=${n} predicts ${predicted(n)}, emits ${got}`);
      }
      if (got > CAP) {
        mispredicted.push(`${c.L}×${c.W}×${c.H} r=${c.r} τ=${c.tess}: ${got} triangles, within=${m.value.withinTolerance}`);
      }
    }
    expect(mispredicted, mispredicted.join("; ")).toEqual([]);

    // ⚠⚠ Vacuity, both ways: the whole matrix was walked, and the grouping did
    // not collapse it to one case. If either number moves, the saving above is
    // no longer the saving described.
    expect(configurations, "the whole matrix must be walked").toBe(BOXES.length * FINE.length);
    expect(distinct.size, "the grouping must not collapse the matrix").toBeGreaterThan(5);
  }, 60_000);

  /**
   * ⚠⚠ **And now it holds at any `MAX_SEGMENTS`, because the box path predicts
   * its own size — which is what actually closes the coupling.**
   *
   * The guard is `8n² + 24n + 12`, an exact count of what `boxMesh` emits. If
   * the construction changes and the formula does not, the guard silently
   * mispredicts — so the formula is pinned against the real mesh here rather
   * than trusted.
   *
   * ⚠ It depends only on `n`, not on the box's dimensions: the eight corner
   * octants and twelve edge runs scale with `n`, and the six flat faces are
   * single quads however large the box is. Both are checked, because "the
   * formula is right for one box" and "the formula does not need the box" are
   * different claims and the second is the one being relied on.
   */
  it("⚠⚠ the predicted box triangle count is exactly what boxMesh emits", () => {
    const cases: [number, number][] = [
      [0.5, 15],
      [0.05, 45],
      [0.005, 142],
      [1e-9, 256],
    ];
    for (const [tess, n] of cases) {
      const t = tolerance(1e-12, tess);
      if (!t.ok) throw new Error("tolerance");
      const expected = 8 * n * n + 24 * n + 12;
      // ⚠ Three very different boxes, same radius-to-tolerance ratio. If the
      // count depended on dimensions these would differ and the guard would be
      // predicting one box's size for another's.
      for (const [L, W, H] of [
        [1000, 800, 600],
        [400, 400, 400],
        [2000, 900, 700],
      ]) {
        const m = filletMesh({ kind: "box", length: L, width: W, height: H }, 100, t.value);
        expect(m.ok, m.ok ? "" : m.refusal.key).toBe(true);
        if (!m.ok) return;
        expect(
          m.value.mesh.triangles.length,
          `${L}×${W}×${H} at τ=${tess} (n=${n})`,
        ).toBe(expected);
      }
    }
  }, 60_000);
});
