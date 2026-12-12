import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { DRAFT_MAIN_WHERE, showFromDraftMain } from "../draftCheckout";
import { tolerance } from "../../src/core/tolerance";
import { v3 } from "../../src/core/vec";
import { scaleStepCurve, scaleStepSurface } from "../../src/step/scale";
import type { StepCurve } from "../../src/step/geometry";
import type { StepSurface } from "../../src/step/surface";

/**
 * ⚠⚠⚠ **Draft's copy of the scaling rules, run beside this one over the same
 * descriptors — an oracle from the first commit, pointed at a seam rather
 * than at geometry.**
 *
 * Draft's `src/io/stepScale.ts` derives a per-field scaling rule for every
 * member of `StepSurface` and `StepCurve` **by reading this repository's doc
 * comments.** Its own header says so: *"Draft is inferring a scaling rule from
 * another repository's doc comments, and the annotation can change without the
 * code that reads it noticing — there is no gate that could tell."*
 *
 * This is that gate. Two independent implementations, one corpus, deep equality.
 *
 * ⚠ The pair the hazard is named for is `extrusion.direction`, which SCALES
 * because a comment here says *"Direction times magnitude"*, against
 * `revolution.axis`, which must not because one says *"Unit."* Two `Vec3` fields
 * on adjacent kinds with opposite answers, distinguishable only by prose. Edit
 * either comment and this test is what notices.
 *
 * ## ⛔⛔ WHAT THIS DOES NOT CHECK — read before quoting it
 *
 * Named here rather than left to be assumed, because *"stepScale is gated"*
 * becomes *"stepScale is correct"* within a week. Draft's PM's condition, and
 * it is the right one.
 *
 * 1. **It does not check that either implementation is GEOMETRICALLY RIGHT.**
 *    It checks that they agree. Two identical mistakes agree perfectly, and the
 *    only thing standing against that is that the two were written separately
 *    from opposite sides of the seam.
 * 2. **It is blind to `scaleSurfaceParameters()`.** Scaling a descriptor MOVES
 *    the parameter domain for `plane`, `cylinder` and `cone`, where `u` or `v`
 *    IS a length. Draft has no equivalent to compare against — and needs none
 *    today, because a Draft face carries `surface`, `mesh`, `rings` and
 *    `worstDeviation` and no parameter coordinates for a moved domain to
 *    invalidate. That changes the day a Draft face carries pcurves.
 * 3. **It compares VALUES, not doc comments.** A comment can be rewritten to
 *    say the opposite of what its code does and this stays green; what it
 *    catches is a comment change that Draft then ACTS on.
 *
 * ## ⚠⚠ It reads a REF, not the working tree — and `origin/main`, not `main`
 *
 * `git show origin/main:src/io/stepScale.ts`, via `showFromDraftMain`.
 *
 * On 2026-09-10 this suite reported a regression in Draft that had not
 * happened, because seven test files read Draft's working tree at a fixed path
 * and a peer had parked a spike branch there — see `test/draftCheckout.ts`. **A
 * new gate built the old way would inherit the defect that morning was spent
 * removing.** Draft's PM caught that this was about to happen.
 *
 * ⚠⚠ They then caught that reading `main:` did not go far enough, and the
 * measurement is in `draftCheckout.ts`: the shared checkout's local `main` is
 * **2 behind `origin/main` and 1 ahead** — a fork, not a lag, because it holds
 * a pre-rebase copy of work that landed rebased upstream. **A local branch in a
 * shared checkout is a working tree with extra steps.** `origin/main` is what
 * Draft's PM pushes to, so it is the thing that means "Draft's contract".
 *
 * ⚠ It reads the LAST FETCHED state and does not fetch — network in a test is
 * slow, offline-fragile, and a fetch writes into a `.git` this session does not
 * own. The staleness is answered by attribution rather than by a guard: every
 * message carries the ref, its sha and the DATE that commit was made.
 */

const DRAFT_FILE = "src/io/stepScale.ts";

interface DraftScale {
  scaleStepCurve: (c: StepCurve, k: number) => StepCurve;
  scaleStepSurface: (s: StepSurface, k: number) => StepSurface;
}

/**
 * ⚠ `null` is "could not read" — no Draft, no ref, or the file has moved — and
 * it becomes a REAL skip below rather than a pass. An early return counts as
 * PASSED and this repository has ten of those on record.
 */
