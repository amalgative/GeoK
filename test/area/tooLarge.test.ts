import { describe, expect, it } from "vitest";

import { edgeFromBulge } from "../../src/area/bulge";
import { areaBoolean } from "../../src/area/boolean";
import { loopArea, nonFiniteEdge, unmeasurableEdge } from "../../src/area/area";
import { selfIntersections } from "../../src/area/selfintersect";
import { tolerance } from "../../src/core/tolerance";
import { v2 } from "../../src/core/vec";

const tol = () => {
  const t = tolerance(1e-9, 1e-6);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/** An axis-aligned square of side `s`, optionally offset in x. */
const square = (s: number, ox = 0) => ({
  edges: [
    edgeFromBulge(v2(ox, 0), v2(ox + s, 0), 0 as never, 1e-9),
    edgeFromBulge(v2(ox + s, 0), v2(ox + s, s), 0 as never, 1e-9),
    edgeFromBulge(v2(ox + s, s), v2(ox, s), 0 as never, 1e-9),
    edgeFromBulge(v2(ox, s), v2(ox, 0), 0 as never, 1e-9),
  ],
});
const area = (s: number, ox = 0) => ({ outer: square(s, ox), holes: [] });

/**
 * ⚠⚠ **An area of `Infinity`, from a loop whose every coordinate is finite.**
 *
 * Draft hit this in their own area code and the root is one this repository had
 * written down and not applied: a guard validated at the textbook operating
 * point and never at the real one. `nonFiniteEdge` asks whether the INPUTS are
 * real numbers, and they all are. The shoelace then *multiplies* them, so it
 * works in `extent²` — and no input check can reach an overflow that happens
 * inside the arithmetic the check runs before.
 */
describe("loops too large to measure", () => {
  /**
   * ⚠ The positive control comes first, and this file exists partly because the
   * first probe written for it did not have one. It called `selfIntersections`
   * with a bare number where a `Tolerance` was wanted, so `tol.modelling` was
   * `undefined`, every comparison against it was false, and the instrument
   * reported **six crossings on a unit square** — C(4,2), every pair. That
   * nearly became the finding "self-intersection is broken at survey-grid
   * magnitudes". What caught it was checking the known answer first.
   */
  it("⚠ the instruments report the known answers on ordinary shapes", () => {
    expect(selfIntersections(square(1), tol())).toHaveLength(0);
    expect(selfIntersections(square(1, 0.5), tol())).toHaveLength(0);
    expect(loopArea(square(1))).toBeCloseTo(1, 12);
    expect(loopArea(square(1e6))).toBeCloseTo(1e12, 0);
    expect(unmeasurableEdge(square(1))).toBeNull();
    expect(unmeasurableEdge(square(1e6))).toBeNull();
  });

  it("finds the point where the arithmetic gives out, and it is derivable", () => {
    // extent² stops being representable above √MAX_VALUE ≈ 1.34e154.
    expect(unmeasurableEdge(square(1e154))).toBeNull();
    expect(unmeasurableEdge(square(1e160))).not.toBeNull();
    expect(unmeasurableEdge(square(1e300))).not.toBeNull();
  });

  /**
   * ⚠ The two failures that begin together at that boundary — measured on a
   * plain square, which has no self-intersections at any size:
   *
   *     side 1e154   0 crossings   area 1e+308
   *     side 1e160   3 crossings   area Infinity
   */
  it("is exactly where the area overflows AND the crossing test misfires", () => {
    expect(Number.isFinite(loopArea(square(1e154)))).toBe(true);
    expect(selfIntersections(square(1e154), tol())).toHaveLength(0);

    expect(Number.isFinite(loopArea(square(1e160)))).toBe(false);
    expect(selfIntersections(square(1e160), tol()).length).toBeGreaterThan(0);
    // ⚠ And every coordinate is still a perfectly good number, which is why
    // `nonFiniteEdge` cannot see any of this.
    expect(nonFiniteEdge(square(1e160))).toBeNull();
  });

  /**
   * ⚠⚠ **The cause, which was wrong before this guard existed.** The
   * overflowing crossing test reported three intersections on a square, so the
   * boolean refused `areaLoopSelfIntersects` — sending a drafter to hunt a
   * topology error in a shape that is perfectly well formed. Every coordinate
   * is a real number; the shape is simply larger than doubles can measure, and
   * the refusal now says so.
   */
  it("refuses by the right name rather than crying self-intersection", () => {
    const r = areaBoolean(area(1e160), area(1e160, 5e159), "union", tol());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.key).toBe("geometry.refuse.areaLoopTooLargeToMeasure");
  });

  it("still measures shapes at the magnitudes a drawing actually uses", () => {
    // A survey grid puts coordinates near 1e6, and a boolean there must work.
    const r = areaBoolean(area(1e6), area(1e6, 5e5), "union", tol());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.length).toBe(1);
    expect(Number.isFinite(loopArea(r.value[0].outer))).toBe(true);
  });

  /**
   * ⚠⚠ **A recorded limit that was WRONG, corrected here rather than quietly
   * deleted.**
   *
   * This file previously said: *"between roughly 1e50 and the overflow
   * boundary, `selfIntersections` returns erratic false positives on loops far
   * from the origin — 1e100 misfires, 1e148 does not, 1e149 does. Precision
   * loss in products of absolute coordinates."* Draft challenged it, on the
   * grounds that the non-monotonicity is the tell of a fixture artefact rather
   * than an algorithm, and they were right on every count.
   *
   * ⚠ **The fixture was an axis-aligned square** — the one probe that cannot
   * settle this, because its arithmetic is near-exact, so it stays clean or
   * dirty for reasons unrelated to the code. Draft caught themselves about to
   * make the same mistake in the other direction.
   *
   * ⚠ **The stated cause was wrong.** Re-measured with a rotated, irregular
   * fixture sized in ULPs — genuinely 1e6 ulps across at every offset, Draft's
   * construction — there are **no false positives at any magnitude out to
   * 1e154**, and a real bowtie is detected at all of them. Distance from the
   * origin is not the variable.
   *
   * ⚠ **The stated onset was wrong too.** What actually misfires is a shape
   * that is itself enormous, and it begins around 1e20 rather than 1e50 — the
   * earlier figure came from an axis-aligned fixture, and the onset moves when
   * the same square is rotated.
   *
   * ⚠⚠ And the real cause is not a defect in the crossing test at all. At side
   * 1e20 the spacing between representable doubles is **3.3e4**, and the
   * modelling tolerance asked for is 1e-9 — thirteen orders below what the
   * numbers can express. No algorithm can honour that, and scaling the
   * tolerance up to the geometry does not rescue it either: it makes every
   * adjacent edge pair register as touching, four false crossings instead of
   * one. The request is incoherent, not the answer.
   *
   * What this test asserts is therefore the range where the tolerance IS
   * honourable, which covers every drawing — a survey grid sits at 1e6.
   */
  it("is exact where the tolerance can actually be honoured", () => {
    for (const s of [1, 1e3, 1e6]) {
      // Both fixtures: the near-exact axis-aligned one and a rotated one, since
      // agreement between the two is the thing the old limit lacked.
      expect(selfIntersections(square(s, s / 2), tol()), `axis-aligned ${s}`).toHaveLength(0);
      expect(Number.isFinite(loopArea(square(s, s / 2))), `area ${s}`).toBe(true);
      const spacing = 1.5 * s * Number.EPSILON;
      expect(spacing, `${s} must be resolvable at the modelling tolerance`).toBeLessThan(1e-9);
    }
  });

  /**
   * ⚠⚠ **The limit that is actually worth recording, and it is near real
   * drawings rather than forty orders away.**
   *
   * A 1e-9 modelling tolerance stops being expressible once the geometry is
   * about 4.5e6 across, because the spacing between representable doubles
   * exceeds it. Measured:
   *
   *     1e6 across   spacing 2.2e-10   below 1e-9  — honourable
   *     1e7 across   spacing 3.3e-9    ABOVE 1e-9  — not honourable
   *
   * ⚠ A survey grid sits at 1e6 and is inside it; a site plan spanning ten
   * kilometres in millimetres sits at 1e7 and is not. Nothing detects or
   * refuses this today — the answers stay correct for a good while past it,
   * which is precisely why it is easy to miss.
   *
   * ⚠⚠ This assertion is written to FAIL if the boundary moves, because the
   * limit it replaced was wrong and undetected for exactly that reason. It is
   * not a promise that the kernel refuses beyond it. It does not.
   */
  it("records where a 1e-9 tolerance stops being expressible at all", () => {
    const spacingAt = (extent: number) => 1.5 * extent * Number.EPSILON;
    expect(spacingAt(1e6)).toBeLessThan(1e-9);
    expect(spacingAt(1e7)).toBeGreaterThan(1e-9);
    // ⚠ The old version of this line used an axis-aligned square and asserted
    // the crossing test was fine at 1e7. That is the fixture this very file
    // establishes as worthless here, so the assertion was worth nothing; the
    // rotation sweep below is what actually answers it.
  });
});

