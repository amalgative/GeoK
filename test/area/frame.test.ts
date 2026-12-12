import { describe, expect, it } from "vitest";

import { areaBoolean, areaFrameOf, type AreaFrame } from "../../src/area/boolean";
import { edgeStart, loopArea, type Area, type Edge } from "../../src/area/area";
import { boundsOf } from "../../src/area/split";
import { tolerance } from "../../src/core/tolerance";
import { v2, type Vec2 } from "../../src/core/vec";
import type { Result } from "../../src/core/refusal";

/**
 * ⚠⚠⚠ **`areaBoolean`'s frame — one origin for every boolean that must agree.**
 *
 * The defect this answers is not a tolerance and cannot be fixed with one.
 * `areaBoolean` computes near the origin and moves the result back, and its
 * origin was `boundsOf` of **the operand pair**. Two calls with different pairs
 * get different origins; `(p − o) + o` is not `p`; and a vertex that two
 * results must share comes back as two doubles one ulp apart, welding to
 * nothing. One such ulp, from a subtraction that should have closed, was
 * followed all the way to `shell()` refusing `shellFaceDegenerate`.
 *
 * ⚠ The remedy asserted here is EXACT and has no epsilon in it: with the same
 * `o` for every call, `(p − o) + o` may still be wrong, but it is wrong
 * *identically*, so the vertices coincide. That is the property, and it is the
 * caller's to arrange because only the caller knows which calls must agree.
 *
 * ## What each part of this file is for
 *
 * 1. **A witness in the plane**, with no NURBS above it, that reproduces the
 *    real failure's shape: different corners, moved vertices, one-ulp twins.
 * 2. **The refusal**, both ways round — a bad frame refuses AND a good one does
 *    not, because a gate wedged permanently shut passes every "it refuses" test.
 * 3. **What a frame does NOT buy**, pinned rather than left to decay.
 */

const tol = () => {
  const t = tolerance(1e-9, 0.01);
  if (!t.ok) throw new Error("unreachable");
  return t.value;
};

/**
 * ⚠ Every double written so that two results compare BIT for bit.
 *
 * `JSON.stringify` is nearly this — V8 prints the shortest decimal that round
 * trips — but it renders `-0` as `0`, and a sign on a zero coordinate is
 * exactly the kind of difference this file exists to notice. `Object.is` is the
 * only comparison that separates them.
 */
const dump = (value: unknown): string =>
  JSON.stringify(value, (_k, v) =>
    typeof v === "number" ? (Object.is(v, -0) ? "-0" : String(v)) : v,
  );

const shot = (r: Result<readonly Area[]>): string =>
  r.ok ? `ok:${dump(r.value)}` : `refused:${r.refusal.key}:${dump(r.refusal.params ?? {})}`;

// ── A witness in the plane, with no NURBS above it ─────────────────────────

/**
 * ⚠⚠ **A jagged terrain, and the two regions it separates, cut by one box.**
 *
 * This is the half-space cut's failure in miniature and entirely in the
 * plane: two areas that share a boundary, each intersected with the same third
 * area, as two separate calls. The cut cone reaches it through a traced
 * crossing curve, a trim division and a mesh; nothing here needs any of that,
 * which is why this file can run in 30 ms and go red the moment the arithmetic
 * moves.
 *
 * ⚠⚠ **The coordinates carry FULL 53-bit mantissas, deliberately.** A first
 * attempt built the terrain from a smooth formula and measured **zero** moved
 * vertices, because `y = c + a(u−2)²` rounds to a double whose low bits are
 * already related to `c` — the round trip then recovers it every time. The
 * failure needs ordinary numbers, of the kind a traced curve produces, so the
 * heights come from a 53-bit generator: two 32-bit draws, which is the standard
 * construction and is deterministic from a fixed seed.
 *
 * ⚠ The dip near `u = 2` is what makes the two operand pairs disagree. The
 * region ABOVE the terrain has its lowest point in that dip — around `0.24` —
 * while the region BELOW reaches `y = 0`, so the two pairs' box corners differ
 * in `y` by a quarter. That is the same shape as the real case, where the
 * second corner was a parabola's own minimum `v`.
 */
