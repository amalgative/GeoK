import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * ⚠⚠⚠ **Three triangle caps, two of which claim to be the same number and one
 * of which claimed it falsely for twelve days.**
 *
 * `fillet/mesh.ts`'s `MAX_MESH_TRIANGLES` said it was *"matched to `refineFace`'s
 * MAX_TRIANGLES so that the two mesh paths fail at the same size"*. It was
 * **1_000_000 against 100_000** — and not by drift: `refineFace`'s constant has
 * been 100_000 since `f567482` (2026-09-03) and the claim was written the day
 * after, in `5d37252`. **A tenfold disagreement, asserted as a match, from the
 * moment of writing.** Draft's PM found it by reading two constants a comment
 * told them were equal.
 *
 * ⚠ The charitable reading — that one counts per FACE and the other bounds a
 * whole MESH, under which "the same size" holds for a ten-face solid — is a
 * rationalisation, not the history. The comment was simply wrong about which
 * constant it matched.
 *
 * So the relationship is asserted here rather than described in prose, because
 * prose is what failed. ⚠ Read from SOURCE with comments stripped, since the
 * constants are module-private and exporting them to be tested would change the
 * shape of three files to satisfy this one — and because the false claim lived
 * in a comment, a scanner that reads comments would match the wrong text
 * entirely.
 */
describe("the triangle caps mean what their comments say", () => {
  const source = (path: string): string =>
    readFileSync(new URL(`../../src/${path}`, import.meta.url), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");

  const constant = (path: string, name: string): number => {
    const m = new RegExp(`(?:export )?const ${name} = ([0-9_]+);`).exec(source(path));
    if (m === null) throw new Error(`${name} not found in ${path} — renamed, or moved out of source`);
    return Number(m[1].replace(/_/g, ""));
  };

  const refineBudget = () => constant("step/refineFace.ts", "DEFAULT_TRIANGLE_BUDGET");
  const facePredicted = () => constant("step/face.ts", "MAX_FACE_TRIANGLES");
  const meshPredicted = () => constant("fillet/mesh.ts", "MAX_MESH_TRIANGLES");

  /**
   * ⚠ The control. Every assertion below is `expect(number).toBe(number)`, and a
   * regex that stopped matching would throw rather than pass — but a regex that
   * matched the WRONG thing would not, so the values are checked to be plausible
   * caps before being compared to each other.
   */
  it("⚠ the control: all three constants are found and are real caps", () => {
    for (const value of [refineBudget(), facePredicted(), meshPredicted()]) {
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThan(1000);
      expect(value).toBeLessThan(100_000_000);
    }
  });

  /**
   * ⚠⚠ The claim that IS true, in both directions: `face.ts` says
   * `MAX_FACE_TRIANGLES` is *"the same number and same reasoning as
   * `fillet/mesh.ts`'s `MAX_MESH_TRIANGLES`"*, and both are OOM guards on a
   * PREDICTED size — they refuse before allocating rather than after.
   */
  it("⚠⚠ the two predicted-size OOM guards really are the same number", () => {
    expect(meshPredicted()).toBe(facePredicted());
  });

  /**
   * ⚠⚠⚠ **And the one that is deliberately DIFFERENT, asserted so that nobody
   * "fixes" it into agreement.** `refineFace`'s cap is a refinement BUDGET spent
   * iteratively on one face, not a guard against an allocation. Making the three
   * equal would be the wrong repair in either direction — and it is the repair a
   * reader of the old comment would have reached for.
   *
   * ⚠ It is currently the SMALLEST of the three, and known to cut off faces that
   * would otherwise converge: NIST's spherical cap meets every tolerance it is
   * given at 400_000. If it is ever raised, it must not be raised past the OOM
   * guards, because those exist to stop the heap dying and a budget above them
   * could never bind.
   */
  it("⚠⚠⚠ the refinement budget is a different kind of limit, and stays below them", () => {
    expect(refineBudget()).not.toBe(facePredicted());
    expect(refineBudget()).toBeLessThan(facePredicted());
    expect(refineBudget()).toBeLessThan(meshPredicted());
  });

  /**
   * ⚠⚠ The comment that was wrong, pinned as absent. A future edit restoring
   * "matched to `refineFace`'s MAX_TRIANGLES" reintroduces a claim the numbers
   * refute, and this is the cheapest thing that notices.
   */
  it("⚠⚠ no file claims the mesh cap is matched to the refinement budget", () => {
    const raw = readFileSync(new URL("../../src/fillet/mesh.ts", import.meta.url), "utf8");
    const claim = /Matched to `refineFace`'s MAX_TRIANGLES so that/;
    expect(claim.test(raw)).toBe(false);
    // ⚠ Vacuity guard: the regex must be able to match something, or this test
    // passes on a typo in its own pattern.
    expect(claim.test("⚠ Matched to `refineFace`'s MAX_TRIANGLES so that the two")).toBe(true);
  });
});
