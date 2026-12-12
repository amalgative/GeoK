import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { importStep } from "../../src/step/import";
import { parseStepFile } from "../../src/step/parse";
import { instancesOf } from "../../src/step/model";
import { readContext } from "../../src/step/context";
import { meshFace } from "../../src/step/face";
import { tolerance } from "../../src/core/tolerance";

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

const tol = () => {
  const t = tolerance(1e-9, 0.05);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/**
 * ⚠⚠ **A tolerance is a number with a UNIT, and this file exists because that
 * went unsaid in `context.ts` for as long as the module has existed.**
 *
 * The caller's tolerance is in millimetres. A STEP file's stated uncertainty is
 * in the file's own unit. `coarser(...)` compared them as bare numbers, so on an
 * inch file the reader took the file's `1e-6` INCHES to be `1e-6` millimetres —
 * picked the wrong one of the two, worked 25.4× finer than the file says its own
 * coordinates support, and put a modelling tolerance in the report that was
 * never the effective one. The same report carried `statedUncertainty` correctly
 * converted, so **it contained both numbers and they disagreed by exactly 25.4.**
 *
 * ⚠⚠ **Three things had to be true at once for it to survive**, and each is
 * worth more than the defect:
 *
 *  1. **On a millimetre file the two frames coincide.** `millimetres === 1`, so
 *     fifteen fixtures and thirteen hundred tests could not tell.
 *  2. **The only non-millimetre file was outside the repository**, read by a
 *     suite that **skips entirely when that directory is absent.** A skip is a negative that reports as
 *     green. `a-inch.step` exists so the property is gated everywhere.
 *  3. ⚠⚠ **The test that should have caught it asserted nothing.** Its comment
 *     read *"the tolerance on the report is in millimetres like the request"*;
 *     its assertion was `expect(report.lost).not.toContain(
 *     "step.lost.unitNotApplied")` — **a key that no longer exists in the
 *     source**, so the assertion could never fail. It occupied the exact place
 *     the real one belonged.
 *
 * ⚠ Found by mutation: removing the tolerance's unit conversion killed nothing
 * in 1,300 tests. **The mutant did not reveal the bug — it revealed that nothing
 * was watching, and the investigation revealed the bug.**
 */
describe("⚠⚠ a tolerance is a number with a unit", () => {
  /**
   * ⚠ `a-inch.step` is `a.step` with its `LENGTH_UNIT` changed to a
   * `CONVERSION_BASED_UNIT` of 25.4 mm and **nothing else** — same geometry,
   * same uncertainty numeral, same everything. A pair that differs in one thing
   * is the only kind that can attribute a difference to it.
   */
  const both = () => {
    const mm = importStep(fixture("a.step"), tol());
    const inch = importStep(fixture("a-inch.step"), tol());
    if (!mm.ok) throw new Error(mm.refusal.key);
    if (!inch.ok) throw new Error(inch.refusal.key);
    return { mm: mm.value, inch: inch.value };
  };

  it("⚠ the pair differs in its unit and in nothing else", () => {
    const { mm, inch } = both();
    expect(mm.report.lengthUnit.millimetres).toBe(1);
    expect(inch.report.lengthUnit.name).toBe("INCH");
    expect(inch.report.lengthUnit.millimetres).toBeCloseTo(25.4, 12);
    // Same solid, same mesh, 25.4× the size — so any other difference is the unit's.
    expect(inch.solids.length).toBe(mm.solids.length);
    expect(inch.solids[0].mesh.triangles.length).toBe(mm.solids[0].mesh.triangles.length);
    const span = (s: typeof mm.solids[0]) =>
      Math.max(...s.mesh.positions.map((p) => p.x)) - Math.min(...s.mesh.positions.map((p) => p.x));
    expect(span(inch.solids[0])).toBeCloseTo(span(mm.solids[0]) * 25.4, 9);
  });

  /**
   * ⚠⚠ **The assertion the old comment always claimed and never made.** Both
   * numbers describe the same physical distance, so both must be in the same
   * frame — and it must be the caller's, because the caller is who reads them.
   */
  it("⚠⚠ statedUncertainty and tolerance.modelling agree, on both files", () => {
    const { mm, inch } = both();
    // The file states 1e-7 in its own unit; in millimetres that is 1e-7 and
    // 2.54e-6. Both are coarser than the requested 1e-9, so both win `coarser`.
    expect(mm.report.statedUncertainty).toBeCloseTo(1e-7, 15);
    expect(mm.report.tolerance.modelling).toBeCloseTo(1e-7, 15);

    expect(inch.report.statedUncertainty).toBeCloseTo(1e-7 * 25.4, 15);
    // ⚠ 2.54e-6, NOT 1e-7. Before the fix this was 1e-7 — the raw file number
    // wearing the caller's unit — and it disagreed with the line above by 25.4.
    expect(inch.report.tolerance.modelling).toBeCloseTo(1e-7 * 25.4, 15);
    expect(inch.report.tolerance.modelling).toBeCloseTo(inch.report.statedUncertainty ?? 0, 15);
  });

  it("⚠ and the tessellation tolerance stays the caller's, in millimetres", () => {
    const { mm, inch } = both();
    // Not 0.05 × 25.4 = 1.27, which is what dropping the conversion reports.
    expect(mm.report.tolerance.tessellation).toBeCloseTo(0.05, 15);
    expect(inch.report.tolerance.tessellation).toBeCloseTo(0.05, 12);
  });

  /**
   * ⚠⚠ **The non-vacuity control, and it is not a count.** Every assertion above
   * would also pass if `a-inch.step` were silently read as millimetres and its
   * geometry came back 25.4× too small — the numbers would be self-consistent
   * and wrong together. This pins the physical size against the millimetre twin.
   */
  it("⚠⚠ the inch box really is 25.4× the millimetre box, so the pair is not self-consistent nonsense", () => {
    const { mm, inch } = both();
    const bbox = (s: typeof mm.solids[0]) => {
      const xs = s.mesh.positions.map((p) => p.x);
      const ys = s.mesh.positions.map((p) => p.y);
      const zs = s.mesh.positions.map((p) => p.z);
      return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), Math.max(...zs) - Math.min(...zs)];
    };
    const a = bbox(mm.solids[0]);
    const b = bbox(inch.solids[0]);
    expect(a).toEqual([30, 20, 10]);
    for (let i = 0; i < 3; i++) expect(b[i]).toBeCloseTo(a[i] * 25.4, 9);
  });
});

