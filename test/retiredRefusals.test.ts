import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { REFUSAL_KEYS, RETIRED_REFUSAL_KEYS, refusalKeyStatus } from "../src/core/refusal";
import { LOST_KEYS, RETIRED_LOSS_KEYS, lossKeyStatus } from "../src/step/import";

/**
 * ⚠⚠⚠ **A retired key must be gone AND recorded — never both live and retired,
 * and never quietly absent.**
 *
 * Draft's pin guard used a refusal key as its observable that an install had
 * taken effect. Retiring that key here would have failed their guard with the
 * message *"the install did nothing"* — false in every particular, sending
 * someone after a phantom npm bug. **A guard assumes its observable's absence
 * has one cause; publishing the retirements is what makes that true.**
 */
describe("⚠⚠ retired refusal keys", () => {
  it("⚠⚠⚠ a retired key is not also a live one", () => {
    const live = new Set<string>(REFUSAL_KEYS);
    for (const r of RETIRED_REFUSAL_KEYS) {
      expect(live.has(r.key), `${r.key} is listed as retired and is still in REFUSAL_KEYS`).toBe(
        false,
      );
    }
    // ⚠ Vacuity: an empty list satisfies the loop above perfectly.
    expect(RETIRED_REFUSAL_KEYS.length, "nothing is recorded as retired").toBeGreaterThan(0);
  });

  it("⚠ every entry says when and why, in a shape a consumer can read", () => {
    for (const r of RETIRED_REFUSAL_KEYS) {
      expect(r.key, `${r.key} is not in this kernel's namespace`).toMatch(/^geometry\.refuse\.\w+$/);
      expect(r.since, `${r.key} has no retirement date`).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      /**
       * ⚠ A reason long enough to be a reason. The entry exists so a consumer
       * can tell "taken away on purpose" from "my install did nothing", and
       * "removed" alone does not settle that for anyone.
       */
      expect(r.why.length, `${r.key}'s reason is too short to answer anything`).toBeGreaterThan(80);
    }
  });

  it("⚠ no key is retired twice", () => {
    const keys = RETIRED_REFUSAL_KEYS.map((r) => r.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

/**
 * ⚠⚠⚠ **The loss vocabulary, on the same contract — and it is the family that
 * ALREADY rotted.**
 *
 * `step.lost.unitNotApplied` was deleted when units began being applied, and
 * Draft mapped it in `importFormats.ts` *after* the deletion. The guard over
 * that mapping reads only Draft's own files, so it stayed green over a mapping
 * with no subject. Draft's PM found it, and asked for this contract so a
 * consumer's guard can cover all eleven of its mappings instead of the four the
 * refusal lists could answer for.
 *
 * ⚠ The asymmetry worth stating: **additions are safe by construction and
 * removals are not**, because a consumer's map is keyed by a string nothing
 * checks against the source. A new key renders as "unmapped" and names itself;
 * a retired one leaves a mapping pointing at nothing.
 */
describe("⚠⚠ retired loss keys", () => {
  it("⚠⚠⚠ a retired loss key is not also a live one", () => {
    const live = new Set<string>(LOST_KEYS);
    for (const r of RETIRED_LOSS_KEYS) {
      expect(live.has(r.key), `${r.key} is listed as retired and is still in LOST_KEYS`).toBe(false);
    }
    // ⚠ Vacuity: an empty list satisfies the loop above perfectly.
    expect(RETIRED_LOSS_KEYS.length, "nothing is recorded as retired").toBeGreaterThan(0);
  });

  it("⚠ every entry says when and why, in the step.lost namespace", () => {
    for (const r of RETIRED_LOSS_KEYS) {
      expect(r.key, `${r.key} is not a loss key`).toMatch(/^step\.lost\.\w+$/);
      expect(r.since, `${r.key} has no retirement date`).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(r.why.length, `${r.key}'s reason is too short to answer anything`).toBeGreaterThan(80);
    }
  });

  it("⚠⚠ every live loss key is actually PUSHED somewhere — the check that works", () => {
    /**
     * ⚠⚠⚠ Draft's precedent, adopted: confirming a deletion by grepping for the
     * NAME found the string inside a comment saying it had been deleted. **The
     * check that works is the PUSH SITE**, not the name appearing in the file.
     */
    const src = readFileSync(join(import.meta.dirname, "..", "src", "step", "import.ts"), "utf8");
    const pushed = new Set([...src.matchAll(/lost\.push\("([^"]+)"\)/g)].map((m) => m[1]));
    expect(pushed.size, "no push sites found — has the call shape changed?").toBeGreaterThan(0);
    for (const k of LOST_KEYS) {
      expect(pushed.has(k), `${k} is declared live and pushed nowhere`).toBe(true);
    }
    for (const r of RETIRED_LOSS_KEYS) {
      expect(pushed.has(r.key), `${r.key} is retired and still pushed`).toBe(false);
    }
  });
});

describe("⚠⚠⚠ the retirement list defeats the text search it exists to serve", () => {
  /**
   * Draft pinned a key they depend on with `src.includes("geometry.refuse.
   * trimRunsAlongSeam")`, expecting a LOUD failure if the kernel ever dropped
   * it. At this tip the key IS dropped and the guard PASSES — the literal is
   * sitting in the retirement entry. We both designed around a noisy failure
   * and got a silent pass, which is strictly worse than no guard.
   *
   * ⚠ The trap is a consequence of the list being useful: recording a
   * retirement means writing the key down. So it cannot be removed, only
   * made answerable — which is what `refusalKeyStatus` is for.
   */
  const retired = RETIRED_REFUSAL_KEYS[0]!.key;
  const src = readFileSync(join(import.meta.dirname, "../src/core/refusal.ts"), "utf8");

  it("⚠ the text search reports a dead key present — this pins the HAZARD", () => {
    // If this ever fails the trap is gone; retire this describe with it.
    expect(src.includes(retired), "the retirement entry no longer names the key").toBe(true);
  });

  it("⚠⚠ the data says otherwise, and the helper says it in one call", () => {
    expect(refusalKeyStatus(retired)).toBe("retired");
  });

  it("the helper separates all three answers", () => {
    expect(refusalKeyStatus(REFUSAL_KEYS[0]!)).toBe("live");
    expect(refusalKeyStatus(retired)).toBe("retired");
    // ⚠ Not an error: a key from a NEWER kernel is legitimately neither.
    expect(refusalKeyStatus("geometry.refuse.fromSomeFutureVersion")).toBe("unknown");
  });

  it("the loss-key side has the same trap and the same answer", () => {
    const lost = RETIRED_LOSS_KEYS[0]!.key;
    const stepSrc = readFileSync(join(import.meta.dirname, "../src/step/import.ts"), "utf8");
    expect(stepSrc.includes(lost)).toBe(true);
    expect(lossKeyStatus(lost)).toBe("retired");
    expect(lossKeyStatus(LOST_KEYS[0]!)).toBe("live");
    expect(lossKeyStatus("step.lost.fromSomeFutureVersion")).toBe("unknown");
  });
});

describe("⚠⚠⚠ keys a consumer uses as a vacuity anchor", () => {
  /**
   * Draft's two enumerating guards — `bsplineRefusalMap.test.ts` and
   * `regionRefusalCoverage.test.ts` — scan `refuse("…")` CALL SITES with
   * comments stripped, so a retired key correctly drops out and they are
   * immune to the retirement trap that caught their seam pin.
   *
   * ⚠⚠ But each names one specific key to prove its regex still fires. Retire
   * that key here and the guard goes RED **blaming its own scan**, which is
   * working perfectly. That is the mirror of the seam pin: ours failed silently
   * green, theirs would fail noisily in the wrong place.
   *
   * ⚠ Draft asked to be told before either key is retired. A promise to
   * remember is worth less than a gate that fires at the moment it matters, so
   * this is the gate. It is deliberately NOT a rule against retiring them —
   * only against doing it quietly.
   */
  const ANCHORS = [
    { key: "geometry.refuse.knotsNotNonDecreasing", guard: "engine/geometry/bsplineRefusalMap.test.ts:53" },
    { key: "geometry.refuse.areaLoopNotClosed", guard: "engine/scene/regionRefusalCoverage.test.ts:116" },
  ] as const;

  for (const { key, guard } of ANCHORS) {
    it(`⚠ ${key} is still live — Draft anchors a guard on it`, () => {
      expect(
        refusalKeyStatus(key),
        `${key} is a vacuity anchor in Draft's ${guard}. Retiring it turns that ` +
          `guard red while blaming its own regex scan, which will be fine. Tell ` +
          `Draft BEFORE this lands so they can move the anchor, then update this ` +
          `list. Do not simply delete the entry to make this test pass.`,
      ).toBe("live");
    });
  }

  it("⚠ the guard files Draft named still look like paths — the note cannot rot to nothing", () => {
    // Weak on purpose: this repo cannot see Draft's tree. It only catches the
    // list being emptied or mangled, which is the failure mode of a hand-kept
    // cross-repo note.
    expect(ANCHORS.length).toBeGreaterThan(0);
    for (const { guard } of ANCHORS) expect(guard).toMatch(/^[\w/]+\.test\.ts:\d+$/);
  });
});
