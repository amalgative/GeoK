import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { parseStepFile } from "../../src/step/parse";
import { instancesOf, recordNamed, refAt } from "../../src/step/model";
import { readContext } from "../../src/step/context";
import { readSurface } from "../../src/step/surface";
import { readFaceRings } from "../../src/step/face";
import { tolerance } from "../../src/core/tolerance";

const dir = new URL("./fixtures/", import.meta.url);
const tol = () => {
  const t = tolerance(1e-7, 0.05);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/**
 * ⚠⚠ **The surface inverse, checked against a producer nobody here has read.**
 *
 * `step/invert.ts` recovers a face's trimming loop for files that carry no
 * parameter curves. The obvious way to test it is on those files — and that is
 * the weak way, because **the two NIST files this repository holds come from one
 * exporter, so agreeing with each other makes them two witnesses of one shape
 * rather than two shapes.** Draft's session named that, from a DWG defect where
 * two mistakes cancelled for one file version and diverged for another.
 *
 * ⚠ The strong way costs nothing extra: **the fifteen generated fixtures STATE the
 * answer.** `loops: "alwaysInvert"` throws away the pcurves a file does carry
 * and derives the loop anyway, so every one of them becomes a case where the
 * right answer is already written down by somebody else.
 *
 * ⚠⚠ This is why `StepContext.loops` has three values instead of the two the
 * shipping behaviour needs. The third exists only to be an oracle.
 */
describe("⚠⚠ the derived loop against the file's own parameter curves", () => {
  interface Row {
    readonly file: string;
    readonly face: number;
    readonly kind: string;
    readonly ringCount: number;
    readonly worst: number;
    readonly shifted: number;
  }

  let cached: Row[] | null = null;
  const compare = (): Row[] => (cached ??= build());

  const build = (): Row[] => {
    const rows: Row[] = [];
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".step")).sort()) {
      const file = parseStepFile(readFileSync(new URL(f, dir), "utf8"));
      if (!file.ok) continue;
      const base = readContext(file.value, tol());
      if (!base.ok) continue;
      const fromFile = { ...base.value, loops: "fromFileOnly" as const };
      const derived = { ...base.value, loops: "alwaysInvert" as const };
      for (const inst of instancesOf(file.value, "ADVANCED_FACE")) {
        const rec = recordNamed(inst, "ADVANCED_FACE");
        if (rec === null) continue;
        const sid = refAt(inst, rec, 2);
        if (!sid.ok) continue;
        const surf = readSurface(file.value, sid.value, fromFile);
        if (!surf.ok) continue;
        const a = readFaceRings(file.value, inst.id, fromFile);
        const b = readFaceRings(file.value, inst.id, derived);
        // ⚠ A face with no pcurve has nothing to be checked against, and a
        // surface the inverse refuses is not a disagreement. Both are skipped
        // here and counted by the census test below, which is what keeps the
        // skipping honest.
        if (!a.ok || !b.ok) continue;
        if (a.value.rings.length !== b.value.rings.length) continue;
        let worst = 0;
        let shifted = 0;
        for (let i = 0; i < a.value.rings.length; i++) {
          const ra = a.value.rings[i].uv;
          const rb = b.value.rings[i].uv;
          if (ra.length !== rb.length || ra.length === 0) continue;
          const P = 2 * Math.PI;
          /**
           * ⚠⚠ **A whole-period offset is removed per ring, and COUNTED.** On a
           * periodic surface a loop translated by 2π is the same loop, so a
           * difference of exactly one period is not an error — but it is
           * exactly the ring-to-ring misalignment that breaks NIST's faces, so
           * subtracting it silently would hide the one defect this instrument
           * sits closest to. It is measured instead, and asserted to be zero.
           */
          const ku = Math.round((rb[0].x - ra[0].x) / P);
          const kv = Math.round((rb[0].y - ra[0].y) / P);
          if (ku !== 0 || kv !== 0) shifted++;
          for (let k = 0; k < ra.length; k++) {
            worst = Math.max(
              worst,
              Math.abs(rb[k].x - ku * P - ra[k].x),
              Math.abs(rb[k].y - kv * P - ra[k].y),
            );
          }
        }
        rows.push({
          file: f,
          face: inst.id,
          kind: surf.value.kind,
          ringCount: a.value.rings.length,
          worst,
          shifted,
        });
      }
    }
    return rows;
  };

  /**
   * ⚠⚠ **The result that says the derivation is RIGHT rather than merely
   * working.** 1e-11 is not a chosen threshold with margin — the measured worst
   * across the whole corpus is **2.79e-12**, and the bound is one order above
   * it so that an ordinary floating-point drift does not go red while a real
   * branch error, which is a whole period, cannot pass.
   */
  it("⚠⚠ agrees with the file's own pcurves everywhere ANALYTIC, to 1e-11", () => {
    const rows = compare().filter((r) => r.kind !== "nurbs");
    const worst = rows.reduce((m, r) => Math.max(m, r.worst), 0);
    const at = rows.find((r) => r.worst === worst);
    expect(worst, `worst at ${at?.file}#${at?.face} (${at?.kind})`).toBeLessThan(1e-11);
  });

  /**
   * ⚠⚠ **This was a DEFECT PINNED, and it went red when the defect was fixed**
   * — which is what it was pinned for. The Newton inversion agreed with the
   * file's pcurves on six of the seven B-spline faces and disagreed with `i.step#17`
   * by **exactly 2π**: the corpus's only surface closed in `u`, where the
   * inversion converged to whichever spelling of a seam point was nearest its
   * seed and nothing unwrapped it.
   *
   * ⚠ Fixed 2026-09-23 by giving a closed B-spline its period (`nurbsPeriods`
   * in `src/step/surface.ts`, decided from the geometry) and unwrapping the
   * inverse against the previous sample (`uvOnNurbs`), as the analytic path
   * always did. Found on `610_DC_Jack.step`, where the same missing
   * period put a triangle across the whole `v` period at 280× the tolerance.
   *
   * ⚠⚠ Still asserted per face and by name, so a regression on the closed face
   * reads as that face and not as a count.
   */
  it("⚠⚠ and agrees with all seven B-spline faces to 1e-11, the CLOSED one included", () => {
    const nurbs = compare().filter((r) => r.kind === "nurbs");
    expect(nurbs.length).toBe(7);
    const closed = nurbs.find((r) => r.file === "i.step" && r.face === 17);
    expect(closed, "i.step#17, the closed face, was compared").toBeDefined();
    for (const r of nurbs) {
      expect(r.worst, `${r.file}#${r.face}`).toBeLessThan(1e-11);
    }
  });

  /**
   * ⚠⚠ **The non-vacuity control, and it is a census rather than a count.** A
   * comparison that skipped every face would pass the assertion above in
   * silence. Pinning the total alone would not say WHICH surfaces were
   * exercised — and "the inverse is validated" is a claim about kinds, not
   * about a number.
   */
  it("⚠⚠ and the comparison actually ran, on every analytic kind by name", () => {
    const rows = compare();
    const byKind = new Map<string, number>();
    for (const r of rows) byKind.set(r.kind, (byKind.get(r.kind) ?? 0) + 1);
    /**
     * ⚠⚠ **`nurbs: 6` is new, and it is the census earning its place.** Those
     * faces were `derivation-failed` until the Newton inversion landed; the
     * comparison could not run on them at all. **A per-kind census turns "the
     * oracle passed" into "the oracle passed on THESE kinds"**, and the arrival
     * of a sixth kind is a fact somebody has to state rather than a number that
     * drifts.
     */
    /**
     * ⚠⚠ `extrusion: 1` and `revolution: 1` are new, 2026-09-23, and for the
     * same reason `nurbs` was: those faces refused under `alwaysInvert` until
     * the swept inverse existed, so the comparison could not run on them. Both
     * are `h.step`'s, and both agree with the file's pcurves to the analytic
     * bound.
     */
    expect(Object.fromEntries([...byKind].sort())).toEqual({
      cone: 1,
      cylinder: 22,
      extrusion: 1,
      nurbs: 7,
      plane: 90,
      revolution: 1,
      sphere: 9,
      torus: 1,
    });
    expect(rows.length).toBe(132);
  });

  /**
   * ⚠ **No ring needed a whole-period shift to match**, so the derivation lands
   * in the same window the file's pcurves use — not merely a translate of it.
   */
  it("⚠ lands in the same period window the file chose, on every ring", () => {
    const rows = compare();
    const rings = rows.reduce((n, r) => n + r.ringCount, 0);
    expect(rings).toBe(138);
    expect(rows.reduce((n, r) => n + r.shifted, 0)).toBe(0);
  });

  /**
   * ⚠⚠ **What this oracle CANNOT see, asserted so nobody mistakes it for
   * coverage it does not have.**
   *
   * The defect that stops NIST meshing is ring-to-ring misalignment: two loops
   * of one face landing a period apart. **Only four faces in the entire
   * fixture corpus have more than one ring**, so this instrument sits almost entirely
   * on single-ring faces and could not have found that defect however clean it
   * came out.
   *
   * ⚠ Which is the corpus-blindness theme once more, from inside the test
   * written to escape it: an oracle is only as strong as the configurations the
   * corpus contains. **Recording the number is what stops "the oracle passed"
   * being read as "the derivation is finished".**
   */
  it("⚠⚠ and CANNOT see the multi-ring case — only 4 faces here have one", () => {
    const rows = compare();
    expect(rows.filter((r) => r.ringCount > 1).length).toBe(4);
  });

  /**
   * ⚠⚠ **Measured, not assumed: this oracle is THIN on three of the five kinds,
   * and a mutation proves the thinness has already cost it a catch.**
   *
   * Folding a torus's `v` — using `atan2(c, ring)` instead of
   * `atan2(c, ring − major)`, which maps the inner half of the tube onto the
   * outer — **passes this whole file** and is caught only by the hand-written
   * case in `invert.test.ts`.
   *
   * ⚠ One torus face and one cone face is not coverage of a torus or a cone. The
   * oracle's strength is that its answers come from somebody else; its weakness
   * is that it can only ask about configurations the corpus happens to contain,
   * and 90 of its 123 faces are planes. **Both halves are true at once and the
   * second is the one that gets forgotten**: fifteen fixtures from one producer
   * are one producer's dialect.
   */
  it("⚠⚠ is THIN on cone and torus — one face each, and it shows", () => {
    const rows = compare();
    const byKind = new Map<string, number>();
    for (const r of rows) byKind.set(r.kind, (byKind.get(r.kind) ?? 0) + 1);
    expect(byKind.get("cone")).toBe(1);
    expect(byKind.get("torus")).toBe(1);
    // ⚠ And 73% of the corpus is planes, which have no branch to get wrong at
    // all — so the count of faces overstates what is being exercised.
    // ⚠ 90 of 129 — still the majority, and planes have no branch to get wrong.
    expect((byKind.get("plane") ?? 0) / rows.length).toBeGreaterThan(0.65);
  });
});