/**
 * ⚠⚠ **`worstSurfaceDeviation` is a MAXIMUM over the file's solids, and until
 * 2026-09-06 no test said so.**
 *
 * The mutation sweep replaced `worst = Math.max(worst, …)` with `worst = …` and
 * the mutant died — but by the `boundary-limited` sentinel, which is watching a
 * different property and happened to notice. **A guard whose removal is caught
 * by an unrelated test is a guard nobody is testing**, and the coincidence can
 * evaporate with any edit to the test that caught it. A misdirected kill is
 * worse than a survivor for exactly this reason.
 *
 * ⚠ The fixtures chosen are the two where **max and last actually differ**, so
 * "the largest" and "the last one read" are distinguishable here — measured
 * rather than assumed:
 *
 *     f.step   6 solids   [0, 4.804e-2, 4.804e-2, 4.804e-2, 4.804e-2, 3.55e-15]
 *     h.step   2 solids   [4.99998e-2, 2.575e-2]  (4.958e-2 until 2026-09-23, when a
 *                                              swept surface's deviation began to be
 *                                              measured to its nearest point)
 *
 * ⚠ h.step's first solid read 4.9998147e-2 on 1,484 triangles until 2026-09-24
 * and 4.9997791e-2 on 1,460 since: its surface of revolution #32 is now walked
 * to the nearest point however far over the limit its bound is, not only
 * within twice it. An independent nearest-point check finds #32 at 0.9957τ.
 *
 * ⚠⚠ `d.step` is deliberately NOT used: its worst solid IS its last, so it
 * cannot tell the two apart and would have made this test look like it worked.
 */
describe("⚠⚠ the report's worst deviation is the largest, not the last", () => {
  for (const [name, expectedWorst] of [["f.step", 0.04803679899192792], ["h.step", 0.049997791076354346]] as const) {
    it(`${name}: the maximum over its solids, where the last one is smaller`, () => {
      const t = tolerance(1e-7, 0.05);
      if (!t.ok) throw new Error("tolerance");
      const r = importStep(fixture(name), t.value);
      if (!r.ok) throw new Error(r.refusal.key);
      const deviations = r.value.solids.map((s) => s.worstDeviation);
      expect(deviations.length).toBeGreaterThan(1);
      // ⚠ The control: these two fixtures are only useful because their last
      // solid is NOT their worst. Assert that, or the test below is vacuous.
      expect(deviations[deviations.length - 1]).not.toBeCloseTo(Math.max(...deviations), 12);
      expect(r.value.report.worstSurfaceDeviation).toBeCloseTo(Math.max(...deviations), 12);
      expect(r.value.report.worstSurfaceDeviation).toBeCloseTo(expectedWorst, 12);
    });
  }
});

