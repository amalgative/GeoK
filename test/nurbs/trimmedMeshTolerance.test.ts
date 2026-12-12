import { describe, expect, it } from "vitest";

import { v2 } from "../../src/core/vec";

import { crossingNear } from "../../src/nurbs/intersect3";
import { surfaceDomain, type NurbsSurface } from "../../src/nurbs/surface";
import { traceCrossing } from "../../src/nurbs/traceCrossing";
import { trimLoopsFromCurve } from "../../src/nurbs/trimLoops";
import { trimmedMesh, type TrimmedFaceMesh } from "../../src/nurbs/trimmedMesh";
import { trimmedSurface } from "../../src/nurbs/trimmed";
import { planeZ, sphere, tol } from "./quadrics";

/**
 * ⚠⚠⚠ **A mesh that MET its tolerance and one that ran out of budget, told
 * apart — which until 2026-09-19 a caller of `trimmedMesh` could not do.**
 *
 * `trimmedMesh` returned a bare `Mesh`, discarding the `worstDeviation` and the
 * stop reason `refineFace` had already computed. The half-space cut work
 * recorded what that cost, on the fixture rebuilt below: a ball cut by a
 * half-space read **0.99913766 at τ = 4e-3 and 0.99912817 at τ = 1e-3** — a
 * ratio moving the WRONG WAY as the tolerance tightened, which an inscribed
 * mesh may not do — because at both tolerances the mesh was pinned against
 * `DEFAULT_TRIANGLE_BUDGET`. **Refining had stopped refining, and nothing in
 * the return value said so.**
 *
 * ⚠ The fixture here is the same cut — `sphere(5)` divided by the plane
 * `z = 2`, a latitude circle, which crosses the surface's seam and so needs
 * `cutAcrossSeam`. It is deliberately NOT a synthetic one: an unreachable
 * tolerance asked of a toy patch would exercise the same branch while proving
 * nothing about the case that motivated it.
 */

const t = (e: number) => tol(1e-11, e);

/** The two regions `z = 2` cuts `sphere(5)` into, each meshed on its own. */
function ballRegions(tess: number, budget?: number): readonly TrimmedFaceMesh[] {
  const tt = t(tess);
  const sph: NurbsSurface = sphere(5, 0, tt);
  const cutter = planeZ(2, tt);
  const d = surfaceDomain(sph);
  /**
   * ⚠ Several seeds, because a seed is a guess: `crossingNear` can land on a
   * quadrant boundary of the rational ring and refuse. The same shape
   * `halfSpaceCut.test.ts` uses, and for the same reason.
   */
  let curve = null as ReturnType<typeof traceCrossing> | null;
  for (let i = 0; i < 8 && curve === null; i++) {
    const u1 = d.u[0] + ((d.u[1] - d.u[0]) * (i + 0.3)) / 8;
    for (const f of [0.5, 0.6, 0.7, 0.4, 0.8]) {
      const s = crossingNear(sph, cutter, { u1, v1: d.v[0] + (d.v[1] - d.v[0]) * f, u2: 0.5, v2: 0.5 }, tt);
      if (!s.ok) continue;
      const c = traceCrossing(sph, cutter, s.value, tt, 400_000);
      if (!c.ok) continue;
      curve = c;
      break;
    }
  }
  if (curve === null || !curve.ok) throw new Error(`no cut at τ=${tess}`);
  /**
   * ⚠⚠ `cutAcrossSeam` used to restore the end that the closure test deleted at
   * a seam, and this fixture depended on it. It is GONE: `traceCrossing` now
   * keeps that end itself, reporting `acrossSeam`, so the caller-side repair
   * would append a second copy of a point that is already there.
   *
   * ⚠ Two agents' work met here — the helper was deleted in the same hour this
   * fixture was written against it. The fixture is unchanged in what it
   * measures; only the repair it used to perform is now done upstream.
   */
  const loops = trimLoopsFromCurve(sph, curve.value.points.map((p) => v2(p.u1, p.v1)), tt);
  if (!loops.ok) throw new Error(`trimLoops: ${loops.refusal.key}`);
  return loops.value.loops.map((loop, which) => {
    const trim = trimmedSurface(sph, { outer: loop, holes: [] }, tt);
    if (!trim.ok) throw new Error(`trim ${which}: ${trim.refusal.key}`);
    const m = trimmedMesh(trim.value, tt, undefined, budget);
    if (!m.ok) throw new Error(`mesh ${which}: ${m.refusal.key}`);
    return m.value;
  });
}

