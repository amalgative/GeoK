import { describe, expect, it } from "vitest";

import { areaBoolean } from "../../src/area/boolean";
import { AREA_OPS, areaOf, loopArea, normaliseLoop, type Area, type Loop } from "../../src/area/area";
import { tolerance } from "../../src/core/tolerance";
import { v2 } from "../../src/core/vec";

/**
 * 2D area booleans over lines and arcs, and the state of the tier.
 *
 * ⚠ Degeneracies matter more than clean crossings. Two shapes crossing
 * transversally are what every implementation gets right; a suite built from
 * them passes and means nothing. Draft's session had three wrong diagnoses on
 * 2D curve intersection in one week and every one was a degenerate case —
 * coincident curves, a cusp, a tangency.
 */

const tol = () => {
  const t = tolerance(1e-9, 0.01);
  if (!t.ok) throw new Error("unreachable");
  return t.value;
};

const square = (x0: number, y0: number, x1: number, y1: number): Area => ({
  outer: {
    edges: [
      { kind: "line", from: v2(x0, y0), to: v2(x1, y0) },
      { kind: "line", from: v2(x1, y0), to: v2(x1, y1) },
      { kind: "line", from: v2(x1, y1), to: v2(x0, y1) },
      { kind: "line", from: v2(x0, y1), to: v2(x0, y0) },
    ],
  },
  holes: [],
});

