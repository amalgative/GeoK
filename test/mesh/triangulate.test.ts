import { describe, expect, it } from "vitest";

import { triangulate } from "../../src/mesh/triangulate";
import { v2, type Vec2 } from "../../src/core/vec";

/**
 * Polygon triangulation — the last step of meshing a face (T6).
 *
 * ⚠ **This file exists because a mutation pass found the winding normalisation
 * untested.** Removing it broke nothing, for the honest reason that the
 * exporter behind the fixtures writes inner bounds already wound against their
 * outer one — so every fixture in the
 * suite agreed with the guard and none of them exercised it. A guard that only
 * ever sees input it was not written for is a guard nobody is testing, and the
 * first file from a different preprocessor would find out what it does.
 */

const square = (x: number, y: number, size: number): Vec2[] => [
  v2(x, y),
  v2(x + size, y),
  v2(x + size, y + size),
  v2(x, y + size),
];

/** Twice the area a triangulation covers, from its own triangles. */
function areaOf(vertices: readonly Vec2[], triangles: readonly (readonly [number, number, number])[]): number {
  let total = 0;
  for (const [a, b, c] of triangles) {
    total +=
      ((vertices[b].x - vertices[a].x) * (vertices[c].y - vertices[a].y) -
        (vertices[b].y - vertices[a].y) * (vertices[c].x - vertices[a].x)) /
      2;
  }
  return total;
}

describe("triangulating a face", () => {
  it("covers a simple polygon exactly once", () => {
    const outer = square(0, 0, 10);
    const result = triangulate(outer, []);
    if (!result.ok) throw new Error(result.refusal.key);
    expect(result.value.length).toBe(2);
    expect(areaOf(outer, result.value)).toBeCloseTo(100, 9);
  });

  for (const [name, hole] of [
    ["wound against the outer boundary, as a STEP writer emits it", square(3, 3, 4).slice().reverse()],
    ["wound WITH the outer boundary, which a reader must not trust", square(3, 3, 4)],
  ] as const) {
    it(`leaves a hole ${name}`, () => {
      // ⚠ The area is the assertion, not the triangle count. A hole whose
      // winding was taken on trust produces a triangulation that covers the
      // hole as well — the same number of triangles, all of them plausible, and
      // a plate with a bolt hole that arrives solid.
      const outer = square(0, 0, 10);
      const vertices = [...outer, ...hole];
      const result = triangulate(outer, [hole]);
      if (!result.ok) throw new Error(result.refusal.key);
      expect(areaOf(vertices, result.value)).toBeCloseTo(100 - 16, 9);
      for (const [a, b, c] of result.value) {
        for (const i of [a, b, c]) expect(i).toBeLessThan(vertices.length);
      }
    });
  }

  it("accepts an outer boundary wound either way", () => {
    // Orientation flags again: STEP states a bound's orientation separately from the
    // loop's own winding, so a reader that assumed one would triangulate half
    // the faces inside out.
    const outer = square(0, 0, 10);
    const forwards = triangulate(outer, []);
    const backwards = triangulate([...outer].reverse(), []);
    if (!forwards.ok || !backwards.ok) throw new Error("both must triangulate");
    expect(areaOf(outer, forwards.value)).toBeCloseTo(100, 9);
    expect(areaOf([...outer].reverse(), backwards.value)).toBeCloseTo(100, 9);
  });

  it("leaves several holes, bridged one after another", () => {
    // Three holes is where bridging stops being a single special case: each
    // bridge is cut into a ring that already contains the previous one.
    const outer = square(0, 0, 30);
    const holes = [square(3, 3, 4), square(13, 13, 4), square(23, 3, 4)].map((h) =>
      h.slice().reverse(),
    );
    const vertices = [outer, ...holes].flat();
    const result = triangulate(outer, holes);
    if (!result.ok) throw new Error(result.refusal.key);
    expect(areaOf(vertices, result.value)).toBeCloseTo(900 - 3 * 16, 9);
  });

  it("produces triangles shaped like the region, not fans across it", () => {
    // The property the circumradius metric buys, asserted rather than assumed:
    // a long strip with many collinear points along its two long sides must not
    // be fanned from a corner. See `earClip` for what that cost.
    const points: Vec2[] = [];
    for (let i = 0; i <= 40; i++) points.push(v2(i / 4, 0));
    for (let i = 40; i >= 0; i--) points.push(v2(i / 4, 1));
    const result = triangulate(points, []);
    if (!result.ok) throw new Error(result.refusal.key);
    expect(areaOf(points, result.value)).toBeCloseTo(10, 9);

    let longest = 0;
    for (const [a, b, c] of result.value) {
      for (const [i, j] of [[a, b], [b, c], [c, a]] as const) {
        longest = Math.max(longest, Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y));
      }
    }
    // A fan from one end would reach the far end: about 10. A strip cannot
    // exceed the diagonal of one cell, which is a little over 1.
    expect(longest).toBeLessThan(1.5);
  });
});

