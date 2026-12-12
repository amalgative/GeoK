#!/usr/bin/env node
/**
 * Which flat-tolerance comparisons could stop being expressible at scale?
 *
 * ⚠⚠ Draft's arithmetic, and it decides WHAT TO MEASURE — never what is wrong.
 * A flat tolerance `t` stops being expressible once coordinates exceed
 * `t / Number.EPSILON`, because past there the gap between adjacent doubles is
 * wider than the tolerance itself and no algorithm can honour it.
 *
 *     1e-9 modelling      -> 4.5e6    REACHABLE (a 4.5 km drawing in mm)
 *     1e-6 tessellation   -> 4.5e9    not reachable by any real drawing
 *
 * ⚠ Being in the band is NOT a defect. Draft measured `curveIntersect`'s root
 * dedup — squarely in the band — and it is clean, with a positive control
 * firing 40/40 so the negative is real. In-band means unmeasured until measured.
 *
 * ⚠ A comparison that is already RELATIVE (`a > t * b`) is scale-free and out
 * of scope for this mechanism entirely.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const EPS = Number.EPSILON;
const onset = (t) => t / EPS;

const files = (dir, out = []) => {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) files(p, out);
    else if (e.endsWith(".ts")) out.push(p);
  }
  return out;
};

const root = new URL("../src", import.meta.url).pathname;
const rows = [];
for (const f of files(root)) {
  const rel = f.slice(root.length + 1);
  if (rel === "core/tolerance.ts") continue;
  readFileSync(f, "utf8").split("\n").forEach((line, i) => {
    /**
     * ⚠⚠ Matches the tolerance however it is spelled at the call site, not only
     * as `tol.modelling`. The first version of this pattern required that exact
     * prefix and was blind to every site taking a bare `modelling: number`
     * parameter — `area/area.ts` has two. It was caught the first time the
     * planted-site check in `test/scaleTriage.test.ts` ran, which is the whole
     * argument for testing the detector rather than the total.
     */
    const m = line.match(/(?:[\w.]*\.)?\b(modelling|tessellation)\b/);
    if (!m) return;
    if (/^\s*[*/]/.test(line)) return; // prose
    /**
     * ⚠⚠ A DECLARATION is not a comparison. The first version of this counted
     * `function planarRefusal(c: NurbsCurve, modelling: number)` as a site,
     * because the signature contains both the name and a `<` from a generic.
     * Draft hit the mirror image of this — their tool resolved an identifier to
     * the wrong definition and moved a site four orders into the wrong bucket.
     * A triage tool can be wrong in both directions and the total looks equally
     * plausible either way.
     */
    if (/:\s*(number|Tolerance)\b/.test(line) && !/(<=|>=|\s<\s|\s>\s)/.test(line)) return;
    /**
     * ⚠ Only skip a declaration that contains NO comparison at all. The first
     * version exempted lines carrying `<=` or `>=` but not ` < `, so a one-line
     * arrow function comparing with `<` was invisible — and the planted-site
     * check caught that within a minute of it being written. A filter added to
     * remove false positives is itself a way to go blind.
     */
    if (
      /^\s*(export\s+)?(function|const|let|interface|type)\b/.test(line) &&
      !/(<=|>=|\s<\s|\s>\s)/.test(line)
    ) {
      return;
    }
    if (!/(<=|>=|\s<\s|\s>\s)|near\(|sameScalar\(/.test(line)) return;
    const which = m[1];
    // relative comparisons multiply the tolerance by a length — scale-free.
    const relative = new RegExp(`\\b${which}\\s*\\*\\s*[A-Za-z(]`).test(line);
    rows.push({ file: rel, line: i + 1, which, relative, text: line.trim().slice(0, 78) });
  });
}

/**
 * ⚠ **The adjudication key is a FILE AND LINE, which is fragile and known to
 * be.** Adding a comment above a site shifts its line and orphans its verdict —
 * observed while adjudicating `mesh/csg.ts`, where inserting six lines of
 * explanation moved a site from 287 to 295 and the gate failed. That failure is
 * the correct behaviour and better than the alternative: an orphaned verdict
 * shows up as an unadjudicated site rather than silently attaching to whatever
 * now occupies the line. The `PREMISE` map below is the second half of the same
 * defence, catching the case where the line stays put and its content changes.
 */