const terrain = ((): readonly Vec2[] => {
  let s = 0x9e3779b9 >>> 0;
  const bits32 = () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s;
  };
  const u53 = () => ((bits32() >>> 5) * 67108864 + (bits32() >>> 6)) / 9007199254740992;
  const pts: Vec2[] = [];
  const N = 81;
  for (let i = 0; i < N; i++) {
    const u = (4 * i) / (N - 1);
    const inDip = Math.abs(u - 2) < 0.5;
    pts.push(v2(u, inDip ? 0.24 + 0.05 * u53() : 0.5 + 0.45 * u53()));
  }
  return pts;
})();

const poly = (pts: readonly Vec2[]): Area => {
  const edges: Edge[] = [];
  for (let i = 0; i < pts.length; i++) {
    edges.push({ kind: "line", from: pts[i], to: pts[(i + 1) % pts.length] });
  }
  return { outer: { edges }, holes: [] };
};

/** Everything under the terrain, down to `y = 0`. Its corner is the origin. */
const below = poly([v2(0, 0), v2(4, 0), ...[...terrain].reverse()]);
/** Everything over it, up to `y = 1.2`. Its corner is the dip's lowest point. */
const above = poly([...terrain, v2(4, 1.2), v2(0, 1.2)]);
/** The cutter. Its floor at `y = 0.45` crosses the terrain twice, at the dip. */
const box = poly([v2(0.3, 0.45), v2(3.7, 0.45), v2(3.7, 1.5), v2(0.3, 1.5)]);

const vertsOf = (r: readonly Area[]): Vec2[] => {
  const out: Vec2[] = [];
  for (const a of r) for (const l of [a.outer, ...a.holes]) for (const e of l.edges) out.push(edgeStart(e));
  return out;
};
const key = (p: Vec2) => `${dump(p.x)}|${dump(p.y)}`;

/** Both intersections, and how their vertices line up. */
const compose = (frame?: AreaFrame) => {
  const lo = areaBoolean(below, box, "intersect", tol(), frame);
  const hi = areaBoolean(above, box, "intersect", tol(), frame);
  if (!lo.ok) throw new Error(`below: ${lo.refusal.key}`);
  if (!hi.ok) throw new Error(`above: ${hi.refusal.key}`);
  const v = vertsOf(lo.value);
  const w = vertsOf(hi.value);
  const wKeys = new Set(w.map(key));
  let identical = 0;
  let nearMiss = 0;
  let worst = 0;
  for (const p of v) {
    if (wKeys.has(key(p))) { identical++; continue; }
    for (const q of w) {
      const d = Math.hypot(p.x - q.x, p.y - q.y);
      if (d > 0 && d < 1e-12) { nearMiss++; worst = Math.max(worst, d); }
    }
  }
  /**
   * ⚠⚠ **A SIGNED measure, on purpose.** Every area number in this package is
   * `|u × v| / 2` and therefore orientation-blind — a winding defect shipped
   * here once behind exactly that. `loopArea` keeps the sign, so a piece built
   * from the wrong side of the terrain shows up as a cancellation rather than
   * as agreement.
   */
  const signed = [...lo.value, ...hi.value].reduce((sum, a) => sum + loopArea(a.outer), 0);
  return { lo: lo.value, hi: hi.value, v, w, identical, nearMiss, worst, signed };
};