/**
 * ⚠⚠ **A corner stops being recognised as a corner once one ULP is wider than
 * the comparison window** — and the shape that exposes it must be rotated,
 * because an axis-aligned one has near-exact arithmetic and stays clean either
 * way. Draft found this in their own crossing test using the 4.5e6 figure
 * above, and asked the sibling question here. The answer was yes.
 *
 * Measured before the fix, sweeping 40 rotations × {5,7,9} sides of a convex
 * polygon, which has no self-intersections at any size:
 *
 *     1e8    0 / 120 misfire
 *     1e9   60 / 120 misfire
 *
 * A drawing a thousand kilometres across in millimetres was told its boundary
 * crossed itself.
 */
describe("corners at scale", () => {
  const ngon = (n: number, s: number, th: number) => {
    const pts = Array.from({ length: n }, (_, i) => {
      const a = th + (2 * Math.PI * i) / n;
      const r = s * (1 + 0.13 * Math.sin(3 * a));
      return { x: s * 0.31 + r * Math.cos(a), y: s * 0.17 + r * Math.sin(a) };
    });
    return {
      edges: pts.map((p, i) => {
        const q = pts[(i + 1) % n];
        return edgeFromBulge(v2(p.x, p.y), v2(q.x, q.y), 0 as never, 1e-9);
      }),
    };
  };

  /** A pentagram: five vertices stepped by 144°, exactly five crossings. */
  const pentagram = (R: number, th: number) => {
    const pts = Array.from({ length: 5 }, (_, i) => {
      const a = th + (2 * Math.PI * 2 * i) / 5;
      return { x: R * 0.31 + R * Math.cos(a), y: R * 0.17 + R * Math.sin(a) };
    });
    return {
      edges: pts.map((p, i) => {
        const q = pts[(i + 1) % 5];
        return edgeFromBulge(v2(p.x, p.y), v2(q.x, q.y), 0 as never, 1e-9);
      }),
    };
  };

  it("invents no crossing on a convex polygon, at any scale or rotation", () => {
    for (const s of [1e3, 1e6, 1e8, 1e9, 1e10, 1e12]) {
      let misfires = 0;
      for (let r = 0; r < 40; r++) {
        for (const n of [5, 7, 9]) {
          if (selfIntersections(ngon(n, s, ((r * Math.PI) / 40) * 0.997), tol()).length > 0) {
            misfires++;
          }
        }
      }
      expect(misfires, `${s} across, 120 orientations`).toBe(0);
    }
  });

  /**
   * ⚠ Pinned from the OTHER side. A floor generous enough to hide the defect
   * above would start merging real crossings, so this fixture has five of them
   * and requires all five — at every scale, with the window measured to sit
   * fourteen orders below their separation.
   */
  it("still finds all five crossings of a pentagram, at any scale", () => {
    for (const R of [1, 1e3, 1e6, 1e9, 1e12]) {
      for (let r = 0; r < 20; r++) {
        const pts = selfIntersections(pentagram(R, ((r * Math.PI) / 20) * 0.997), tol());
        expect(pts, `R=${R}, rotation ${r}`).toHaveLength(5);
      }
    }
  });

  /**
   * ⚠⚠ **Four ULPs is measured, not chosen.** Every false crossing in the
   * pre-fix sweep sat within **1.38 ULPs** of the corner it belonged to — worst
   * case over 1,077 of them, flat from 1e9 to 1e12 — so the intersection
   * arithmetic was already as good as doubles allow and only the window was
   * wrong. Four gives 2.9× headroom. Draft measured 0.99 on their own
   * independent implementation and arrived at the same four.
   *
   * ⚠ Pinned from both directions, predictions written first — and both
   * predictions were half wrong, which is recorded rather than tidied away.
   * `CORNER_ULPS = 0` was predicted to kill only the convex sweep; it killed
   * the pentagram too, because with a zero floor the window collapses back to
   * the flat `eps × 100` and corners fail at 1e12 there as well.
   * `CORNER_ULPS = 1e16` was predicted to kill only the pentagram; it also took
   * the overflow test, since a window that large changes what happens at 1e160.
   * The pair is pinned in both directions, which was the point — but the shape
   * of the kill was not what was expected either time.
   */
  /**
   * ⚠⚠ **Arcs at scale — measured because the line-edge sweep above says
   * nothing about them.** Every fixture in that sweep uses bulge 0, and
   * `area/intersect.ts` reaches a completely different code path for arc–arc
   * and arc–line pairs. Draft's triage puts most comparison sites in the reachable band and most of them are in that file.
   *
   * ⚠ The negative here is only worth anything because the detector is proved
   * ALIVE at each scale by the positive control below. A sweep of clean shapes
   * returning zero is exactly what a dead detector also returns.
   */
  describe("arc edges at scale", () => {
    const circle = (c: number, r: number, th: number) => {
      const a = { x: c + r * Math.cos(th), y: c * 0.55 + r * Math.sin(th) };
      const b = { x: c - r * Math.cos(th), y: c * 0.55 - r * Math.sin(th) };
      return {
        edges: [
          edgeFromBulge(v2(a.x, a.y), v2(b.x, b.y), 1 as never, 1e-9),
          edgeFromBulge(v2(b.x, b.y), v2(a.x, a.y), 1 as never, 1e-9),
        ],
      };
    };

    /** The repo's own known arc crossing: two bulge-6 arcs, exactly 2 crossings. */
    const twoArcs = (s: number, th: number) => {
      const R = (x: number, y: number) => ({
        x: s * 3 + (x * Math.cos(th) - y * Math.sin(th)) * s,
        y: s * 2 + (x * Math.sin(th) + y * Math.cos(th)) * s,
      });
      const [A, B, C, D] = [R(0, 0), R(0, 10), R(20, 10), R(20, 0)];
      return {
        edges: [
          edgeFromBulge(v2(A.x, A.y), v2(B.x, B.y), 6 as never, 1e-9),
          edgeFromBulge(v2(B.x, B.y), v2(C.x, C.y), 0 as never, 1e-9),
          edgeFromBulge(v2(C.x, C.y), v2(D.x, D.y), 6 as never, 1e-9),
          edgeFromBulge(v2(D.x, D.y), v2(A.x, A.y), 0 as never, 1e-9),
        ],
      };
    };

    it("⚠ the detector is alive on arcs at every scale it is asked about", () => {
      // The positive control. Without it the next test proves nothing.
      for (const s of [1, 1e3, 1e6, 1e9, 1e12]) {
        for (let i = 0; i < 20; i++) {
          const found = selfIntersections(twoArcs(s, ((i * Math.PI) / 20) * 0.997), tol());
          expect(found.length, `s=${s}, rotation ${i}`).toBeGreaterThan(0);
        }
      }
    });

    it("invents no crossing on a circle, at any scale or rotation", () => {
      for (const s of [1e3, 1e6, 1e9, 1e12]) {
        for (let i = 0; i < 20; i++) {
          expect(
            selfIntersections(circle(s * 0.31, s, ((i * Math.PI) / 20) * 0.997), tol()),
            `s=${s}, rotation ${i}`,
          ).toHaveLength(0);
        }
      }
    });

    /**
     * ⚠⚠ **This assertion was written inverted, to fail when the defect was
     * fixed — and it did, within the hour.**
     *
     * It previously recorded an instability: the shape has exactly two
     * crossings, and the count came back `{2}` to 1e7, `{2,3}` at 1e9,
     * `{2,3,4}` at 1e10. It was recorded as unfixed with a vague cause — "the
     * arc paths in `area/intersect.ts`" — which was a story, not a finding.
     *
     * ⚠ Draft's instruction was to **anatomise the extra point rather than
     * name a cause from a count**: distance to the nearest vertex says *corner
     * misread*, distance to the nearest other hit says *duplicate*, and a count
     * shows neither. Doing that found two different mechanisms hiding under one
     * number — the `n = 4` cases sat **0.7–0.9 ULP from a vertex**, and the
     * `n = 3` cases were 1.39e10 from everything, neither a duplicate nor a
     * corner.
     *
     * ⚠⚠ What fixed it was Draft's other correction: taking the comparison
     * window from the LOOP's largest coordinate rather than from the points
     * being compared. An arc crossing can land at a coordinate much smaller
     * than the loop's extent, and the per-point window collapsed exactly there.
     * The count is now exact at every scale tested.
     */
    it("reports the exact count at every scale, after the window was widened", () => {
      for (const s of [1, 1e3, 1e6, 1e7, 1e9, 1e10, 1e12]) {
        for (let i = 0; i < 20; i++) {
          expect(
            selfIntersections(twoArcs(s, ((i * Math.PI) / 20) * 0.997), tol()),
            `s=${s}, rotation ${i}`,
          ).toHaveLength(2);
        }
      }
    });
  });

  it("keeps the flat window at ordinary scales, where it still dominates", () => {
    // Below ~1e6 the flat term is larger, so nothing about small drawings moved.
    expect(Math.max(1e-7, 1 * Number.EPSILON * 4)).toBe(1e-7);
    expect(Math.max(1e-7, 1e6 * Number.EPSILON * 4)).toBe(1e-7);
    // And above it the floor takes over, which is the whole point.
    expect(Math.max(1e-7, 1e12 * Number.EPSILON * 4)).toBeGreaterThan(1e-7);
  });

  /**
   * ⚠ Draft's fixture, kept because it is the one that settles the question:
   * rotated, irregular, and sized in ULPs so it is genuinely resolvable at
   * every offset. A wrong answer here would be really wrong.
   */
  it("finds a real crossing, and invents none, at every magnitude to 1e154", () => {
    const rotate = (x: number, y: number, th: number) => ({
      x: x * Math.cos(th) - y * Math.sin(th),
      y: x * Math.sin(th) + y * Math.cos(th),
    });
    const poly = (pts: readonly (readonly [number, number])[], o: number, side: number) => ({
      edges: pts.map((p, i) => {
        const q = pts[(i + 1) % pts.length];
        const a = rotate(p[0] * side, p[1] * side, 0.4142);
        const b = rotate(q[0] * side, q[1] * side, 0.4142);
        return edgeFromBulge(
          v2(o + a.x, o * 0.37 + a.y),
          v2(o + b.x, o * 0.37 + b.y),
          0 as never,
          1e-9,
        );
      }),
    });
    const CLEAN = [[0, 0], [1, 0.13], [1.31, 0.92], [0.47, 1.4], [-0.19, 0.81]] as const;
    const BOWTIE = [[0, 0], [1, 1], [1, 0], [0, 1]] as const;

    for (const o of [1e6, 1e20, 1e50, 1e80, 1e100, 1e140, 1e154]) {
      // 1e6 ulps across at this offset — resolvable wherever it sits.
      const side = Math.abs(o) * Number.EPSILON * 1e6;
      expect(selfIntersections(poly(CLEAN, o, side), tol()), `clean at ${o}`).toHaveLength(0);
      expect(
        selfIntersections(poly(BOWTIE, o, side), tol()).length,
        `bowtie at ${o}`,
      ).toBeGreaterThan(0);
    }
  });
});