/**
 * ⚠⚠ **The UNRESOLVED bucket, and it exists because Draft found this hole in
 * their own tool and told me to look for it in mine.**
 *
 * The scan above only sees a comparison that names `modelling` or
 * `tessellation` on the line. A tolerance passed under any other name — `tol`,
 * `eps`, `limit` — is invisible to it, and "68 sites" therefore described the
 * sites the tool can see rather than the population. Draft's version of this
 * binned unreadable names into the scale-free bucket, where a count reads as
 * coverage; mine dropped them entirely, which is quieter and no better.
 *
 * ⚠ Every entry here must be adjudicated BY HAND, with a reason, and the gate
 * in `test/scaleTriage.test.ts` requires the unadjudicated list to be empty. A
 * bucket that is empty because someone looked is evidence; a bucket that is
 * empty because nothing could see into it is not.
 */
const TOLERANCE_NAMES = /\b(eps|epsilon|tol|tolerance|limit|threshold)\b/;
const ADJUDICATED = {
  "fillet/chamferMesh.ts": {
    "Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) <":
    "IN BAND, model-relative. Matching a face's corner against its neighbour's, " +
    "with `epsilonFor`: the larger of `tol.modelling` and `extent * EPSILON * 64`, " +
    "the rule `csg.ts` uses for the same reason. Corners are built from one " +
    "vertex list, so in practice they are bit-identical.",
    "if (dp <= eps) kept.push(p);":
    "IN BAND, model-relative. A vertex's signed distance to a chamfer plane, " +
    "the BSP-style classification `csg.ts` does, with the same epsilon.",
    "if (Math.abs(dp) <= eps) cut.push(p);":
    "IN BAND, model-relative. The same classification, choosing the vertices " +
    "that lie ON the plane and so belong to the cap.",
    "if ((dp > eps && dq < -eps) || (dp < -eps && dq > eps)) {":
    "IN BAND, model-relative. An edge strictly crossing the plane; same epsilon.",
    "solid.topRadius <= eps":
    "IN BAND. A cone's top radius against the modelling tolerance: a radius is " +
    "a distance FROM THE AXIS, so it is small exactly when the point is on the " +
    "axis, whatever the model's size. The rule `filletMesh` uses for the same " +
    "cone (`solid.topRadius <= tol.modelling`).",
    "return p.x <= eps && q.x <= eps ? null":
    "IN BAND. A profile segment lying on the axis, by ρ against the modelling " +
    "tolerance -- `filletMesh`'s revolution rule (`p.x > tol.modelling`).",
    "pr.points[i].x <= eps) continue;":
    "IN BAND. A corner on the axis is an apex, not a rim; same ρ rule.",
    "const key = p.x <= eps ? `axis:":
    "IN BAND. Points on the axis share one vertex; same ρ rule.",
    "positions.push(p.x <= eps ? v3(0, 0, p.y)":
    "IN BAND. The same on-axis test, placing that vertex.",
    "used[i] >= length - eps":
    "IN BAND. The cuts' total setback against a profile segment's length, both " +
    "lengths in the profile's own units: a cut that leaves less than the " +
    "modelling tolerance of a face has erased it.",
    "areaOf(f.points, f.normal) <= eps * eps":
    "IN BAND, model-relative. A face whose area is below epsilon squared has " +
    "vanished, which is the refusal. ⚠ Scaled as a length squared; unmeasured " +
    "for a face that is long but thinner than epsilon, which a chamfer would " +
    "only make if a distance were itself near epsilon.",
  },
  "mesh/csg.ts": {
    "t < -eps ? BACK : t > eps ? FRONT":
    "IN BAND by construction and handled. This is the BSP plane classification, " +
    "and its epsilon is `max(tol.modelling, extent * EPSILON * 64)` computed " +
    "once from both operands' vertices -- relative to the model, for the reason " +
    "the 4.5e6 boundary establishes. ⚠ Its scaling is UNTESTED: making it " +
    "absolute survives every fixture, because axis-aligned boxes classify " +
    "exactly and a rotated fixture would be needed.",
    "x.hi[i] < y.lo[i] - eps":
    "SCALE-FREE in effect. The same model-relative epsilon, used to pad a " +
    "bounding-box overlap test where the only consequence of being slightly " +
    "wrong is running the boolean on operands that turn out not to touch -- " +
    "which returns the same answer by a longer route.",
  },
  "area/bulge.ts": {
    "chord <= tol":
    "IN BAND. `chord <= tol` compares a distance between two absolute " +
    "coordinates against the flat modelling tolerance the caller passes. Same " +
    "mechanism as the corner window; unmeasured.",
    "tol * Math.max":
    "SCALE-FREE. `tol * Math.max(|radius|, 1)` is relative to the radius.",
  },
  "area/selfintersect.ts": {
    "<= tol &&":
    "The `near` helper itself. Its callers now pass a window derived from the " +
    "loop's largest coordinate, which is the fix in this file.",
    ".length > 0":
    "NOT A TOLERANCE COMPARISON. `.length > 0` tests a count; the `tol` on the " +
    "line is passed through to the callee, not compared against anything. " +
    "Adjudicated rather than filtered out, because tuning the pattern until a " +
    "site disappears is how a detector goes quietly blind.",
  },
  "step/invert.ts": {
    "gap <= surfaceGapBudget(tol)":
    "IN BAND. `gap` is a distance in world units, from putting (u, v) back " +
    "through `surfaceAt`, and the budget is the caller's tessellation " +
    "tolerance in the same units -- the same shape as `chord <= tol` in " +
    "area/bulge.ts. The round trip's own rounding grows with |coordinate|, " +
    "and it matters only where it nears the tessellation tolerance; unmeasured " +
    "at that scale. See SURFACE_GAP in the file.",
    "residual <= surfaceGapBudget(tol)":
    "IN BAND, for the same reason: `residual` is the distance from the Newton " +
    "answer to the point asked about, in world units, against the same budget.",
    "worst <= surfaceGapBudget(tol)":
    "IN BAND, for the same reason: `worst` is the swept inverse's round-trip " +
    "distance in world units, against the same tessellation budget.",
  },
  "nurbs/tessellate.ts": {
    "bound <= limit":
    "SCALE-FREE by construction: `bound` and `limit` are both sagittas already " +
    "expressed in the same units as the tessellation tolerance.",
  },
  "step/refineFace.ts": {
    "worst <= limit":
    "SCALE-FREE for the same reason: `worst` and `limit` are both deviations.",
    "bound <= limit":
    "SCALE-FREE for the same reason: `bound` is a deviation (distance to the " +
    "interpolated surface point) against the deviation limit.",
    "worst > CLIMB_FROM * limit ? climb":
    "SCALE-FREE: `worst` is a deviation and `limit` the deviation budget; the " +
    "factor only chooses whether to spend the climb.",
  },
  "mesh/triangulate.ts": {
    "for (let t = 0; t < limit; t++)":
    "NOT A TOLERANCE COMPARISON. `limit` here is a SNAPSHOT OF AN ARRAY LENGTH " +
    "taken before `splitSegment` starts appending to it, and `t` is the loop " +
    "index -- a count against a count. The name is what the scan matched, and " +
    "it is the same false positive as `.length > 0` in area/selfintersect.ts. " +
    "⚠ Adjudicated rather than renamed: renaming a variable until a detector " +
    "stops seeing it is tuning the pattern by the back door, and the next " +
    "genuine `limit` in this file would then be missed too. The real floor in " +
    "this file IS classified -- `minSeparation` is compared against distances " +
    "and is the caller's modelling tolerance, which the scan reads on the line " +
    "above.",
  },
};