/**
 * ⚠⚠ **A file this reader reads correctly and cannot build anything from.**
 *
 * Measured 2026-09-06 on NIST's published STEP corpus — the reference set for
 * STEP conformance testing, exported from commercial CAD — reported by Draft's
 * session: **`facesMeshed = 0` on every one of its 33 parts.** Six faces refused
 * in the smallest, 144 in the next, all `stepNoParameterCurve`, every file.
 *
 * ⚠ **The files are conformant.** Pcurves are OPTIONAL in AP203, and those
 * exports omit them: `EDGE_CURVE` points straight at a bare `CIRCLE`, with no
 * `SURFACE_CURVE` or `PCURVE` anywhere in the file. This reader depends on them
 * — a decision recorded in `step/face.ts` with its reasons and its cost — and
 * the decision stands. What did not stand was the sentence claiming *"every
 * other preprocessor worth reading writes them"*, which was generalised from
 * fifteen fixtures by one producer.
 *
 * ⚠⚠ **What this file tests is not the refusal — it is the REPORT.** `ok: true`
 * is correct; the file was read. But at the consumer a truthful `ok` on a result
 * with no geometry was indistinguishable from success, and Draft committed an
 * invisible body: one solid, zero vertices, an entity a drafter could select and
 * could not see. `step.lost.nothingMeshed` is the difference between *some* of a
 * file being lost and *all* of it.
 */
describe("⚠⚠ read correctly, built not at all", () => {
  const t = () => {
    const x = tolerance(1e-7, 0.05);
    if (!x.ok) throw new Error("tolerance");
    return x.value;
  };

  /**
   * ⚠ `a-no-pcurve.step` is `a.step` with its twelve `SURFACE_CURVE` wrappers
   * removed and each `EDGE_CURVE` pointed straight at the 3D curve the wrapper
   * held — the AP203 geometry-only shape, derived the same way
   * `cracked-shell.step` was. Same six faces, same geometry, one thing changed.
   *
   * ⚠ Its `PCURVE` entities remain in the file, orphaned: nothing references
   * them, because the wrappers that associated them with edges are gone. NIST's
   * files contain none at all; what matters, and what this reproduces, is that
   * **no edge can reach one.**
   */
  /**
   * ⚠⚠ **This assertion was written to fail the day the derivation landed, and
   * it did.** It used to read *"reproduces NIST's signature exactly: every face
   * refused, one reason"*, and its comment said the count must not be allowed to
   * drift quietly upward. **The fixture did not change; the reader did.**
   */
  it("⚠⚠ now meshes in full — the signature it reproduced is gone", () => {
    const r = importStep(fixture("a-no-pcurve.step"), t());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.report.facesMeshed).toBe(6);
    expect(r.value.report.facesRefused).toBe(0);
    expect(r.value.report.refusals).toEqual([]);
  });

  /**
   * ⚠ `nothingMeshed` is still the right key for a file that yields no geometry
   * — it is simply no longer this file. `nist-ftc-06-inch.stp` reaches the
   * neighbouring state instead: 138 of 144 built, body withheld. See
   * `allOrNothing.test.ts`.
   */
  it("⚠ and reports no loss beyond the two every B-rep import carries", () => {
    const r = importStep(fixture("a-no-pcurve.step"), t());
    if (!r.ok) throw new Error(r.refusal.key);
    expect(r.value.report.lost).not.toContain("step.lost.nothingMeshed");
    expect(r.value.report.lost).not.toContain("step.lost.refusedFaces");
    expect(r.value.solids[0].mesh.triangles.length).toBe(12);
  });

  /**
   * ⚠⚠ **The control, and without it the pair proves nothing.** `nothingMeshed`
   * must be absent when something WAS meshed — otherwise a key that fires
   * always would pass both assertions above.
   */
  it("⚠⚠ and its twin, which differs only in carrying pcurves, meshes all six", () => {
    const r = importStep(fixture("a.step"), t());
    if (!r.ok) throw new Error(r.refusal.key);
    expect(r.value.report.facesMeshed).toBe(6);
    expect(r.value.report.facesRefused).toBe(0);
    expect(r.value.report.lost).not.toContain("step.lost.nothingMeshed");
    expect(r.value.report.lost).not.toContain("step.lost.refusedFaces");
  });

  /**
   * ⚠ A partially-refused file gets `refusedFaces` and NOT `nothingMeshed`.
   * `cracked-shell.step` meshes five of six faces, so it is the case that
   * distinguishes "some" from "all" — the distinction the new key exists for.
   */
  it("⚠ a file that loses SOME faces is not a file that lost all of them", () => {
    const r = importStep(fixture("cracked-shell.step"), t());
    if (!r.ok) throw new Error(r.refusal.key);
    expect(r.value.report.facesMeshed).toBe(5);
    expect(r.value.report.lost).not.toContain("step.lost.nothingMeshed");
  });
});

