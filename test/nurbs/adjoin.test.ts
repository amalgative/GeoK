import { describe, expect, it } from "vitest";

import { v3 } from "../../src/core/vec";
import { nurbsSurface, surfaceDomain, surfacePointAt } from "../../src/nurbs/surface";
import { adjoiningEdges, continueAcross } from "../../src/nurbs/adjoin";
import { crossingNear } from "../../src/nurbs/intersect3";
import { traceCrossing } from "../../src/nurbs/traceCrossing";
import { pairEnds } from "../../src/nurbs/pairEnds";
import { RING, RING_W, RING_KNOTS, plane, tol } from "./quadrics";

/**
 * ⚠⚠⚠ **Closing the gap `pairEnds` names in its own fixture.**
 *
 * `pairEnds` reports a `patchBoundary` end as loose and says why, and its test
 * records the reason: *"it continues onto an adjoining face, and pairing it needs
 * face adjacency this package does not have."* `adjoiningEdges` is that
 * adjacency, and this file drives it from the same shape of case — a cone cut by
 * a plane parallel to a generator, which runs out of SURFACE rather than out of
 * curve.
 *
 * ⚠ The cone is given as TWO patches of one cone rather than one, because a
 * continuation needs something to continue onto. `cone45` spans its whole height
 * about the apex and adjoins nothing, which is why its parabola is loose at both
 * ends and stays loose.
 */
const t = () => tol(1e-11, 1e-4);

/** A 45° cone patch truncated to `z ∈ [z0, z1]` — the same cone, a different `v`. */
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