describe("⚠⚠⚠ the two ring shapes real files actually fail on", () => {
  /**
   * Measured 2026-09-19 by instrumenting this function and importing 31 STEP
   * files from four writers. `polygonNotSimple` was the largest remaining
   * refusal — 20 faces in 3 files — and it is **two different defects**, not
   * one.
   *
   * ⚠⚠ I had written down a hypothesis: that these were faces running onto a
   * pole or along a seam, where the boundary degenerates to a line in
   * parameter space, which `src/step/face.ts` already documents for the cone.
   * **That was right for three of them and wrong for the other fifteen.**
   *
   * ⚠ These rings are reproduced from the measurements rather than kept as
   * files. The originals live outside this repository — readable on one
   * machine, invisible to the gate, and under licence terms nobody here has
   * read. A ring is the whole input to this function, so a fixture that is a
   * ring loses nothing.
   */

  it("⚠⚠⚠ a ring that touches itself at exactly ONE point", () => {
    /**
     * Fifteen of the twenty. Every failing ring in `Schenkel.stp`
     * reported `repeatedPoints=1` — the boundary visits one parameter point
     * twice and is otherwise distinct. Shape taken from the real ring:
     *
     *     (0, 44.529) (0, 23.228) (0.589, 23.228) … (0, 44.529) …
     *
     * ⚠⚠⚠ **These are SCALED parameters, not raw ones** — `src/step/face.ts`
     * multiplies the ring by the surface metric before triangulating, and this
     * fixture is taken from what the triangulator actually receives. That
     * scaling is what fooled two successive readings of mine: a `v` of 44.5 is
     * a raw `v` of π/2 times a 28 mm metric, not a parameter out of domain.
     *
     * ⚠⚠ Measured at the call site, where the surface is in scope: these rings
     * are **spherical caps spanning exactly 2π of longitude and closing on the
     * pole**, `v = π/2` to four decimal places. The parameters are entirely in
     * domain. At the pole every longitude is the same 3D point, so the ring's
     * top edge is a degenerate LINE and no ear exists along it — which is
     * precisely the cone-rim case `face.ts` already documents.
     *
     * So `polygonNotSimple` is true about the parameters and false about the
     * geometry. The fix belongs in the STEP face path, which has
     * `degenerateBounds` and `seamsOf` available and does not use them — not in
     * this function. This test pins the input as it arrives today.
     */
    const pinch: Vec2[] = [
      v2(0, 44.529437),
      v2(0, 23.227922),
      v2(0.589049, 23.227922),
      v2(1.178097, 23.227922),
      v2(1.767146, 23.227922),
      v2(2.356194, 23.227922),
      v2(0, 44.529437), // ⚠ the same point again
      v2(0.471579, 44.455917),
      v2(0.936482, 44.246477),
      v2(1.295951, 44.003575),
      v2(1.630515, 43.727139),
      v2(1.998544, 43.383709),
    ];
    const seen = new Map<string, number>();
    for (const p of pinch) seen.set(`${p.x},${p.y}`, (seen.get(`${p.x},${p.y}`) ?? 0) + 1);
    const repeats = [...seen.values()].filter((n) => n > 1).length;
    expect(repeats, "the fixture stopped being a pinch").toBe(1);

    const result = triangulate(pinch, []);
    // ⚠ PINNED AS REFUSING. This is the known-wrong behaviour, recorded so
    // that the day it changes, this test says so instead of staying quiet.
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal.key).toBe("geometry.refuse.polygonNotSimple");
  });

  it("⚠⚠ a ring with a collinear run and a jump — the seam case", () => {
    /**
     * The other three, from `screw.step` and `CAP_50SGV_8_10.stp`, both
     * toroidal surfaces. These have **no repeated point at all**: what they
     * have is a long run at constant `v` — ten points at `v = -104.7998`,
     * every triangle across them of zero area — followed by a discontinuous
     * jump in `u` from 6.5 to 20.6.
     *
     * ⚠ This IS the shape `face.ts` describes for the cone rim, and it is the
     * three faces my hypothesis was right about.
     */
    const seam: Vec2[] = [
      v2(0, -100.2717),
      v2(0, -104.7998),
      v2(0.8131, -104.7998),
      v2(1.6262, -104.7998),
      v2(2.4393, -104.7998),
      v2(3.2523, -104.7998),
      v2(4.0654, -104.7998),
      v2(4.8785, -104.7998),
      v2(5.6916, -104.7998),
      v2(6.5047, -104.7998),
      v2(20.5709, -85.5253), // ⚠ the jump
      v2(20.3598, -87.8189),
      v2(19.9466, -90.0192),
      v2(18.845, -92.0414),
      v2(17.3418, -92.8712),
      v2(14.1373, -93.2634),
    ];
    const distinct = new Set(seam.map((p) => `${p.x},${p.y}`)).size;
    expect(distinct, "this fixture must have NO repeated point").toBe(seam.length);

    const result = triangulate(seam, []);
    // ⚠ Also pinned as refusing, and for a different reason from the one above.
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal.key).toBe("geometry.refuse.polygonNotSimple");
  });

  it("⚠ and the two are distinguishable, which is why they are separate tests", () => {
    // A fix for one need not fix the other, and a fix that claims both should
    // have to say so here.
    const pinched = [v2(0, 0), v2(2, 0), v2(1, 1), v2(0, 0), v2(-1, 1), v2(-2, 0)];
    const repeats = pinched.filter(
      (p, i) => pinched.findIndex((q) => q.x === p.x && q.y === p.y) !== i,
    ).length;
    expect(repeats).toBe(1);
    // The seam shape has none, by construction, asserted in its own test.
  });
});