/**
 * ⚠⚠ **The unit fix, confirmed on data this repository did not author.**
 *
 * `a-inch.step` is the instrument: one entity different from `a.step`, so a
 * difference is attributable to the unit. **But it was written by someone who
 * already knew the answer**, and a fixture built to demonstrate a property
 * cannot also be evidence for it.
 *
 * `nist-ftc-06-inch.stp` is from NIST's published conformance corpus, exported
 * by a commercial CAD system nobody here has read — 144 faces, inches, and the
 * only non-metric file in this repository that is not derived from a metric one.
 * See `test/step/fixtures/PROVENANCE.md`.
 *
 * ⚠ Every one of the original fifteen fixtures is millimetres, which is exactly
 * the population that could not see the frame defect. **A third-party file is
 * worth more here than another one from the same writer.**
 */
describe("⚠⚠ a third-party inch file, from a producer this repository has never read", () => {
  const nist = () => {
    const t = tolerance(1e-7, 0.05);
    if (!t.ok) throw new Error("tolerance");
    const r = importStep(fixture("nist-ftc-06-inch.stp"), t.value);
    if (!r.ok) throw new Error(r.refusal.key);
    return r.value;
  };

  it("reads as inches", () => {
    const p = nist().report;
    expect(p.lengthUnit.name).toBe("INCH");
    expect(p.lengthUnit.millimetres).toBeCloseTo(25.4, 12);
  });

  it("⚠⚠ and its tolerance agrees with its stated uncertainty, both in millimetres", () => {
    const p = nist().report;
    // ⚠ The two numbers that disagreed by exactly 25.4 before the fix. This is
    // the assertion `a-inch.step` cannot make credibly, because it was built for
    // it; this file was built by someone solving a different problem in 2024.
    expect(p.statedUncertainty).not.toBeNull();
    expect(p.tolerance.modelling).toBeCloseTo(p.statedUncertainty ?? 0, 15);
    expect(p.tolerance.modelling).toBeCloseTo(2e-5, 15);
    expect(p.tolerance.tessellation).toBeCloseTo(0.05, 12);
  });

  /**
   * ⚠⚠ **And it meshes NOTHING — 144 faces, every one refused.** Pinned here
   * so the day this changes, it changes visibly.
   *
   * ⚠ This is the state of **all 33 files** in NIST's corpus against this
   * reader: pcurves are optional in AP203 and those exports omit them. The
   * decision to require them is recorded in `step/face.ts` with its reasons;
   * what was wrong was the clause claiming every serious preprocessor writes
   * them, generalised from fifteen files by one producer.
   *
   * ⚠⚠ **When the parameter-curve derivation lands, THIS assertion is the one
   * that must change** — and it should fail loudly rather than a count quietly
   * drifting upward.
   */
  /**
   * ⚠⚠ **Written as "meshes nothing today: 144 faces, 144 refusals" and pinned
   * so the day it changed it would fail loudly. It failed loudly.**
   *
   * 138 of 144 now build. The six that do not are the toroidal bands, which need
   * interior rows — a torus is not ruled in `v`, so a strip between two rims is
   * a chord across the tube. The body is withheld because it is incomplete, not
   * because nothing was built.
   */
  /**
   * ⚠⚠ **This assertion has now been rewritten THREE times as the reader caught
   * up with the file, and each rewrite was a pin firing rather than a test being
   * maintained.**
   *
   *     "meshes nothing today: 144 faces, 144 refusals"        the day it landed
   *     "meshes 138 of 144 — the six that remain are tori"     after the bands
   *     "imports WHOLE"                                        after the rows
   *
   * ⚠ The fixture never changed. **A pin is what turns "the reader improved"
   * into a red test that has to be read**, and without one each step would have
   * arrived as a quietly greener suite.
   */
  it("⚠⚠ imports WHOLE — all 144 faces, from a producer this repository never read", () => {
    const p = nist().report;
    expect(p.facesMeshed).toBe(144);
    expect(p.facesRefused).toBe(0);
    expect(p.refusals).toEqual([]);
    expect(p.lost).not.toContain("step.lost.incompleteBodyWithheld");
    expect(p.lost).not.toContain("step.lost.nothingMeshed");
  });
});