describe("⚠⚠⚠ two booleans over a shared boundary, with and without one frame", () => {
  const pairLo = areaFrameOf([below, box]);
  const pairHi = areaFrameOf([above, box]);
  const shared = areaFrameOf([below, above, box]);

  it("⚠⚠ the two operand pairs choose DIFFERENT corners, which is the whole cause", () => {
    expect(pairLo).toEqual({ x: 0, y: 0 });
    expect(pairHi.x).toBe(0);
    // The dip's floor, which only the upper region's pair can see.
    expect(pairHi.y).toBeGreaterThan(0.24);
    expect(pairHi.y).toBeLessThan(0.29);
    // ⚠ Vacuity: a test that the corners differ is worthless if they are equal.
    expect(pairHi.y).not.toBe(pairLo.y);
    // The frame over ALL THREE is the lower of the two, and the same object
    // reaches both calls.
    expect(shared).toEqual({ x: 0, y: 0 });
  });

  it("⚠⚠⚠ under the upper pair's corner, 8 of 81 terrain vertices fail (p − o) + o === p", () => {
    const moved = (o: AreaFrame) =>
      terrain.filter((p) => p.x - o.x + o.x !== p.x || p.y - o.y + o.y !== p.y).length;
    expect(moved(pairLo), "a zero shift moves nothing").toBe(0);
    expect(moved(shared), "and neither does the shared frame, here").toBe(0);
    expect(moved(pairHi), "the other pair's shift moves 8 of 81").toBe(8);
    // ⚠ Vacuity, both ends: a terrain of three points would also pass "8 < 81",
    // and one where every vertex moved would say nothing about which pair.
    expect(terrain.length).toBe(81);
    expect(moved(pairHi)).toBeLessThan(terrain.length);
  });

  it("⚠⚠⚠ WITHOUT a frame the shared boundary comes back one ulp apart", () => {
    const r = compose();
    // ⚠ Vacuity: the composition must have produced a boundary to disagree on.
    expect(r.v.length).toBe(54);
    expect(r.w.length).toBe(54);
    expect(r.identical).toBe(46);
    expect(r.nearMiss).toBe(6);
    // One ulp at v ≈ 0.5, and nothing like a tolerance. `tol.modelling` here is
    // 1e-9, seven orders of magnitude away — no widening reaches this and none
    // should: these are not two nearby vertices, they are one vertex translated
    // and translated back.
    expect(r.worst).toBe(1.1102230246251565e-16);
  });

  it("⚠⚠⚠ WITH one frame every shared vertex is bit-identical and none is near", () => {
    const r = compose(shared);
    expect(r.v.length).toBe(54);
    expect(r.w.length).toBe(54);
    // The six that were a ulp out are now exact, and nothing is merely close.
    expect(r.identical).toBe(52);
    expect(r.nearMiss).toBe(0);
    expect(r.worst).toBe(0);
    // ⚠ Vacuity: 52 of 54 rather than 54 of 54 because two vertices are the
    // box's own far corners, which only one of the two results contains. A
    // check demanding all 54 would be asserting something false.
    expect(r.identical).toBeLessThan(r.v.length);
  });

  it("⚠⚠ the SIGNED total is exact with one frame and is not without it", () => {
    // Below ∩ box is two strips either side of the dip, above ∩ box is one
    // region; together they tile the box between y = 0.45 and y = 1.2, which is
    // 3.4 × 0.75 = 2.55 — and positively, because nothing here is inside out.
    const withFrame = compose(shared).signed;
    const without = compose().signed;
    expect(withFrame).toBe(2.55);
    expect(without).not.toBe(withFrame);
    expect(without).toBeCloseTo(2.55, 12);
    // ⚠ The sign is the point: an area-shaped check cannot see a reversed
    // piece, and `Math.abs` here would pass with one region inside out.
    expect(withFrame).toBeGreaterThan(0);
  });

  it("⚠ each call on its own is unchanged by naming its own pair's frame", () => {
    for (const [name, x] of [["below", below], ["above", above]] as const) {
      const implicit = areaBoolean(x, box, "intersect", tol());
      const explicit = areaBoolean(x, box, "intersect", tol(), areaFrameOf([x, box]));
      expect(shot(explicit), name).toBe(shot(implicit));
    }
  });
});

// ── The refusal, and the gate mutated both ways ────────────────────────────

