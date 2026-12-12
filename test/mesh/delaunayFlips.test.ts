import { describe, expect, it } from "vitest";

import { v2 } from "../../src/core/vec";
import {
  circumcentre,
  delaunayFlips,
  inCircle,
  refineByCircumcentres,
  shapeQuality,
  turn,
} from "../../src/mesh/triangulate";

/**
 * ⚠⚠⚠ **The flip pass, tested on cases where the right answer is known by
 * hand** — because it was written to fix a measured defect, and a measurement
 * that improves is not evidence the mechanism is the one you think.
 *
 * The motivating defect: `triangulate`'s ear clipper emits a triangulation of a
 * trimmed cone face that is **98% slivers with one exactly degenerate
 * triangle**, and refinement cannot repair it — bisecting a sliver's longest
 * edge yields two smaller slivers.
 */
describe("⚠⚠ Delaunay edge flips", () => {
  /**
   * A convex quad cut so that one half is a sliver.
   *
   * ⚠⚠ **NOT a rectangle**, which was this fixture's first form and could not
   * distinguish anything: **a rectangle's four corners are cocircular**, so
   * neither diagonal is preferred, no flip is indicated, and the test failed
   * against correct code. The fixture was wrong, not the implementation.
   *
   * Here `B` sags just below the line `A–C`, so cutting on `A–C` makes `A B C` a
   * sliver with an enormous circumcircle that swallows `D`. Cutting on `B–D`
   * gives two honest triangles.
   */
  const thin = () => ({
    points: [v2(0, 0), v2(1, -0.1), v2(2, 0), v2(1, 3)],
    tris: [
      [0, 1, 2],
      [0, 2, 3],
    ] as [number, number, number][],
    // The four sides are the boundary; only the diagonal 0-2 is free.
    boundary: new Set(["0,1", "1,2", "2,3", "0,3"]),
  });

  it("⚠⚠ flips a diagonal that makes slivers, and the area is unchanged", () => {
    const { points, tris, boundary } = thin();
    const out = delaunayFlips(points, tris, boundary);
    const area = (t: readonly [number, number, number]) => {
      const [a, b, c] = t.map((i) => points[i]);
      return Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2;
    };
    const before = tris.reduce((s, t) => s + area(t), 0);
    const after = out.reduce((s, t) => s + area(t), 0);
    // ⚠⚠ A flip re-cuts a quadrilateral along its other diagonal, so it CANNOT
    // change the covered area. This is the property that makes it safe on a
    // trimmed region, and it is exact, not approximate.
    expect(after).toBeCloseTo(before, 12);
    expect(out).toHaveLength(2);
    // ⚠ The diagonal must have moved: 0-2 gone, 1-3 present.
    const edges = new Set(out.flatMap((t) => [`${t[0]},${t[1]}`, `${t[1]},${t[2]}`, `${t[2]},${t[0]}`].map((e) => {
      const [a, b] = e.split(",").map(Number);
      return a < b ? `${a},${b}` : `${b},${a}`;
    })));
    expect(edges.has("1,3"), "the short diagonal must now be used").toBe(true);
    expect(edges.has("0,2"), "the long diagonal must be gone").toBe(false);
  });

  /**
   * ⚠⚠⚠ **Winding, and this test exists because the absence of it shipped a bug.**
   *
   * `delaunayFlips` derived the shared edge's endpoints from the SORTED key
   * rather than from the direction the first triangle traverses it, so roughly
   * half of all flips came out wound backwards. **No test here could see it:**
   * every area measurement in this repository uses `|u × v| / 2`, which is
   * orientation-blind, and the trimmed-face tests measure area.
   *
   * It was caught by a signed VOLUME over the STEP corpus — `g.step` kept a
   * bit-identical surface area of 6122.670421 while its volume went 13302 to
   * 3446, which is triangles cancelling rather than adding.
   *
   * ⚠ The invariant asserted here is the local one the volume was detecting:
   * **in a consistently wound mesh every interior edge is traversed in opposite
   * directions by the two triangles sharing it.** That is checkable without a
   * closed surface, which is what makes it a usable unit test.
   */
  it("⚠⚠⚠ flipping preserves winding — every shared edge stays anti-parallel", () => {
    // A square sampled on its boundary and fanned from one corner — dense
    // outline, no interior points, consistently wound by construction.
    const N = 8;
    const pts: ReturnType<typeof v2>[] = [];
    for (let i = 0; i < N; i++) pts.push(v2((i * 10) / N, 0));
    for (let i = 0; i < N; i++) pts.push(v2(10, (i * 10) / N));
    for (let i = N; i > 0; i--) pts.push(v2((i * 10) / N, 10));
    for (let i = N; i > 0; i--) pts.push(v2(0, (i * 10) / N));
    const ring = pts.length;
    const tris: [number, number, number][] = [];
    for (let i = 1; i + 1 < ring; i++) tris.push([0, i, i + 1]);
    const constrained = new Set<string>();
    for (let i = 0; i < ring; i++) {
      const a = i;
      const b = (i + 1) % ring;
      constrained.add(a < b ? `${a},${b}` : `${b},${a}`);
    }
    const directed = (ts: readonly (readonly [number, number, number])[]) => {
      const seen = new Map<string, number>();
      for (const t of ts) {
        for (const [x, y] of [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]] as const) {
          const k = x < y ? `${x},${y}` : `${y},${x}`;
          seen.set(k, (seen.get(k) ?? 0) + (x < y ? 1 : -1));
        }
      }
      return seen;
    };
    // ⚠ The fan is consistently wound to begin with, or this proves nothing.
    for (const [k, net] of directed(tris)) {
      expect(Math.abs(net), `input edge ${k} is already inconsistent`).toBeLessThanOrEqual(1);
    }
    const out = delaunayFlips(pts, tris, constrained);
    let interior = 0;
    for (const [k, net] of directed(out)) {
      /**
       * ⚠ `net` is +1 for a boundary edge used once, and 0 for an interior edge
       * used once each way. A value of ±2 is an edge both of whose triangles
       * traverse it the same way — exactly the defect, and the thing a volume
       * sees as cancellation.
       */
      expect(Math.abs(net), `edge ${k} is traversed the same way by both triangles`).toBeLessThanOrEqual(1);
      if (net === 0) interior++;
    }
    // ⚠ Vacuity: there must BE interior edges, or nothing was checked. A fan of
    // a strip has plenty.
    expect(interior, "no interior edges were checked").toBeGreaterThan(5);
  });

  it("⚠⚠ refuses to flip a CONSTRAINED edge, even when Delaunay wants to", () => {
    const { points, tris } = thin();
    // Same geometry, but the diagonal is declared part of the trim.
    const out = delaunayFlips(points, tris, new Set(["0,1", "1,2", "2,3", "0,3", "0,2"]));
    expect(out.map((t) => [...t].sort((a, b) => a - b).join(","))).toEqual(["0,1,2", "0,2,3"]);
  });

  it("⚠⚠ leaves a COCIRCULAR quad alone — either cut is Delaunay", () => {
    // ⚠ A square's corners lie on one circle, so the in-circle determinant is
    // zero and neither diagonal wins. Kept deliberately: it is the degenerate
    // case, and it is also the case that made the first version of the sliver
    // fixture above unable to distinguish anything.
    const points = [v2(0, 0), v2(1, 0), v2(1, 1), v2(0, 1)];
    const tris: [number, number, number][] = [
      [0, 1, 2],
      [0, 2, 3],
    ];
    const out = delaunayFlips(points, tris, new Set(["0,1", "1,2", "2,3", "0,3"]));
    expect(out).toEqual(tris);
  });

  /**
   * ⚠⚠⚠ **REFUTED, and the refutation is the fixture below this one.**
   *
   * This test used to be the whole justification for `delaunayFlips` having no
   * convexity guard: the guard was written, measured never to decide anything,
   * and removed, on the theorem that for two triangles sharing an edge the quad
   * is non-convex EXACTLY when the flip is not Delaunay-indicated.
   *
   * ⚠⚠ The theorem is true and the sweep was honest; **the sweep could not
   * generate the case that breaks it.** Every quad it makes has all four points
   * at one scale, jittered together. The configuration that actually arises is
   * three points collapsed onto each other at 1e-12 and a fourth at O(1) — a
   * magnitude ratio of 1e12 *within one quad* — and there the determinant is
   * noise. Kept, and kept passing, because it still says something true about
   * the ordinary regime; it is no longer load-bearing, and the guard is back.
   *
   * ⚠ Swept over three regimes deliberately, because the one that would break it
   * is degeneracy, not ordinary position: a 1e-13 sliver band is the shape the
   * ear clipper actually emits, and 1e6 coordinates are what a STEP file in
   * millimetres looks like.
   */
  it("⚠⚠ non-convex implies the flip is not Delaunay-indicated, at ONE scale", () => {
    let seed = 20260918;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    let nonConvex = 0;
    const violations: string[] = [];
    for (const [jitter, scale] of [[1, 1], [1e-9, 1], [1e-9, 1e6]]) {
      for (let i = 0; i < 40_000; i++) {
        const P = [0, 1, 2, 3].map(() =>
          v2((rnd() * 10 - 5) * scale, (rnd() * jitter - jitter / 2) * scale),
        );
        const [a, b, c, d] = [0, 1, 2, 3];
        const s3 = turn(P[a], P[b], P[c]);
        const s4 = turn(P[a], P[b], P[d]);
        // Not a valid shared-edge pair: the two triangles would overlap.
        if (!(s3 * s4 < 0)) continue;
        const s1 = turn(P[c], P[d], P[a]);
        const s2 = turn(P[c], P[d], P[b]);
        if (s1 * s2 < 0) continue; // convex; the flip is legal either way
        nonConvex++;
        const ccw = s3 > 0 ? [a, b, c] : [b, a, c];
        if (inCircle(P[ccw[0]], P[ccw[1]], P[ccw[2]], P[d])) {
          violations.push(`jitter=${jitter} scale=${scale} i=${i}`);
        }
      }
    }
    // ⚠ Vacuity: the sweep must actually have produced non-convex quads.
    expect(nonConvex, "no non-convex configuration was generated").toBeGreaterThan(10_000);
    expect(violations.slice(0, 3), `${violations.length} non-convex quads wanted a flip`).toEqual([]);
  });

  /**
   * ⚠⚠⚠ **The quad that refutes the test above — taken off the STEP path, not
   * invented.**
   *
   * Captured from `i.step` at τ = 0.005 while circumcentre refinement was
   * running on a NURBS face, at the moment the flip pass produced its first
   * inverted triangle. Three of the four points have collapsed onto each other
   * at 1e-12 and the fourth is at O(1): a magnitude ratio of 1e12 inside one
   * quad, which the random sweep above scales away by construction.
   *
   * ⚠⚠ **Every premise holds and the conclusion fails.** The two triangles are a
   * valid shared-edge pair (their opposite vertices are on opposite sides of the
   * shared edge), the quad is non-convex by the classical diagonals-cross test,
   * and `inCircle` says to flip anyway. Without the guard that flip inverts one
   * of the two triangles, which is an OVERLAP — and an overlapping triangulation
   * breaks the premise `insertInteriorPoints` rests on, which is how three
   * distinct vertices ended up carrying bit-identical coordinates and producing
   * a NaN shape quality.
   *
   * ⚠ Pinned as a CASE rather than as a random sweep, because a refutation is a
   * single object and the sweep already demonstrated that random generation does
   * not find it. See `a-failing-new-test-may-be-the-test`: this one was checked
   * against the live path before being believed.
   */
  it("⚠⚠⚠ a non-convex quad CAN be Delaunay-indicated, and the flip is refused anyway", () => {
    const points = [
      v2(3.2149085936535574e-12, 2.1432723957690384e-12),
      v2(2.056550833475778e-12, 2.5706885418447223e-12),
      v2(1.1687819633738548e-12, 1.4025383560486258e-12),
      v2(4.48972602750377, 0.3104246310442329),
    ];
    const [a, b, c, d] = [0, 1, 2, 3];
    // ⚠ A valid pair: c and d are on opposite sides of the shared edge a–b.
    expect(turn(points[a], points[b], points[c]) * turn(points[a], points[b], points[d])).toBeLessThan(0);
    // ⚠ Non-convex: the diagonals do NOT cross, so c–d lies outside the quad.
    expect(
      turn(points[c], points[d], points[a]) * turn(points[c], points[d], points[b]),
      "this fixture is supposed to be non-convex",
    ).toBeGreaterThan(0);
    // ⚠⚠⚠ And the in-circle test wants the flip regardless. THIS is the line
    // that refutes the sweep above.
    expect(
      inCircle(points[a], points[b], points[c], points[d]),
      "the refutation has decayed — the determinant no longer indicates this flip",
    ).toBe(true);
    // ⚠ The guard refuses it: the pair comes back untouched, and in particular
    // neither output triangle is inverted relative to the input pair.
    const tris: [number, number, number][] = [[a, b, c], [b, a, d]];
    const out = delaunayFlips(points, tris, new Set());
    expect(out, "an inverted flip was admitted").toEqual(tris);
    const sign = Math.sign(turn(points[a], points[b], points[c]));
    for (const t of out) {
      expect(
        Math.sign(turn(points[t[0]], points[t[1]], points[t[2]])),
        `triangle ${t.join(",")} came out inverted`,
      ).toBe(sign);
    }
  });

  it("⚠⚠ does not flip across a NON-CONVEX quad, which would overlap", () => {
    // A dart: vertex 3 sits inside the triangle 0-1-2's hull, so the quad
    // 0-1-2-3 is not convex and the other diagonal lies outside the region.
    const points = [v2(0, 0), v2(4, 0), v2(4, 4), v2(1, 1)];
    const tris: [number, number, number][] = [
      [0, 1, 3],
      [1, 2, 3],
    ];
    const out = delaunayFlips(points, tris, new Set(["0,1", "1,2", "2,3", "0,3"]));
    // ⚠ Whatever it decides, it must not produce the illegal diagonal 0-2.
    const edges = out.flatMap((t) => [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]]);
    const has02 = edges.some(([a, b]) => (a === 0 && b === 2) || (a === 2 && b === 0));
    expect(has02, "flipping a non-convex quad would put a triangle outside the region").toBe(false);
  });
});

