import { describe, expect, it } from "vitest";

import { REFUSAL_KEYS } from "../src/core/refusal";
import { LOST_KEYS } from "../src/step/import";
import { LOST_STRINGS, REFUSAL_STRINGS } from "../i18n/refusals.en-US";
import { REACH } from "./refusalCases";

/**
 * The refusal catalogue.
 *
 * The rule reads *"every public function refuses with a key, never a
 * sentence"*, and this package satisfies it. But a key with no string behind it
 * renders in Draft's interface as `geometry.refuse.collapsedEndSpan`, which is
 * a refusal a drafter cannot act on — so the rule is not really met until the
 * words exist. `i18n/refusals.en-US.ts` is those words, deliberately outside
 * `src/` so that the kernel itself stays free of rendered sentences.
 *
 * ⚠⚠ **The interesting check is the third one.** Completeness is easy and the
 * type system mostly does it. What no amount of proofreading catches is a
 * message asking for a parameter the refusal does not supply: `{count}` where
 * the code emits `n` renders the braces, literally, to the drafter. So every
 * refusal is TRIGGERED FOR REAL and its message is checked against the
 * parameters that actually came out.
 */

/** `{name}` occurrences in a message. */
const placeholdersIn = (message: string): string[] =>
  [...message.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);

describe("the refusal catalogue", () => {
  it("has a string for every key, and no strings for keys that do not exist", () => {
    // The `Record<RefusalKey, string>` annotation makes the compiler enforce
    // both directions; this is the runtime restatement, which is what catches a
    // key added to the array and to the catalogue but never wired up.
    expect(Object.keys(REFUSAL_STRINGS).sort()).toEqual([...REFUSAL_KEYS].sort());
  });

  for (const key of REFUSAL_KEYS) {
    it(`${key} — says something a drafter can act on`, () => {
      const message = REFUSAL_STRINGS[key];

      expect(message.length, `${key} has no message`).toBeGreaterThan(0);
      // A message that contains its own key is a placeholder someone left in.
      expect(message, `${key} echoes its own key`).not.toContain("geometry.refuse.");
      // ⚠ Draft's canonical spelling is US (ruled 2026-08-20) and
      // British is an overlay rather than a fork, so a British spelling here
      // would land in the wrong file and never be overridden.
      //
      // ⚠⚠ **`-ise` is a British verb SUFFIX, and a great many English words
      // simply end in those three letters.** This guard read `otherwise` as a
      // British spelling the first time a message used it, and it would read
      // `precise` and `concise` the same way — which in a geometry library is
      // not a hypothetical. So the suffix test skips words where `ise` is part
      // of the stem. The list is short and explicit rather than clever: a
      // regex subtle enough to tell a suffix from a stem would be harder to
      // trust than the words themselves.
      const NOT_A_SUFFIX = new Set([
        "otherwise", "wise", "likewise", "precise", "concise", "promise",
        "rise", "arise", "surprise", "compromise", "premise", "noise",
        "raise", "praise", "else", "false", "close", "these", "whose",
        // ⚠ `-our` with the plural `s` allowed below would read these as
        // British too. They are ordinary words this file's messages use.
        "yours", "hours", "fours", "pours", "tours",
      ]);
      // ⚠⚠ Two gaps the original pattern had, found by testing it rather than
      // reading it: it required the word to END at `metre`, so `metres` and
      // `centres` passed; and it had no `-yse`, so `analysed` passed. Both are
      // spellings that would have shipped.
      const BRITISH = /(?:ise|isation|ised|ising|our|centre|metre|yse|ysed|ysing)s?$/;
      const british = [...message.matchAll(/\b(\w+)\b/g)]
        .map((m) => m[1].toLowerCase())
        .filter((w) => !NOT_A_SUFFIX.has(w))
        .filter((w) => BRITISH.test(w))
        // `our` is a whole word too, and these messages address the drafter
        // directly, so only the SUFFIX use is a spelling.
        .filter((w) => w.length > 4);
      expect(british, `${key} is not in US spelling`).toEqual([]);
    });
  }

  for (const key of REFUSAL_KEYS) {
    it(`${key} — asks only for parameters it actually emits`, () => {
      const refusal = REACH[key]();
      expect(refusal.key, `${key}: the reachable case produces a different refusal`).toBe(key);

      const supplied = new Set(Object.keys(refusal.params ?? {}));
      const asked = placeholdersIn(REFUSAL_STRINGS[key]);
      const missing = asked.filter((name) => !supplied.has(name));

      expect(
        missing,
        `${key}: the message asks for ${missing.join(", ")}, which this refusal does not supply. ` +
          `It supplies ${[...supplied].join(", ") || "nothing"}.`,
      ).toEqual([]);
    });
  }

  it("reports which parameters are carried but never said", () => {
    // Not a failure: a refusal may carry more than its English sentence uses —
    // a line number the message omits is still useful to a log, and another
    // language may want a parameter this one does not. Worth printing, because
    // a parameter nobody ever renders is usually a message that could be more
    // specific.
    const rows: string[] = [];
    for (const key of REFUSAL_KEYS) {
      const supplied = Object.keys(REACH[key]().params ?? {});
      const asked = new Set(placeholdersIn(REFUSAL_STRINGS[key]));
      const unused = supplied.filter((name) => !asked.has(name));
      if (unused.length > 0) rows.push(`  ${key.padEnd(46)} carries ${unused.join(", ")}`);
    }
    console.log(`parameters carried but not said, by key:\n${rows.join("\n") || "  none"}`);
    expect(rows.length).toBeLessThanOrEqual(REFUSAL_KEYS.length);
  });
});

/**
 * The loss catalogue — the refusal catalogue's other half.
 *
 * ⚠ A loss is not a refusal and the two must not read alike. A refusal says the
 * operation did not happen; a loss says it did, and names what did not survive.
 * These were bare `string[]` until an open shell needed a fifth key, at which
 * point a typo would have shipped as its own name in Draft's interface with
 * nothing to catch it.
 */
describe("the loss catalogue", () => {
  it("has a string for every key, and none for keys that do not exist", () => {
    expect(Object.keys(LOST_STRINGS).sort()).toEqual([...LOST_KEYS].sort());
  });

  for (const key of LOST_KEYS) {
    it(`${key} — states what is missing, not that it is fine`, () => {
      const message = LOST_STRINGS[key];
      expect(message.length, `${key} has no message`).toBeGreaterThan(0);
      // ⚠ A loss has no parameters. If one ever needs them it needs the same
      // triggered-for-real check the refusals get, not a placeholder on trust.
      expect(placeholdersIn(message), `${key} has no parameters to fill`).toEqual([]);
      // The message must not pretend a tessellated B-rep is support for
      // the format. Every one of these says plainly what is now absent.
      expect(message).not.toMatch(/\b(fine|no problem|don't worry|fully supported)\b/i);
      expect(message.endsWith("."), `${key} is a sentence`).toBe(true);
    });
  }
});
