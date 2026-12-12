import { describe, expect, it } from "vitest";

import { v2, v3 } from "../../src/core/vec";
import { edgeEnd, edgeStart, loopArea } from "../../src/area/area";
import { nurbsSurface, surfaceDomain } from "../../src/nurbs/surface";
import { crossingNear } from "../../src/nurbs/intersect3";
import { traceCrossing } from "../../src/nurbs/traceCrossing";
import { trimLoopsFromCurve } from "../../src/nurbs/trimLoops";
import { trimmedSurface } from "../../src/nurbs/trimmed";
import { RING, RING_W, RING_KNOTS, plane, tol } from "./quadrics";

/**
 * ⚠⚠⚠ **A section curve cuts a patch in two, and the test is an EXACT
 * invariant rather than a snapshot: the two regions' parameter areas must sum to
 * the domain rectangle's.**
 *
 * Measured: 2.740688327648 + 1.259311672352 = 4, residual **0.000e+0** on a
 * domain of `u ∈ [0,4] × v ∈ [0,1]`. Nothing is compared against a figure I
 * wrote down; the rectangle's area is the oracle.
 *
 * ⚠ Both loops are returned and neither is chosen. Which side is kept depends on
 * the boolean being performed and is not visible from the geometry — see
 * `trimLoops.ts`.
 */
const t = () => tol(1e-11, 1e-4);

const conePatch = (z0: number, z1: number) => {
  const r = nurbsSurface(
    {
      degreeU: 2,
      degreeV: 1,
      controls: RING.map(([cx, cy]) => [v3(cx * z0, cy * z0, z0), v3(cx * z1, cy * z1, z1)]),
      weights: RING.map((_, i) => [RING_W[i], RING_W[i]]),
      knotsU: RING_KNOTS,
      knotsV: [0, 0, 1, 1],
    },
    t(),
  );
  if (!r.ok) throw new Error(`cone patch: ${r.refusal.key}`);
  return r.value;
};