/**
 * ⚠⚠⚠ **Refinement by circumcentre insertion — the fix that made a slivered face
 * converge, after two that did not.**
 *
 * The history matters more than the code, because two plausible remedies failed
 * first: longest-edge PROPAGATION in `refineFace` (1409 ppm of over-measure to
 * 1404 — nothing), and a GRID of interior points at the boundary's own sampling
 * density (25 ppm to 1115 — much worse, because a grid point beside a densely
 * sampled boundary makes a new sliver). Inserting circumcentres of the WORST
 * triangles took the same face to −233, −210, −117, −77, −49 ppm across five
 * tolerances: **negative and monotone towards zero, which is what an inscribed
 * mesh of a curved surface must do and what it had never done.**
 */
describe("⚠⚠⚠ circumcentre refinement", () => {
  /**
   * ⚠⚠⚠ **The two `minSeparation` guards are REDUNDANT, which makes
   * single-site mutation read exactly like an unpinned guard.**
   *
   * There are two: a circumradius floor when candidates are chosen
   * (`refineByCircumcentres`) and a distance check against the host triangle's
   * own vertices when they are inserted (`insertInteriorPoints`). **Removing
   * either one alone kills no test** — the survivor still refuses the same
   * candidates — and I read that as "this guard is unpinned" and said so before
   * checking. Removing **both** fails immediately: separation 4 and separation 0
   * then admit the identical 375 points.
   *
   * ⚠⚠ So the pair is pinned and neither member is. That is a real gap, not a
   * bookkeeping one: a future change could delete either site, see a green
   * suite, and leave the mechanism resting on one leg with nothing saying so.
   * ⚠ It is also the reason a surviving mutant is not by itself evidence of a
   * weak test — redundancy inside the subject looks the same from outside.
   *
   * What the mechanism is for: a circumcentre landing on top of a vertex creates
   * a near-duplicate point. On `f.step` three candidates 1.2e-15 apart in the
   * parameter space of a plane whose origin is at 3D (34, 6, 4) — where the ULP
   * is 7.1e-15 — were three distinct parameters and one 3D point, and three
   * distinct indices carrying bit-identical coordinates gave `4√3·0/0`.
   */
  it("⚠⚠ refuses a circumcentre that lands within minSeparation of a vertex", () => {
    // A square sampled densely on its boundary and fanned from one corner, then
    // FLIPPED — circumcentre refinement needs a Delaunay start, or every centre
    // lands outside and nothing is inserted whatever the separation.
    const N = 12;
    const pts: ReturnType<typeof v2>[] = [];
    for (let i = 0; i < N; i++) pts.push(v2((i * 10) / N, 0));
    for (let i = 0; i < N; i++) pts.push(v2(10, (i * 10) / N));
    for (let i = N; i > 0; i--) pts.push(v2((i * 10) / N, 10));
    for (let i = N; i > 0; i--) pts.push(v2(0, (i * 10) / N));
    const ring = pts.length;
    const fan: [number, number, number][] = [];
    for (let i = 1; i + 1 < ring; i++) fan.push([0, i, i + 1]);
    const constrained = new Set<string>();
    for (let i = 0; i < ring; i++) {
      const a = i;
      const b = (i + 1) % ring;
      constrained.add(a < b ? `${a},${b}` : `${b},${a}`);
    }
    const tris = delaunayFlips(pts, fan, constrained);

    const loose = refineByCircumcentres(pts, tris, constrained, 0.5, 500, 0, new Set());
    const tight = refineByCircumcentres(pts, tris, constrained, 0.5, 500, 4, new Set());
    /**
     * ⚠ The PAIR is the assertion. A separation of 0 admits candidates a
     * separation of 4 refuses, so the parameter demonstrably decides something.
     * Asserting only the tight case would pass with the floor deleted.
     */
    expect(loose.inserted, "a separation of 0 must admit something").toBeGreaterThan(0);
    expect(
      tight.inserted,
      `separation 4 admitted ${tight.inserted} where 0 admitted ${loose.inserted}`,
    ).toBeLessThan(loose.inserted);
    /**
     * ⚠⚠ And the point of the floor: nothing it DID admit sits on top of an
     * existing vertex. This is the assertion that would have caught the NaN —
     * three distinct indices carrying bit-identical coordinates.
     */
    for (let i = pts.length; i < tight.points.length; i++) {
      for (let j = 0; j < i; j++) {
        const d = Math.hypot(
          tight.points[i].x - tight.points[j].x,
          tight.points[i].y - tight.points[j].y,
        );
        expect(d, `inserted point ${i} is ${d} from point ${j}`).toBeGreaterThan(0);
      }
    }
  });

  it("⚠ the circumcentre is equidistant from all three vertices", () => {
    const a = v2(0, 0);
    const b = v2(4, 0);
    const c = v2(1, 3);
    const o = circumcentre(a, b, c);
    expect(o).not.toBeNull();
    if (o === null) return;
    const d = (p: typeof a) => Math.hypot(p.x - o.x, p.y - o.y);
    expect(d(b)).toBeCloseTo(d(a), 12);
    expect(d(c)).toBeCloseTo(d(a), 12);
  });

  it("⚠⚠ collinear points have no circumcentre, and say so rather than returning Infinity", () => {
    expect(circumcentre(v2(0, 0), v2(1, 1), v2(2, 2))).toBeNull();
    // ⚠ Near-collinear must still produce a finite point or null, never NaN —
    // this is the regime the ear clipper actually emits.
    const o = circumcentre(v2(0, 0), v2(1, 1e-14), v2(2, 0));
    expect(o === null || (Number.isFinite(o.x) && Number.isFinite(o.y))).toBe(true);
  });

  it("⚠ shapeQuality is 1 for equilateral and near 0 for a sliver", () => {
    const eq = shapeQuality(v2(0, 0), v2(1, 0), v2(0.5, Math.sqrt(3) / 2));
    expect(eq).toBeCloseTo(1, 9);
    expect(shapeQuality(v2(0, 0), v2(1, 0), v2(0.5, 1e-6))).toBeLessThan(1e-5);
    // ⚠ Degenerate must be 0, not NaN: a zero-area triangle is what the ear
    // clipper produced on the motivating fixture.
    expect(shapeQuality(v2(0, 0), v2(1, 0), v2(2, 0))).toBe(0);
  });

  /** A strip sampled densely along its two long sides and not at all across. */
  const strip = (width: number, N: number) => {
    const pts: ReturnType<typeof v2>[] = [];
    for (let i = 0; i <= N; i++) pts.push(v2((i * 12) / N, 0));
    for (let i = N; i >= 0; i--) pts.push(v2((i * 12) / N, width));
    const ring = pts.length;
    const tris: [number, number, number][] = [];
    for (let i = 1; i + 1 < ring; i++) tris.push([0, i, i + 1]);
    const constrained = new Set<string>();
    for (let i = 0; i < ring; i++) {
      const a = i;
      const b = (i + 1) % ring;
      constrained.add(a < b ? `${a},${b}` : `${b},${a}`);
    }
    return { pts, tris, constrained, ring };
  };

  /**
   * ⚠⚠⚠ **The old pinned limitation was MISDIAGNOSED, and this test is what it
   * became.**
   *
   * It used to read: *"a fan over a very thin strip has every circumcentre
   * outside the region, so the refinement inserts nothing — the classical
   * encroachment case."* The first half is true of the fan and the diagnosis is
   * not. Measured on the same `strip(1, 24)`, varying only `delaunayFlips`'s
   * pass count:
   *
   * ```
   *   maxPasses      sliver fraction after flips   insertions needed
   *        8                  77.1%                      none possible
   *       32                  79.2%                      none possible
   *      128                   0.0%                      NONE NEEDED
   * ```
   *
   * ⚠⚠ **At 128 passes the fan flips all the way to a clean Delaunay strip on
   * its own and there is nothing left to refine.** The fixture was not blocked
   * by encroachment; it was blocked by the flip pass not having converged. A fan
   * of `n` triangles needs `O(n)` sequential flips and `delaunayFlips` allows
   * each triangle at most one per pass, so eight passes is nowhere near enough
   * for one — see `a-rule-restated-as-a-result`: *"every circumcentre falls
   * outside"* was a measured RESULT, and *"this is encroachment"* was a rule
   * asserted on top of it.
   *
   * ⚠ `maxPasses` is deliberately NOT raised: swept over the whole STEP corpus
   * at 8, 64 and 256 it moved no fixture by more than 2% in either
   * direction, so on the path that has a consumer it is already converged. It is the fan
   * that is unusual, and a test fixture is not a reason to change a default.
   */
  it("⚠⚠ a fan over a strip is flip-limited, not encroachment-limited", () => {
    const { pts, tris, constrained } = strip(1, 24);
    const sliverFraction = (
      ps: readonly ReturnType<typeof v2>[],
      ts: readonly (readonly [number, number, number])[],
    ) => ts.filter((t) => shapeQuality(ps[t[0]], ps[t[1]], ps[t[2]]) < 0.1).length / ts.length;
    // ⚠ Vacuity: the fan really is almost all slivers to start with.
    expect(sliverFraction(pts, tris)).toBeGreaterThan(0.8);
    expect(sliverFraction(pts, delaunayFlips(pts, tris, constrained, 8))).toBeGreaterThan(0.5);
    expect(
      sliverFraction(pts, delaunayFlips(pts, tris, constrained, 128)),
      "the fan no longer flips itself clean — the diagnosis above has changed",
    ).toBe(0);
  });

  /**
   * ⚠⚠⚠ **The real encroachment case: a strip so thin that its CONVERGED
   * Delaunay triangulation is still all slivers.**
   *
   * At a width of 0.02 against a boundary spacing of 0.5 the flip pass has
   * nothing left to do and every triangle is a 25:1 needle, so every
   * circumcentre lands outside. This is where the remedy earns its place, and
   * the numbers are the whole argument for it:
   *
   * ```
   *   after flips                     100.0% slivers
   *   + circumcentres                  75.0%
   *   + encroached segments split      29.1%
   * ```
   *
   * ⚠⚠⚠ **And the DEFAULT is still to do nothing**, which is what
   * `src/step/face.ts` relies on: a boundary edge there is shared vertex-for-
   * vertex with the face across it, so splitting one is a crack. The empty
   * default makes declining the remedy the thing that happens when nobody says
   * otherwise; a caller gets it only by naming the edges it owns, and this strip
   * is a standalone region with no neighbour across any edge.
   */
  it("⚠⚠⚠ splits a blocking boundary edge when the caller owns it, and not otherwise", () => {
    const { pts, tris, constrained } = strip(0.02, 24);
    const flipped = delaunayFlips(pts, tris, constrained, 128);
    const area = (ps: readonly ReturnType<typeof v2>[], ts: readonly (readonly [number, number, number])[]) =>
      ts.reduce((s, t) => s + Math.abs(turn(ps[t[0]], ps[t[1]], ps[t[2]])) / 2, 0);
    const sliverFraction = (
      ps: readonly ReturnType<typeof v2>[],
      ts: readonly (readonly [number, number, number])[],
    ) => ts.filter((t) => shapeQuality(ps[t[0]], ps[t[1]], ps[t[2]]) < 0.1).length / ts.length;
    const before = area(pts, flipped);
    // ⚠ Vacuity, both ways: this strip must be flip-converged AND still bad, or
    // neither the refusal nor the remedy below is measuring anything.
    expect(flipped, "the flip pass still has work — wrong fixture").toEqual(
      delaunayFlips(pts, tris, constrained, 512),
    );
    expect(sliverFraction(pts, flipped)).toBeGreaterThan(0.9);

    // ⚠⚠⚠ No splittable set: the remedy is declined, and nothing is damaged.
    const declined = refineByCircumcentres(pts, flipped, constrained, 0.25, 5_000, 1e-9);
    expect(declined.split, "an edge was split with no splittable set — a CRACK").toBe(0);
    for (let i = 0; i < pts.length; i++) {
      expect(declined.points[i].x).toBe(pts[i].x);
      expect(declined.points[i].y).toBe(pts[i].y);
    }

    const out = refineByCircumcentres(pts, flipped, constrained, 0.25, 5_000, 1e-9, constrained);
    expect(out.split, "no boundary edge was split — the remedy never fired").toBeGreaterThan(0);
    // ⚠⚠ The point of the whole thing: it must actually be better, and better
    // than the declined form, or this is machinery with no effect.
    expect(
      sliverFraction(out.points, out.triangles),
      `slivers ${sliverFraction(pts, flipped).toFixed(3)} -> declined ` +
        `${sliverFraction(declined.points, declined.triangles).toFixed(3)} -> split ` +
        `${sliverFraction(out.points, out.triangles).toFixed(3)}`,
    ).toBeLessThan(sliverFraction(declined.points, declined.triangles) / 2);
    // ⚠ The region is unchanged: a midpoint of a straight segment is ON it.
    expect(area(out.points, out.triangles)).toBeCloseTo(before, 9);
    // ⚠⚠ And every ORIGINAL vertex is still present, unmoved, at its own index —
    // splitting adds vertices to the outline, it never moves or removes one.
    for (let i = 0; i < pts.length; i++) {
      expect(out.points[i].x).toBe(pts[i].x);
      expect(out.points[i].y).toBe(pts[i].y);
    }
    // ⚠⚠⚠ The mesh is still a valid triangulation of a disc: per undirected
    // edge the net traversal direction is 0 (interior) or ±1 (boundary). A ±2
    // is the backwards-winding signature that no area measure can see.
    const net = new Map<string, number>();
    for (const [a, b, c] of out.triangles) {
      for (const [p, q] of [[a, b], [b, c], [c, a]]) {
        const k = p < q ? `${p},${q}` : `${q},${p}`;
        net.set(k, (net.get(k) ?? 0) + (p < q ? 1 : -1));
      }
    }
    expect([...net.values()].filter((v) => Math.abs(v) > 1)).toEqual([]);
  });

  /**
   * ⚠⚠⚠ **The floor: a point that is not far enough from a vertex to be a
   * different point is not inserted.**
   *
   * This is what a missing `minSeparation` cost. On `f.step` at τ = 0.05, with
   * refinement applied to the STEP path, the circumcentres of a corner wedge
   * converged until three of them lay `1.2e-15` apart in parameter space — three
   * distinct points there, and the ULP of that face's 3D coordinates is
   * `7.1e-15`, so all three evaluated to the **bit-identical** 3D position. The
   * face came out carrying a triangle of zero area AND zero perimeter, whose
   * shape quality is `0/0`: **NaN**.
   */
  it("⚠⚠⚠ does not insert a point closer to a vertex than minSeparation", () => {
    const pts = [v2(0, 0), v2(1, 0), v2(0.5, 0.866)];
    const tris: [number, number, number][] = [[0, 1, 2]];
    const constrained = new Set(["0,1", "1,2", "0,2"]);
    // ⚠ A separation larger than the whole triangle: nothing can be inserted in
    // it at all, whatever its quality says.
    const blocked = refineByCircumcentres(pts, tris, constrained, 1, 5_000, 10);
    expect(blocked.inserted, "a floor wider than the triangle admitted a point").toBe(0);
    // ⚠ Vacuity: the same triangle with a sane floor DOES take points, so the
    // zero above is the floor deciding and not the fixture being inert.
    const open = refineByCircumcentres(pts, tris, constrained, 1, 5_000, 1e-9);
    expect(open.inserted, "the fixture accepts no points at any floor").toBeGreaterThan(0);
  });

  it("⚠⚠⚠ turns a slivered region into well-shaped triangles without moving its outline", () => {
    /**
     * A square sampled densely on its boundary and fanned from one corner —
     * dense outline, no interior points, which is the shape a trim ring arrives
     * in. ⚠ A SQUARE rather than a thin strip: a fan over a strip joins
     * COLLINEAR neighbours, so its triangles are degenerate rather than merely
     * slivered and have no circumcentre at all. That fixture measured nothing
     * and is kept above as the outside-circumcentre limit.
     */
    const N = 12;
    const pts: ReturnType<typeof v2>[] = [];
    for (let i = 0; i < N; i++) pts.push(v2((i * 10) / N, 0));
    for (let i = 0; i < N; i++) pts.push(v2(10, (i * 10) / N));
    for (let i = N; i > 0; i--) pts.push(v2((i * 10) / N, 10));
    for (let i = N; i > 0; i--) pts.push(v2(0, (i * 10) / N));
    const ring = pts.length;
    const tris: [number, number, number][] = [];
    for (let i = 1; i + 1 < ring; i++) tris.push([0, i, i + 1]);
    const constrained = new Set<string>();
    for (let i = 0; i < ring; i++) {
      const a = i;
      const b = (i + 1) % ring;
      constrained.add(a < b ? `${a},${b}` : `${b},${a}`);
    }
    const area = (ps: readonly ReturnType<typeof v2>[], ts: readonly (readonly [number, number, number])[]) =>
      ts.reduce((s, t) => s + Math.abs(turn(ps[t[0]], ps[t[1]], ps[t[2]])) / 2, 0);
    /**
     * ⚠⚠⚠ **Flip FIRST — circumcentre refinement needs a Delaunay triangulation
     * to start from, and that is a real dependency, not test staging.**
     *
     * A fan's triangles have a tiny apex angle, so their circumradius is
     * enormous and every circumcentre lands far outside the region, inside no
     * triangle, and is skipped. Making the triangulation Delaunay first bounds
     * the circumradii and brings the centres inside. The pipeline in
     * `trimmedMesh` is `triangulate → delaunayFlips → refineByCircumcentres` for
     * exactly this reason, and the middle step is load-bearing rather than an
     * incremental improvement.
     */
    const flipped = delaunayFlips(pts, tris, constrained);
    const before = area(pts, flipped);
    /**
     * ⚠⚠ The SLIVER FRACTION, not the worst triangle.
     *
     * A fan over a sampled boundary necessarily contains COLLINEAR triples — the
     * apex and two consecutive points on the same straight side — so the worst
     * quality is exactly 0 before and after, and `worst > worst * 10` is the
     * vacuous assertion `0 > 0`. Degenerate triangles have no circumcentre and
     * carry no area, so they are not what this is for. The fraction is also the
     * metric the real measurement used.
     */
    const sliverFraction = (
      ps: readonly ReturnType<typeof v2>[],
      ts: readonly (readonly [number, number, number])[],
    ) => ts.filter((t) => shapeQuality(ps[t[0]], ps[t[1]], ps[t[2]]) < 0.1).length / ts.length;
    const beforeSlivers = sliverFraction(pts, flipped);

    const out = refineByCircumcentres(pts, flipped, constrained, 0.25, 5_000, 1e-9);
    const after = area(out.points, out.triangles);
    const afterSlivers = sliverFraction(out.points, out.triangles);

    expect(out.inserted, "nothing was inserted").toBeGreaterThan(0);
    /**
     * ⚠⚠ **The covered area is unchanged.** Insertion splits a triangle into
     * three and flipping re-cuts quads; neither can change what is covered. This
     * is what makes the technique safe on a TRIMMED region, and it is the
     * property to check first — a refinement that improved shape by quietly
     * eating part of the region would look excellent by every other measure.
     */
    expect(after).toBeCloseTo(before, 9);
    expect(
      afterSlivers,
      `sliver fraction ${beforeSlivers.toFixed(3)} -> ${afterSlivers.toFixed(3)}`,
    ).toBeLessThan(beforeSlivers / 2);
    // ⚠ And the outline is untouched: every original ring vertex still present,
    // unmoved, at its original index.
    for (let i = 0; i < ring; i++) {
      expect(out.points[i].x).toBe(pts[i].x);
      expect(out.points[i].y).toBe(pts[i].y);
    }
  });

  it("⚠ a budget of zero inserts nothing and changes nothing", () => {
    const pts = [v2(0, 0), v2(10, 0), v2(10, 0.2), v2(0, 0.2)];
    const tris: [number, number, number][] = [[0, 1, 2], [0, 2, 3]];
    const out = refineByCircumcentres(pts, tris, new Set(["0,1", "1,2", "2,3", "0,3"]), 0.25, 0, 1e-9);
    expect(out.inserted).toBe(0);
    expect(out.points).toHaveLength(4);
  });
});