/**
 * ⚠⚠ **A harness and the shipping path must measure at the same tolerance, and
 * on 2026-09-06 they did not.**
 *
 * `readContext` returned the tolerance in the CALLER's millimetres and
 * `importStep` converted it into the file's units afterwards. Every other
 * caller — every probe, every test harness — therefore measured an inch file at
 * a tolerance **25.4× too coarse**. The figures were real and internally
 * consistent and meaningless against the request, and I nearly reported a set of
 * them.
 *
 * ⚠ It is the unit defect fixed earlier the same day, met again in a harness
 * that bypassed the fix: **the fix was in the callee and the harness called
 * something else.** Draft's session had the identical shape in their DWG reader,
 * where the caller passed one version constant while the reader was right.
 *
 * ⚠⚠ The remedy is not a guard. **There is no longer a context in the wrong
 * frame to obtain** — the conversion moved into `readContext`, so a harness
 * cannot disagree with the shipping path by accident. This is the assertion
 * that it cannot.
 */
describe("⚠⚠ a harness cannot obtain a tolerance in the wrong frame", () => {
  const asked = () => {
    const t = tolerance(1e-7, 0.05);
    if (!t.ok) throw new Error("tolerance");
    return t.value;
  };

  it("⚠⚠ readContext hands out the file's units, on an inch file", () => {
    const file = parseStepFile(fixture("a-inch.step"));
    expect(file.ok).toBe(true);
    if (!file.ok) return;
    const ctx = readContext(file.value, asked());
    expect(ctx.ok).toBe(true);
    if (!ctx.ok) return;
    expect(ctx.value.lengthUnit.millimetres).toBeCloseTo(25.4, 12);
    // 0.05 mm is 1.9685e-3 inch. NOT 0.05, which is what it used to return and
    // what every harness then measured against.
    expect(ctx.value.tolerance.tessellation).toBeCloseTo(0.05 / 25.4, 15);
  });

  it("⚠ and leaves a millimetre file alone, where the two frames coincide", () => {
    const file = parseStepFile(fixture("a.step"));
    if (!file.ok) throw new Error("parse");
    const ctx = readContext(file.value, asked());
    if (!ctx.ok) throw new Error(ctx.refusal.key);
    expect(ctx.value.lengthUnit.millimetres).toBe(1);
    expect(ctx.value.tolerance.tessellation).toBeCloseTo(0.05, 15);
  });

  /**
   * ⚠⚠ **The one that would have caught the original defect**, and the reason it
   * is stated as an equality between two paths rather than as a number: a
   * harness that measures a deviation must get the same answer the shipping
   * path gets, or the deviation it reports is about a different question.
   */
  it("⚠⚠ a per-face harness and importStep agree on the deviation, in the same units", () => {
    const file = parseStepFile(fixture("a-inch.step"));
    if (!file.ok) throw new Error("parse");
    const ctx = readContext(file.value, asked());
    if (!ctx.ok) throw new Error(ctx.refusal.key);

    let harnessWorst = 0;
    for (const inst of instancesOf(file.value, "ADVANCED_FACE")) {
      const m = meshFace(file.value, inst.id, ctx.value);
      if (m.ok) harnessWorst = Math.max(harnessWorst, m.value.worstDeviation);
    }

    const imported = importStep(fixture("a-inch.step"), asked());
    if (!imported.ok) throw new Error(imported.refusal.key);
    // ⚠ The report converts to millimetres; the harness works in file units.
    // Comparing them requires saying which — which is the whole lesson.
    expect(imported.value.report.worstSurfaceDeviation).toBeCloseTo(harnessWorst * 25.4, 12);
  });
});