describe("2D area booleans — the tier's state", () => {
  it("⚠⚠ every case still refuses, and names the tier rather than the input", () => {
    /**
     * Unbuilt is not the same as refused. This is what let Draft wire its
     * REGION commands early and show a drafter a sentence that is true.
     *
     * When the first implementation lands, this test fails — deliberately. It
     * is the thing that stops "not built" from outliving the building.
     */
    /**
     * ⚠ This block used to assert every op refused with `areaBooleanNotBuilt`,
     * and said in its own body that it would fail the day an implementation
     * landed. It did, and this is what it was holding the place for.
     *
     * ⚠⚠ I wrote here that `areaBooleanNotBuilt` should STAY in the catalogue
     * "for the vocabulary". The reachability guard disagreed — nothing can emit
     * it now — and the guard was right: a refusal nobody can trigger is dead
     * documentation that still reads as a promise. It is deleted. The
     * distinction survives in the keys that still have callers.
     */
    for (const op of AREA_OPS) {
      const r = areaBoolean(square(0, 0, 10, 10), square(5, 5, 15, 15), op, tol());
      expect(r.ok, `${op} must now build`).toBe(true);
      if (!r.ok) throw new Error(r.refusal.key);
      expect(r.value.length, `${op} produced no area`).toBeGreaterThan(0);
    }
  });

  it("⚠ a malformed area is told what is wrong with IT, not that the tier is unbuilt", () => {
    // Two different answers, and only one of them is the caller's to act on.
    // Validating after the not-built refusal would tell a drafter with a broken
    // boundary that the feature is missing, which is true and useless.
    const open: Area = {
      outer: {
        edges: [
          { kind: "line", from: v2(0, 0), to: v2(10, 0) },
          { kind: "line", from: v2(10, 0), to: v2(10, 10) },
          // ⚠ ends at (10,10) and the loop restarts at (0,0): a 14.14 gap.
        ],
      },
      holes: [],
    };
    const r = areaBoolean(open, square(0, 0, 1, 1), "union", tol());
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error("unreachable");
    expect(r.refusal.key).toBe("geometry.refuse.areaLoopNotClosed");
    expect(r.refusal.params).toMatchObject({ operand: "a" });
  });

  it("⚠⚠ a loop of real hatch edges closes despite being 39% zero-length noise", () => {
    /**
     * Draft's session measured a real architectural drawing: **149 of 377 raw hatch-loop edges
     * are zero-length**, 39%. Not an edge case in that corpus — two-fifths of
     * the input, and a boolean handed them would be asking a sweep to order
     * edges that have no direction.
     *
     * ⚠ They are dropped rather than refused, and the distinction is not a
     * convenience. An edge from a point to itself contributes nothing to the
     * boundary and nothing to Green's theorem; removing it changes no geometry.
     * That is normalisation. Tessellating an arc changes the shape, which is
     * why one happens silently and the other is refused.
     *
     * ⚠⚠ And it is NOT a weld. Two distinct points a hair apart stay two
     * points — merging those needs a distance threshold and silently moves
     * geometry, which is what T6 spent a week learning not to do. Only an edge
     * whose own two ends coincide goes.
     */
    const withNoise: Area = {
      outer: {
        edges: [
          { kind: "line", from: v2(0, 0), to: v2(0, 0) },
          { kind: "line", from: v2(0, 0), to: v2(10, 0) },
          { kind: "line", from: v2(10, 0), to: v2(10, 0) },
          { kind: "line", from: v2(10, 0), to: v2(10, 10) },
          { kind: "line", from: v2(10, 10), to: v2(0, 10) },
          { kind: "line", from: v2(0, 10), to: v2(0, 10) },
          { kind: "line", from: v2(0, 10), to: v2(0, 0) },
        ],
      },
      holes: [],
    };
    // Three of seven edges are noise. It closes, so the answer is the tier's
    // state rather than a complaint about the boundary.
    const r = areaBoolean(withNoise, square(0, 0, 1, 1), "union", tol());
    expect(r.ok, "three zero-length edges must not stop the operation").toBe(true);
    if (!r.ok) throw new Error(r.refusal.key);
    // ⚠ The square is wholly inside, so the union is just the 10×10 outline.
    // The noise edges contribute nothing — which is the claim, not merely that
    // it did not crash.
    const total = r.value.reduce((sum, x) => sum + Math.abs(loopArea(x.outer)), 0);
    expect(total).toBeCloseTo(100, 6);

    // ⚠ And a genuinely open loop still fails, so the filter has not become a
    // way of making every boundary look closed.
    const open: Area = {
      outer: { edges: withNoise.outer.edges.slice(0, 4) },
      holes: [],
    };
    const bad = areaBoolean(open, square(0, 0, 1, 1), "union", tol());
    expect(bad.ok).toBe(false);
    if (bad.ok) throw new Error("unreachable");
    expect(bad.refusal.key).toBe("geometry.refuse.areaLoopNotClosed");
  });

  it("⚠⚠ normaliseLoop's contract, tested directly — Draft can use it on its hatch loops", () => {
    /**
     * ⚠ Exported and tested on its own because until the boolean exists it has
     * no observable effect through `areaBoolean`: a zero-length edge does not
     * break CLOSURE, so removing it changes nothing a caller can see yet. A
     * mutant that deleted the call survived for exactly that reason — the code
     * was not dead, its only consumer was unbuilt.
     *
     * It is exported rather than merely tested because Draft has the problem
     * now: 149 of 377 raw hatch-loop edges in that drawing are zero-length.
     */
    const noisy: Loop = {
      edges: [
        { kind: "line", from: v2(0, 0), to: v2(0, 0) },
        { kind: "line", from: v2(0, 0), to: v2(10, 0) },
        { kind: "arc", centre: v2(10, 5), radius: 5, from: -Math.PI / 2, to: -Math.PI / 2 },
        { kind: "arc", centre: v2(10, 5), radius: 0, from: 0, to: Math.PI },
        { kind: "line", from: v2(10, 0), to: v2(0, 0) },
      ],
    };
    const clean = normaliseLoop(noisy, 1e-9);
    // Two real edges survive; a zero-SPAN arc and a zero-RADIUS arc both go.
    expect(clean.edges.length).toBe(2);
    expect(clean.edges.every((e) => e.kind === "line")).toBe(true);

    // ⚠ Two DISTINCT points a hair apart are NOT merged. Welding needs a
    // distance threshold and silently moves geometry; this only removes edges
    // whose own two ends coincide.
    const hair: Loop = {
      edges: [
        { kind: "line", from: v2(0, 0), to: v2(1e-7, 0) },
        { kind: "line", from: v2(1e-7, 0), to: v2(0, 0) },
      ],
    };
    expect(normaliseLoop(hair, 1e-9).edges.length).toBe(2);
  });

  it("⚠ a full circle is not a zero-length edge, though its ends coincide", () => {
    // An arc from 0 to 2π starts and ends at the same point. Filtering on
    // endpoint coincidence alone would delete every circle in the drawing.
    const circle: Area = {
      outer: {
        edges: [{ kind: "arc", centre: v2(0, 0), radius: 3, from: 0, to: 2 * Math.PI }],
      },
      holes: [],
    };
    const r = areaBoolean(circle, square(0, 0, 1, 1), "union", tol());
    expect(r.ok, "a single-edge full circle is a legal loop").toBe(true);
    if (!r.ok) throw new Error(r.refusal.key);
    // ⚠ The unit square sits wholly inside a radius-3 disc, so the union is
    // the disc — π·9, EXACTLY, because the arc was never tessellated. A
    // polygonal boolean would land a fraction under and call it agreement.
    const total = r.value.reduce((sum, x) => sum + Math.abs(loopArea(x.outer)), 0);
    expect(total).toBeCloseTo(Math.PI * 9, 9);
  });

  it("Green's theorem is exact for arcs as well as lines, which the answers rest on", () => {
    // A unit disc as two semicircular arcs: π to machine precision, and every
    // area a boolean reports is computed this way.
    const disc: Area = {
      outer: {
        edges: [
          { kind: "arc", centre: v2(0, 0), radius: 1, from: 0, to: Math.PI },
          { kind: "arc", centre: v2(0, 0), radius: 1, from: Math.PI, to: 2 * Math.PI },
        ],
      },
      holes: [],
    };
    expect(loopArea(disc.outer)).toBeCloseTo(Math.PI, 12);
    // And a hole comes off the top: an annulus of radii 1 and 0.5.
    const annulus: Area = {
      ...disc,
      holes: [
        {
          edges: [
            { kind: "arc", centre: v2(0, 0), radius: 0.5, from: 0, to: Math.PI },
            { kind: "arc", centre: v2(0, 0), radius: 0.5, from: Math.PI, to: 2 * Math.PI },
          ],
        },
      ],
    };
    expect(areaOf(annulus)).toBeCloseTo(Math.PI * (1 - 0.25), 12);
  });

});


