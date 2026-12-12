import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { DRAFT_ROOT, DRAFT_WHERE, draftAvailable, draftSuffix } from "../draftCheckout";


/**
 * The seam, checked against Draft's own source.
 *
 * `adapters/draft.ts` RESTATES Draft's `Curve`, `Span` and `Station` rather than
 * importing them, because this package may carry no dependency Draft would inherit and the
 * dependency would point the wrong way regardless. A restatement is a second
 * copy of a contract, and the commit that moved this specification out of Draft
 * said what that costs: *two copies of a document about a seam is exactly the
 * drift this family has been bitten by before.*
 *
 * So the copy is checked. If `DRAFT_ROOT` names a checkout of Draft, this
 * reads the interfaces out of
 * Draft's tree and compares their members to ours. If it is not, the test says
 * so and skips, because a kernel that cannot be tested without a checkout of
 * another repository is a kernel nobody else can contribute to.
 *
 * ⚠ **It compares member NAMES, not types.** A drift in a signature — `at(u:
 * number): Point` becoming `at(u: number, tol: number): Point` — would slip
 * through. Catching that needs Draft's compiler, which means being a package in
 * Draft's workspace, which is not yet true.
 */

// ⚠ `DRAFT_ROOT` and the checkout's identity come from `test/draftCheckout.ts`.
// The 2026-09-10 false regression that put them there is recorded in that
// module, because SIX other files resolve Draft the same way and fixing only
// the one that happened to fail would have left them blind with no reason to
// look.

/** The member names declared in the first `interface <name> {` block in `source`. */
function membersOf(source: string, name: string): string[] {
  const declaration = new RegExp(`interface\\s+${name}\\s*\\{`).exec(source);
  if (!declaration) throw new Error(`no interface ${name} found`);

  let depth = 0;
  let i = declaration.index + declaration[0].length - 1;
  const start = i + 1;
  do {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") depth--;
    i++;
  } while (depth > 0 && i < source.length);

  const body = source
    .slice(start, i - 1)
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\/\/[^\n]*/g, " ");

  // A member is a name at the top level of the block, followed by `(`, `:` or
  // `?`. Nested object types would break this; none of the three interfaces has
  // one, and a Draft change that introduced one would fail loudly here rather
  // than quietly agree.
  return [...body.matchAll(/(?:^|\n)\s*(?:readonly\s+)?([A-Za-z_]\w*)\s*[(?:]/g)]
    .map((m) => m[1])
    .sort();
}

const ours = readFileSync(new URL("../../src/adapters/draft.ts", import.meta.url), "utf8");

