import { describe, expect, it } from "vitest";

import { areaBoolean } from "../../src/area/boolean";
import { edgeFromBulge } from "../../src/area/bulge";
import { edgeStart, edgeEnd, loopArea, type Area, type Edge } from "../../src/area/area";
import { intersectEdges } from "../../src/area/intersect";
import type { Tolerance } from "../../src/core/tolerance";
import { selfIntersections } from "../../src/area/selfintersect";
import { tolerance } from "../../src/core/tolerance";
import { v2, type Vec2 } from "../../src/core/vec";

const tol = () => {
  const t = tolerance(1e-9, 0.01);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/** A flat `x, y, bulge` ring as an Area. Closure is implicit. */
function mk(p: readonly number[]): Area {
  const n = p.length / 3;
  const edges = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    edges.push(
      edgeFromBulge(v2(p[i * 3], p[i * 3 + 1]), v2(p[j * 3], p[j * 3 + 1]), p[i * 3 + 2] as never, 1e-9),
    );
  }
  return { outer: { edges }, holes: [] };
}

/**
 * The straight-line detector this file exists to be better than: the classic
 * segment-pair orientation test, on the loop's VERTICES only.
 */
function straightSegmentsCross(p: readonly number[]): boolean {
  const n = p.length / 2;
  const P: [number, number][] = [];
  for (let i = 0; i < n; i++) P.push([p[i * 2], p[i * 2 + 1]]);
  const cr = (o: number[], a: number[], b: number[]): number =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  for (let i = 0; i < n; i++) {
    for (let k = i + 1; k < n; k++) {
      if ((k + 1) % n === i || (i + 1) % n === k) continue;
      const a = P[i], b = P[(i + 1) % n], c = P[k], d = P[(k + 1) % n];
      const d1 = cr(c, d, a), d2 = cr(c, d, b), d3 = cr(a, b, c), d4 = cr(a, b, d);
      if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
    }
  }
  return false;
}

describe("a boundary that crosses itself", () => {
  it("⚠⚠ a bow-tie is refused, not measured", () => {
    const bow = mk([0, 0, 0, 1, 1, 0, 1, 0, 0, 0, 1, 0]);
    /**
     * ⚠ The number this refusal prevents. A hatch drawn on this boundary fills
     * 0.5; the signed sum the kernel measures with is 0. Neither is wrong — they
     * answer different questions — and the boundary does not say which was asked.
     */
    expect(loopArea(bow.outer)).toBe(0);
    const r = areaBoolean(bow, mk([0.2, 0.2, 0, 0.8, 0.2, 0, 0.8, 0.8, 0, 0.2, 0.8, 0]), "union", tol());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.key).toBe("geometry.refuse.areaLoopSelfIntersects");
    expect(r.refusal.params?.crossings).toBe("1");
  });

  /**
   * ⚠⚠ **The case a straight-segment detector cannot see.** Three vertices with
   * one heavily bulged side: the arc leaves its vertex, curls round past 180°
   * and re-crosses the side it is not adjacent to. As straight lines these three
   * points are a triangle, and a triangle provably cannot cross itself — so any
   * detector reasoning from segments returns zero here, and any `n < 3` early
   * return is justified by an intuition that arcs do not share.
   */
  it("⚠⚠ a three-sided loop with a bulged side crosses itself twice", () => {
    const tri = mk([0, 0, 3, 1, 0, 0, 0.5, -2, 0]);
    /**
     * ⚠ The control that makes this test mean something: the same three
     * VERTICES, joined by straight lines, form a simple triangle. A detector
     * that ignores bulge returns 0 here and is not obviously wrong — which is
     * why an arc-blind detector survives a whole suite of straight-line cases.
     */
    expect(straightSegmentsCross([0, 0, 1, 0, 0.5, -2])).toBe(false);
    expect(selfIntersections(tri.outer, tol())).toHaveLength(2);
  });

  /**
   * ⚠ The regression for the bug this check shipped with for ten minutes. A lens
   * is TWO edges that share BOTH endpoints, so the index arithmetic that names
   * one shared vertex reported the other as a crossing — and every arc-arc case
   * in the oracle set is a lens. 29 tests failed at once, which is the only
   * reason it was caught immediately rather than at adoption.
   */
  it("⚠ a two-edge lens shares both ends and does not cross itself", () => {
    const lens = mk([0, 0, 0.5, 2, 0, 0.5]);
    expect(lens.outer.edges).toHaveLength(2);
    expect(selfIntersections(lens.outer, tol())).toHaveLength(0);
  });

  it("an ordinary square does not cross itself", () => {
    expect(selfIntersections(mk([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]).outer, tol())).toHaveLength(0);
  });

  /**
   * ⚠ Draft's finding, applied here: report distinct POINTS, not edge-pair hits.
   * This ring passes through (1, 1) along four different edges, so a pair count
   * says 6 where the geometry crosses itself once. The pair count is a fact
   * about how the polyline was encoded — split a vertex and it moves — and it is
   * the number a drafter would be shown.
   */
  it("⚠ counts crossing points, not the pairs of edges that meet there", () => {
    const star = mk([0, 0, 0, 2, 2, 0, 0, 2, 0, 2, 0, 0]);
    const pts = selfIntersections(star.outer, tol());
    expect(pts).toHaveLength(1);
    expect(pts[0].x).toBeCloseTo(1, 9);
    expect(pts[0].y).toBeCloseTo(1, 9);
  });
});