describe("⚠⚠⚠ the two regions a section curve cuts a patch into", () => {
  const PATCH = () => conePatch(1, 5);

  /** The section, in the patch's own `(u, v)`. */
  const sectionUv = () => {
    const patch = PATCH();
    const cut = plane([0, 0, 4], [1, 0, 1], [0, 1, 0], 12, t());
    let seed = null as ReturnType<typeof crossingNear> | null;
    for (const u1 of [0.2, 1.2, 2.2, 3.2]) {
      const s = crossingNear(patch, cut, { u1, v1: 0.5, u2: 0.5, v2: 0.5 }, t());
      if (s.ok) {
        seed = s;
        break;
      }
    }
    if (seed === null || !seed.ok) throw new Error("no seed");
    const curve = traceCrossing(patch, cut, seed.value, t(), 400_000);
    if (!curve.ok) throw new Error(curve.refusal.key);
    return { patch, uv: curve.value.points.map((p) => v2(p.u1, p.v1)) };
  };

  /**
   * ⚠⚠ **The control the whole file rests on: the ends are EXACTLY on the
   * boundary, not close to it.** `trimLoops` tests membership by `===` because a
   * `(u,v)` tolerance is not the caller's — on a cylinder `u` is radians and `v`
   * is millimetres. If the tracer ever stopped clamping, that exactness would go
   * and every test below would be resting on luck.
   */
  it("⚠⚠ the control: both ends land bit-exactly on a domain bound", () => {
    const { patch, uv } = sectionUv();
    const d = surfaceDomain(patch);
    for (const p of [uv[0], uv[uv.length - 1]]) {
      expect(p.y === d.v[1], `v=${p.y} is not exactly ${d.v[1]}`).toBe(true);
      expect(p.x > d.u[0] && p.x < d.u[1]).toBe(true);
    }
  });

  it("⚠⚠⚠ the two regions' areas sum to the domain rectangle, exactly", () => {
    const { patch, uv } = sectionUv();
    const out = trimLoopsFromCurve(patch, uv, t());
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const d = surfaceDomain(patch);
    const rectangle = (d.u[1] - d.u[0]) * (d.v[1] - d.v[0]);
    /**
     * ⚠⚠⚠ **Computed from the returned LOOPS, not read from `areas` — and this
     * exists because the first version read `areas` and a mutation returning the
     * SAME loop twice passed it.** `areas` is derived beside `loops` rather than
     * from them, so asserting on it tests the arithmetic and not the geometry:
     * the producer's own number satisfied a test that the thing it describes did
     * not. The same shape as a consumer that ignores its result.
     */
    const [a, b] = out.value.loops.map((l) => Math.abs(loopArea(l)));
    expect(a + b - rectangle, "the two regions do not tile the domain").toBe(0);
    // ⚠ And they must DIFFER, or the same loop returned twice would satisfy the
    // sum as readily — which is exactly what it did before this line.
    expect(Math.abs(a - b)).toBeGreaterThan(1);
    // ⚠ And the reported figures must agree with the loops, so the two cannot
    // drift apart later.
    expect(out.value.areas[0]).toBe(a);
    expect(out.value.areas[1]).toBe(b);
  });

  /**
   * ⚠⚠ **The corner logic, asserted by counting.** Both ends are on the same
   * side, so the short way round crosses NO corner and the long way crosses all
   * four — a difference of exactly four edges. A walk that cut corners would
   * produce a chord across the domain and the same area sum would not hold.
   */
  it("⚠⚠ the long way round crosses four corners and the short way none", () => {
    const { patch, uv } = sectionUv();
    const out = trimLoopsFromCurve(patch, uv, t());
    if (!out.ok) throw new Error(out.refusal.key);
    const [long, short] = out.value.loops[0].edges.length > out.value.loops[1].edges.length
      ? [out.value.loops[0], out.value.loops[1]]
      : [out.value.loops[1], out.value.loops[0]];
    expect(long.edges.length - short.edges.length).toBe(4);
    // The curve contributes the same edges to both.
    expect(short.edges.length).toBe(uv.length - 1 + 1);
  });

  /** ⚠ A Loop is closed by ADJACENCY, so the chain must actually close. */
  it("⚠⚠ each loop closes exactly, end to start", () => {
    const { patch, uv } = sectionUv();
    const out = trimLoopsFromCurve(patch, uv, t());
    if (!out.ok) throw new Error(out.refusal.key);
    for (const [i, loop] of out.value.loops.entries()) {
      for (let e = 0; e + 1 < loop.edges.length; e++) {
        const a = edgeEnd(loop.edges[e]);
        const b = edgeStart(loop.edges[e + 1]);
        expect(Math.hypot(a.x - b.x, a.y - b.y), `loop ${i} breaks at edge ${e}`).toBe(0);
      }
      const last = edgeEnd(loop.edges[loop.edges.length - 1]);
      const first = edgeStart(loop.edges[0]);
      expect(Math.hypot(last.x - first.x, last.y - first.y), `loop ${i} does not close`).toBe(0);
    }
  });

  it("⚠ both loops are accepted as trims of the patch they came from", () => {
    const { patch, uv } = sectionUv();
    const out = trimLoopsFromCurve(patch, uv, t());
    if (!out.ok) throw new Error(out.refusal.key);
    for (const [i, loop] of out.value.loops.entries()) {
      const trimmed = trimmedSurface(patch, { outer: loop, holes: [] }, t());
      expect(trimmed.ok, `loop ${i} rejected: ${trimmed.ok ? "" : trimmed.refusal.key}`).toBe(true);
    }
  });

  /**
   * ⚠⚠ A curve ending INSIDE the patch does not divide it, and pretending
   * otherwise would close the loop across open space.
   */
  it("⚠⚠ a curve that does not reach the boundary is refused", () => {
    const { patch, uv } = sectionUv();
    const inside = [...uv.slice(0, -1), v2(2, 0.5)];
    const out = trimLoopsFromCurve(patch, inside, t());
    expect(out.ok).toBe(false);
  });

  /**
   * ⚠⚠⚠ **The exactness is DELIBERATE BRITTLENESS, and this is the test that
   * says so — because nothing else could.**
   *
   * A mutation replacing `p.y === r.vHi` with `|p.y − r.vHi| < 0.4` **survived
   * every other test in this file.** It had to: every input is exactly on the
   * bound, so a tolerance and an equality give the same answer, and a claim that
   * exactness matters cannot be tested by inputs that are exact.
   *
   * So the claim is pinned from the other side: an end a nanometre of PARAMETER
   * short of the bound is **refused**. That is brittle on purpose — a `(u,v)`
   * tolerance is not the caller's and there is no defensible value for one — and
   * the brittleness is safe only because the control test above pins the
   * tracer's clamping as bit-exact. ⚠ If that control ever fails, this
   * refusal is what turns a changed tracer into a refusal rather than into
   * silently missing faces.
   */
  it("⚠⚠⚠ an end NEARLY on the boundary is refused, not accepted", () => {
    const { patch, uv } = sectionUv();
    const d = surfaceDomain(patch);
    const nudged = [...uv];
    nudged[0] = v2(uv[0].x, d.v[1] - 1e-9);
    const out = trimLoopsFromCurve(patch, nudged, t());
    expect(out.ok, "a near-boundary end must not pass as a boundary end").toBe(false);
    // ⚠ The control: unnudged, the very same curve is accepted — so the refusal
    // is attributable to the nudge and not to the fixture.
    expect(trimLoopsFromCurve(patch, uv, t()).ok).toBe(true);
  });

  it("⚠ fewer than two points is refused", () => {
    const out = trimLoopsFromCurve(PATCH(), [v2(0, 0)], t());
    expect(out.ok).toBe(false);
  });
});