const source = showFromDraftMain(DRAFT_FILE);
/**
 * ⚠⚠ **EVERY temp directory, not the last one.** This was `let dir: string | null`
 * — one variable, reassigned by each call — and `loadDraft()` is called by four
 * separate tests. `afterAll` removed the last and **leaked the other three per
 * run**, which is how two `geok-stepscale-*` directories turned up inside the
 * repository and showed in `git status` for everybody sharing this checkout.
 *
 * ⚠ A cleanup that names ONE resource while the code creates many is the same
 * shape as a whitelist in a transform: correct when written, wrong the moment a
 * second caller appears. Found by `git status --porcelain` reporting litter,
 * not by any test — nothing here was ever going to fail.
 */
const dirs: string[] = [];

/**
 * ⚠ Draft's module imports `@amalgative/geometry-kernel` **type-only**, so the
 * import erases and the file has no runtime dependency at all — which is what
 * makes running it out of a scratch directory honest rather than a stub. If
 * that ever stops being true the import throws, and the test below FAILS with
 * the reason instead of skipping: a gate that quietly stops running is the
 * shape this suite already has a scar from.
 */
const loadDraft = async (): Promise<DraftScale> => {
  const dir = mkdtempSync(join(tmpdir(), "geok-stepscale-"));
  dirs.push(dir);
  const file = join(dir, "stepScale.ts");
  writeFileSync(file, source ?? "", "utf8");
  return (await import(file)) as unknown as DraftScale;
};

afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs.length = 0;
});

const tol = (() => {
  const r = tolerance(1e-4, 1e-3);
  if (!r.ok) throw new Error(r.refusal.key);
  return r.value;
})();

/**
 * ⚠⚠ **Every numeric field distinct and non-zero, deliberately.**
 *
 * A corpus with a zero or a repeated value cannot distinguish a field that was
 * scaled from one that was not, nor `x` from `y`. This repository has been
 * caught by exactly that — a fixture that cannot distinguish — and it is a
 * property of the extract, not of the corpus.
 */
const PLACEMENT = {
  origin: v3(3, 5, 7),
  x: v3(1, 0, 0),
  y: v3(0, 1, 0),
  z: v3(0, 0, 1),
};

const NURBS_CURVE = {
  degree: 2,
  controls: [v3(11, 13, 17), v3(19, 23, 29), v3(31, 37, 41)],
  knots: [0, 0, 0, 1, 1, 1],
  weights: [1, 0.5, 2],
  tolerance: tol,
};

const CURVES: readonly StepCurve[] = [
  { kind: "line", id: 101, origin: v3(2, 3, 5), direction: v3(7, 11, 13) },
  { kind: "circle", id: 102, placement: PLACEMENT, radius: 43 },
  { kind: "ellipse", id: 103, placement: PLACEMENT, major: 47, minor: 53 },
  { kind: "bspline", id: 104, curve: NURBS_CURVE },
] as const as readonly StepCurve[];

const SURFACES: readonly StepSurface[] = [
  { kind: "plane", id: 201, placement: PLACEMENT },
  { kind: "cylinder", id: 202, placement: PLACEMENT, radius: 59 },
  { kind: "sphere", id: 203, placement: PLACEMENT, radius: 61 },
  // ⚠ `semiAngle` is an ANGLE and must survive untouched. A corpus without a
  // cone cannot see a mapper that scales it, and scaling it opens the cone —
  // a different solid, not the same one measured differently.
  { kind: "cone", id: 204, placement: PLACEMENT, radius: 67, semiAngle: 0.4 },
  { kind: "torus", id: 205, placement: PLACEMENT, major: 71, minor: 73 },
  {
    kind: "nurbs",
    id: 206,
    surface: {
      degreeU: 1,
      degreeV: 1,
      controls: [
        [v3(79, 83, 89), v3(97, 101, 103)],
        [v3(107, 109, 113), v3(127, 131, 137)],
      ],
      knotsU: [0, 0, 1, 1],
      knotsV: [0, 0, 1, 1],
      weights: [
        [1, 0.25],
        [4, 1],
      ],
      tolerance: tol,
    },
    periods: { u: null, v: null },
  },
  // ⚠⚠ The two the whole gate exists for, adjacent and opposite.
  { kind: "extrusion", id: 207, curve: CURVES[0], direction: v3(139, 149, 151) },
  { kind: "revolution", id: 208, curve: CURVES[1], origin: v3(157, 163, 167), axis: v3(0, 0, 1) },
] as const as readonly StepSurface[];