describe("the restated Draft interfaces have not drifted" + draftSuffix(), () => {
  const available = draftAvailable;

  it("finds Draft where DRAFT_ROOT says it is", () => {
    if (!available) {
      console.log(
        `Draft is not at ${DRAFT_ROOT} — the drift check is skipped.\n` +
          "Set DRAFT_ROOT to run it. This is not a failure: the kernel is a " +
          "separate package and its suite must pass without Draft present.",
      );
    }
    /**
     * ⚠⚠ This used to be `expect(true).toBe(true)` beside a console.log, which
     * is a test that cannot fail reporting into a log nobody reads. Ten tests
     * in this repo also did `if (!available) return` — an early return counts
     * as PASSED, so a container with no Draft reported 531/531 while ten of
     * them checked nothing. They are real skips now, and skips are counted.
     *
     * ⚠ `DRAFT_EXPECTED=1` is how a caller that DID construct the sibling
     * layout says so. Then a missing Draft is a failure here rather than a
     * quiet reduction in coverage — a cross-repository run sets it, a bare clone
     * does not, and the rule still holds: this package passes without Draft.
     */
    if (process.env.DRAFT_EXPECTED === "1") {
      expect(available, `DRAFT_EXPECTED=1 but Draft is not at ${DRAFT_ROOT} — ${DRAFT_WHERE}`).toBe(true);
    }
    expect(typeof available, "availability must be decided, not undefined").toBe("boolean");
  });

  const cases: readonly [string, string, string][] = [
    ["Curve", "src/engine/geometry/curveIntersect.ts", "DraftCurve"],
    ["Span", "src/engine/geometry/along.ts", "DraftSpan"],
    ["Station", "src/engine/geometry/along.ts", "DraftStation"],
  ];

  for (const [draftName, path, ourName] of cases) {
    it.skipIf(!available)(`${draftName} — ${path}`, () => {
      const source = readFileSync(join(DRAFT_ROOT, path), "utf8");
      expect(membersOf(ours, ourName), `${ourName} against Draft's ${draftName} — ${DRAFT_WHERE}`).toEqual(
        membersOf(source, draftName),
      );
    });
  }

  /**
   * ⚠⚠ **Every finding this repository records about Draft decays, and nothing
   * was watching.**
   *
   * The hand-off notes for Draft carried three: a sampler fooled by a symmetric
   * span, a missing start-span guard, and the `Span` export. **All three were
   * fixed in Draft and the notes said none of them.** Two were caught only when
   * Draft's session read their own source and told me; the third I "re-verified"
   * by checking the half that lived here — the curve's geometry — and reported
   * the whole claim as verified while its conclusion lived over there.
   *
   * That is the rev-81 shape pointed the other way. Draft's session wrote:
   * *a row whose truth lives in another repository names that repository as its
   * source, or it is not a row.* Mine named the source and still went stale,
   * because naming a source is not the same as reading it.
   *
   * ⚠ So the status of each finding is now asserted against Draft's tree rather
   * than described in prose. A fix landing there fails a test here, which is
   * the only thing that reliably updates a document.
   */
  const finding = (path: string, pattern: RegExp): boolean =>
    pattern.test(readFileSync(join(DRAFT_ROOT, path), "utf8"));

  it.skipIf(!available)("⚠ the symmetric-span sampler defect is FIXED in Draft — a hull bound, not a midpoint probe", () => {
    // The trap defeats any single-probe flatness test: a symmetric span puts
    // its midpoint exactly on its own chord. A convex-hull bound measures where
    // the curve CAN be rather than where one sample of it fell, so the trap
    // cannot reach it. Fixed 2026-09-03, for an unrelated reason.
    expect(
      finding("src/engine/geometry/bspline.ts", /hull|convex/i),
      `Draft's sampler no longer bounds by the control hull — the sampler defect may be live again. ${DRAFT_WHERE}`,
    ).toBe(true);
  });

  it.skipIf(!available)("⚠ the collapsed-start-span guard is IN Draft, as the one line suggested", () => {
    expect(
      finding("src/engine/geometry/bspline.ts", /the first knot span is empty/),
      `Draft's start-span guard is gone — the defect is live again and evaluates to NaN. ${DRAFT_WHERE}`,
    ).toBe(true);
  });

  it.skipIf(!available)("⚠⚠ non-finite knots and controls are refused in Draft — and this test is what told me", async () => {
    /**
     * ⚠⚠ A DYNAMIC import, and the reason is worth keeping. This was a static
     * `import … from "<absolute path to Draft>/…"` under a comment
     * that said "read from Draft at run time" — which is what the author meant
     * and not what the code did. tsc resolves a static import at COMPILE time,
     * so the whole file failed to typecheck anywhere that absolute path did not
     * exist. A clean checkout ON THIS MACHINE could never show it; the first
     * container run found it in three seconds.
     */
    const { bsplineRefusal } = (await import(`${DRAFT_ROOT}/src/engine/geometry/bspline.ts`)) as {
      bsplineRefusal: (curve: never) => unknown;
    };
    /**
     * ⚠⚠ **Written to fail the day Draft fixed it, and it did — within the
     * hour.** The other three findings all sat stale until Draft's session read their own
     * source and told me; this one went red in a fresh-clone run before any
     * message arrived, which is the difference between a document that decays
     * and one that reports.
     *
     * ⚠ Draft found FOUR paths where this session found two, because my
     * reproduction only reached the ones it happened to construct:
     *
     *     infinite END knots       accepted → (0, 0)
     *     infinite trailing knot   accepted → (0.75, 0.75)
     *     -Infinity leading        accepted → NaN
     *     NaN / infinite control   accepted → NaN
     *
     * `(0.75, 0.75)` is worse than the origin — a point at the origin is at
     * least somewhere suspicious, and that one simply looks like an answer.
     *
     * ⚠⚠ And their first reproduction FAILED: they put the infinity at a
     * MIDDLE knot, which breaks the non-decreasing test, so a different guard
     * caught it and the run reported "refused". They were one step from telling
     * me half my finding did not reproduce. The infinity has to sit where
     * monotonicity still holds. Third time this week a fixture could not ask
     * its question, and the first where one would have contradicted a correct
     * report rather than merely missing something.
     *
     * Their fix places finiteness BEFORE the ordering test, because a NaN
     * passes a non-decreasing comparison by being false in both directions —
     * so ordering can never catch one, and would hand it to a binary search as
     * an unorderable value.
     */
    for (const [name, curve] of [
      ["a NaN control point", {
        degree: 2,
        controls: [{ x: 0, y: 0 }, { x: Number.NaN, y: 1 }, { x: 2, y: 0 }],
        knots: [0, 0, 0, 1, 1, 1],
      }],
      ["infinite end knots", {
        degree: 2,
        controls: [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 0 }],
        knots: [0, 0, 0, Infinity, Infinity, Infinity],
      }],
      ["a -Infinity leading knot", {
        degree: 2,
        controls: [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 0 }],
        knots: [-Infinity, -Infinity, -Infinity, 1, 1, 1],
      }],
    ] as const) {
      expect(
        bsplineRefusal(curve as never),
        `Draft accepts ${name} again — the finiteness guard has regressed. ${DRAFT_WHERE}`,
      ).not.toBe(null);
    }
  });

  it.skipIf(!available)("⚠⚠ the Span export HAS happened, and this asserts it rather than reporting it", () => {
    const source = readFileSync(join(DRAFT_ROOT, "src/engine/geometry/along.ts"), "utf8");
    const exported = /export\s+interface\s+Span\s*\{/.test(source);

    /**
     * ⚠⚠ **This used to `console.log` the answer either way and assert
     * nothing, and it was RIGHT for weeks while three documents said the
     * opposite.**
     *
     * Draft exported `Span` at some point after the hand-off notes were
     * written. The test noticed immediately and printed *"Draft exports Span —
     * the prerequisite is done"* on every run. Nobody read it. The notes, the
     * README and this session's own reports to two people all kept saying the
     * export was still outstanding, and the claim was corrected only when
     * Draft's session read their own source and said so.
     *
     * That is a failure shape neither repository had recorded: **a finding that
     * was reported and never consumed.** It is not the null-verdict problem —
     * the instrument was not silent, it was ignored, because a `console.log`
     * asks nothing of anyone and prose is what people actually read.
     *
     * ⚠ So it asserts now. The prerequisite is met, and if it is ever undone
     * this fails rather than mentioning it. A passive report is only as good as
     * the habit of reading it, and habits are not a test.
     */
    expect(exported, `Draft has stopped exporting Span — the seam has closed. ${DRAFT_WHERE}`).toBe(true);
  });
});
