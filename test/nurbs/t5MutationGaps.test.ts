import { describe, expect, it } from "vitest";

import { tolerance, type Tolerance } from "../../src/core/tolerance";
import { cross, length, v2, v3 } from "../../src/core/vec";
import { edgeEnd, edgeStart } from "../../src/area/area";
import { nurbsSurface, surfaceDomain, surfaceJetAt } from "../../src/nurbs/surface";
import { crossingNear } from "../../src/nurbs/intersect3";
import { branchPointNear } from "../../src/nurbs/branchPoint";
import { traceCrossing, type CrossingCurve } from "../../src/nurbs/traceCrossing";
import { pairEnds } from "../../src/nurbs/pairEnds";
import { trimLoopsFromCurve } from "../../src/nurbs/trimLoops";
import { RING, RING_W, RING_KNOTS, cylinderY, cylinderZ, planeZ } from "./quadrics";

/**
 * ⚠⚠⚠ **The holes `npm run mutate` found in T5's intersection machinery on
 * 2026-09-19, closed.**
 *
 * 65 mutants were registered against the seven files T5 slices 2–4 are made of
 * and 40 died. Every survivor was classified among four causes — the test is weak, the design is wrong, the code is unreachable, a
 * redundant second guard covers the same case. **This file is only the first
 * cause**, and only where a fixture could be written that the existing suite
 * did not have. A survivor explained is not automatically a survivor to close:
 * the ones left open are left open on purpose, with the
 * mutant registered so the argument can go red when it expires.
 *
 * ⚠ Each test below names the mutant it kills, so the two can be checked
 * against each other rather than drifting apart.
 */

