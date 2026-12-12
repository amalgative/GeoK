import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { parseStepFile } from "../../src/step/parse";
import { instancesOf } from "../../src/step/model";
import { readContext } from "../../src/step/context";
import { meshFace, readFaceRings } from "../../src/step/face";
import { surfacePeriods } from "../../src/step/surface";
import { tolerance } from "../../src/core/tolerance";

const dir = new URL("./fixtures/", import.meta.url);
const fixture = (name: string): string => readFileSync(new URL(name, dir), "utf8");
const tol = () => {
  const t = tolerance(1e-7, 0.05);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/**
 * ⚠⚠ **The refusal rule applied to a path that had escaped it: *never a
 * best-effort answer presented as exact.***
 *
 * The band mesher produced faces **382× outside the tolerance it was handed**,
 * and they meshed. Measured on NIST's 144-face part: with those faces meshing,
 * **all 144 faces built and the solid was LESS watertight than when six of them
 * refused** — unshared edges attributable to meshed faces went 51 → 342. A
 * fallback that makes the shell worse is not a partial success, and it is worse
 * than the `polygonHoleNotInside` it replaced, because **a refusal is counted in
 * the report and a wrong face is not.**
 *
 * ## ⚠ The rule, and why it needs no threshold
 *
 * A face refuses when it is outside the tolerance asked for **and refinement was
 * not boundary-limited.** `boundaryLimited` is the existing, principled escape:
 * refinement stopped because there was nothing left it was allowed to split, and
 * a face in that state cannot be improved by trying harder. **Not
 * boundary-limited and still outside tolerance means the mesher had every
 * opportunity and produced something wrong** — no magnitude is chosen anywhere.
 *
 * ⚠⚠ **Verified safe before it was written**: across every fixture in this
 * repository, **not one face on the pcurve path is outside tolerance at all.**
 * The rule cannot fire on work that already worked, and that was measured rather
 * than hoped.
 */
describe("⚠⚠ a face outside the tolerance it was given refuses", () => {
  /**
   * ⚠ τ = 0.001 — finer than `MAX_DOMAIN_DIVISIONS` can deliver on a curved
   * band. Every face of this file meshes at 0.005 and coarser, so this refusal
   * is now reached by ASKING FOR MORE than the mesher has rather than by a face
   * it cannot handle. The claim narrowed with the work.
   */
  const parsedFine = (name: string) => {
    const file = parseStepFile(fixture(name));
    if (!file.ok) throw new Error("parse");
    const t = tolerance(1e-9, 0.001);
    if (!t.ok) throw new Error("tolerance");
    const ctx = readContext(file.value, t.value);
    if (!ctx.ok) throw new Error(ctx.refusal.key);
    return { file: file.value, ctx: ctx.value };
  };

  it("⚠⚠ a face beyond what the division cap can reach refuses, by name", () => {
    const { file, ctx } = parsedFine("nist-ftc-06-inch.stp");
    for (const id of [304, 353]) {
      const m = meshFace(file, id, ctx);
      expect(m.ok, `#${id} still meshes`).toBe(false);
      if (m.ok) continue;
      expect(m.refusal.key).toBe("geometry.refuse.stepFaceOutsideTolerance");
    }
  });

  /**
   * ⚠⚠ **The control that makes the rule safe rather than merely strict — and
   * the FIRST version of it was measured at one tolerance and was wrong.**
   *
   * The rule was applied to every face on the strength of "not one face on the
   * pcurve path is outside tolerance". True at τ = 0.05. **False at τ = 0.0005**,
   * where `h.step` is the one import of 68 that misses its request — a
   * documented, reported miss that the general rule silently turned into a
   * refusal. **A capability regression on the corpus that already worked, caused
   * by a rule introduced for a different corpus**, and caught only by the full
   * sweep at pre-push.
   *
   * ⚠ The rule now applies to the DERIVED paths only. The trimmed path reports
   * a tolerance miss on purpose and that decision stands.
   */
  it("⚠⚠ and NOT ONE face of the fixture corpus refuses for this reason", () => {
    let checked = 0;
    for (const name of readdirSync(dir).filter((f) => f.endsWith(".step"))) {
      const file = parseStepFile(fixture(name));
      if (!file.ok) continue;
      const base = readContext(file.value, tol());
      if (!base.ok) continue;
      const ctx = { ...base.value, loops: "fromFileElseInvert" as const };
      for (const inst of instancesOf(file.value, "ADVANCED_FACE")) {
        const m = meshFace(file.value, inst.id, ctx);
        checked++;
        if (m.ok) continue;
        expect(m.refusal.key, `${name}#${inst.id}`).not.toBe(
          "geometry.refuse.stepFaceOutsideTolerance",
        );
      }
    }
    /**
     * ⚠ Non-vacuity: a corpus that failed to load would pass the loop above in
     * silence. This is the census of what was actually examined — **138, and it
     * was pinned at 140 first because I guessed it.** The pin is the reason the
     * guess was caught in the same run rather than becoming a number quoted
     * later; a `toBeGreaterThan(0)` would have accepted either.
     *
     * ⚠ `.step` only: `nist-ftc-06-inch.stp` is deliberately not in this loop,
     * because it is the file the rule is FOR. See `weldToSolid.test.ts` for the
     * assertion that keeps that exclusion deliberate rather than accidental.
     */
    expect(checked).toBe(138);
  });

  it("⚠ the refusal names the deviation AND the tolerance it missed", () => {
    const { file, ctx } = parsedFine("nist-ftc-06-inch.stp");
    const m = meshFace(file, 304, ctx);
    expect(m.ok).toBe(false);
    if (m.ok) return;
    // ⚠ Both numbers, because "out by 0.75" means nothing without "of 0.002".
    expect(m.refusal.params?.deviation).toBeDefined();
    expect(m.refusal.params?.tolerance).toBeDefined();
  });
});

/**
 * ⚠⚠ **Verified at FOUR operating points, because the last claim of this shape
 * was verified at one and was false.**
 *
 * The tolerance rule can only fire on a face that takes the band or apex-cap
 * path. This asserts the stronger fact that makes the rule safe: **no face of
 * the generated fixtures takes the band path at any tolerance the full sweep
 * uses.**
 */
describe("⚠⚠ the derived paths are not reached by the corpus that already worked", () => {
  it("no generated fixture face takes the band path, at τ = 0.5, 0.05, 0.005 or 0.0005", () => {
    let files = 0;
    const bands: string[] = [];
    for (const tess of [0.5, 0.05, 0.005, 0.0005]) {
      const t = tolerance(1e-7, tess);
      if (!t.ok) continue;
      for (const name of readdirSync(dir).filter((f) => f.endsWith(".step"))) {
        const file = parseStepFile(fixture(name));
        if (!file.ok) continue;
        const base = readContext(file.value, t.value);
        if (!base.ok) continue;
        files++;
        const ctx = { ...base.value, loops: "fromFileElseInvert" as const };
        for (const inst of instancesOf(file.value, "ADVANCED_FACE")) {
          const rings = readFaceRings(file.value, inst.id, ctx);
          if (!rings.ok || rings.value.rings.length !== 2) continue;
          const turn = surfacePeriods(rings.value.surface).u;
          if (turn === null) continue;
          const wraps = rings.value.rings.every((r) => {
            if (r.uv.length < 3) return false;
            const us = r.uv.map((p) => p.x);
            const maxStep = Math.max(...us.slice(1).map((x, i) => Math.abs(x - us[i])));
            return Math.max(...us) - Math.min(...us) >= turn - maxStep - turn * Number.EPSILON * 8;
          });
          if (wraps) bands.push(`${name}#${inst.id} at τ=${tess}`);
        }
      }
    }
    // ⚠ Non-vacuity: 19 fixtures × 4 tolerances. A loop that loaded nothing
    // would report zero bands and prove nothing.
    expect(files).toBe(76);
    expect(bands).toEqual([]);
  }, 60_000);
});

/**
 * ⚠⚠⚠ **The refusal says WHY, because two causes reach it and want opposite
 * responses from a caller.**
 *
 * `withinTolerance` used to justify itself with *"not boundary-limited and still
 * outside tolerance means the mesher had every opportunity and produced something
 * wrong"* — false for a face that simply **ran out of triangles**, which had
 * neither every opportunity nor a wrong shape. `boundaryLimited` separates a
 * third cause and is checked first, so nothing distinguished the other two.
 *
 * ⚠ Carried as PARAMETERS on the existing key rather than as a new refusal key:
 * a new key reaches Draft's `KERNEL_REFUSALS` unmapped and falls through to
 * `unknownKind` until somebody adds it, which is what `filletSolidHasNoEdge` did
 * to Draft silently for nine days.
 */
describe("⚠⚠ a tolerance refusal names the budget it spent", () => {
  const at = (tess: number, budget: number, faceId: number) => {
    const t = tolerance(1e-7, tess);
    if (!t.ok) throw new Error("tolerance");
    const file = parseStepFile(fixture("nist-ftc-06-inch.stp"));
    if (!file.ok) throw new Error("parse");
    const ctx = readContext(file.value, t.value);
    if (!ctx.ok) throw new Error(ctx.refusal.key);
    return meshFace(file.value, faceId, { ...ctx.value, triangleBudget: budget });
  };

  it("⚠⚠ it carries the triangle count and the budget, not just the deviation", () => {
    const r = at(0.002, 100_000, 304);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.key).toBe("geometry.refuse.stepFaceOutsideTolerance");
    // ⚠ All four, because a message that asks for a parameter the refusal does
    // not supply renders a literal `{budget}` to a drafter.
    for (const name of ["deviation", "tolerance", "triangles", "budget"]) {
      expect(Object.keys(r.refusal.params ?? {}), `missing ${name}`).toContain(name);
    }
    expect(Number(r.refusal.params?.budget)).toBe(100_000);
  });

  /**
   * ⚠⚠⚠ **The two numbers must actually DISCRIMINATE, or naming them is
   * decoration.** A count at or near the budget is a budget stop; the same face
   * given room reports a count well clear of it. Same face, same tolerance, two
   * budgets.
   */
  it("⚠⚠⚠ the count against the budget tells a budget stop from a wrong face", () => {
    const starved = at(0.002, 100_000, 304);
    expect(starved.ok).toBe(false);
    if (starved.ok) return;
    const spent = Number(starved.refusal.params?.triangles);
    const budget = Number(starved.refusal.params?.budget);
    // ⚠ At or ABOVE: the cap is soft, checked at the top of each round, so the
    // final round overshoots. That is why the message says "against a budget of"
    // rather than "of a budget".
    expect(spent).toBeGreaterThanOrEqual(budget);

    // ⚠ The control: given room, the same face at the same tolerance converges,
    // so there is no refusal to read — which is what makes the starved reading
    // attributable to the budget rather than to the face.
    const roomy = at(0.002, 250_000, 304);
    expect(roomy.ok, "#304 converges at tau=0.002 given 250_000").toBe(true);
  });
});
