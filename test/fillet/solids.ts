import { v2 } from "../../src/core/vec";
import type { Axial, FilletSolid, Radial, SectionPoint } from "../../src/fillet/solid";

/**
 * One fillet case, as a solid — shared by every fillet test.
 *
 * ⚠⚠ **This existed twice, and the second copy silently tested the wrong
 * solid.** Both files wrote the same ternary:
 *
 * ```ts
 * c.solid.kind === "box" ? { kind: "box", … } : { kind: "cylinder", … }
 * ```
 *
 * which is correct while the only kinds are box and cylinder, and becomes a lie
 * the moment a third arrives. Five cone cases were added and `mesh.test.ts`
 * turned every one of them into a CYLINDER of the cone's base radius — then
 * passed, green, having meshed and measured a solid that was not under test.
 * `filletMesh` had no cone branch at all at the time.
 *
 * ⚠ So the fallback THROWS rather than defaulting. A kind this function has not
 * been taught is a test that cannot run, and a test that cannot run must not
 * look like a test that passed. The `default` branch of a mapping written from
 * the same mental model as the code it tests is where a green suite goes to
 * stop meaning anything.
 */
/**
 * ⚠⚠ **The one place in this repository's tests where a plain number becomes
 * a branded one, and therefore the one place a transposition can still get in.**
 *
 * It is a cast, and a cast is unchecked by definition — `sectionOf` cannot
 * know that the caller's first number really is radial. That is not a hole the
 * brands failed to close; it is where every brand scheme bottoms out. What the
 * brands buy is that this is the ONLY such place, named and greppable, instead
 * of every site that builds a point.
 *
 * ⚠ Ships nowhere: `test/` is excluded from the package (`files` in
 * package.json, asserted by test/packaging.test.ts). Draft supplies values
 * already branded on its own side and never needs this.
 */
export function sectionOf(pairs: readonly (readonly [number, number])[]): SectionPoint[] {
  return pairs.map(([rho, z]) => ({ rho: rho as Radial, z: z as Axial }));
}

export function solidOf(c: { name: string; solid: Record<string, unknown> }): FilletSolid {
  const s = c.solid as Record<string, number | string | undefined>;
  switch (s.kind) {
    case "wedge":
      return {
        kind: "wedge",
        length: s.length as number,
        width: s.width as number,
        height: s.height as number,
      };
    case "box":
      return {
        kind: "box",
        length: s.length as number,
        width: s.width as number,
        height: s.height as number,
      };
    case "cylinder":
      return { kind: "cylinder", radius: s.radius as number, height: s.height as number };
    case "revolution":
      return {
        kind: "revolution",
        // ⚠ `[ρ, z]` — Draft's `ProfilePoint` is `{ t, r }`, the same two
        // numbers with the other spelling. Mapped here, once. The destination
        // is now named rather than `Vec2`, so a transposition here would no
        // longer typecheck: that is what spike-4 bought.
        section: sectionOf(s.section as unknown as [number, number][]),
      };
    case "extrusion":
      return {
        kind: "extrusion",
        loop: (s.loop as unknown as [number, number][]).map(([x, y]) => v2(x, y)),
        height: s.height as number,
      };
    case "cone":
      return {
        kind: "cone",
        radius: s.radius as number,
        topRadius: s.topRadius as number,
        height: s.height as number,
      };
    /**
     * ⚠⚠ Added 2026-09-10, and its absence is why `topRadius !== 0` had no
     * case: the corpus could not carry a pyramid because this mapping refused
     * one, and nothing said so until a case was written.
     *
     * ⚠ `sides` is the member `cone` does not have, so a pyramid mapped as a
     * cone would silently become a circle. That the `default` above THROWS
     * rather than falling through is what made adding this a two-line job
     * instead of a wrong number — the failure mode `EDGELESS_SOLIDS` and
     * `filletSolidUnknownKind` both exist to prevent, one layer down.
     */
    case "pyramid":
      return {
        kind: "pyramid",
        sides: s.sides as number,
        radius: s.radius as number,
        topRadius: s.topRadius as number,
        height: s.height as number,
      };
    default:
      throw new Error(
        `${c.name}: the fillet tests have no mapping for a "${String(s.kind)}" — ` +
          "add one here rather than letting it fall through to another kind.",
      );
  }
}