/**
 * The `case` labels of one function in `src/step/scale.ts`.
 *
 * ⚠⚠ **So the CORPUS is checked against the union, not against itself.** A
 * ninth surface kind is already a compile error inside `scaleStepSurface` —
 * exhaustive, no `default` — but nothing would make it a *test* failure, and a
 * gate that silently covers seven of nine reads exactly like one that covers
 * nine. Adding a kind now fails here too, until a fixture for it exists.
 *
 * ⚠ Comments are stripped first. A `case "…"` inside a doc comment would be
 * counted as coverage owed, and this repository has six instances in one day on
 * record of a scanner reading its own commentary as code.
 */
function caseLabels(source: string, fn: string): string[] {
  const start = source.indexOf(`export function ${fn}(`);
  if (start < 0) throw new Error(`no ${fn} in src/step/scale.ts`);
  const next = source.indexOf("\nexport ", start + 1);
  const body = source
    .slice(start, next < 0 ? source.length : next)
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\/\/[^\n]*/g, " ");
  return [...body.matchAll(/case\s+"([a-z]+)"/g)].map((m) => m[1]).sort();
}

const K = 25.4;

describe("⚠⚠ Draft's copy of the scaling rules agrees with this one, field for field", () => {
  it("⚠ reads Draft's stepScale.ts from main — the COMMIT, not the working tree", (ctx) => {
    if (source === null) {
      ctx.skip(
        `Could not read ${DRAFT_FILE} from Draft's main — ${DRAFT_MAIN_WHERE}. ` +
          "The gate is skipped, not passed.",
      );
      return;
    }
    // Non-vacuity: proves the bytes are the module and not, say, an empty file
    // or a git error page. A corpus run against nothing agrees with everything.
    expect(source, `${DRAFT_MAIN_WHERE}: ${DRAFT_FILE} does not export scaleStepSurface`).toContain(
      "export function scaleStepSurface",
    );
    expect(source).toContain("export function scaleStepCurve");
  });

  it.skipIf(source === null)("⚠⚠ the corpus covers every kind both functions handle", async () => {
    const scale = await import("node:fs").then((fs) =>
      fs.readFileSync(new URL("../../src/step/scale.ts", import.meta.url), "utf8"),
    );
    expect(
      [...new Set(SURFACES.map((s) => s.kind))].sort(),
      "a surface kind exists that this corpus never exercises",
    ).toEqual(caseLabels(scale, "scaleStepSurface"));
    expect(
      [...new Set(CURVES.map((c) => c.kind))].sort(),
      "a curve kind exists that this corpus never exercises",
    ).toEqual(caseLabels(scale, "scaleStepCurve"));
  });

  it.skipIf(source === null)("⚠⚠⚠ every surface scales identically in both implementations", async () => {
    const draft = await loadDraft();
    for (const surface of SURFACES) {
      const mine = scaleStepSurface(surface, K);
      const theirs = draft.scaleStepSurface(surface, K);
      expect(theirs, `${surface.kind}: Draft's rule differs from this one — ${DRAFT_MAIN_WHERE}`).toEqual(
        mine,
      );
      // ⚠⚠ Non-vacuity, and it is not decoration. Two implementations that both
      // returned their input unchanged would satisfy the line above perfectly.
      expect(mine, `${surface.kind}: scaling by ${K} changed nothing`).not.toEqual(surface);
    }
  });

  it.skipIf(source === null)("⚠⚠⚠ every curve scales identically in both implementations", async () => {
    const draft = await loadDraft();
    for (const curve of CURVES) {
      const mine = scaleStepCurve(curve, K);
      const theirs = draft.scaleStepCurve(curve, K);
      expect(theirs, `${curve.kind}: Draft's rule differs from this one — ${DRAFT_MAIN_WHERE}`).toEqual(
        mine,
      );
      expect(mine, `${curve.kind}: scaling by ${K} changed nothing`).not.toEqual(curve);
    }
  });

  /**
   * ⚠ The IDENTITY case, which is the half that catches a factor applied to the
   * wrong side. Draft short-circuits `k === 1` and this kernel walks the union;
   * the two must still land on the same value, so the comparison is by VALUE and
   * not by reference.
   */
  it.skipIf(source === null)("⚠ at k = 1 both are the identity, by value", async () => {
    const draft = await loadDraft();
    for (const surface of SURFACES) {
      expect(scaleStepSurface(surface, 1)).toEqual(surface);
      expect(draft.scaleStepSurface(surface, 1)).toEqual(surface);
    }
    for (const curve of CURVES) {
      expect(scaleStepCurve(curve, 1)).toEqual(curve);
      expect(draft.scaleStepCurve(curve, 1)).toEqual(curve);
    }
  });
});