describe("⚠⚠ a frame that is not a position refuses, and one that is does not", () => {
  const sq = (dx: number) => poly([v2(dx, 0), v2(dx + 1, 0), v2(dx + 1, 1), v2(dx, 1)]);

  /**
   * ⚠⚠ A frame reaches EVERY coordinate of both operands, so one number that is
   * not finite does not spoil an edge — it empties the answer. That is
   * `nonFiniteEdge`'s argument applied to the one input that is not part of the
   * drawing, and it is why this has a key of its own rather than borrowing
   * `areaCoordinateNotFinite`, whose message names an edge and an outline.
   */
  for (const [what, frame] of [
    ["NaN x", v2(Number.NaN, 0)],
    ["NaN y", v2(0, Number.NaN)],
    ["+Infinity x", v2(Number.POSITIVE_INFINITY, 0)],
    ["−Infinity y", v2(0, Number.NEGATIVE_INFINITY)],
    ["NaN both", v2(Number.NaN, Number.NaN)],
  ] as const) {
    it(`refuses a frame with ${what}`, () => {
      const r = areaBoolean(sq(0), sq(0.5), "union", tol(), frame);
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.areaFrameNotFinite");
      // Parameters, never a rendered sentence — and both coordinates are
      // reported, because "one of them is wrong" is not actionable.
      expect(Object.keys(r.refusal.params ?? {}).sort()).toEqual(["x", "y"]);
    });
  }

  /**
   * ⚠⚠⚠ **The gate mutated the other way.** A guard wedged permanently shut
   * passes every "it refuses" test above and breaks every caller, and this
   * repository has shipped that shape before. These are the frames that must
   * get through.
   */
  for (const [what, frame] of [
    ["the origin", v2(0, 0)],
    ["a negative corner", v2(-1e3, -1e3)],
    ["a signed zero", v2(-0, -0)],
    ["a denormal", v2(Number.MIN_VALUE, 0)],
    ["the pair's own corner", areaFrameOf([sq(0), sq(0.5)])],
  ] as const) {
    it(`accepts ${what}`, () => {
      const r = areaBoolean(sq(0), sq(0.5), "union", tol(), frame);
      expect(r.ok ? "" : (r as { refusal: { key: string } }).refusal.key).toBe("");
      if (!r.ok) return;
      // ⚠ And it must still be the right answer, not merely a non-refusal:
      // two unit squares half overlapping enclose 1.5.
      const total = r.value.reduce((s, a) => s + Math.abs(loopArea(a.outer)), 0);
      expect(total).toBeCloseTo(1.5, 9);
    });
  }

  it("⚠ omitting the frame is not the same as passing a bad one", () => {
    expect(areaBoolean(sq(0), sq(0.5), "union", tol()).ok).toBe(true);
    expect(areaBoolean(sq(0), sq(0.5), "union", tol(), undefined).ok).toBe(true);
  });
});

// ── areaFrameOf itself ─────────────────────────────────────────────────────

describe("⚠ areaFrameOf", () => {
  const sq = (dx: number, dy: number) => poly([v2(dx, dy), v2(dx + 1, dy), v2(dx + 1, dy + 1), v2(dx, dy + 1)]);

  it("⚠⚠ answers for an EMPTY list rather than returning null", () => {
    // `boundsOf` returns null, which is right for a question about a box. This
    // is a question about where to compute, and every list has an answer. A
    // null here would put `?? …` on every call site, and the fallback a caller
    // reaches for is `undefined` — which silently means *per pair*, the defect.
    expect(boundsOf([])).toBe(null);
    expect(areaFrameOf([])).toEqual({ x: 0, y: 0 });
  });

  it("⚠⚠ over a SUPERSET it is the corner of everything, not of any pair", () => {
    const a = sq(10, 10);
    const b = sq(0, 5);
    const c = sq(5, 0);
    expect(areaFrameOf([a, b])).toEqual({ x: 0, y: 5 });
    expect(areaFrameOf([a, c])).toEqual({ x: 5, y: 0 });
    // ⚠ The point of the whole exercise: neither pair's corner is the other's,
    // and the composition's corner is below both.
    expect(areaFrameOf([a, b, c])).toEqual({ x: 0, y: 0 });
  });

  it("⚠ does not depend on the order the areas are given in", () => {
    const a = sq(10, 10);
    const b = sq(0, 5);
    const c = sq(5, 0);
    expect(areaFrameOf([c, a, b])).toEqual(areaFrameOf([a, b, c]));
  });
});

// ── What a frame does NOT buy ──────────────────────────────────────────────

