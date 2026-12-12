import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import * as kernel from "../src/index";

/**
 * ⚠⚠ **The other half of the packaging guard.**
 *
 * `packaging.test.ts` asks npm what it would SEND and asserts the oracle is not
 * in it. Nothing asked whether what a consumer NEEDS is reachable — so both
 * passed while `filletDraftSolid` was absent from the entry point, and Draft
 * found it by installing `spike-2` and trying to call FILLET.
 *
 * A guard aimed at one side of a two-sided question, where only the absent side
 * had a test. Draft's session named it and named the fix: **do the thing** —
 * import the package and assert the surface, rather than assert a file list.
 */

const root = new URL("..", import.meta.url).pathname;

describe("the surface Draft depends on", () => {
  it("⚠⚠ every adapter export is reachable from the entry point", () => {
    /**
     * A structural rule rather than a list, taken from this repository's own
     * architecture statement: `src/adapters/` is *"the seam with Draft, and
     * nothing else"*. If a symbol lives there it is by definition part of the
     * surface, so an adapter export missing from `index.ts` is a contradiction
     * in the layout — which is exactly what `filletDraftSolid` was.
     */
    const adapters = ["draft.ts", "draftSolid.ts"];
    const missing: string[] = [];
    for (const file of adapters) {
      const src = readFileSync(join(root, "src/adapters", file), "utf8");
      for (const m of src.matchAll(/^export (?:function|const|interface|type) (\w+)/gm)) {
        if (!(m[1] in kernel)) missing.push(`${file}:${m[1]}`);
      }
    }
    // ⚠ Types erase at runtime, so `in` cannot see them; only values
    // are asserted. Stated rather than left to look like full coverage.
    const values = missing.filter((n) => !/:(Draft\w+|Fillet\w+)$/.test(n));
    expect(values, `adapter exports not reachable from index.ts: ${values.join(", ")}`).toEqual([]);
  });
});
