import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { DRAFT_ROOT, DRAFT_WHERE } from "../draftCheckout";

import { filletDraftSolid } from "../../src/adapters/draftSolid";
import { filletSolid } from "../../src/fillet/fillet";
import { orientedProfile } from "../../src/fillet/revolve";
import { sectionOf } from "./solids";
import type { SectionPoint } from "../../src/fillet/solid";
import { v2 } from "../../src/core/vec";
import { KNOWN_UNFILLETABLE, MESH_BODIES } from "../../src/fillet/solid";
import { solidOf } from "./solids";
import { tolerance } from "../../src/core/tolerance";

/**
 * The fillet tier's other half: *"every non-primitive input refuses with a
 * reason"*.
 *
 * ⚠⚠ **The interesting assertion is the last one.** It is easy to check that a
 * boolean refuses; what matters is that the refusal NAMES THE KIND, because a
 * drafter who unioned two blocks and pressed FILLET needs to be told that is
 * why, not handed a generic "cannot fillet". A refusal carries its parameters
 * for exactly this, and `i18n/refusals.en-US.ts` spends a whole
 * sentence saying that filleting a mesh is a different and harder thing.
 */

const tol = () => {
  const t = tolerance(1e-9, 0.05);
  if (!t.ok) throw new Error("unreachable");
  return t.value;
};