const unresolved = [];
for (const f of files(root)) {
  const rel = f.slice(root.length + 1);
  if (rel === "core/tolerance.ts") continue;
  readFileSync(f, "utf8").split("\n").forEach((line, i) => {
    if (/modelling|tessellation/.test(line)) return; // already classified above
    if (/^\s*[*/]/.test(line)) return; // prose, not code
    // ⚠ A real relational comparison, not a TypeScript generic. `Result<Draft>`
    // and `tol: Tolerance` both matched the first version of this and buried
    // the five genuine sites under two dozen signatures.
    // ⚠ A comparison first, a declaration only if there is no comparison on the
    // line. The first version skipped anything carrying `: number`, which threw
    // away every one-line arrow function that compares — the same
    // filter-induced blindness as in the main pass, in the very bucket written
    // to catch blindness. The planted `eps` case found it.
    if (!/(<=|>=|\s<\s|\s>\s)/.test(line)) return;
    if (!TOLERANCE_NAMES.test(line)) return;
    unresolved.push({ at: `${rel}:${i + 1}`, file: rel, text: line.trim().slice(0, 70) });
  });
}
/**
 * ⚠⚠ **Adjudications are keyed by FILE and SNIPPET, not by line.**
 *
 * Keying by line was tried and cost three cycles in one session: adding a
 * comment above a site shifts its line and orphans its verdict, so the gate
 * fails and the number has to be chased. That failure was safe — an orphaned
 * verdict reports as unadjudicated rather than attaching to whatever now
 * occupies the line — but safe and correct are different, and a check that
 * cries wolf gets its numbers bumped without being read.
 *
 * The snippet was already being recorded to catch the opposite case, where the
 * line stays put and its content changes. Using it as the key does both jobs
 * with one fact, and a verdict now goes stale exactly when the code it is about
 * changes rather than when anything above it moves.
 */