/**
 * ⚠⚠ **The broad phase is pinned against brute force, because the way it fails
 * is invisible.**
 *
 * Draft's session put it exactly: *a broad phase that skips a pair is
 * indistinguishable from a pair that does not intersect.* It fails silently and
 * in the direction that looks correct — a clean loop — so no assertion about
 * the RESULT catches it. The only thing that does is comparing against the
 * O(n²) answer on inputs chosen to stress it.
 */
describe("⚠ the broad phase agrees with testing every pair", () => {
  /** The O(n²) check the sweep replaced, kept here as the reference. */
  function everyPair(loop: { edges: readonly Edge[] }, t: Tolerance): number {
    const e = loop.edges;
    const out: Vec2[] = [];
    const close = (a: Vec2, b: Vec2) =>
      Math.abs(a.x - b.x) <= t.modelling * 100 && Math.abs(a.y - b.y) <= t.modelling * 100;
    for (let i = 0; i < e.length; i++) {
      for (let k = i + 1; k < e.length; k++) {
        const ends = [edgeStart(e[i]), edgeEnd(e[i])];
        const shared = [edgeStart(e[k]), edgeEnd(e[k])].filter((p) => ends.some((q) => close(p, q)));
        for (const c of intersectEdges(e[i], e[k], t)) {
          if (shared.some((s) => close(c.point, s))) continue;
          if (!out.some((p) => close(p, c.point))) out.push(c.point);
        }
      }
    }
    return out.length;
  }

  /**
   * ⚠⚠ Draft's case, reproduced. Two arcs of bulge 6 on the vertical lines
   * x = 0 and x = 20. Each bulges far past its own chord, so the two arcs cross
   * twice while their CHORDS share no x at all. A sweep using chord boxes never
   * compares the pair and reports nothing.
   */
  it("⚠⚠ finds two arcs that cross where their chords do not overlap", () => {
    const loop = {
      edges: [
        edgeFromBulge(v2(0, 0), v2(0, 10), 6 as never, 1e-9),
        edgeFromBulge(v2(0, 10), v2(20, 10), 0 as never, 1e-9),
        edgeFromBulge(v2(20, 10), v2(20, 0), 6 as never, 1e-9),
        edgeFromBulge(v2(20, 0), v2(0, 0), 0 as never, 1e-9),
      ],
    };
    const arcs = loop.edges.filter((e) => e.kind === "arc");
    expect(arcs, "the fixture must actually be arcs").toHaveLength(2);
    expect(selfIntersections(loop, tol())).toHaveLength(everyPair(loop, tol()));
    expect(selfIntersections(loop, tol()).length).toBeGreaterThan(0);
  });

  it("agrees with every pair on a range of generated loops", () => {
    /** A deterministic generator — no Math.random, so a failure reproduces. */
    let seed = 12345;
    const next = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let trial = 0; trial < 40; trial++) {
      const n = 4 + Math.floor(next() * 10);
      const flat: number[] = [];
      for (let i = 0; i < n; i++) {
        flat.push(next() * 20 - 10, next() * 20 - 10, next() < 0.4 ? next() * 8 - 4 : 0);
      }
      const area = mk(flat);
      expect(
        selfIntersections(area.outer, tol()).length,
        `trial ${trial}, ${n} edges`,
      ).toBe(everyPair(area.outer, tol()));
    }
  });
});

/**
 * ⚠⚠ **A refusal that names the wrong cause is the failure this project cares
 * most about.** Every case here already REFUSED before the finiteness check
 * existed — no wrong number ever escaped — and every one blamed the geometry
 * for a fault in the numbers. The reason is the whole value of a refusal,
 * and "your boundary crosses itself" sends someone to redraw a boundary that
 * is fine.
 *
 * Found by Draft's session reporting the identical mis-naming in their AREA
 * command, on a code path sharing no lineage with this one.
 */
describe("⚠ a coordinate that is not a number is named as such", () => {
  const good = () => mk([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
  const cases: [string, number][] = [
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["-Infinity", Number.NEGATIVE_INFINITY],
  ];
  for (const [name, value] of cases) {
    it(`${name} in an area loop is reported as a coordinate, not as geometry`, () => {
      const r = areaBoolean(mk([0, 0, 0, value, 0, 0, 1, 1, 0, 0, 1, 0]), good(), "union", tol());
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.areaCoordinateNotFinite");
    });
  }
});