describe("what a fillet refuses", () => {
  for (const kind of MESH_BODIES) {
    /**
   * ⚠⚠ **A type-level test, and it is self-checking.**
   *
   * `@ts-expect-error` fails the build when the line beneath it STOPS being an
   * error. So if the brand ever weakens — an optional marker, a widened
   * declaration, a `.d.ts` step that erases it — this directive becomes unused
   * and `tsc` says so. It cannot rot into a guard that passes because it no
   * longer checks anything, which is the failure this whole day was about.
   *
   * ⚠ Draft's session proved the same three cases across the REAL package
   * boundary — their `npm install`ed copy, their `tsc`, `skipLibCheck: true` —
   * and got `Type '{ rho: Axial; z: Radial; }[]' is not assignable`, with
   * `Axial` declared in their repo and `Radial` in this one, nothing imported
   * between them. This test is the local half of that.
   */
  /**
   * ⚠⚠ **Distance from the origin — the axis this repository had never swept,
   * transferred here from T7 rather than found by testing T3.**
   *
   * `loopArea` was returning zero for shapes far from the origin. The same
   * shoelace lives in `profileArea`, which feeds the extrusion fillet, so the
   * finding was carried across instead of assumed not to apply. It did apply:
   *
   *     a 0.02 profile at the origin   volume 3.839e-6   correct
   *     a 0.02 profile at 1e6          volume 4.301e-6   ⚠ 12% WRONG, silently
   *     a 0.02 profile at 1e8          refused filletRadiusTooLarge
   *
   * ⚠ The refusal was the worse of the two. The radius was not too large — the
   * arithmetic had lost the geometry and the message blamed the caller's input.
   *
   * ⚠ The residual at 1e8 is ~4e-7 relative and NO formula recovers it:
   * `1e8 + 0.02` is not representable, so the profile is already perturbed
   * before this code sees it. Asserted at the precision the inputs can carry,
   * not at the precision the fix would suggest — "we localised it" invites the
   * belief that any shape at any offset is now exact, and it is not.
   */
  for (const [size, at, digits] of [
    [20, 0, 9], [0.02, 0, 9], [0.02, 1e6, 6], [0.02, 1e8, 5], [2, 1e9, 6],
  ] as const) {
    /**
   * ⚠⚠ **A winding far from the origin must have a DIRECTION AT ALL.**
   *
   * Draft's session found four of their own winding functions returning
   * exactly ZERO at 1e9 — `Math.sign` is 0, so the loop has no direction
   * rather than the wrong one. Reproduced on the bare shoelace here:
   *
   *     a 1-unit loop at 1e9     shoelace 0.000   Math.sign -> 0
   *     a 1e-4 loop at 1e10      sign FLIPPED
   *     a 1e-3 loop at 1e6       magnitude out by 122x
   *
   * ⚠⚠ **This tests `orientedProfile` DIRECTLY, and the first version did not.**
   * Routing through `filletSolid` was decoration: a zero winding takes the same
   * branch as a correct positive, so both a working and a broken implementation
   * gave the same volume and the test passed WITHOUT the fix. Verified by
   * reverting the localisation and watching it stay green — which is the only
   * reason this paragraph exists rather than a false sense of coverage.
   *
   * ⚠ An earlier fixture used INTEGER coordinates, where every product is
   * exactly representable and nothing rounds. It reported the same shoelace at
   * every offset to 1e12 and hid the effect completely.
   */
  /**
   * ⚠ BOTH coordinates must be large. An earlier fixture put only `z` far out
   * and stayed green with the localisation REVERTED — a revolution profile
   * starts on the axis, so `rho = 0` makes several products exactly zero and
   * there is little left to cancel. It takes a large-radius revolution far
   * along its axis to reach it, which is an ordinary tank or ring, not an
   * exotic input.
   */
  for (const [size, at] of [[10.3, 0], [1, 1e6], [1, 1e9], [1e-3, 1e9]] as const) {
    it(`⚠⚠ a ${size}-unit profile at ${at} is re-wound, not left undecided`, () => {
      // A CLOCKWISE profile: `orientedProfile` must turn it anticlockwise, and
      // that decision is exactly the sign that goes to zero far from the origin.
      const cw = [[0, 0], [0, size * 2], [size, size * 2], [size, 0]]
        .map(([rho, z]) => ({ rho: (rho + at + 0.37) as never, z: (z + at + 0.37) as never }));
      const out = orientedProfile(cw);
      /**
       * ⚠ Compare `rho` at index 0, not `z` at index 1. The first version of
       * this assertion used the latter and failed at offset ZERO — the profile
       * is symmetric enough that reversing it leaves that particular
       * coordinate unchanged, so the test was reading a value the operation
       * does not move. A fixture degenerate in the axis being measured, for
       * the third time today.
       *
       * Reversal sends the LAST point to the front: rho goes 0 -> size.
       */
      const want = size + at + 0.37;
      expect(out[0].x, `${size} at ${at}: a clockwise profile must be re-wound`)
        .toBeCloseTo(want, 6);
      // And an already-anticlockwise profile is left alone.
      const kept = orientedProfile([...cw].reverse());
      expect(kept[0].x, "an anticlockwise profile must not be re-wound").toBeCloseTo(want, 6);
    });
  }

  it(`⚠ a ${size}-unit extrusion at ${at} fillets to the same volume`, () => {
      const loop = [[0, 0], [size, 0], [size, size], [0, size]].map(([x, y]) => v2(x + at, y + at));
      const r = filletSolid({ kind: "extrusion", loop, height: size / 2 }, size / 10, tol());
      expect(r.ok, `size ${size} at ${at} refused`).toBe(true);
      if (!r.ok) throw new Error(r.refusal.key);
      // The origin case is the reference: same shape, same answer, anywhere.
      // ⚠ 3839.032405 is the measured volume at size 20; the shape scales cubically.
      const ref = 3839.032405 * (size / 20) ** 3;
      expect(Math.abs(r.value.volume - ref) / ref, `size ${size} at ${at}`)
        .toBeLessThan(10 ** -digits);
    });
  }

  it("⚠⚠ the transposition does not compile — and this fails if it starts to", () => {
    const p = sectionOf([[10, 4]])[0];
    // @ts-expect-error — `z` is Axial and `rho` is Radial; this is the swap.
    const swapped: SectionPoint = { rho: p.z, z: p.rho };
    // The runtime half is uninteresting; the assertion is that the line above
    // does not compile. Referenced so it is not dead code.
    expect(swapped.rho).toBe(4);
  });

  it(`${kind} — refuses as a MESH, which is its own answer`, () => {
      const result = filletDraftSolid({ kind }, 2, tol());
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error("unreachable");
      // ⚠⚠ Its OWN key, not the generic one. A booleaned body is not a kind
      // this kernel has yet to reach; its parameters are gone for good, and no
      // later version of T3 changes that. A mutation that removed this check
      // survived while both said the same thing.
      expect(result.refusal.key).toBe("geometry.refuse.filletSolidIsMesh");
      expect(result.refusal.params).toMatchObject({ kind });
    });
  }

  for (const kind of KNOWN_UNFILLETABLE) {
    it(`${kind} — refuses as a known gap, not as drift`, () => {
      const result = filletDraftSolid({ kind }, 2, tol());
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error("unreachable");
      expect(result.refusal.key).toBe("geometry.refuse.filletSolidNotPrimitive");
      expect(result.refusal.params).toMatchObject({ kind });
    });
  }

  it("⚠⚠ a kind this adapter has never seen is DRIFT, not another gap", () => {
    /**
     * The third answer, and the one that was missing.
     *
     * A sphere is a gap: Draft has it, this kernel does not do it yet, and one
     * day the name comes off `KNOWN_UNFILLETABLE`. A kind on neither list means
     * Draft has grown a solid this adapter has never seen — the promise that
     * Draft's interfaces are targeted exactly is no longer true, and the two
     * repositories have drifted. Filing that as "not a primitive" would put a
     * broken contract in the same queue as a feature request.
     *
     * ⚠ It also makes `KNOWN_UNFILLETABLE` load-bearing, which the list it
     * replaced never was: deleting that one changed no behaviour, because the
     * default branch refused identically, and a mutation survived to prove it.
     * Delete this one and every known gap reports as drift.
     */
    const result = filletDraftSolid({ kind: "metaball" }, 2, tol());
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal.key).toBe("geometry.refuse.filletSolidUnknownKind");
    expect(result.refusal.params).toMatchObject({ kind: "metaball" });
  });

  it("⚠ every kind Draft actually has is answered, and none reports as drift", (ctx) => {
    /**
     * The census, read out of DRAFT'S OWN SOURCE rather than restated here.
     *
     * ⚠⚠ **A hand-written list of Draft's kinds is the instrument that cannot
     * detect the thing it is for.** The first version of this test named six
     * kinds and the source named the same six, so it agreed with itself and
     * would have stayed green while Draft grew a seventh. Reading the union
     * from `solid.ts` found `cone` missing on the first run — a kind Draft has
     * had all along, which this adapter would have reported as "never heard of
     * it".
     *
     * Skipped when Draft is absent, because the kernel must be testable
     * without a checkout of it.
     *
     * ⚠⚠ **A REAL skip, and it used to be an early `return`.** An early return
     * counts as PASSED — `test/adapters/contract.test.ts` records ten tests in
     * this repository that did exactly this and reported 531/531 in a container
     * with no Draft, ten of them having checked nothing. This one was missed in
     * that sweep, which is *"the instance you fixed is not the family"*: the
     * shape was named, corrected in one file, and left standing here.
     */
    const file = join(DRAFT_ROOT, "src/engine/scene/solid.ts");
    if (!existsSync(file)) {
      ctx.skip(`Draft is not at ${DRAFT_ROOT} — the solid-kind census is skipped.`);
      return;
    }
    const source = readFileSync(file, "utf8");
    // Every `readonly kind: "…"` in Draft's params interfaces.
    const DRAFT_KINDS = [...source.matchAll(/readonly kind:\s*"([a-z]+)"/g)].map((m) => m[1]);
    expect(
      DRAFT_KINDS.length,
      `no solid kinds found — has Draft's file moved? ${DRAFT_WHERE}`,
    ).toBeGreaterThan(8);
    const drifted = DRAFT_KINDS.filter((kind) => {
      const r = filletDraftSolid({ kind }, 2, tol());
      return !r.ok && r.refusal.key === "geometry.refuse.filletSolidUnknownKind";
    });
    // ⚠ `cone` is the interesting one: it is in Draft's union, it is not in
    // T3's four, and it was in neither list when this test was written. A
    // fillet on a cone is a perfectly reasonable request and reporting it as
    // "this library has never heard of a cone" would be a lie.
    expect(
      drifted,
      `these Draft kinds report as drift: ${drifted.join(", ")} — ${DRAFT_WHERE}`,
    ).toEqual([]);
  });

  it("⚠ boolean is the one the fillet tier names, and it gets its own message", () => {
    // "the moment two solids are booleaned, the result is a mesh, and filleting
    // that is the hard problem again."
    expect(MESH_BODIES).toContain("boolean");
  });

  for (const radius of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    it(`a radius of ${radius} refuses`, () => {
      const result = filletSolid({ kind: "box", length: 10, width: 10, height: 10 }, radius, tol());
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error("unreachable");
      expect(result.refusal.key).toBe("geometry.refuse.filletRadiusNotPositive");
    });
  }

  it("a box with a zero side has no surface to round", () => {
    const result = filletSolid({ kind: "box", length: 10, width: 0, height: 10 }, 1, tol());
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal.key).toBe("geometry.refuse.filletSolidDegenerate");
  });

  it("⚠ a sheared or tapered extrusion refuses rather than being filleted flat", () => {
    /**
     * An extrusion's direction and taper. A sheared or tapered extrusion has neither
     * a constant cross-section nor congruent rims, and every formula in
     * `fillet.ts` assumes both — so filleting one as a straight prism would
     * return a confident wrong number rather than nothing.
     *
     * ⚠ They are declared on `FilletExtrusion` ONLY so they can be refused.
     * Leaving them off the type would not make them go away: Draft's params
     * carry them and the adapter casts.
     */
    const loop = [v2(0, 0), v2(20, 0), v2(20, 15), v2(0, 15)];
    const straight = filletSolid({ kind: "extrusion", loop, height: 10 }, 2, tol());
    expect(straight.ok, "a straight prism builds").toBe(true);

    for (const extra of [{ slide: v2(3, 0) }, { taper: 0.1 }]) {
      const r = filletSolid({ kind: "extrusion", loop, height: 10, ...extra }, 2, tol());
      expect(r.ok, `${Object.keys(extra)[0]} must refuse`).toBe(false);
      if (r.ok) throw new Error("unreachable");
      expect(r.refusal.key).toBe("geometry.refuse.filletSolidNotPrimitive");
    }
  });

  /**
   * ⚠⚠⚠ **A shear is not a taper, and the refusal used to call it one.**
   *
   * The guard is right and always was; its stated reason was the taper's, given
   * for both, and the detail it reported said `"tapered extrusion"` for a
   * SHEARED solid — a wrong word in front of a drafter.
   *
   * ⛔ **The taper's reason does not apply to a shear.** Slide the top of a
   * prism sideways and every horizontal slice is the same polygon translated,
   * and both rims stay congruent. Both properties the comment named as missing
   * are present. This test asserts that directly, so the corrected reason is
   * load-bearing rather than a nicer sentence.
   *
   * What a shear actually breaks is the CORNER: its side faces are
   * parallelograms, so the two edges meeting a vertex inside a side face are no
   * longer perpendicular, and every corner term assumes they are.
   */
  it("⚠⚠⚠ a shear keeps what the taper's reason says is missing — so it is refused for its own reason", () => {
    const loop = [v2(0, 0), v2(20, 0), v2(20, 15), v2(0, 15)];
    const slide = v2(3, 0);
    const height = 10;

    // ── the taper's stated reason, tested against a SHEAR ──────────────────
    // 1. constant cross-section: every slice is the loop, translated.
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const off = [slide.x * t, slide.y * t] as const;
      const slice = loop.map((p) => [p.x + off[0], p.y + off[1]] as const);
      const area = Math.abs(slice.reduce((a, p, i) => {
        const q = slice[(i + 1) % slice.length];
        return a + (p[0] * q[1] - q[0] * p[1]);
      }, 0)) / 2;
      expect(area, `slice at t=${t} is congruent to the base`).toBeCloseTo(20 * 15, 12);
    }
    // 2. congruent rims: top is the bottom, translated — every edge same length.
    const edgeLens = (pts: readonly (readonly [number, number])[]) =>
      pts.map((p, i) => {
        const q = pts[(i + 1) % pts.length];
        return Math.hypot(q[0] - p[0], q[1] - p[1]);
      });
    const base = loop.map((p) => [p.x, p.y] as const);
    const top = loop.map((p) => [p.x + slide.x, p.y + slide.y] as const);
    expect(edgeLens(top), "the rims are congruent").toEqual(edgeLens(base));

    // ── what a shear DOES break: the vertex is no longer right-angled ──────
    const up = [slide.x, slide.y, height] as const;                 // the upright edge
    const along = [base[1][0] - base[0][0], base[1][1] - base[0][1], 0] as const;
    const cos =
      (up[0] * along[0] + up[1] * along[1]) /
      (Math.hypot(...up) * Math.hypot(...along));
    // ⚠ Asserted as a VALUE, not as "bigger than some small number". A loose
    // bound here would pass for any shear at all, including one so slight the
    // claim stops meaning anything: slide (3,0) over height 10 along a rim edge
    // in +x gives cos = 3/√109 exactly.
    expect(Math.abs(cos), "the upright is NOT perpendicular to the rim edge")
      .toBeCloseTo(3 / Math.sqrt(109), 12);
    // and a straight prism is the case where it IS
    const straightUp = [0, 0, height] as const;
    const cosStraight =
      (straightUp[0] * along[0] + straightUp[1] * along[1]) /
      (Math.hypot(...straightUp) * Math.hypot(...along));
    expect(Math.abs(cosStraight), "a straight prism's vertex IS right-angled")
      .toBeLessThan(1e-15);

    // ── and the refusal now names which one it refused ─────────────────────
    const sheared = filletSolid({ kind: "extrusion", loop, height, slide }, 2, tol());
    expect(sheared.ok).toBe(false);
    if (sheared.ok) throw new Error("unreachable");
    expect(sheared.refusal.key).toBe("geometry.refuse.filletSolidNotPrimitive");
    expect(String(sheared.refusal.params?.kind), "a shear is not called a taper")
      .toContain("sheared");
    const tapered = filletSolid({ kind: "extrusion", loop, height, taper: 0.1 }, 2, tol());
    expect(tapered.ok).toBe(false);
    if (tapered.ok) throw new Error("unreachable");
    expect(String(tapered.refusal.params?.kind), "and a taper still is")
      .toContain("tapered");
  });

  it("⚠⚠ the compiler's list is not the work list — so the gaps are guarded and TESTED", () => {
    /**
     * Adding a sixth member to `FilletSolid` makes `tsc` name exactly three
     * files: `fillet.ts`, `mesh.ts`, and `draftSolid.ts`'s field table. It does
     * not name `test/fillet/solids.ts`, because that is a mapping — and a chain
     * of ternaries ending in a default is invisible to it wherever it appears.
     *
     * ⚠ That list is a property of **how each file happens to be written**, not
     * of what the change touches. It has already cost this suite once: five
     * cone cases were silently meshed as CYLINDERS and passed green, because
     * one mapping ended `: { kind: "cylinder", … }` instead of throwing.
     *
     * So the unguarded places throw, and this asserts that they do. A guard
     * nothing exercises is a comment about a guard.
     */
    expect(() =>
      solidOf({ name: "hypothetical", solid: { kind: "metaball" } } as never),
    ).toThrow(/no mapping for a "metaball"/);
  });

  it("⚠ a clockwise profile is the same solid, not a negative one", () => {
    // A drafter's profile may be drawn either way round, and the integrals are
    // signed — so a clockwise section would report a NEGATIVE volume, which is
    // the kind of wrong that looks like a bug somewhere else entirely.
    // A stepped shaft: radius 10 up to z = 4, then radius 4 up to z = 20.
    // ⚠ Under `Vec2` this read `{x, y}` and which was which lived in a
    // comment; the same six pairs transposed described a different solid and
    // compiled identically.
    const section = sectionOf([
      [0, 0], [10, 0], [10, 4], [4, 4], [4, 20], [0, 20],
    ]);
    const forward = filletSolid({ kind: "revolution", section }, 1.5, tol());
    const backward = filletSolid({ kind: "revolution", section: [...section].reverse() }, 1.5, tol());
    if (!forward.ok) throw new Error(forward.refusal.key);
    if (!backward.ok) throw new Error(backward.refusal.key);
    expect(backward.value.volume).toBeCloseTo(forward.value.volume, 9);
    expect(forward.value.volume).toBeGreaterThan(0);
  });

  it("⚠ a solid arriving without its own fields refuses rather than throwing", () => {
    // `DraftSolidLike` promises a `kind` and nothing else, so the adapter casts
    // — and a revolution with no section would reach `section.length` and throw
    // an exception where a keyed refusal is promised.
    for (const kind of ["box", "cylinder", "cone", "extrusion", "revolution"]) {
      const r = filletDraftSolid({ kind }, 2, tol());
      expect(r.ok, `a bare ${kind} must not build`).toBe(false);
      if (r.ok) throw new Error("unreachable");
      expect(r.refusal.key).toBe("geometry.refuse.filletSolidDegenerate");
    }
  });
});