const tol = (modelling: number, tess: number): Tolerance => {
  const t = tolerance(modelling, tess);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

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

describe("⚠⚠ trimLoops — the two cases no fixture reached", () => {
  const PATCH = () => conePatch(1, 5);

  /**
   * ⚠⚠⚠ **Kills `trimLoops/side-ignores-the-span`.**
   *
   * `sideOf` asks `p.y === r.vLo && p.x >= r.uLo && p.x <= r.uHi`. Every curve
   * the suite fed it came from `traceCrossing`, which CLAMPS, so `p.x` was
   * always inside the span and dropping the span test changed nothing —
   * 0 failing of 2070.
   *
   * ⚠ `trimLoopsFromCurve` is exported and takes a bare `Vec2[]`, so the case
   * is reachable by any caller who is not the tracer: a point on the LINE
   * `v = vLo` but far outside the rectangle is not on the patch's boundary, and
   * accepting it would close a loop across open space — the failure the
   * boundary check exists to prevent.
   */
  it("⚠⚠ a point on the boundary's LINE but outside its span is not on the boundary", () => {
    const patch = PATCH();
    const d = surfaceDomain(patch);
    // Exactly on v = vLo, and far beyond uHi: collinear with the edge, not on it.
    const offEnd = v2(d.u[1] + 7, d.v[0]);
    const inside = v2((d.u[0] + d.u[1]) / 2, (d.v[0] + d.v[1]) / 2);
    const out = trimLoopsFromCurve(patch, [offEnd, inside], t());
    expect(out.ok, "a point past the end of an edge must not pass as a boundary end").toBe(false);
    if (out.ok) return;
    expect(out.refusal.key).toBe("geometry.refuse.parameterOutsideDomain");

    // ⚠ The control, so the refusal is attributable to the span and not to the
    // fixture: the SAME v, moved inside the span, is accepted as an end.
    const onEdge = v2((d.u[0] + d.u[1]) / 2, d.v[0]);
    const other = v2(d.u[0], (d.v[0] + d.v[1]) / 2);
    expect(trimLoopsFromCurve(patch, [onEdge, other], t()).ok).toBe(true);
  });

  /**
   * ⚠⚠⚠ **Kills `trimLoops/corner-at-an-end-emitted-twice`.**
   *
   * `boundaryWalk` collects corners STRICTLY between the two ends —
   * `along > 0 && along < span` — and `trimLoops.ts` says why: *"a corner AT
   * either end is already a vertex of the loop, and emitting it twice would put
   * a zero-length edge in the chain."* Weakening it to `>=` survived, because
   * the section curve's ends land in the middle of a side and `along === 0`
   * never happened.
   *
   * ⚠ A curve that ends ON a corner is ordinary geometry — it is where two
   * sides meet — so this hands it one directly and asserts the stated
   * consequence: no edge of either loop has zero length.
   */
  it("⚠⚠⚠ a curve ending exactly on a corner emits no zero-length edge", () => {
    const patch = PATCH();
    const d = surfaceDomain(patch);
    const corner = v2(d.u[0], d.v[0]);
    const mid = v2((d.u[0] + d.u[1]) / 2, (d.v[0] + d.v[1]) / 2);
    const onFar = v2(d.u[1], (d.v[0] + d.v[1]) / 2);
    const out = trimLoopsFromCurve(patch, [corner, mid, onFar], t());
    expect(out.ok, out.ok ? "" : out.refusal.key).toBe(true);
    if (!out.ok) return;

    let edges = 0;
    for (const [i, loop] of out.value.loops.entries()) {
      for (const [e, edge] of loop.edges.entries()) {
        const a = edgeStart(edge);
        const b = edgeEnd(edge);
        expect(
          Math.hypot(a.x - b.x, a.y - b.y),
          `loop ${i} edge ${e} has zero length — a corner was emitted twice`,
        ).toBeGreaterThan(0);
        edges++;
      }
    }
    // ⚠ Vacuity: a refusal or an empty loop would satisfy the loop above by
    // never running it.
    expect(edges, "no edges were examined").toBeGreaterThan(5);
  });
});

describe("⚠⚠ pairEnds — what the 1e-4 fixture could not see", () => {
  const steinmetz = (r: number) => {
    const tt = tol(r * 1e-11, r * 1e-4);
    const A = cylinderZ(r, -2 * r, 2 * r);
    const B = cylinderY(r, -2 * r, 2 * r);
    const curves: CrossingCurve[] = [];
    for (const u of [0.2, 0.4, 0.7, 1.3, 2.2, 2.6, 3.1, 3.7]) {
      const start = crossingNear(A, B, { u1: u, v1: 0.5, u2: 0.5, v2: 0.5 }, tt);
      if (!start.ok) continue;
      const curve = traceCrossing(A, B, start.value, tt, 400_000);
      if (curve.ok) curves.push(curve.value);
    }
    return { A, B, t: tt, curves };
  };

  /**
   * ⚠⚠⚠ **Kills nothing on its own — it closes a VACUITY, and that is the
   * finding.**
   *
   * `pairEnds.test.ts`'s *"keeps two vertices 1e-4 apart distinct, where a weld
   * would not"* asserts `signs.size === vertices.length`. **Both sides collapse
   * together**: merge the two vertices and the count is 1 and the number of
   * distinct signs is 1, so the equality holds and the test passes. It cannot
   * fail for the reason it is named for.
   *
   * Measured: `pairEnds/agreement-wide-enough-to-weld` — a bound 27 orders
   * looser — leaves that test GREEN and is caught only by two other files.
   *
   * ⚠ The second half of the same defect: that test's own `bound` is a LOCAL
   * recomputation of `64 * EPSILON**(2/3)`, so its two margin assertions are
   * checking the literal against itself and cannot see the module's constant
   * change at all. The remedy here is behavioural rather than arithmetic —
   * assert the COUNT the geometry demands, which no local copy can satisfy.
   */
  it("⚠⚠⚠ the Steinmetz edge yields exactly two vertices, counted not inferred", () => {
    const r = 3;
    const { A, B, t: tt, curves } = steinmetz(r);
    expect(curves.length, "the fixture must trace at all").toBeGreaterThan(3);
    const paired = pairEnds(A, B, curves, tt);
    expect(paired.ok).toBe(true);
    if (!paired.ok) return;

    // ⚠ The closed form: two branch points, at (±r, 0, 0). Asserted as a COUNT
    // rather than as agreement between two derived quantities.
    expect(
      paired.value.vertices.length,
      "a Steinmetz edge has exactly two branch points — a looser bound merges them",
    ).toBe(2);
    const xs = paired.value.vertices.map((v) => v.point.x).sort((a, b) => a - b);
    expect(xs[0]).toBeCloseTo(-r, 6);
    expect(xs[1]).toBeCloseTo(r, 6);
  });
});

describe("⚠⚠ branchPointNear — the guess that is already aligned", () => {
  /**
   * ⚠⚠⚠ **The case `branchPoint/degenerate-reference-accepted` showed nothing
   * reaches — and the fixture that reaches it is NOT the one I first wrote.**
   *
   * `branchPointNear` builds a reference direction from `n₁ × n₂` at the
   * starting guess and refuses when its length is zero: there is then nothing
   * to drive to zero and the position equations alone are three in four
   * unknowns. Mutating that guard survived, and so did mutating it together
   * with the non-finite backstop below it.
   *
   * ⚠⚠ **My first fixture for it was wrong and the failure was the test.** I
   * seeded the solver at the Steinmetz vertex, on the reasoning that the
   * normals are parallel AT a branch point. They are — but only to arithmetic:
   * measured there, `|n₁ × n₂|` is **1.92e-13**, not zero, so `len > 0` holds
   * and the solver simply converges. `!(len > 0)` asks for EXACT zero, which
   * curved surfaces essentially never produce.
   *
   * ⚠ Two parallel planes do, exactly: their normals are the same vector, so
   * the cross product is bit-zero. Measured `|n₁ × n₂| === 0` for both a
   * coincident and an offset pair — which is also real geometry a caller can
   * hand in, and the one `intersect3.ts` already keeps fixtures for.
   */
  it("⚠⚠⚠ refuses a start where the normals are EXACTLY parallel, at step 0", () => {
    const tt = tol(1e-9, 1e-4);
    const base = planeZ(0, tt);

    for (const [what, other] of [
      ["coincident", planeZ(0, tt)],
      ["parallel and offset", planeZ(1, tt)],
    ] as const) {
      // ⚠ The premise, asserted rather than assumed — this is the fixture
      // property the guard is about, and it is what the Steinmetz seed lacked.
      const a = surfaceJetAt(base, 0.5, 0.5);
      const b = surfaceJetAt(other, 0.5, 0.5);
      expect(
        length(cross(cross(a.du, a.dv), cross(b.du, b.dv))),
        `${what}: the fixture must make |n1 x n2| EXACTLY zero`,
      ).toBe(0);

      const solved = branchPointNear(
        base,
        other,
        {
          point: v3(0, 0, 0),
          u1: 0.5,
          v1: 0.5,
          u2: 0.5,
          v2: 0.5,
          gap: 0,
          // ⚠ `band` arrived the same day from the tangency work: it is
          // `tol.modelling / |sin θ|`, and these fixtures are built so that
          // |n1 x n2| is EXACTLY zero — which is what the assertion above pins.
          // So the band is infinite here, and that is the honest value rather
          // than a zero chosen to make a literal compile.
          band: Number.POSITIVE_INFINITY,
        },
        tt,
      );
      expect(solved.ok, `${what}: there is no direction to solve along`).toBe(false);
      if (solved.ok) continue;
      expect(solved.refusal.key, what).toBe("geometry.refuse.branchPointDegenerate");
    }
  });

  /**
   * ⚠ The control for the test above, and the half that makes it a test of the
   * GUARD rather than of the fixture: on geometry that HAS a branch point the
   * same solver converges onto it. So the refusals above are the degeneracy,
   * not an inability to solve.
   */
  it("⚠ the control: the same solver still finds a real branch point", () => {
    const r = 3;
    const tt = tol(r * 1e-11, r * 1e-4);
    const A = cylinderZ(r, -2 * r, 2 * r);
    const B = cylinderY(r, -2 * r, 2 * r);
    const near = crossingNear(A, B, { u1: 0.25, v1: 0.5, u2: 0.25, v2: 0.5 }, tt);
    expect(near.ok, near.ok ? "" : near.refusal.key).toBe(true);
    if (!near.ok) return;
    const solved = branchPointNear(A, B, near.value, tt);
    expect(solved.ok, solved.ok ? "" : solved.refusal.key).toBe(true);
    if (!solved.ok) return;
    expect(Math.abs(solved.value.point.x)).toBeCloseTo(r, 6);
  });
});