describe("⚠⚠ what supplying a frame does NOT do, pinned rather than assumed", () => {
  /** A square rotated off the axes, so every crossing has to be computed. */
  const rot = (x: number, y: number, th: number) => {
    const c = Math.cos(th);
    const s = Math.sin(th);
    const p = (dx: number, dy: number) => v2(x + dx * c - dy * s, y + dx * s + dy * c);
    return poly([p(0, 0), p(1, 0), p(1, 1), p(0, 1)]);
  };

  /**
   * ⚠⚠⚠ **A caller that supplies a frame takes on the localisation, and the
   * cost is measured here rather than asserted.**
   *
   * The default corner is as close to the operands as a box corner gets, and
   * that closeness is the whole reason the shift exists. A frame far from them
   * puts the arithmetic back where doubles have no digits to spare — and it is
   * not refused, because the only honest threshold would be the COMPOSITION's
   * extent and this function cannot see the composition. So it is measured and
   * said out loud instead, which is the other way to keep a hazard visible.
   *
   * Measured, two unit squares overlapping at the origin, union area 1.632215:
   *
   *     frame at 1e3    1.6322154929149648   ratio 1.000000000
   *     frame at 1e6    1.632215493001087    ratio 1.000000000
   *     frame at 1e9    1.6322155233244402   ratio 1.000000019
   *     frame at 1e12   1.6321962475776672   ratio 0.999988209
   *     frame at 1e15   1.59375              ratio 0.976433570
   *
   * ⚠⚠ The last row is the shape that matters: **2.4% wrong and `ok: true`**,
   * which is the one outcome a caller cannot tell from a correct one.
   *
   * ⚠ This is a pin on KNOWN-WRONG behaviour. If it goes red because the answer
   * became right, that is news and not a break.
   *
   * ⚠⚠ And the hazard needed the FRAME moved, not the geometry. A first version
   * of this test moved the operands out to 1e12 and compared a near frame with
   * `(0, 0)`, and measured **bit-identical results at every distance** — because
   * a result is shifted BACK onto the operands' own grid, which rounds away
   * whatever precision the localisation bought. The frame only costs a caller
   * anything when it is far from geometry that is not.
   */
  it("⚠⚠⚠ a frame far from the operands returns 2.4% of nothing, with ok: true", () => {
    const a = rot(0, 0, 0.3);
    const b = rot(0.4, 0.4, 0.3);
    const areaWith = (frame: AreaFrame) => {
      const r = areaBoolean(a, b, "union", tol(), frame);
      if (!r.ok) throw new Error(r.refusal.key);
      return r.value.reduce((s, x) => s + Math.abs(loopArea(x.outer)), 0);
    };
    const good = areaWith(areaFrameOf([a, b]));
    const far = areaWith(v2(1e15, 1e15));
    // ⚠ Vacuity, and the reference: the default frame's answer is the one the
    // rest of this file trusts, so it has to be right to twelve digits first.
    expect(good).toBeCloseTo(1.6322154929149362, 12);
    expect(far).toBe(1.59375);
    expect(Math.abs(far / good - 1)).toBeGreaterThan(0.02);
    // ⚠ And it did NOT refuse, which is the part that makes this a hazard
    // rather than an inconvenience.
    expect(areaBoolean(a, b, "union", tol(), v2(1e15, 1e15)).ok).toBe(true);
  });

  /**
   * ⚠ And the property a frame DOES buy is not that the round trip is exact —
   * it is that it is exact-or-wrong **identically**. Stated because the
   * difference is the whole design and is easy to overstate.
   */
  it("⚠⚠ a shared frame does not make (p − o) + o === p; it makes it the same for all", () => {
    const o = areaFrameOf([above, box]);
    const someMove = terrain.some((p) => p.y - o.y + o.y !== p.y);
    expect(someMove, "the upper pair's corner still moves vertices").toBe(true);
    // ⚠ But moved the same way twice, which is what makes the results agree.
    for (const p of terrain) {
      expect(Object.is(p.y - o.y + o.y, p.y - o.y + o.y)).toBe(true);
    }
    const once = terrain.map((p) => p.y - o.y + o.y);
    const twice = terrain.map((p) => p.y - o.y + o.y);
    expect(dump(once)).toBe(dump(twice));
  });
});