const verdictFor = (u) => {
  const entries = ADJUDICATED[u.file];
  if (entries === undefined) return undefined;
  return Object.entries(entries).find(([snippet]) => u.text.includes(snippet));
};
const unadjudicated = unresolved.filter((u) => verdictFor(u) === undefined);

const stale = [];
for (const [file, entries] of Object.entries(ADJUDICATED)) {
  const lines = readFileSync(join(root, file), "utf8");
  for (const snippet of Object.keys(entries)) {
    if (!lines.includes(snippet)) stale.push({ at: file, snippet, found: "(snippet gone)" });
  }
}
const missingPremise = [];

const band = rows.filter((r) => !r.relative && r.which === "modelling");
const far = rows.filter((r) => !r.relative && r.which === "tessellation");
const rel = rows.filter((r) => r.relative);

console.log(`flat-tolerance comparison sites in src/: ${rows.length}\n`);
console.log(`  ${rel.length} RELATIVE — scale-free, out of scope for this mechanism`);
console.log(`  ${far.length} against tessellation — onset ${onset(1e-6).toExponential(1)}, not reachable`);
console.log(`  ${band.length} against modelling — onset ${onset(1e-9).toExponential(1)}, IN THE BAND`);
console.log(`\n  ${unresolved.length} named a tolerance this scan cannot classify — ${unadjudicated.length} UNADJUDICATED`);
for (const u of unadjudicated) console.log(`      ⚠ ${u.at}  ${u.text}`);
for (const u of unresolved) {
  const v = verdictFor(u);
  if (v !== undefined) console.log(`      · ${u.at}  ${v[1].split(".")[0]}.`);
}
console.log(`  ${stale.length} STALE adjudication(s) — the code moved under the verdict`);
for (const t of stale) console.log(`      ⚠ ${t.at} expected "${t.snippet}", found "${t.found}"`);
if (missingPremise.length > 0) {
  console.log(`  ${missingPremise.length} adjudication(s) with NO premise recorded: ${missingPremise.join(", ")}`);
}
console.log();
console.log("IN THE BAND — unmeasured unless named below. In-band is not a defect.\n");
for (const r of band) console.log(`  ${r.file}:${r.line}\n      ${r.text}`);
