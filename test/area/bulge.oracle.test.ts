import { existsSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { DRAFT_ROOT, draftSuffix } from "../draftCheckout";

import { edgeFromBulge, bulgeOfArc, sweepOf, type Bulge } from "../../src/area/bulge";
import { v2 } from "../../src/core/vec";
import { loopArea } from "../../src/area/area";

/**
 * The bulge seam, against Draft's own reader.
 *
 * ⚠⚠ **The sign convention here was NOT derived and believed.** `bulge.ts`
 * places the centre on the left normal of `p1 → p2`; whether that is correct is
 * decided by this file, against `bulgeToArc` in Draft's tree. Deriving a
 * perpendicular and trusting the derivation is exactly how a mirrored arc
 * ships: closed, right chord, right radius, wrong shape — the family this
 * collaboration has chased all day.
 */

// ⚠ `DRAFT_ROOT` and the checkout's identity come from one module now — see
// `test/draftCheckout.ts` for the false regression that put them there.
const available = existsSync(DRAFT_ROOT);

interface ArcModule {
  bulgeToArc: (
    p1: { x: number; y: number },
    p2: { x: number; y: number },
    bulge: number,
  ) => { center: { x: number; y: number }; radius: number } | null;
}
const loadDraftArc = async (): Promise<ArcModule> =>
  (await import(`${DRAFT_ROOT}/src/engine/geometry/arc.ts`)) as unknown as ArcModule;

/** ⚠ The one place a plain number becomes a Bulge in these tests. */
const bulge = (n: number): Bulge => n as Bulge;

describe("bulge — the seam with Draft's REGION" + draftSuffix(), () => {
  it("records whether Draft is present", () => {
    if (process.env.DRAFT_EXPECTED === "1") {
      expect(available, `DRAFT_EXPECTED=1 but Draft is not at ${DRAFT_ROOT}`).toBe(true);
    }
    expect(typeof available).toBe("boolean");
  });

  /**
   * ⚠⚠ **The convention, pinned where the plausible alternatives DISAGREE.**
   *
   * `tan(θ/4)`, `tan(θ/2)` and `θ/2` are all dimensionless and all agree at
   * zero, so a fixture set of rectangles — or of near-straight segments —
   * cannot distinguish them. These are chosen so the three answers differ by
   * far more than any tolerance could absorb.
   */
  it("⚠⚠ bulge is tan(sweep/4) — and the near misses are excluded by number", () => {
    // ±1 is a semicircle. Under tan(θ/2) a semicircle would be bulge ∞;
    // under θ/2 it would be π/2 ≈ 1.5708. Only tan(θ/4) gives exactly 1.
    expect(sweepOf(bulge(1))).toBeCloseTo(Math.PI, 12);

    // A quarter turn. tan(π/8)=0.41421, tan(π/4)=1, (π/2)/2=0.7854 — all far apart.
    expect(sweepOf(bulge(Math.tan(Math.PI / 8)))).toBeCloseTo(Math.PI / 2, 12);
    expect(Math.tan(Math.PI / 8)).toBeCloseTo(0.414213562373, 10);

    // A reflex arc: |bulge| > 1 sweeps more than half a circle.
    expect(sweepOf(bulge(2))).toBeGreaterThan(Math.PI);
    expect(sweepOf(bulge(2))).toBeCloseTo(4 * Math.atan(2), 12);
  });

  it("a semicircle on the unit chord has radius 1/2, and bulges to ONE definite side", () => {
    const e = edgeFromBulge(v2(0, 0), v2(1, 0), bulge(1), 1e-12);
    if (e.kind !== "arc") throw new Error("a semicircle is not a line");
    expect(e.radius).toBeCloseTo(0.5, 12);
    expect(e.centre.x).toBeCloseTo(0.5, 12);
    expect(e.centre.y).toBeCloseTo(0, 12);
    // ⚠ Which side is asserted by the oracle below, not by this file.
  });

  it("zero bulge is a LINE, not an arc of infinite radius", () => {
    const e = edgeFromBulge(v2(0, 0), v2(3, 4), bulge(0), 1e-12);
    expect(e.kind).toBe("line");
  });

  /**
   * ⚠⚠ **The area oracle, and the test that should have existed from the
   * first commit of this file.**
   *
   * A square of side 10 with one edge bulged encloses
   * `100 + r²(θ − sin θ)/2`, where `θ = 4·atan(b)` and `r = 5/sin(θ/2)`. That
   * number comes from π and the chord. It is not a comparison with Draft and
   * not a comparison with anything here — it is arithmetic.
   *
   * ⚠⚠ **This exists because the oracle beside it could not see a real bug.**
   * The `bulgeToArc` comparison asserts CENTRE and RADIUS, and centre and
   * radius were correct for all twenty-two inputs. The TRAVERSAL was wrong for
   * every reflex arc, and 43 of 43 was a true statement about the two
   * quantities that were right. I wrote, of that comparison, *"it asserted
   * centre and radius only, which happened to be right"* — and filed it as a
   * near miss instead of following it to the end of the thought. Draft's
   * session found the defect a day later, with this formula.
   *
   * ⚠ `1.01` and `-1` are in the sweep deliberately. At exactly `|b| = 1` the
   * apothem is zero, so `+1` and `-1` produced an identical `Edge`; a set that
   * brackets 1 without straddling it reports the semicircle as fine.
   */
  const BULGES = [0.1, 0.5, 0.9, 0.99, 1, 1.01, 1.5, 2, 3,
                  -0.1, -0.5, -0.9, -0.99, -1, -1.01, -1.5, -2, -3];

  for (const b of BULGES) {
    it(`⚠ area of a square with a ${b} bulge — from π and the chord, not from any implementation`, () => {
      const th = 4 * Math.atan(b);
      const r = 5 / Math.sin(th / 2);
      const expected = 100 + (r * r * (th - Math.sin(th))) / 2;
      const area = loopArea({
        edges: [
          { kind: "line", from: v2(0, 0), to: v2(10, 0) },
          { kind: "line", from: v2(10, 0), to: v2(10, 10) },
          edgeFromBulge(v2(10, 10), v2(0, 10), bulge(b), 1e-12),
          { kind: "line", from: v2(0, 10), to: v2(0, 0) },
        ],
      });
      expect(area, `bulge ${b}`).toBeCloseTo(expected, 8);
    });
  }

  /**
   * ⚠⚠ **Draft's own output, transcribed — so the convention is pinned even
   * where Draft is not.**
   *
   * The comparison below runs `bulgeToArc` directly and SKIPS without a
   * checkout. That leaves the single most dangerous number in T7 unpinned in
   * every container run and on every other machine — the exact shape of the
   * 34-tests-silently-inert hole found this morning. These seven rows are
   * Draft's actual printed output for the chord (0,0)→(10,0), so they hold
   * everywhere and need nothing installed.
   *
   * ⚠ Read off the table rather than asserted: a POSITIVE bulge on an eastward
   * chord puts the centre ABOVE and the arc sags BELOW. At |bulge| = 1 the
   * centre sits on the chord midpoint, and past 1 it crosses to the other
   * side — the reflex case a fixture set of gentle arcs never reaches.
   */
  const DRAFT_TABLE: readonly [number, number, number, number][] = [
    // bulge, centre.x, centre.y, radius
    [0.25, 5, 9.375, 10.625],
    [0.5, 5, 3.75, 6.25],
    [1, 5, 0, 5],
    [2, 5, -3.75, 6.25],
    [-0.5, 5, -3.75, 6.25],
    [-1, 5, -0, 5],
    [-2, 5, 3.75, 6.25],
  ];

  for (const [b, cx, cy, r] of DRAFT_TABLE) {
    it(`⚠ bulge ${b} on (0,0)→(10,0): centre (${cx}, ${cy}), r ${r} — Draft's own number`, () => {
      const e = edgeFromBulge(v2(0, 0), v2(10, 0), bulge(b), 1e-12);
      if (e.kind !== "arc") throw new Error("expected an arc");
      expect(e.centre.x).toBeCloseTo(cx, 9);
      expect(e.centre.y).toBeCloseTo(cy, 9);
      expect(e.radius).toBeCloseTo(r, 9);
    });
  }

  /**
   * ⚠⚠ **The angles legitimately DIFFER, and that is a seam fact worth a test
   * of its own rather than a silence.**
   *
   * Draft's `bulgeToArc` swaps start and end for a negative bulge so its
   * stored `Arc` is ALWAYS counter-clockwise; direction lives on the polyline,
   * not on the arc. This kernel's arc carries its own traversal direction, so
   * a negative bulge yields a DECREASING sweep. Both are coherent and they are
   * not the same contract.
   *
   * ⚠ Anyone converting back must not assume `startAngle` corresponds to
   * `from`. For a negative bulge it corresponds to `to`. That is precisely the
   * kind of correspondence that reads as obvious and is wrong half the time.
   */
  it("⚠⚠ a negative bulge sweeps BACKWARDS here — Draft stores the same arc forwards", () => {
    const e = edgeFromBulge(v2(0, 0), v2(10, 0), bulge(-0.5), 1e-12);
    if (e.kind !== "arc") throw new Error("expected an arc");
    expect(e.to - e.from, "a negative bulge is a clockwise traversal").toBeLessThan(0);
    const f = edgeFromBulge(v2(0, 0), v2(10, 0), bulge(0.5), 1e-12);
    if (f.kind !== "arc") throw new Error("expected an arc");
    expect(f.to - f.from, "a positive bulge is counter-clockwise").toBeGreaterThan(0);
  });

  it.skipIf(!available)("⚠⚠ agrees with Draft's bulgeToArc on centre and radius", async () => {
    const { bulgeToArc } = await loadDraftArc();
    const chords: [number, number, number, number][] = [
      [0, 0, 1, 0], [0, 0, 0, 1], [0, 0, -1, 0], [0, 0, 3, 4], [-2, 5, 7, -1],
    ];
    // ⚠ Both signs and both sides of 1: a convention error that only shows on
    // reflex arcs, or only on one sign, is the kind a tidy fixture set misses.
    const values = [0.1, -0.1, 0.5, -0.5, 1, -1, 2, -2, 0.9999, -3.5];

    let checked = 0;
    for (const [x1, y1, x2, y2] of chords) {
      for (const b of values) {
        const mine = edgeFromBulge(v2(x1, y1), v2(x2, y2), bulge(b), 1e-12);
        const theirs = bulgeToArc({ x: x1, y: y1 }, { x: x2, y: y2 }, b);
        expect(theirs, `Draft returned null for bulge ${b}`).not.toBe(null);
        if (mine.kind !== "arc" || theirs === null) throw new Error("expected an arc");
        expect(mine.centre.x, `centre.x, chord ${x1},${y1}→${x2},${y2}, bulge ${b}`)
          .toBeCloseTo(theirs.center.x, 10);
        expect(mine.centre.y, `centre.y, chord ${x1},${y1}→${x2},${y2}, bulge ${b}`)
          .toBeCloseTo(theirs.center.y, 10);
        expect(mine.radius, `radius, bulge ${b}`).toBeCloseTo(theirs.radius, 10);
        checked++;
      }
    }
    // ⚠ A loop that ran zero times passes every assertion inside it.
    expect(checked, "the comparison did not run").toBe(chords.length * values.length);
  });

  it("round-trips a bulge through an arc and back", () => {
    for (const b of [0.1, -0.1, 0.5, -0.5, 1, -1, 2, -2]) {
      const p1 = v2(0, 0);
      const p2 = v2(3, 4);
      const e = edgeFromBulge(p1, p2, bulge(b), 1e-12);
      if (e.kind !== "arc") throw new Error("expected an arc");
      const back = bulgeOfArc(e.centre, p1, p2, b > 0);
      expect(back, `round trip of bulge ${b}`).toBeCloseTo(b, 10);
    }
  });

  /**
   * ⚠⚠ **Self-checking type guard.** `@ts-expect-error` fails the build when the
   * line below it STOPS being an error, so a weakened brand — an optional
   * marker, a widened declaration — makes the directive unused and tsc says so.
   *
   * ⚠ Checked by `tsc --noEmit`, NOT by vitest. Running this file under vitest
   * alone proves nothing about it; the pre-push hook runs the typechecker first
   * for exactly that reason.
   */
  it("⚠⚠ a plain number is not a Bulge — and this fails if it becomes one", () => {
    // @ts-expect-error — 0.5 is unbranded; only `bulge()` may make one.
    const e = edgeFromBulge(v2(0, 0), v2(1, 0), 0.5, 1e-12);
    expect(e.kind).toBe("arc");
  });
});