describe("⚠⚠ where a curve that ran out of surface continues", () => {
  const LOWER = () => conePatch(1, 5);
  const UPPER = () => conePatch(5, 9);
  /** Parallel to a generator, so the section is a parabola. */
  const CUT = () => plane([0, 0, 4], [1, 0, 1], [0, 1, 0], 12, t());

  /**
   * ⚠⚠ **The control, and the whole file rests on it**: the two patches must
   * actually adjoin, and they must adjoin along the edge the test claims. If
   * they did not, `adjoiningEdges` finding an edge would be finding something
   * else.
   */
  it("⚠⚠ the control: the two patches share exactly one rim", () => {
    const lower = LOWER();
    const upper = UPPER();
    for (const s of [0.3, 0.7, 1.6, 2.4, 3.1]) {
      const a = surfacePointAt(lower, s, 1);
      const b = surfacePointAt(upper, s, 0);
      expect(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z), `at u=${s}`).toBeLessThan(1e-12);
    }
    // ⚠ And they are NOT the same patch: the far rims are 4 apart in z.
    expect(surfacePointAt(lower, 0.5, 0).z).toBeCloseTo(1, 12);
    expect(surfacePointAt(upper, 0.5, 1).z).toBeCloseTo(9, 12);
  });

  const parabolaOnLower = () => {
    const lower = LOWER();
    const cut = CUT();
    let seed = null as ReturnType<typeof crossingNear> | null;
    for (const u1 of [0.2, 1.2, 2.2, 3.2]) {
      const s = crossingNear(lower, cut, { u1, v1: 0.5, u2: 0.5, v2: 0.5 }, t());
      if (s.ok) {
        seed = s;
        break;
      }
    }
    if (seed === null || !seed.ok) throw new Error("no crossing seed");
    const curve = traceCrossing(lower, cut, seed.value, t(), 400_000);
    if (!curve.ok) throw new Error(curve.refusal.key);
    return { lower, cut, curve: curve.value };
  };

  /** ⚠ The premise: both ends are loose, for the reason `adjoiningEdges` exists. */
  it("⚠⚠ the premise: pairEnds leaves both ends loose, named patchBoundary", () => {
    const { lower, cut, curve } = parabolaOnLower();
    expect(curve.closed).toBe(false);
    const paired = pairEnds(lower, cut, [curve], t());
    expect(paired.ok).toBe(true);
    if (!paired.ok) return;
    expect(paired.value.vertices).toHaveLength(0);
    expect(paired.value.loose).toHaveLength(2);
    for (const end of paired.value.loose) expect(end.why).toBe("patchBoundary");
  });

  /**
   * ⚠⚠⚠ **The claim: a loose end's continuation is found, on the right patch,
   * on the right edge, to machine precision.**
   */
  it("⚠⚠⚠ a loose end is resolved onto the adjoining patch's rim", () => {
    const { lower, curve } = parabolaOnLower();
    const upper = UPPER();
    const end = curve.points[0];
    const point = surfacePointAt(lower, end.u1, end.v1);

    const found = adjoiningEdges(point, [upper], t());
    expect(found.ok).toBe(true);
    if (!found.ok) return;
    expect(found.value).toHaveLength(1);
    const [hit] = found.value;
    expect(hit.patch).toBe(0);
    expect(hit.edge).toBe("vLo");
    // ⚠⚠ Machine precision, not a tolerance: measured 3.56e-15 against the
    // nearest wrong edge of the SAME patch at 5.7 — fifteen orders of
    // discrimination, so nothing here rests on a chosen threshold.
    expect(hit.deviation).toBeLessThan(1e-12);
    // ⚠ And the parameter is usable: it evaluates back to the loose end.
    const back = surfacePointAt(upper, hit.u, hit.v);
    expect(Math.hypot(back.x - point.x, back.y - point.y, back.z - point.z)).toBeLessThan(1e-12);
    // ⚠ Both patches share the RING parameterisation, so `u` carries across.
    expect(hit.u).toBeCloseTo(end.u1, 6);
  });

  /**
   * ⚠⚠ **The discrimination, asserted rather than assumed.** A test that only
   * checks the right edge was found cannot tell a working search from one that
   * returns its first candidate. The other three edges of the same patch must be
   * nowhere near.
   */
  it("⚠⚠ the other three edges of that patch are nowhere near the point", () => {
    const { lower, curve } = parabolaOnLower();
    const upper = UPPER();
    const end = curve.points[0];
    const point = surfacePointAt(lower, end.u1, end.v1);
    const d = surfaceDomain(upper);
    const far = [
      surfacePointAt(upper, hitU(end.u1, d), d.v[1]),
      surfacePointAt(upper, d.u[0], 0.5),
      surfacePointAt(upper, d.u[1], 0.5),
    ];
    for (const q of far) {
      expect(Math.hypot(q.x - point.x, q.y - point.y, q.z - point.z)).toBeGreaterThan(1);
    }
  });

  /**
   * ⚠⚠ **An empty result is an ANSWER.** A curve reaching the outer boundary of
   * the model has no continuation, and that must not read as a failure — the
   * lower patch's own far rim adjoins nothing.
   */
  it("⚠⚠ no adjoining edge is an empty result, not a refusal", () => {
    const lower = LOWER();
    const outer = surfacePointAt(lower, 1.3, 0);
    const found = adjoiningEdges(outer, [UPPER()], t());
    expect(found.ok, "an unreachable point is not an error").toBe(true);
    if (!found.ok) return;
    expect(found.value).toHaveLength(0);
  });

  /**
   * ⚠⚠⚠ **A non-finite point matches NOTHING, and this exists because the
   * obvious comparison gets it backwards.** `NaN > tol` is false, so a `>` test
   * would skip its own `continue` and report every edge of every patch as
   * passing through a point that is not anywhere.
   */
  it("⚠⚠⚠ a non-finite point matches nothing rather than everything", () => {
    for (const bad of [v3(Number.NaN, 0, 0), v3(0, Number.POSITIVE_INFINITY, 0)]) {
      const found = adjoiningEdges(bad, [LOWER(), UPPER()], t());
      expect(found.ok).toBe(true);
      if (!found.ok) continue;
      expect(found.value, `${bad.x},${bad.y},${bad.z} matched something`).toHaveLength(0);
    }
  });

  /** ⚠ A corner is shared by more than two patches, and that is not an error. */
  it("⚠ every matching edge is reported, not the first", () => {
    const lower = LOWER();
    const upper = UPPER();
    const end = parabolaOnLower().curve.points[0];
    const point = surfacePointAt(lower, end.u1, end.v1);
    // The point is on lower's vHi AND upper's vLo — two patches, two edges.
    const found = adjoiningEdges(point, [lower, upper], t());
    expect(found.ok).toBe(true);
    if (!found.ok) return;
    expect(found.value).toHaveLength(2);
    expect(found.value.map((e) => `${e.patch}:${e.edge}`).sort()).toEqual(["0:vHi", "1:vLo"]);
  });

  it("⚠ no patches is a refusal, not an empty answer", () => {
    const found = adjoiningEdges(v3(0, 0, 0), [], t());
    expect(found.ok).toBe(false);
  });
});

