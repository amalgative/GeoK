import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { v2 } from "../../src/core/vec";
import type { Edge } from "../../src/area/area";
import { intersectEdges } from "../../src/area/intersect";

/**
 * Edge intersection, against answers stated by hand.
 *
 * ⚠ No oracle here on purpose: every expectation below is a number a person
 * can check on paper — a chord of a unit circle, a tangency at exactly one
 * point, a circle pair 3-4-5 apart. An oracle is the right instrument when the
 * answer is hard to state; when it is easy, an independent implementation that
 * agrees with mine is a weaker witness than arithmetic anyone can redo.
 */

const t = () => {
  const r = tolerance(1e-9, 1e-3);
  if (!r.ok) throw new Error("tolerance");
  return r.value;
};

const line = (x1: number, y1: number, x2: number, y2: number): Edge =>
  ({ kind: "line", from: v2(x1, y1), to: v2(x2, y2) });
const arc = (cx: number, cy: number, r: number, from: number, to: number): Edge =>
  ({ kind: "arc", centre: v2(cx, cy), radius: r, from, to });
const circle = (cx: number, cy: number, r: number): Edge => arc(cx, cy, r, 0, 2 * Math.PI);

describe("line × line", () => {
  it("crosses at the middle", () => {
    const x = intersectEdges(line(-1, 0, 1, 0), line(0, -1, 0, 1), t());
    expect(x).toHaveLength(1);
    expect(x[0].point.x).toBeCloseTo(0, 12);
    expect(x[0].ta).toBeCloseTo(0.5, 12);
    expect(x[0].tangential).toBe(false);
  });

  it("parallel lines never meet", () => {
    expect(intersectEdges(line(0, 0, 1, 0), line(0, 1, 1, 1), t())).toHaveLength(0);
  });

  it("⚠ segments whose INFINITE lines cross, but the segments do not", () => {
    expect(intersectEdges(line(0, 0, 1, 0), line(5, -1, 5, 1), t())).toHaveLength(0);
  });

  it("⚠ meeting end-to-end is a TOUCH, not a crossing", () => {
    const x = intersectEdges(line(0, 0, 1, 0), line(1, 0, 2, 1), t());
    expect(x).toHaveLength(1);
    expect(x[0].tangential, "a corner is not a transition").toBe(true);
  });

  it("⚠ collinear overlap reports its ends, not a continuum", () => {
    const x = intersectEdges(line(0, 0, 4, 0), line(2, 0, 6, 0), t());
    expect(x.length).toBeGreaterThanOrEqual(2);
    expect(x.every((c) => c.tangential)).toBe(true);
    const xs = x.map((c) => c.point.x).sort((p, q) => p - q);
    expect(xs[0]).toBeCloseTo(2, 12);
    expect(xs[xs.length - 1]).toBeCloseTo(4, 12);
  });

  it("⚠ parallel but NOT collinear, a hair apart, does not meet", () => {
    expect(intersectEdges(line(0, 0, 4, 0), line(2, 1e-6, 6, 1e-6), t())).toHaveLength(0);
  });
});

describe("line × arc", () => {
  it("a chord of the unit circle cuts it twice, at ±√3/2", () => {
    const x = intersectEdges(line(-2, 0.5, 2, 0.5), circle(0, 0, 1), t());
    expect(x).toHaveLength(2);
    const xs = x.map((c) => c.point.x).sort((p, q) => p - q);
    expect(xs[0]).toBeCloseTo(-Math.sqrt(3) / 2, 10);
    expect(xs[1]).toBeCloseTo(Math.sqrt(3) / 2, 10);
  });

  it("⚠⚠ a tangent line touches ONCE and is marked tangential", () => {
    const x = intersectEdges(line(-2, 1, 2, 1), circle(0, 0, 1), t());
    expect(x, "a tangent must not be lost, nor doubled").toHaveLength(1);
    expect(x[0].point.y).toBeCloseTo(1, 9);
    expect(x[0].tangential).toBe(true);
  });

  it("⚠ a line clearly past the circle misses it", () => {
    expect(intersectEdges(line(-2, 1.001, 2, 1.001), circle(0, 0, 1), t())).toHaveLength(0);
  });

  it("⚠⚠ crosses the CIRCLE but outside the ARC's sweep — no intersection", () => {
    // The line y = 0 cuts the full circle at (±1, 0). The arc spans only the
    // upper right quadrant, so neither root is on it.
    const upperRight = arc(0, 0, 1, Math.PI / 4, Math.PI / 2);
    expect(intersectEdges(line(-2, 0, 2, 0), upperRight, t())).toHaveLength(0);
  });

  it("⚠ an arc that WRAPS past zero still contains the angle", () => {
    // From 350° to 10°, through 0°. The line y = 0, x > 0 meets it at (1, 0).
    const wrapping = arc(0, 0, 1, (350 * Math.PI) / 180, (370 * Math.PI) / 180);
    const x = intersectEdges(line(0, 0, 2, 0), wrapping, t());
    expect(x).toHaveLength(1);
    expect(x[0].point.x).toBeCloseTo(1, 10);
  });
});