describe("⚠⚠ features at the tolerance refuse rather than fragment", () => {
  /**
   * Measured sweep of side/tolerance, two squares overlapping in a quarter:
   *
   *     1   refuses (areaLoopNotClosed)
   *     2   WRONG: 4 areas, total 0.000, ok: true
   *     5   WRONG: 6 areas, 0.000
   *    10   WRONG: 6 areas, 0.000
   *    20   refuses (areaBooleanOpenResult)
   *    50   correct
   *
   * ⚠ The band from 2 to 10 was the dangerous one — a SUCCESSFUL result
   * carrying six areas and no area at all, which is the day's category:
   * an emptiness that type-checks as an answer.
   *
   * ⚠ 50 is empirical and has margin because the failure is silent and the
   * cost of refusing is a message. At a typical 1e-9 tolerance it refuses
   * edges below 5e-8 mm — a drawing with features that small has a tolerance
   * problem before it has a boolean problem.
   */
  const square = (x: number, y: number, s: number): Area => ({
    outer: { edges: [
      { kind: "line", from: v2(x, y), to: v2(x + s, y) },
      { kind: "line", from: v2(x + s, y), to: v2(x + s, y + s) },
      { kind: "line", from: v2(x + s, y + s), to: v2(x, y + s) },
      { kind: "line", from: v2(x, y + s), to: v2(x, y) },
    ] },
    holes: [],
  });

  for (const ratio of [2, 5, 10, 20] as const) {
    it(`⚠ a feature ${ratio}x the tolerance is refused by name, not fragmented`, () => {
      const s = ratio * 1e-9;
      const r = areaBoolean(square(0, 0, s), square(s / 2, s / 2, s), "union", tol());
      expect(r.ok, `${ratio}x must not return a result`).toBe(false);
      if (r.ok) throw new Error("unreachable");
      expect(r.refusal.key).toBe("geometry.refuse.areaFeatureBelowTolerance");
    });
  }

  for (const ratio of [50, 1000] as const) {
    it(`⚠ a feature ${ratio}x the tolerance still works`, () => {
      const s = ratio * 1e-9;
      const r = areaBoolean(square(0, 0, s), square(s / 2, s / 2, s), "union", tol());
      expect(r.ok, `${ratio}x must still be computed`).toBe(true);
      if (!r.ok) throw new Error(r.refusal.key);
      // ⚠ ONE area, not several. The old failure returned six.
      expect(r.value.length).toBe(1);
      const want = 1.75 * s * s;
      expect(Math.abs(Math.abs(loopArea(r.value[0].outer)) - want) / want).toBeLessThan(1e-6);
    });
  }
});
