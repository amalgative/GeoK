import { describe, expect, it } from "vitest";

import { REFUSAL_KEYS } from "../src/core/refusal";
import { REACH } from "./refusalCases";

/**
 * *"Every refusal in its list is tested and REACHABLE, with a keyed reason."*
 *
 * Reachable is the word that does the work. A refusal nobody can trigger is
 * either dead code or a promise the caller cannot rely on, and both are worse
 * than not having written it — the same failure, seen from the product end, is
 * "unbuilt is not the same as refused". Each entry in `refusalCases.ts` is an
 * actual call that actually refuses, not a unit test of the refusal
 * constructor.
 */

describe("every refusal is reachable", () => {
  it("covers exactly the declared key list, with nothing extra", () => {
    expect(Object.keys(REACH).sort()).toEqual([...REFUSAL_KEYS].sort());
  });

  for (const key of REFUSAL_KEYS) {
    it(key, () => {
      const refusal = REACH[key]();
      expect(refusal.key).toBe(key);
      // A key and parameters, never a rendered sentence. Parameters are
      // strings because the substitution happens inside a translated template.
      for (const [name, value] of Object.entries(refusal.params ?? {})) {
        expect(typeof value, `${key}.${name}`).toBe("string");
      }
    });
  }
});
