import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { parseStepFile } from "../../src/step/parse";
import { readContext } from "../../src/step/context";
import { meshFace } from "../../src/step/face";
import { importStep } from "../../src/step/import";
import { tolerance } from "../../src/core/tolerance";

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

/**
 * ⚠⚠ **A crash is the one failure mode that cannot report itself**, and it is
 * the only known way this library fails silently.
 *
 * At τ = 1e-5 the NIST part exhausts Node's heap. Predicted before this guard
 * existed, by counting what the construction would allocate rather than by
 * running it:
 *
 *     τ = 0.05     34,536 triangles      worst face      3,024
 *     τ = 0.001  1,303,588               worst face    147,924
 *     τ = 1e-4  12,548,812               worst face  1,469,952
 *     τ = 1e-5  82,151,340               worst face 11,732,000   ⚠⚠ dead
 *
 * ⚠ The cost is `points × rows`, and **both** grow as the tolerance falls: a
 * toroidal band's rim gains points and the band gains rows through the tube, so
 * the count grows as `1/τ` rather than `1/√τ`. `#339` alone reaches 11.7 million
 * triangles at τ = 1e-5.
 *
 * ⚠⚠ This follows `fillet/mesh.ts`, which learned it the same way and wrote it
 * down: *"a refusal that arrives after a gigabyte of allocation is a refusal
 * that only works while the machine has room to spare."* The count is predicted
 * from the construction **before anything is allocated**.
 */
describe("⚠⚠ a mesh too large to build is refused, not attempted", () => {
  const at = (tess: number) => {
    const t = tolerance(1e-9, tess);
    if (!t.ok) throw new Error("tolerance");
    const file = parseStepFile(fixture("nist-ftc-06-inch.stp"));
    if (!file.ok) throw new Error("parse");
    const ctx = readContext(file.value, t.value);
    if (!ctx.ok) throw new Error(ctx.refusal.key);
    return { file: file.value, ctx: ctx.value };
  };

  it("⚠⚠ the face that would reach 11.7 million triangles refuses by name", () => {
    const { file, ctx } = at(1e-5);
    const m = meshFace(file, 339, ctx);
    expect(m.ok).toBe(false);
    if (m.ok) return;
    expect(m.refusal.key).toBe("geometry.refuse.stepMeshTooLarge");
    // ⚠ Names what it would have built and what the cap is — a refusal that
    // says "too large" without either number is unactionable.
    expect(m.refusal.params?.triangles).toBeDefined();
    expect(m.refusal.params?.limit).toBeDefined();
  });

  /**
   * ⚠⚠ **The control that makes the guard a guard rather than a wall.** The
   * tolerance a caller actually asks for must be nowhere near it — otherwise
   * the refusal above would be indistinguishable from the mesher simply not
   * working.
   */
  it("⚠⚠ and the tolerance a caller asks for is nowhere near the cap", () => {
    const r = importStep(fixture("nist-ftc-06-inch.stp"), (() => {
      const t = tolerance(1e-7, 0.05);
      if (!t.ok) throw new Error("tolerance");
      return t.value;
    })());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.report.facesMeshed).toBe(144);
    expect(r.value.report.facesRefused).toBe(0);
  });

  /**
   * ⚠ **The whole import survives the tolerance that used to kill it.** The cap
   * is per face, so this is the assertion that per-face is enough — if the sum
   * of surviving faces still exhausted the heap, this would not return at all.
   */
  it("⚠ importing at τ = 1e-5 RETURNS, rather than exhausting the heap", () => {
    const t = tolerance(1e-9, 1e-5);
    if (!t.ok) throw new Error("tolerance");
    const r = importStep(fixture("nist-ftc-06-inch.stp"), t.value);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // ⚠ Faces refuse and the body is withheld — which is the correct outcome and
    // not a good one. A caller asking for 1e-5 gets a named reason.
    expect(r.value.report.facesRefused).toBeGreaterThan(0);
    expect(r.value.report.refusals.some((x) => x.key === "geometry.refuse.stepMeshTooLarge")).toBe(
      true,
    );
    /**
     * ⚠⚠⚠ **240 s, with the cost measured as irreducible first.**
     *
     * The 2026-09-17 margin census put this at **62,113 ms in-suite against
     * 120,000 ms — 1.93x**, the third-thinnest in the suite, where a 2.5x
     * margin was measured to fail at 3x oversubscription.
     *
     * ⚠ It cannot be made cheaper without asserting something weaker. The cost
     * is refinement running up to the triangle budget before the cap refuses,
     * and the budget is now caller-overridable (`StepContext.triangleBudget`) —
     * so passing a small one WOULD reach the refusal in a fraction of the time.
     * That was considered and rejected: **the claim is that the DEFAULT
     * configuration returns rather than exhausting the heap.** A test that
     * lowers the budget proves a smaller budget refuses, which nobody doubted,
     * and stops watching the thing that would actually hurt a user.
     *
     * ⚠⚠ This is a survival test, not a speed test — it exists because this
     * import once killed the process — so a long limit is the right instrument.
     * 240 s is 3.9x on the in-suite figure.
     */
  }, 240_000);
});
