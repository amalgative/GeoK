#!/usr/bin/env node
/**
 * ⚠⚠ **Finds non-vacuity controls that permit a shortfall nobody would accept,
 * and guards whose own failure MESSAGE is more precise than their assertion.**
 *
 * Written 2026-09-06 after an exact count of 24 in `weldToSolid.test.ts` turned
 * out to be a finding — 22 of 24 solids build a shell welded, 2 raw — where the
 * loose form would have passed and said nothing. The audit that followed found
 * a control reading `seen > 50` against an actual **39,038**: that case could
 * lose **99.8%** of its samples and still report the arc was "actually
 * sampled".
 *
 * ⚠ Two patterns, and the second is Draft's session's formulation:
 *
 *   1. A lower bound over a population generated in THIS repository. Those do
 *      not change without somebody editing the generator, so an exact pin costs
 *      nothing and makes a coverage change something a person has to state.
 *
 *   2. **A guard whose message names a quantity its assertion does not check.**
 *      `expect(tested, `${refused} of 400 refused`).toBeGreaterThan(300)` — the
 *      message always claimed 400, the assertion never did, and the number that
 *      would have revealed a quarter of the population refusing was already
 *      being printed. *A guard that knows the right answer and does not check
 *      it.*
 *
 * ⚠⚠ It CANNOT tell provenance, and that is the judgement it leaves to a
 * person. A test over a corpus of real drawings kept outside the repository
 * keeps a lower bound on purpose: an exact count there would assert "nobody
 * added a drawing", which is not a property worth defending. **Pin exactly when the population is generated here; pin CONTENT
 * when it comes from outside.**
 *
 *     node tools/loose-controls.mjs
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const walk = (dir) =>
  readdirSync(dir).flatMap((e) => {
    const p = join(dir, e);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") ? [p] : [];
  });

/** Counter-ish names: the subjects that are non-vacuity controls rather than measurements. */
const CONTROL = /^(checked|compared|examined|tried|tested|counted|seen|ran|found|total|n)$/;

const bound = /expect\(\s*([^,()]+?)\s*(?:,\s*(`[^`]*`|"[^"]*"))?\s*\)\s*\.\s*toBeGreaterThan(?:OrEqual)?\(\s*(\d+)\s*\)/;

const loose = [];
const overPrecise = [];
for (const file of walk("test")) {
  readFileSync(file, "utf8").split("\n").forEach((line, i) => {
    const m = bound.exec(line);
    if (!m) return;
    const [, subject, message, limit] = m;
    const at = `${file}:${i + 1}`;
    if (CONTROL.test(subject)) loose.push({ at, subject, limit });
    // A message carrying a standalone number the assertion does not use.
    if (message) {
      for (const num of message.match(/\b\d{2,}\b/g) ?? []) {
        if (num !== limit) overPrecise.push({ at, subject, limit, num, message });
      }
    }
  });
}

/**
 * ⚠⚠ **Assertions that cannot fail, because the value they name does not exist
 * in `src/`.**
 *
 * Added 2026-09-06, after the mutation sweep found this in a test of foreign files:
 *
 *     comment:    "the tolerance on the report is in millimetres like the request"
 *     assertion:  expect(report.lost).not.toContain("step.lost.unitNotApplied")
 *                 ^ a key that NO LONGER EXISTS IN THE SOURCE
 *
 * It asserted the absence of something nothing can emit, so it could never
 * fail — and it sat in the exact place the real assertion belonged, under a
 * comment that named the property precisely. **A 25.4× unit defect lived behind
 * it.**
 *
 * ⚠ Draft's session asked why the first two patterns did not match it, and the
 * answer is that they look for a NUMBER in the message while this one names a
 * PROPERTY. The general form — *the comment claims something the assertion does
 * not check* — is not mechanically decidable. **This is the decidable special
 * case, and it is the one that actually bit.**
 *
 * ⚠⚠ A negative assertion about a string the source cannot produce is not
 * merely weak; it is INDISTINGUISHABLE from a passing test of the real thing.
 */
/**
 * ⚠⚠ **Comments are stripped, and the first version of this check did not strip
 * them — so it missed the very assertion it was written for.**
 *
 * `step.lost.unitNotApplied` was deleted from the code and then NAMED in the
 * comment recording its deletion. A raw `includes` therefore found it and
 * concluded the source could still emit it. **A detector that reads prose as
 * code cannot tell a deleted thing from a live one**, which is the same
 * confusion — code and the words about code — that the tense fix in
 * `step/import.ts` was about this morning.
 */
const stripComments = (text) =>
  text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
const srcText = walk("src").map((f) => stripComments(readFileSync(f, "utf8"))).join("\n");
const negative = /expect\(([^)]*)\)\s*\.\s*not\s*\.\s*(?:toContain|toEqual|toBe|toStrictEqual)\(\s*"([^"]+)"/;
const unfalsifiable = [];
for (const file of walk("test")) {
  readFileSync(file, "utf8").split("\n").forEach((line, i) => {
    const m = negative.exec(line);
    if (!m) return;
    const literal = m[2];
    // Only dotted/namespaced literals — a bare word is too likely to be prose.
    if (!literal.includes(".") || literal.length < 6) return;
    if (!srcText.includes(literal)) {
      unfalsifiable.push({ at: `${file}:${i + 1}`, literal });
    }
  });
}

const say = (title, rows, render) => {
  console.log(`\n${title}  (${rows.length})`);
  if (rows.length === 0) console.log("  none");
  for (const r of rows) console.log(`  ${render(r)}`);
};

say("⚠ Lower-bounded non-vacuity controls — pin exactly unless the population is external", loose,
  (r) => `${r.at}\n      expect(${r.subject}).toBeGreaterThan(${r.limit})`);
say("⚠⚠ Guards whose MESSAGE names a number the assertion does not check", overPrecise,
  (r) => `${r.at}\n      asserts > ${r.limit}, message says ${r.num}: ${r.message}`);

say("⚠⚠ Assertions that CANNOT FAIL — they name a value absent from src/", unfalsifiable,
  (r) => `${r.at}\n      not.toContain("${r.literal}") — nothing in src/ emits this`);

console.log(`\n${loose.length + overPrecise.length} to judge, ${unfalsifiable.length} that cannot fail.`);
console.log("Only the last list is a defect list; the first two need provenance, which this cannot see.");