/** ⚠ Memoised: the sweep below asks for the same three tolerances twice. */
const cache = new Map<number, readonly TrimmedFaceMesh[]>();
const regionsAt = (tess: number): readonly TrimmedFaceMesh[] => {
  const hit = cache.get(tess);
  if (hit) return hit;
  const made = ballRegions(tess);
  cache.set(tess, made);
  return made;
};

const meshOf = (m: TrimmedFaceMesh) => (m.met ? m.mesh : m.coarse);

/**
 * ⚠⚠⚠ **Telling a caller it hit a ceiling and giving no way to raise it is half
 * a feature.**
 *
 * `trimmedMesh` began reporting `stoppedBecause: "triangleBudget"` before it
 * accepted a budget — the number was hard-coded while `StepContext` had exposed
 * the same quantity to STEP callers for weeks. The asymmetry was the defect, not
 * the default.
 */
describe("⚠⚠ the triangle budget is the caller's", () => {
  it("⚠⚠⚠ the ball that was budget-limited converges when the caller raises it", () => {
    const tess = 1e-3;
    const capped = ballRegions(tess);
    const raised = ballRegions(tess, 400_000);

    // ⚠ Vacuity, and the premise: with the default this case IS budget-limited.
    // If that ever stops being true the test below is measuring nothing.
    const limited = capped.filter((m) => !m.met && m.stoppedBecause === "triangleBudget");
    expect(limited.length, "the default must still cap this case").toBeGreaterThan(0);

    /**
     * ⚠⚠ Every region that was budget-limited now MEETS the tolerance. Asserted
     * on `met` rather than on a triangle count, because a count is a fact about
     * this fixture and `met` is the property the caller asked for.
     */
    for (const m of raised) {
      expect(
        m.met,
        m.met ? "" : `still short: ${m.stoppedBecause}, ${m.worstDeviation} against ${m.asked}`,
      ).toBe(true);
    }
    // ⚠ And the raised meshes are genuinely bigger — a budget that changed
    // nothing would satisfy the assertion above if the default had been ample.
    const before = capped.reduce((n, m) => n + meshOf(m).triangles.length, 0);
    const after = raised.reduce((n, m) => n + meshOf(m).triangles.length, 0);
    expect(after, `${before} triangles then ${after}`).toBeGreaterThan(before);
  }, 300_000);

  it("⚠⚠ a budget of ZERO is honoured rather than silently replaced by the default", () => {
    /**
     * ⚠⚠ `0` is falsy, so a `budget || DEFAULT` spelling would silently ignore
     * it — the defect this asserts against is a one-character one. A default
     * parameter is immune, and this is what says so.
     */
    // ⚠ 2e-2, not 4e-2: the seed search in this fixture finds no cut at 4e-2,
    // which failed this test for a reason that had nothing to do with budgets.
    const starved = ballRegions(2e-2, 0);
    for (const m of starved) {
      expect(m.met, "a budget of ZERO cannot meet any tolerance").toBe(false);
      if (m.met) continue;
      expect(m.stoppedBecause).toBe("triangleBudget");
    }
    expect(starved.length, "both regions measured").toBe(2);
  }, 120_000);
});

