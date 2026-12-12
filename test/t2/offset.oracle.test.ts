import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { DRAFT_ROOT, draftSuffix } from "../draftCheckout";

import { nurbsCurve } from "../../src/nurbs/curve";
import { draftCurve, type DraftCurve, type DraftPoint } from "../../src/adapters/draft";
import { tolerance, type Tolerance } from "../../src/core/tolerance";
import { v3 } from "../../src/core/vec";

/**
 * Curve operations: *"Offset, intersect, divide, measure — all of which fall
 * out of the curve adapter."*
 *
 * Draft's design says `offsetCurve.ts` *"operates entirely over this
 * interface"*, and
 * this file is the check on that sentence. Nothing here is implemented in this
 * package; every function under test is Draft's, running on a NURBS it has
 * never seen.
 *
 * ⚠ **The claims are analytic, and that is deliberate for this half.** A
 * circle's curvature is exactly `1/r` at every point, whatever parameterisation
 * it arrives in — curvature is a property of the geometry, not of the
 * parameterisation — so it is a statement about the maths that neither
 * implementation can talk its way out of. It is also the cheapest strong test
 * of `deriv2` there is: `curvatureAt` is `cross(C', C'') / |C'|³`, so a second
 * derivative that is out by any factor at all shows up immediately.
 *
 * This is not an oracle test — a hand-computed expectation is not an oracle.
 * It is the narrower thing: a check that the maths is the maths.
 */

// ⚠ `DRAFT_ROOT` and the checkout's identity come from one module now — see
// `test/draftCheckout.ts` for the false regression that put them there.
const available = existsSync(DRAFT_ROOT);

interface OffsetModule {
  curvatureAt(c: DraftCurve, u: number): number;
  nearestOnCurve(
    c: DraftCurve,
    p: DraftPoint,
    tolerance?: number,
  ): { u: number; point: DraftPoint; distance: number };
  sideOfCurve(c: DraftCurve, p: DraftPoint): -1 | 0 | 1;
}

async function loadDraftOffset(): Promise<OffsetModule> {
  const path = `${DRAFT_ROOT}/src/engine/geometry/offsetCurve.ts`;
  const module = (await import(path)) as unknown as OffsetModule;
  for (const name of ["curvatureAt", "nearestOnCurve", "sideOfCurve"] as const) {
    if (typeof module[name] !== "function") throw new Error(`Draft no longer exports ${name}`);
  }
  return module;
}

function tol(): Tolerance {
  const built = tolerance(1e-9, 1e-5);
  if (!built.ok) throw new Error("unreachable");
  return built.value;
}

const R2 = Math.SQRT1_2;

/** The exact rational circle, as a Draft `Curve`. */
function circleCurve(radius: number, t: Tolerance): DraftCurve {
  const p = (x: number, y: number) => v3(x * radius, y * radius, 0);
  const built = nurbsCurve(
    {
      degree: 2,
      controls: [
        p(1, 0), p(1, 1), p(0, 1), p(-1, 1), p(-1, 0), p(-1, -1), p(0, -1), p(1, -1), p(1, 0),
      ],
      knots: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
      weights: [1, R2, 1, R2, 1, R2, 1, R2, 1],
    },
    t,
  );
  if (!built.ok) throw new Error(built.refusal.key);
  const adapted = draftCurve(built.value, t);
  if (!adapted.ok) throw new Error(adapted.refusal.key);
  return adapted.value;
}

describe("T2 — Draft's offset machinery over this kernel's curves" + draftSuffix(), () => {
  it("finds Draft where DRAFT_ROOT says it is", () => {
    if (!available) {
      console.log(`Draft is not at ${DRAFT_ROOT} — T2's offset checks are skipped.`);
    }
    /**
     * ⚠⚠ This used to be `expect(true).toBe(true)` beside a console.log, which
     * is a test that cannot fail reporting into a log nobody reads. Ten tests
     * in this repo also did `if (!available) return` — an early return counts
     * as PASSED, so a container with no Draft reported 531/531 while ten of
     * them checked nothing. They are real skips now, and skips are counted.
     *
     * ⚠ `DRAFT_EXPECTED=1` is how a caller that DID construct the sibling
     * layout says so. Then a missing Draft is a failure here rather than a
     * quiet reduction in coverage — a cross-repository run sets it, a bare clone
     * does not, and the rule still holds: this package passes without Draft.
     */
    if (process.env.DRAFT_EXPECTED === "1") {
      expect(available, `DRAFT_EXPECTED=1 but Draft is not at ${DRAFT_ROOT}`).toBe(true);
    }
    expect(typeof available, "availability must be decided, not undefined").toBe("boolean");
  });

  for (const radius of [1, 1e-3, 1e4]) {
    it.skipIf(!available)(`reads a curvature of exactly 1/${radius} off a circle of radius ${radius}`, async () => {
      const { curvatureAt } = await loadDraftOffset();
      const t = tol();
      const curve = circleCurve(radius, t);

      let worst = 0;
      // 199 parameters, avoiding the four knots where the rational circle's
      // PARAMETERISATION is only C⁰ — its geometry is smooth there and its
      // curvature is still 1/r, but the one-sided derivatives differ and
      // "the curvature at a knot" is two answers, not one.
      for (let i = 1; i < 200; i++) {
        const u = i / 200;
        if (Math.abs(u * 4 - Math.round(u * 4)) < 1e-12) continue;
        worst = Math.max(worst, Math.abs(Math.abs(curvatureAt(curve, u)) * radius - 1));
      }
      // Relative to the curvature itself, so the three radii are held to the
      // same standard rather than the small one being flattered.
      expect(worst).toBeLessThan(1e-11);
    });
  }

  it.skipIf(!available)("puts a straight line's curvature at zero", async () => {
    const { curvatureAt } = await loadDraftOffset();
    const t = tol();
    const built = nurbsCurve(
      { degree: 1, controls: [v3(0, 0, 0), v3(3, 4, 0)], knots: [0, 0, 1, 1] },
      t,
    );
    if (!built.ok) throw new Error(built.refusal.key);
    const adapted = draftCurve(built.value, t);
    if (!adapted.ok) throw new Error(adapted.refusal.key);
    for (let i = 0; i <= 10; i++) expect(curvatureAt(adapted.value, i / 10)).toBe(0);
  });

  it.skipIf(!available)("finds the nearest point on a circle, and which side of it a point is", async () => {
    const { nearestOnCurve, sideOfCurve } = await loadDraftOffset();
    const t = tol();
    const curve = circleCurve(2, t);

    // The nearest point on a circle to anything outside it lies on the ray from
    // the centre, at a distance of |p| − r. Nothing about the spline enters.
    for (const [x, y] of [[5, 0], [0, -7], [3, 4], [-2.5, 2.5]]) {
      const near = nearestOnCurve(curve, { x, y }, 1e-6);
      const magnitude = Math.hypot(x, y);
      expect(Math.abs(near.distance - (magnitude - 2))).toBeLessThan(1e-4);
      expect(Math.abs(Math.hypot(near.point.x, near.point.y) - 2)).toBeLessThan(1e-4);
      expect(Math.abs(near.point.x - (x * 2) / magnitude)).toBeLessThan(1e-4);
    }

    // A circle traversed counter-clockwise has its inside on the left, so the
    // two sides must at least be opposite — which is the part that depends on
    // `deriv` pointing the right way through the adapter's chain rule.
    expect(sideOfCurve(curve, { x: 0, y: 0 })).toBe(-sideOfCurve(curve, { x: 10, y: 0 }));
  });
});