describe("arc × arc", () => {
  it("two unit circles one apart meet twice, at x = 1/2, y = ±√3/2", () => {
    const x = intersectEdges(circle(0, 0, 1), circle(1, 0, 1), t());
    expect(x).toHaveLength(2);
    const ys = x.map((c) => c.point.y).sort((p, q) => p - q);
    expect(ys[0]).toBeCloseTo(-Math.sqrt(3) / 2, 10);
    expect(ys[1]).toBeCloseTo(Math.sqrt(3) / 2, 10);
    expect(x.every((c) => Math.abs(c.point.x - 0.5) < 1e-10)).toBe(true);
  });

  it("⚠⚠ externally tangent — exactly one touch", () => {
    const x = intersectEdges(circle(0, 0, 1), circle(2, 0, 1), t());
    expect(x).toHaveLength(1);
    expect(x[0].point.x).toBeCloseTo(1, 8);
    expect(x[0].tangential).toBe(true);
  });

  it("⚠⚠ internally tangent — one touch, and NOT mistaken for containment", () => {
    const x = intersectEdges(circle(0, 0, 2), circle(1, 0, 1), t());
    expect(x).toHaveLength(1);
    expect(x[0].point.x).toBeCloseTo(2, 8);
    expect(x[0].tangential).toBe(true);
  });

  it("separate circles do not meet", () => {
    expect(intersectEdges(circle(0, 0, 1), circle(5, 0, 1), t())).toHaveLength(0);
  });

  it("⚠ one circle strictly inside another does not meet it", () => {
    expect(intersectEdges(circle(0, 0, 5), circle(0.5, 0, 1), t())).toHaveLength(0);
  });

  it("⚠ concentric with different radii never meet", () => {
    expect(intersectEdges(circle(0, 0, 1), circle(0, 0, 2), t())).toHaveLength(0);
  });

  it("⚠ arcs on the SAME circle report shared ends, not a continuum", () => {
    const x = intersectEdges(arc(0, 0, 1, 0, Math.PI), arc(0, 0, 1, Math.PI / 2, 1.5 * Math.PI), t());
    expect(x.length).toBeGreaterThanOrEqual(1);
    expect(x.every((c) => c.tangential)).toBe(true);
  });
});

describe("⚠⚠ SCALE — where a discriminant and a distance stop agreeing", () => {
  /**
   * ⚠⚠ **This block exists because a mutant survived 637 tests.**
   *
   * `intersect/tangency-window-is-not-a-length` replaces the root gap — a
   * DISTANCE — with the raw discriminant, and nothing noticed. Every other
   * fixture in this file uses radii of 1 and 5, and at that scale
   * `|disc| <= 1e-9` and `rootGap <= 1e-9` happen to agree on every case.
   *
   * They cannot agree in general: a discriminant has units of length⁴, so
   * shrinking a shape by 10 shrinks `disc` by 10 000. That was the argument
   * in the source comment, written confidently and guarded by nothing.
   *
   * ⚠ Draft's session put the question the right way round — not *is my
   * fixture set narrow* but **what would survive it**. Mutation answers that;
   * reading does not. Their own version of this was every fixture being a
   * square, where area is invariant under the defect the test exists to catch.
   */
  it("⚠⚠ a SMALL circle cut cleanly twice, where |discriminant| is below tolerance", () => {
    // radius 1e-3, a line straight through the centre: roots at ±1e-3, two
    // full millimetres of a micron-scale circle apart. Unambiguously two
    // crossings — and |disc| here is 4e-10, BELOW the 1e-9 modelling
    // tolerance, so a discriminant-based test calls it a single tangency.
    // ⚠ The seam is rotated to 90° deliberately. A full circle written
    // `from: 0` has its START at (r, 0), which is exactly one of the roots —
    // and a hit at an edge's endpoint is correctly flagged `tangential`. That
    // is right, and it is not what this test is about; leaving the seam there
    // conflated "endpoint hit" with "tangency" and failed for the wrong reason.
    const seamAtTop = arc(0, 0, 1e-3, Math.PI / 2, Math.PI / 2 + 2 * Math.PI);
    const x = intersectEdges(line(-5e-3, 0, 5e-3, 0), seamAtTop, t());
    expect(x, "two clean crossings must not collapse into one touch").toHaveLength(2);
    const xs = x.map((c) => c.point.x).sort((p, q) => p - q);
    expect(xs[0]).toBeCloseTo(-1e-3, 12);
    expect(xs[1]).toBeCloseTo(1e-3, 12);
    expect(x.every((c) => !c.tangential), "neither root is a tangency").toBe(true);
  });

  it("⚠ and a LARGE circle genuinely tangent, where |discriminant| is enormous", () => {
    // radius 1e4. The same geometry as the unit-scale tangency test, scaled up
    // by ten thousand — where `disc` is ~1e16 times larger for a shape that is
    // no less tangent than the small one.
    const R = 1e4;
    const x = intersectEdges(line(-2 * R, R, 2 * R, R), circle(0, 0, R), t());
    expect(x, "a tangency at scale is still a tangency").toHaveLength(1);
    expect(x[0].tangential).toBe(true);
    expect(x[0].point.y).toBeCloseTo(R, 3);
  });
});

describe("⚠⚠ the near-miss that must stay a miss", () => {
  it("circles 1e-9 short of touching, at a tolerance of 1e-9", () => {
    // ⚠ This is the case the oracle set calls `near-tangent-1e-9`. It sits
    // exactly ON the tolerance, which is where a wrong comparison direction
    // shows up — and where a discriminant-based test, whose units are length⁴,
    // would answer differently for the same shape at a different scale.
    const gap = 1e-9;
    const x = intersectEdges(circle(0, 0, 1), circle(2 + gap, 0, 1), t());
    expect(x.length, "at the tolerance this may touch, but must not CROSS").toBeLessThanOrEqual(1);
    if (x.length === 1) expect(x[0].tangential).toBe(true);
  });

  it("⚠ the same pair a thousand tolerances apart definitely misses", () => {
    expect(intersectEdges(circle(0, 0, 1), circle(2 + 1e-6, 0, 1), t())).toHaveLength(0);
  });
});