describe("⚠⚠⚠ trimmedMesh says whether it met the tolerance it was given", () => {
  /**
   * ⚠⚠⚠ **The verdict is a SIGN, and it is the sign of the same subtraction on
   * both arms.**
   *
   * `met` is not an independent opinion beside `worstDeviation`: it is exactly
   * `worstDeviation <= asked`, and a result where those disagree is the defect
   * a flag would have re-introduced one level down. Asserting the sign rather
   * than the boolean is what makes that checkable — a predicate that always
   * returns `true` passes "met is true" and fails this.
   *
   * ⚠ `asked` is only on the coarse arm, deliberately: on the met arm the
   * tolerance asked for is the caller's own argument and repeating it would be
   * a second copy to drift.
   */
  it("⚠⚠ met and coarse are the two signs of (worstDeviation − asked)", () => {
    let mets = 0;
    let coarses = 0;
    for (const tess of [2e-2, 1e-3]) {
      for (const r of regionsAt(tess)) {
        if (r.met) {
          mets++;
          expect(r.worstDeviation - tess, `τ=${tess} met`).toBeLessThanOrEqual(0);
          /**
           * ⚠⚠ And NOT zero. A mesh that measured nothing reports a worst of 0
           * and satisfies every `<= tolerance` assertion ever written about it —
           * `an emptiness that typechecks`. This fixture's faces are curved, so
           * a deviation of exactly zero is impossible and means the measurement
           * did not happen.
           */
          expect(r.worstDeviation, `τ=${tess} measured nothing`).toBeGreaterThan(0);
          /**
           * ⚠ And the refiner SPENDS the tolerance rather than starting inside
           * it — `refineFace`'s own note says it keeps no headroom by
           * construction. Measured here: 1.9995e-2 against 2e-2, a ratio of
           * 0.99975. A mesh landing far under the request would mean the
           * fixture had stopped exercising refinement at all.
           */
          expect(r.worstDeviation / tess, `τ=${tess} did not refine to the ask`).toBeGreaterThan(0.5);
        } else {
          coarses++;
          expect(r.worstDeviation - r.asked, `τ=${tess} coarse`).toBeGreaterThan(0);
          expect(r.asked, `τ=${tess} reports the tolerance it was given`).toBe(tess);
        }
      }
    }
    // ⚠ Vacuity: BOTH arms were reached. One tolerance meets and one does not,
    // so a change that makes every result met — or every result coarse — is a
    // failure here rather than a green run with half the assertions skipped.
    expect(mets, "the met arm was never reached").toBe(2);
    expect(coarses, "the coarse arm was never reached").toBe(2);
  }, 60_000);

  /**
   * ⚠⚠⚠ **The motivating case, PINNED: the ball is over its triangle budget at
   * τ = 1e-3 and now says so.**
   *
   * Measured 2026-09-19 on this fixture:
   *
   *     τ = 2e-2   met      4,476 / 7,964 triangles    2.0e-2
   *     τ = 4e-3   met     24,656 / 54,454             4.0e-3
   *     τ = 1e-3   COARSE 100,001 / 100,001            1.4e-3 and 4.4e-3
   *
   * **Both regions stop at 100,001 against `DEFAULT_TRIANGLE_BUDGET` of
   * 100,000**, one at 1.36× and one at 4.40× the tolerance asked for. Before
   * this change both came back as an ordinary `Mesh` and every consumer treated
   * them as meshes that had met 1e-3.
   *
   * ⚠⚠ **This pin fires when the budget is raised, and that is its job.** If
   * `DEFAULT_TRIANGLE_BUDGET` grows enough for this face, `met` flips to true
   * and this test goes red — telling whoever raised it that the case it was
   * written for is gone. Delete it then; do not loosen it.
   */
  it("⚠⚠⚠ the ball at τ=1e-3 is budget-limited, and names the budget", () => {
    const regions = regionsAt(1e-3);
    // ⚠ Vacuity: a cut that produced one region, or none, would satisfy every
    // `for` loop below without measuring anything.
    expect(regions, "the plane must divide the sphere in two").toHaveLength(2);
    for (const [which, r] of regions.entries()) {
      expect(r.met, `region ${which} must still be budget-limited`).toBe(false);
      if (r.met) continue;
      /**
       * ⚠⚠ **`triangleBudget`, not `rounds`, and the difference is what a
       * caller would DO.** `triangleBudget` says raise the budget and that
       * asking for a finer tolerance will make it worse; `rounds` says the
       * refinement path needs more iterations at this one tolerance;
       * `noSplittableEdge` says the trim boundary is the constraint and neither
       * helps. Reported as one word rather than left to be inferred from a
       * triangle count next to a constant.
       */
      expect(r.stoppedBecause, `region ${which}`).toBe("triangleBudget");
      /**
       * ⚠⚠⚠ And the count is AT the budget, which is what makes the word above
       * a measurement rather than a label. This is the assertion that caught
       * the two regions disagreeing: the in-loop budget check runs at the top
       * of a round, so a face crossing the cap on the last round's split used
       * to fall out reporting `rounds` at 100,001 triangles while its sibling
       * reported `triangleBudget` at the same 100,001.
       *
       * ⚠⚠ "At" is now "within the last round's rationed marks of", measured
       * 2026-09-24: once B-spline triangles are measured to the nearest point,
       * region 1 loses four rounds to a stall (143, 5, 2 and 1 marks while one
       * triangle holds the worst at 40.37τ) and round 23 ends at **99,997**,
       * one mark a round. It said `rounds`; `refineFace` now names a face whose
       * last round was cut short by the room `triangleBudget`, and this test
       * failed on that word before it did. Region 0 is at 100,001.
       */
      expect(r.coarse.triangles.length, `region ${which}`).toBeGreaterThan(99_990);
      /**
       * ⚠⚠⚠ **And the deviation REPORTED for a coarse face is not below the
       * truth.** The sphere's exact distance, `|5 − |p||`, at 28 points of every
       * triangle. A face over its limit was only SAMPLED at three midpoints
       * and a centroid, and the reported worst was measured before the last
       * round's split: region 0 reported 1.0847τ against 1.1351τ found here,
       * region 1 2.5569τ against 2.5997τ, once the nearest-point measure took
       * away the over-read that had hidden it (1.3621τ against 1.3615τ).
       * Sharpened like a met face and measured on the mesh returned, they
       * read 1.1438τ and 3.2412τ.
       */
      const mesh = r.coarse;
      let exact = 0;
      for (const [a, b, c] of mesh.triangles) {
        const A = mesh.positions[a];
        const B = mesh.positions[b];
        const C = mesh.positions[c];
        for (let i = 0; i <= 6; i++) {
          for (let j = 0; j <= 6 - i; j++) {
            const w0 = i / 6;
            const w1 = j / 6;
            const w2 = 1 - w0 - w1;
            const x = A.x * w0 + B.x * w1 + C.x * w2;
            const y = A.y * w0 + B.y * w1 + C.y * w2;
            const z = A.z * w0 + B.z * w1 + C.z * w2;
            exact = Math.max(exact, Math.abs(5 - Math.hypot(x, y, z)));
          }
        }
      }
      expect(r.worstDeviation, `region ${which} reported below the exact ${exact}`).toBeGreaterThanOrEqual(exact);
    }
  }, 60_000);

  /**
   * ⚠⚠⚠ **Refine and watch, rather than threshold — and the watching is the
   * point, because the defect this closes was found by someone doing it.**
   *
   * The deviation must FALL as the tolerance tightens, for as long as the mesh
   * is meeting its request. The moment it stops falling, the verdict has to say
   * why. Asserting the DIFFERENCE and its sign rather than a bound on each
   * value is what makes a mesh that quietly stopped improving a failure here.
   */
  it("⚠⚠⚠ the deviation falls with the tolerance while met, and is named when it stops", () => {
    const seen: string[] = [];
    let previous = Number.POSITIVE_INFINITY;
    let metRuns = 0;
    for (const tess of [2e-2, 4e-3, 1e-3]) {
      // ⚠ Region 0 throughout, so this is one face refined, not two compared.
      const r = regionsAt(tess)[0];
      seen.push(`τ=${tess} met=${r.met} worst=${r.worstDeviation.toExponential(4)}`);
      if (r.met) {
        metRuns++;
        // ⚠ SIGNED, and strictly: equal would mean refinement achieved nothing.
        expect(r.worstDeviation - previous, `τ=${tess} must improve on ${previous}`).toBeLessThan(0);
        previous = r.worstDeviation;
      } else {
        /**
         * ⚠⚠ A coarse result may still be BETTER than the previous one — this
         * face goes 4.0e-3 → 1.4e-3 as it crosses from met to budget-limited —
         * so "it got worse" is the wrong thing to require. What must hold is
         * that it fell SHORT of what was asked and said which wall it hit.
         */
        expect(r.worstDeviation).toBeGreaterThan(r.asked);
        expect(r.stoppedBecause, `τ=${tess}`).not.toBe("tolerance" as never);
      }
    }
    // ⚠ Vacuity: three tolerances measured, and at least two of them met — a
    // sweep where everything is coarse never exercises the signed comparison.
    expect(seen, seen.join(" | ")).toHaveLength(3);
    expect(metRuns, seen.join(" | ")).toBe(2);
  }, 90_000);

  /**
   * ⚠⚠⚠ **The coarse mesh is not reachable without narrowing, and this is the
   * assertion that says so — enforced by `tsc`, not by a convention.**
   *
   * The whole argument for a union over a flag is that a flag can be skipped.
   * `@ts-expect-error` fails the build if the line it guards ever STOPS being
   * an error, so reverting `TrimmedFaceMesh` to a `Mesh` with a boolean on it
   * breaks `npx tsc --noEmit` here rather than silently passing every test in
   * this directory.
   *
   * ⚠ `src/nurbs/surface.ts` made the same change for `TessellatedSurface` and
   * has no such guard; it is cheap, so it is here.
   */
  it("⚠⚠ a bare mesh cannot be read off the result", () => {
    const r = regionsAt(2e-2)[0];
    // @ts-expect-error `positions` is on `mesh` or `coarse`, never on the union.
    const hidden = r.positions;
    expect(hidden).toBeUndefined();
    // @ts-expect-error `mesh` exists only after narrowing on `met`.
    const unnarrowed = r.mesh;
    expect(unnarrowed === undefined || typeof unnarrowed === "object").toBe(true);
    // ⚠ And the narrowed reads do work, or the two above would pass vacuously
    // on a type that has no members at all.
    expect(meshOf(r).triangles.length).toBeGreaterThan(100);
  }, 60_000);
});