/** The `u` of a point on the shared rim, for the far-edge comparison. */
const hitU = (u: number, d: { u: readonly [number, number] }) =>
  Math.min(d.u[1], Math.max(d.u[0], u));

/**
 * ⚠⚠⚠ **The curve continues, and it is checked against a CLOSED FORM rather than
 * against itself.**
 *
 * A 45° cone is `z = hypot(x, y)`; the cut plane through `(0,0,4)` spanned by
 * `(1,0,1)` and `(0,1,0)` is `z = 4 + x`. So the section satisfies
 * `x² + y² = (4 + x)²`, that is **`x = (y² − 16)/8`** — a parabola in closed
 * form. Every point of both segments is measured against it, so a continuation
 * that joined smoothly onto the WRONG curve would still fail.
 */
describe("⚠⚠⚠ a march that ran out of surface, continued", () => {
  const LOWER = () => conePatch(1, 5);
  const UPPER = () => conePatch(5, 9);
  const CUT = () => plane([0, 0, 4], [1, 0, 1], [0, 1, 0], 12, t());

  /** `|x − (y² − 16)/8|` — zero on the true section. */
  const residual = (q: { x: number; y: number; z: number }) =>
    Math.abs(q.x - (q.y * q.y - 16) / 8);

  const traceLower = () => {
    const lower = LOWER();
    const cut = CUT();
    let seed = null as ReturnType<typeof crossingNear> | null;
    for (const u1 of [0.2, 1.2, 2.2, 3.2]) {
      const s = crossingNear(lower, cut, { u1, v1: 0.5, u2: 0.5, v2: 0.5 }, t());
      if (s.ok) {
        seed = s;
        break;
      }
    }
    if (seed === null || !seed.ok) throw new Error("no seed");
    const curve = traceCrossing(lower, cut, seed.value, t(), 400_000);
    if (!curve.ok) throw new Error(curve.refusal.key);
    return { lower, cut, curve: curve.value };
  };

  const step = () => {
    const { lower, cut, curve } = traceLower();
    const patches = [lower, UPPER()];
    const end = curve.points[0];
    const point = surfacePointAt(lower, end.u1, end.v1);
    const out = continueAcross(
      patches,
      cut,
      { patch: 0, point, onOther: { u: end.u2, v: end.v2 } },
      t(),
    );
    if (!out.ok) throw new Error(out.refusal.key);
    return { patches, cut, curve, point, out: out.value };
  };

  it("⚠⚠⚠ it continues onto the upper patch, oriented from the join", () => {
    const { patches, point, out } = step();
    expect(out.kind).toBe("continued");
    if (out.kind !== "continued") return;
    expect(out.patch).toBe(1);
    expect(out.points.length).toBeGreaterThan(10);
    // ⚠⚠ points[0] is AT the join, whichever way the tracer happened to run.
    // Measured unoriented: 3.16e-12 at one end and 6.219 at the other.
    const first = surfacePointAt(patches[1], out.points[0].u1, out.points[0].v1);
    expect(
      Math.hypot(first.x - point.x, first.y - point.y, first.z - point.z),
      "points[0] must be the join",
    ).toBeLessThan(1e-9);
  });

  it("⚠⚠⚠ both segments lie on the analytic parabola", () => {
    const { patches, curve, out } = step();
    if (out.kind !== "continued") throw new Error("no continuation");
    const onLower = curve.points.map((c) => surfacePointAt(patches[0], c.u1, c.v1));
    const onUpper = out.points.map((c) => surfacePointAt(patches[1], c.u1, c.v1));
    for (const [name, pts] of [["lower", onLower], ["upper", onUpper]] as const) {
      const worst = pts.reduce((m, q) => Math.max(m, residual(q)), 0);
      expect(worst, `${name} segment leaves the section`).toBeLessThan(1e-9);
    }
    // ⚠ And the continuation is NEW curve, not a re-trace of the same span: the
    // two segments cover z 2..5 and 5..9, meeting at the shared rim.
    const zs = (pts: typeof onLower) => [
      Math.min(...pts.map((q) => q.z)),
      Math.max(...pts.map((q) => q.z)),
    ];
    // ⚠ The rims are ENDPOINTS of a march, so they are hit exactly.
    expect(zs(onLower)[1]).toBeCloseTo(5, 6);
    expect(zs(onUpper)[0]).toBeCloseTo(5, 6);
    expect(zs(onUpper)[1]).toBeCloseTo(9, 6);
    /**
     * ⚠⚠ **The parabola's VERTEX is not an endpoint, so it is sampled and not
     * landed on.** `z = 4 + x` with `x = (y² − 16)/8` bottoms out at `y = 0`,
     * `z = 2` — interior to the lower segment, which runs rim-to-rim through it.
     * A polyline straddles a smooth extremum, so the minimum sampled `z` is
     * ABOVE 2 by the step's own sagitta: measured 2.0000043. Asserting
     * `toBeCloseTo(2, 6)` was my error, not the mesher's — it demanded a
     * precision only an endpoint has.
     */
    expect(zs(onLower)[0]).toBeGreaterThanOrEqual(2);
    expect(zs(onLower)[0]).toBeLessThan(2.001);
  });

  /**
   * ⚠⚠ **An end with nothing beyond it reports so, rather than refusing.** The
   * lower patch's far rim at `z = 1` is the outer boundary of this two-patch
   * model, so the parabola genuinely stops there.
   */
  it("⚠⚠ an outer boundary reports noAdjoiningPatch", () => {
    const { lower, cut } = traceLower();
    const outer = surfacePointAt(lower, 1.3, 0);
    const out = continueAcross(
      [lower, UPPER()],
      cut,
      { patch: 0, point: outer, onOther: { u: 0.5, v: 0.5 } },
      t(),
    );
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.kind).toBe("noAdjoiningPatch");
  });

  /**
   * ⚠⚠ **The origin patch's own edge is not a continuation**, and excluding it
   * is not an optimisation: the join lies on it by construction, so without the
   * exclusion every step would continue onto the patch it just left.
   */
  it("⚠⚠ it does not continue back onto the patch it came from", () => {
    const { patches, point, curve } = step();
    const end = curve.points[0];
    // With ONLY the origin patch offered, there is nowhere to go.
    const out = continueAcross(
      [patches[0]],
      CUT(),
      { patch: 0, point, onOther: { u: end.u2, v: end.v2 } },
      t(),
    );
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.kind).toBe("noAdjoiningPatch");
  });

  /** ⚠ Several patches through one point is an outcome, not a guess. */
  it("⚠ more than one candidate is reported as ambiguous", () => {
    const { patches, point, curve } = step();
    const end = curve.points[0];
    // The upper patch offered TWICE is two distinct candidates at the join.
    const out = continueAcross(
      [patches[0], patches[1], UPPER()],
      CUT(),
      { patch: 0, point, onOther: { u: end.u2, v: end.v2 } },
      t(),
    );
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.kind).toBe("ambiguous");
    if (out.value.kind !== "ambiguous") return;
    expect(out.value.candidates.map((c) => c.patch).sort()).toEqual([1, 2]);
  });
});
