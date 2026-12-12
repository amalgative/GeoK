import { existsSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { DRAFT_ROOT, draftSuffix } from "../draftCheckout";

import { draftCurve, type DraftCurve, type DraftPoint } from "../../src/adapters/draft";
import { tolerance, type Tolerance } from "../../src/core/tolerance";
import { v3 } from "../../src/core/vec";
import { nurbsCurve } from "../../src/nurbs/curve";

/**
 * T2 across SCALE and DISTANCE FROM THE ORIGIN — the two axes that cost T3, T6
 * and T7 real defects, applied to the tier that was never swept.
 *
 * ⚠⚠ T2 is the one place where **Draft's algorithms run over this kernel's
 * curves**, so a defect here belongs to neither repository. That is exactly
 * the seam every finding landed on today, and it is the last tier with no
 * evidence about either axis.
 *
 * ⚠ These SKIP without a checkout of Draft, and there is no honest way around
 * it: the functions under test are Draft's. Recorded rather than hidden — this
 * file contributes nothing to a container run, which is the shape that cost 34
 * silently-inert tests this morning.
 */

// ⚠ `DRAFT_ROOT` and the checkout's identity come from one module now — see
// `test/draftCheckout.ts` for the false regression that put them there.
const available = existsSync(DRAFT_ROOT);

interface OffsetModule {
  curvatureAt(c: DraftCurve, u: number): number;
  nearestOnCurve(c: DraftCurve, p: DraftPoint): { u: number; point: DraftPoint; distance: number };
  sideOfCurve(c: DraftCurve, p: DraftPoint): -1 | 0 | 1;
}
const load = async (): Promise<OffsetModule> =>
  (await import(`${DRAFT_ROOT}/src/engine/geometry/offsetCurve.ts`)) as unknown as OffsetModule;

const tol = (modelling = 1e-9): Tolerance => {
  const t = tolerance(modelling, 1e-3);
  if (!t.ok) throw new Error("unreachable");
  return t.value;
};

const R2 = Math.SQRT1_2;

/** An exact circle of `radius`, centred at `(at, at)`. */
function circleAt(radius: number, at: number, t: Tolerance): DraftCurve {
  const p = (x: number, y: number) => v3(x * radius + at, y * radius + at, 0);
  const built = nurbsCurve(
    {
      degree: 2,
      controls: [p(1, 0), p(1, 1), p(0, 1), p(-1, 1), p(-1, 0), p(-1, -1), p(0, -1), p(1, -1), p(1, 0)],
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

describe("T2 across scale and distance from the origin" + draftSuffix(), () => {
  it("records whether Draft is present", () => {
    if (process.env.DRAFT_EXPECTED === "1") {
      expect(available, `DRAFT_EXPECTED=1 but Draft is not at ${DRAFT_ROOT}`).toBe(true);
    }
    expect(typeof available).toBe("boolean");
  });

  /**
   * ⚠⚠ Curvature of a circle is **exactly 1/R**, wherever it sits. It is
   * invariant under translation and scales as 1/R — a property of the geometry,
   * not of either implementation, so it is arithmetic rather than a comparison.
   *
   * ⚠ The tolerance widens with distance and it is COMPUTED, not chosen: a
   * coordinate at 1e6 is held to about one ulp there, so a circle of radius 1
   * is already a slightly different circle before any code runs. Demanding a
   * fixed 1e-9 would fail for a reason that is not this repository's.
   *
   * ⚠⚠ **WHAT THESE SEVEN CANNOT SEE, measured rather than assumed.** Scaling
   * the whole curve by 1.001 does not fail one of them, because `curvature ×
   * radius` is invariant under uniform scaling — the radius moves with it.
   * They test PRECISION at scale and distance; they cannot test whether the
   * scale itself is right. The two tests below do fail on that perturbation,
   * which is why they are here and not merely additional.
   */
  for (const [radius, at] of [
    [1, 0], [1, 1e3], [1, 1e6], [1e-3, 0], [1e-3, 1e3], [1e3, 0], [1e3, 1e6],
  ] as const) {
    it.skipIf(!available)(`⚠ curvature of a radius-${radius} circle at ${at} is 1/${radius}`, async () => {
      const { curvatureAt } = await load();
      const c = circleAt(radius, at, tol());
      const mag = Math.max(Math.abs(at), radius);
      const ulp = 2 ** (Math.floor(Math.log2(Math.max(mag, 1))) - 52);
      const bound = Math.max((ulp / radius) * 64, 1e-9);

      let worst = 0;
      let checked = 0;
      for (let i = 0; i <= 16; i++) {
        const k = curvatureAt(c, i / 16);
        worst = Math.max(worst, Math.abs(Math.abs(k) * radius - 1));
        checked++;
      }
      expect(checked, "the sweep did not run").toBe(17);
      expect(worst, `worst ${worst.toExponential(2)} exceeds inherited ${bound.toExponential(2)}`)
        .toBeLessThan(bound);
    });
  }

  it.skipIf(!available)("⚠⚠ nearest point moves WITH the curve — it does not stay near the origin", async () => {
    const { nearestOnCurve } = await load();
    for (const at of [0, 1e3, 1e6]) {
      const c = circleAt(10, at, tol());
      // A point on the +x axis well outside the circle: the nearest boundary
      // point is at (at + 10, at), and its distance is the excess.
      const probe = { x: at + 25, y: at };
      const n = nearestOnCurve(c, probe);
      expect(n.distance, `distance at ${at}`).toBeCloseTo(15, at === 0 ? 6 : 3);
      // ⚠ The failure this catches: a result computed about the origin would
      // put the nearest point near (10, 0) at every offset, and the distance
      // would grow with `at` rather than staying 15.
      expect(Math.abs(n.point.x - (at + 10)) / Math.max(at, 1)).toBeLessThan(1e-6);
    }
  });

  it.skipIf(!available)("⚠ inside stays inside at every offset — a sign that does not survive translation is no sign", async () => {
    const { sideOfCurve } = await load();
    const signs = new Set<number>();
    for (const at of [0, 1e3, 1e6, 1e9]) {
      const c = circleAt(10, at, tol());
      signs.add(sideOfCurve(c, { x: at, y: at }));
    }
    // ⚠ Asserted as ONE distinct value, not as a particular value. Which sign
    // means "inside" is Draft's convention and not this file's business; that
    // it is the SAME everywhere is.
    expect(signs.size, `the inside of a circle changed sign with position: ${[...signs]}`).toBe(1);
    // ⚠ And it must not be 0 — that would be "on the boundary", which is the
    // no-direction failure this repository found in its own winding today.
    expect([...signs][0], "the centre of a circle is not on its boundary").not.toBe(0);
  });
});
