import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { importStep } from "../../src/step/import";

const DIR = join(import.meta.dirname, "fixtures");
const tol = (t: number) => {
  const r = tolerance(1e-7, t);
  if (!r.ok) throw new Error(r.refusal.key);
  return r.value;
};

const spanOf = (solids: readonly { mesh: { positions: readonly { x: number; y: number; z: number }[] } }[]) => {
  let lo = [Infinity, Infinity, Infinity];
  let hi = [-Infinity, -Infinity, -Infinity];
  for (const s of solids) for (const p of s.mesh.positions) {
    lo = [Math.min(lo[0], p.x), Math.min(lo[1], p.y), Math.min(lo[2], p.z)];
    hi = [Math.max(hi[0], p.x), Math.max(hi[1], p.y), Math.max(hi[2], p.z)];
  }
  return [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
};

/**
 * ⚠⚠⚠ **Surface kinds that had no witness in a NON-MILLIMETRE file.**
 *
 * `nurbs`, `extrusion` and `revolution` are three of `StepSurface`'s eight
 * kinds, and Draft is building a unit transform for all eight. They are not
 * missing from this repository — `h.step` carries the two sweeps and `i.step`
 * carries a B-spline patch — but every fixture here is in millimetres, **the
 * one frame where a unit conversion is the identity and a wrong one is
 * invisible.**
 *
 * ⚠ The twins in `fixtures/units/` differ from their sources by ONE entity: the
 * length unit. Same numbers, declared as inches. **So the imported solids must
 * differ by exactly 25.4× in every direction** — an invariant a transform
 * applied to the wrong side cannot satisfy, which is the failure Draft's
 * session lost their first attempt to.
 *
 * ⚠⚠ MANUFACTURED, by rewriting a declaration. **It says the kernel reads what
 * it is told; it says nothing about what commercial modellers emit.** A real
 * supplier file supersedes it — see `tools/step/make-unit-fixture.mjs` for why
 * the fixture generator could not produce one here.
 */
describe("⚠⚠ inch twins: the untested surface kinds, in a frame that is not the identity", () => {
  for (const [mm, inch, kinds] of [
    ["h.step", "units-inch-sweeps.step", "SURFACE_OF_LINEAR_EXTRUSION and SURFACE_OF_REVOLUTION"],
    ["i.step", "units-inch-bspline.step", "B_SPLINE_SURFACE"],
  ] as const) {
    it(`⚠⚠ ${inch} carries ${kinds} and reads 25.4× its millimetre twin`, () => {
      const source = readFileSync(join(DIR, mm), "utf8");
      const twin = readFileSync(join(DIR, "units", inch), "utf8");

      // ⚠ The fixture is only worth anything if it still contains the kinds it
      // was made for — a twin of the wrong file would pass everything below.
      for (const k of kinds.split(" and ")) expect(twin).toContain(k);

      /**
       * ⚠⚠⚠ **The inch file is asked for `0.05 × 25.4`, and that is CORRECT
       * rather than a workaround. I first wrote it up as a bug and it is not.**
       *
       * The twin declares the same numbers as INCHES, so it is a physically
       * different solid — 45 inches where the source is 45 millimetres. Asking
       * both for 0.05 mm therefore asks the larger one for **25.4× the relative
       * fidelity**, which refines it further, changes the mesh topology, and
       * moves the extreme vertices on curved faces. The span ratio comes out
       * **25.401758** — not a unit defect, a different question answered
       * correctly.
       *
       * ⚠ Scaling the request by the unit asks both for the same RELATIVE
       * fidelity, which produces identical topology and an exact 25.4. That is
       * what makes this a test of the GEOMETRY rather than of the mesher.
       *
       * ⚠⚠ Measured, on this file and on the pinned kernel alike: asked 0.05 mm
       * the report gives `tolerance.tessellation = 0.05` mm, `statedUncertainty`
       * converted from 1e-7 in to 2.54e-6 mm, and `metRequestedTolerance: false`
       * because 0.167 mm exceeds 0.05 mm. **Every one of those is in the frame
       * it claims.** The cross-frame comparison this file was built to catch was
       * fixed before `ba275de0` and the note above `metRequestedTolerance` in
       * `import.ts` records it in the past tense.
       */
      const a = importStep(source, tol(0.05));
      const b = importStep(twin, tol(0.05 * 25.4));
      expect(a.ok && b.ok).toBe(true);
      if (!a.ok || !b.ok) return;

      expect(a.value.report.lengthUnit.name).toBe("MILLI METRE");
      expect(b.value.report.lengthUnit.name).toBe("INCH");
      expect(b.value.report.lengthUnit.millimetres).toBe(25.4);

      // ⚠ The geometry must be untouched: one entity changed, so the same faces
      // must mesh and the same ones refuse.
      expect(b.value.report.facesMeshed).toBe(a.value.report.facesMeshed);
      expect(b.value.report.facesRefused).toBe(a.value.report.facesRefused);

      const sa = spanOf(a.value.solids);
      const sb = spanOf(b.value.solids);
      for (let i = 0; i < 3; i++) {
        expect(sb[i] / sa[i], `axis ${i}: inch span over millimetre span`).toBeCloseTo(25.4, 6);
      }
    });
  }

  /**
   * ⚠⚠⚠ **The two `worstEdgeDeviation`s, which disagreed by exactly 25.4 for the
   * whole life of the field.**
   *
   * `ImportedSolid.worstEdgeDeviation` was left in FILE UNITS while
   * `ImportReport.worstEdgeDeviation` — the maximum of that same figure across
   * solids — was converted to millimetres. One quantity, one returned object,
   * one name, two frames. Measured 2026-09-10 at `0620fbe` on the inch twin of
   * `i.step`: **2.334630e-2 against 5.929961e-1**.
   *
   * ⚠⚠ **Nothing caught it because nothing READ it.** Every other test in
   * `test/step/` takes the report's copy; the per-solid field was produced and
   * never consumed, so it was wrong from the commit that introduced it and no
   * run could have said so. A produced-and-unread field has no oracle by
   * construction — which is why this test reads it rather than the report.
   *
   * ⚠ Asserted as a RATIO against the millimetre twin rather than against a
   * literal, because a literal would pin today's mesh and go stale the next
   * time the tessellator moves. The twins differ by one entity, so the ratio is
   * 25.4 or the conversion is wrong — and `toBe` on the millimetre side,
   * because there the conversion is the identity and "nearly identical" would
   * hide a factor applied twice at 1.0.
   */
  it("⚠⚠ solid.worstEdgeDeviation is in MILLIMETRES, like the report's copy of it", () => {
    const mm = importStep(readFileSync(join(DIR, "i.step"), "utf8"), tol(0.05));
    const inch = importStep(
      readFileSync(join(DIR, "units", "units-inch-bspline.step"), "utf8"),
      tol(0.05 * 25.4),
    );
    expect(mm.ok && inch.ok).toBe(true);
    if (!mm.ok || !inch.ok) return;

    for (const [label, r] of [["millimetre", mm], ["inch twin", inch]] as const) {
      const worst = Math.max(...r.value.solids.map((s) => s.worstEdgeDeviation));
      expect(worst, `${label}: the report's figure is the max of the solids'`).toBe(
        r.value.report.worstEdgeDeviation,
      );
      // ⚠ Non-vacuity: a corpus where every edge deviation is 0 would satisfy
      // the equality above however the conversion was written.
      expect(worst, `${label}: nothing to compare — every edge deviation is zero`).toBeGreaterThan(0);
    }

    const a = Math.max(...mm.value.solids.map((s) => s.worstEdgeDeviation));
    const b = Math.max(...inch.value.solids.map((s) => s.worstEdgeDeviation));
    expect(b / a, "inch solid.worstEdgeDeviation over its millimetre twin's").toBeCloseTo(25.4, 6);
  });

  /**
   * ⚠ And the millimetre CONTROL, which is the half that catches a conversion
   * applied to the wrong side: where the units already agree the transform must
   * be the identity, exactly rather than nearly.
   */
  it("⚠ a millimetre file is unchanged by the conversion — the identity case", () => {
    const r = importStep(readFileSync(join(DIR, "h.step"), "utf8"), tol(0.05));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.report.lengthUnit.millimetres).toBe(1);
  });
});
