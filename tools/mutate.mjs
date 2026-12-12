/**
 * The mutation pass.
 *
 * For each guard, break it and watch a test fail. ⚠ Predict the outcome before
 * running — a mutant that survives when you expected a kill is a gap in the
 * test, and a mutant killed for the wrong reason is worse.
 *
 * Both halves of that warning are mechanised here. Each mutant carries a
 * `predict` field — a substring of the test title expected to fail — written
 * before the run, and the report distinguishes three outcomes rather than two:
 *
 *   killed      — a test failed, and it was the predicted one
 *   MISDIRECTED — a test failed, but not the one predicted
 *   SURVIVED    — nothing failed
 *
 * `MISDIRECTED` is reported separately because it is the worse of the two
 * failures: a guard whose removal is caught by an unrelated test is a guard
 * nobody is actually testing, and the coincidence that covers it can evaporate
 * with any edit.
 *
 *   node tools/mutate.mjs             run every mutant
 *   node tools/mutate.mjs <substring> run the ones whose name matches
 *
 * ⚠ **Run ONE pass at a time.** Every mutant rewrites a file in the working
 * tree, so two passes overlapping read each other's mutations and report
 * nonsense — and a killed pass used to leave one applied. The signal handler
 * below fixes the second half; the first is on whoever starts them.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Every mutant, with the prediction made before the first run.
 *
 * `find` must appear exactly once in the file — an ambiguous mutation is a
 * mutation of something other than what was intended, and the runner refuses it.
 *
 * ⚠⚠ **`find` and `with` may each be an ARRAY, which breaks one guard in
 * SEVERAL places at once, and that is a different question from breaking one.**
 *
 * A survivor has four causes and two of them are indistinguishable from the
 * outside: the tests are weak, or a SECOND guard covers the same case and the
 * caller sees the identical result either way. Four survivors in the
 * intersection machinery are argued to be the second — the guards are
 * deliberately redundant, and a redundant guard cannot be killed by a mutant
 * observed through the public result — and an argument of that shape is only
 * worth what it can be falsified by. **A pair that dies TOGETHER while neither dies alone is the
 * evidence; a pair that survives together is a gap in the tests after all.**
 * Both are reachable only if the harness can apply two edits in one run.
 *
 * ⚠ The arrays must be the same length, and each `find` must be unique in its
 * file on its own — the checks below run per EDIT, not per mutant, because a
 * stale anchor in the second half of a pair would otherwise be a mutant that
 * silently tested only the first.
 */
const MUTANTS = [
  // ── src/core/tolerance.ts ────────────────────────────────────────────────
  {
    name: "tolerance/accepts-zero",
    file: "src/core/tolerance.ts",
    find: "if (value <= 0) {",
    with: "if (value < 0) {",
    predict: "geometry.refuse.toleranceNotPositive",
  },
  {
    name: "tolerance/coarser-takes-the-finer",
    file: "src/core/tolerance.ts",
    find: "  modelling: Math.max(a.modelling, b.modelling),\n  tessellation: Math.max(a.tessellation, b.tessellation),",
    with: "  modelling: Math.min(a.modelling, b.modelling),\n  tessellation: Math.min(a.tessellation, b.tessellation),",
    predict: "takes the LESS certain",
  },
  {
    name: "tolerance/sameScalar-loses-its-relative-term",
    file: "src/core/tolerance.ts",
    find: "  return diff <= modelling * Math.max(Math.abs(a), Math.abs(b));",
    with: "  return false;",
    predict: "compares relatively at large magnitudes",
  },

  {
    name: "vec/chord-deviation-measured-to-a-line",
    file: "src/core/vec.ts",
    find: "  const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / denom));",
    with: "  const t = dot(sub(p, a), ab) / denom;",
    predict: "doubles back",
  },

  // ── src/nurbs/curve.ts — the validation T0 promises ──────────────────────
  {
    name: "tolerance/sameScalar-compares-infinities-relatively",
    file: "src/core/tolerance.ts",
    find: "  if (!Number.isFinite(diff)) return false;",
    with: "  if (false) return false;",
    predict: "is exact for identical values, including infinities",
  },

  {
    name: "curve/degree-zero-allowed",
    file: "src/nurbs/curve.ts",
    find: 'if (degree < 1) return refuse("geometry.refuse.degreeBelowOne"',
    with: 'if (degree < 0) return refuse("geometry.refuse.degreeBelowOne"',
    predict: "geometry.refuse.degreeBelowOne",
  },
  {
    name: "curve/too-few-control-points-allowed",
    file: "src/nurbs/curve.ts",
    find: "  if (controls.length <= degree) {",
    with: "  if (controls.length < degree) {",
    predict: "geometry.refuse.tooFewControlPoints",
  },
  {
    name: "curve/knot-count-unchecked",
    file: "src/nurbs/curve.ts",
    find: "  if (knots.length !== expected) {",
    with: "  if (false) {",
    predict: "geometry.refuse.knotCountMismatch",
  },
  {
    name: "curve/knots-may-decrease",
    file: "src/nurbs/curve.ts",
    find: "    if (knots[i] < knots[i - 1]) {",
    with: "    if (false) {",
    predict: "geometry.refuse.knotsNotNonDecreasing",
  },
  {
    name: "curve/zero-weight-allowed",
    file: "src/nurbs/curve.ts",
    find: "      if (!Number.isFinite(w) || w <= 0) {",
    with: "      if (!Number.isFinite(w) || w < 0) {",
    predict: "geometry.refuse.weightNotPositive",
  },
  {
    name: "curve/empty-domain-allowed",
    file: "src/nurbs/curve.ts",
    find: 'if (hi <= lo) return refuse("geometry.refuse.emptyDomain"',
    with: 'if (hi < lo) return refuse("geometry.refuse.emptyDomain"',
    predict: "geometry.refuse.emptyDomain",
  },
  {
    name: "curve/collapsed-start-span-allowed",
    file: "src/nurbs/curve.ts",
    find: "  if (knots[degree] >= knots[degree + 1]) {",
    with: "  if (knots[degree] > knots[degree + 1]) {",
    predict: "geometry.refuse.collapsedStartSpan",
  },
  {
    name: "curve/collapsed-end-span-allowed",
    file: "src/nurbs/curve.ts",
    find: "  if (knots[last - 1] >= knots[last]) {",
    with: "  if (knots[last - 1] > knots[last]) {",
    predict: "geometry.refuse.collapsedEndSpan",
  },
  {
    name: "curve/non-finite-coordinates-allowed",
    file: "src/nurbs/curve.ts",
    find: "    if (!isFinite3(controls[i])) {",
    with: "    if (false) {",
    predict: "geometry.refuse.coordinateNotFinite",
  },
  {
    name: "curve/non-finite-knots-allowed",
    file: "src/nurbs/curve.ts",
    find: "    if (!Number.isFinite(knots[i])) {",
    with: "    if (false) {",
    predict: "geometry.refuse.knotNotFinite",
  },

  // ── src/nurbs/basis.ts ───────────────────────────────────────────────────
  {
    name: "basis/falling-factorial-off-by-one",
    file: "src/nurbs/basis.ts",
    find: "    factor *= p - k;",
    with: "    factor *= p - k - 1;",
    predict: "high-degree-7",
  },
  {
    name: "basis/derivative-rows-run-past-the-degree",
    file: "src/nurbs/basis.ts",
    find: "  const top = Math.min(order, p);",
    with: "  const top = order;",
    equivalent:
      "The falling factorial reaches zero at k = p + 1 (`factor *= p - k` with k = p), " +
      "so every row above the degree is multiplied by 0 before it is returned — whatever " +
      "the recursion put there. At the orders this kernel asks for (0..2) the guarded " +
      "branches inside the k-loop are all skipped when pk < 0, so no out-of-range read " +
      "happens either. The clamp bounds the loop and states the intent; it does not change " +
      "the output, and a test that could kill this mutant would be asserting something false.",
  },
  {
    name: "basis/span-search-off-by-one-at-the-start",
    file: "src/nurbs/basis.ts",
    find: "  if (u <= k.knots[p]) return p;",
    with: "  if (u < k.knots[p]) return p;",
    equivalent:
      "Only u === knots[degree] changes path, and both paths return the same span. " +
      "The binary search's invariant is knots[mid] <= u < knots[mid+1]; at u = knots[p] " +
      "that is satisfied by mid = p, because `nurbsCurve` refuses a collapsed start span " +
      "and so knots[p] < knots[p+1]. The clamp is a fast path, not a correction.",
  },
  {
    name: "basis/domain-bound-is-not-checked",
    file: "src/nurbs/basis.ts",
    find: "  return Number.isFinite(u) && u >= lo && u <= hi;",
    with: "  return Number.isFinite(u);",
    predict: "geometry.refuse.parameterOutsideDomain",
  },

  // ── src/nurbs/evaluate.ts — the quotient rule ────────────────────────────
  {
    name: "evaluate/second-derivative-drops-the-factor-two",
    file: "src/nurbs/evaluate.ts",
    find: "    (A[2].x - 2 * w[1] * first.x - w[2] * point.x) / w[0],",
    with: "    (A[2].x - w[1] * first.x - w[2] * point.x) / w[0],",
    predict: "circle-rational-quadratic",
  },
  {
    name: "evaluate/second-derivative-drops-the-w2-term",
    file: "src/nurbs/evaluate.ts",
    find: "    (A[2].y - 2 * w[1] * first.y - w[2] * point.y) / w[0],",
    with: "    (A[2].y - 2 * w[1] * first.y) / w[0],",
    predict: "circle-rational-quadratic",
  },
  {
    name: "evaluate/first-derivative-forgets-the-weight-derivative",
    file: "src/nurbs/evaluate.ts",
    find: "  v3((A1.x - w1 * point.x) / w0, (A1.y - w1 * point.y) / w0, (A1.z - w1 * point.z) / w0);",
    with: "  v3(A1.x / w0, A1.y / w0, A1.z / w0);",
    predict: "circle-rational-quadratic",
  },

  // ── src/nurbs/length.ts ──────────────────────────────────────────────────
  {
    name: "length/quadrature-half-interval-dropped",
    file: "src/nurbs/length.ts",
    find: "  return (total * h) / 2;",
    with: "  return total * h;",
    predict: "arc length",
  },
  {
    name: "length/accepts-the-first-estimate",
    file: "src/nurbs/length.ts",
    find: "    if (sameScalar(previous, next, modelling)) return ok(next);",
    with: "    return ok(next);",
    predict: "arc length",
  },
  {
    name: "length/newton-loses-its-bracket",
    file: "src/nurbs/length.ts",
    find: "      u =\n        Number.isFinite(newton) && newton > bracketLo && newton < bracketHi\n          ? newton\n          : (bracketLo + bracketHi) / 2;",
    with: "      u = Number.isFinite(newton) ? newton : (bracketLo + bracketHi) / 2;",
    predict: "without losing one",
  },
  {
    name: "length/span-start-is-searched-for-rather-than-known",
    file: "src/nurbs/length.ts",
    find: "    if (target <= 0) return ok(lo);",
    with: "    if (target < 0) return ok(lo);",
    predict: "geometry.refuse.tangentUndefined",
  },
  {
    name: "length/distance-past-the-end-is-accepted",
    file: "src/nurbs/length.ts",
    find: "    if (!Number.isFinite(distance) || distance < 0 || distance > total) {",
    with: "    if (!Number.isFinite(distance) || distance < 0) {",
    predict: "geometry.refuse.distanceOutsideCurve",
  },

  // ── src/nurbs/tessellate.ts ──────────────────────────────────────────────
  {
    name: "tessellate/tolerance-relaxed-tenfold",
    file: "src/nurbs/tessellate.ts",
    find: "  if (bound <= limit) {",
    with: "  if (bound <= limit * 10) {",
    predict: "stays inside the chord tolerance",
  },
  {
    name: "tessellate/only-the-first-interior-point-is-measured",
    file: "src/nurbs/tessellate.ts",
    find: "  for (let i = 1; i < last; i++) {",
    with: "  for (let i = 1; i < Math.min(2, last); i++) {",
    predict: "stays inside the chord tolerance",
  },
  {
    name: "tessellate/uses-the-modelling-tolerance",
    file: "src/nurbs/tessellate.ts",
    find: "  const limit = coarser(tol, c.tolerance).tessellation;",
    with: "  const limit = coarser(tol, c.tolerance).modelling;",
    predict: "returns more points as the tolerance tightens",
  },

  // ── src/nurbs/bezier.ts ──────────────────────────────────────────────────
  {
    name: "bezier/blossom-arguments-reversed",
    file: "src/nurbs/bezier.ts",
    find: "      const args = [...new Array<number>(p - k).fill(a), ...new Array<number>(k).fill(b)];",
    with: "      const args = [...new Array<number>(k).fill(a), ...new Array<number>(p - k).fill(b)];",
    predict: "the segments reproduce the curve",
  },
  {
    name: "bezier/de-casteljau-splits-off-centre",
    file: "src/nurbs/bezier.ts",
    find: "    for (let i = 0; i + r <= p; i++) next.push(lerp4(level[i], level[i + 1], t));",
    with: "    for (let i = 0; i + r <= p; i++) next.push(lerp4(level[i], level[i + 1], t * 0.8));",
    predict: "de Casteljau splits without moving the curve",
  },

  // ── T6: meshing a face's interior ────────────────────────────────────────
  {
    name: "refine/boundary-edges-may-be-split",
    file: "src/step/refineFace.ts",
    find: "      if (boundary.has(key)) return;",
    with: "      if (false) return;",
    predict: "watertight",
  },
  {
    name: "step/edge-ends-not-snapped-to-the-file's-vertices",
    file: "src/step/face.ts",
    find: "    fixed[0] = { t: fixed[0].t, p: ends.value.start };",
    with: "    fixed[0] = { t: fixed[0].t, p: fixed[0].p };",
    predict: "watertight",
  },
  {
    name: "step/domain-grid-does-not-wrap-at-the-seam",
    file: "src/step/face.ts",
    find: "    degenerateRow[j] ? j : (i % nu) * (nv + 1) + j;",
    with: "    degenerateRow[j] ? j : i * (nv + 1) + j;",
    predict: "watertight",
  },
  {
    name: "step/degenerate-grid-rows-not-collapsed",
    file: "src/step/face.ts",
    find: "      if (dist(positions[i * (nv + 1) + j], first) > context.tolerance.modelling) return false;",
    with: "      if (true) return false;",
    predict: "watertight",
  },

  // ── T6: reading STEP ─────────────────────────────────────────────────────
  {
    name: "step/parse-keeps-only-the-first-record-of-a-complex-instance",
    file: "src/step/parse.ts",
    find: '      while (peek().kind === "keyword") {',
    with: '      while (peek().kind === "keyword" && records.length === 0) {',
    predict: "complex entity instance",
  },
  {
    name: "step/parse-does-not-resolve-references",
    file: "src/step/parse.ts",
    find: "  const dangling = firstUnresolved(instances);",
    with: "  const dangling = null;",
    predict: "geometry.refuse.stepUnresolvedReference",
  },
  {
    name: "step/lexer-conflates-integers-and-reals",
    file: "src/step/token.ts",
    find: '      out.push({ kind: real ? "real" : "integer", value, at: i });',
    with: '      out.push({ kind: "real", value, at: i });',
    predict: "keeps integers and reals apart",
  },
  {
    name: "step/complex-bspline-curve-read-as-simple",
    file: "src/step/geometry.ts",
    find: '  const plain = recordNamed(entity, "B_SPLINE_CURVE");',
    with: "  const plain = null;",
    predict: "rational-curves",
  },
  {
    name: "step/complex-bspline-surface-read-as-simple",
    file: "src/step/surface.ts",
    find: '  const plain = recordNamed(entity, "B_SPLINE_SURFACE");',
    with: "  const plain = null;",
    predict: "rational-curves",
  },
  {
    name: "step/rational-curve-weights-dropped",
    file: "src/step/geometry.ts",
    find: "  return nurbsCurve({ degree: degree.value, controls, knots, weights: weights.value }, tol);",
    with: "  return nurbsCurve({ degree: degree.value, controls, knots }, tol);",
    predict: "rational-curves",
  },
  {
    name: "step/measures-are-not-unwrapped",
    file: "src/step/model.ts",
    find: '    if (inner.kind === "real" || inner.kind === "integer") return ok(inner.value);',
    with: "    if (false) return ok(0);",
    predict: "reports the file's own units",
  },
  {
    name: "step/inch-file-read-as-millimetres",
    file: "src/step/context.ts",
    find: '  const conversion = recordNamed(unit, "CONVERSION_BASED_UNIT");\n  if (conversion !== null) {\n    const label = stringAt(unit, conversion, 0);',
    with: '  const conversion = recordNamed(unit, "CONVERSION_BASED_UNIT");\n  if (false) {\n    const label = stringAt(unit, conversion, 0);',
    predict: "reads a file in INCHES as inches",
  },
  {
    name: "step/si-prefix-table-mistyped",
    file: "src/step/context.ts",
    find: "  DECA: 1e1, DECI: 1e-1, CENTI: 1e-2, MILLI: 1e-3, MICRO: 1e-6, NANO: 1e-9,",
    with: "  DECA: 1e1, DECI: 1e-1, CENTI: 999, MILLI: 1e-3, MICRO: 1e-6, NANO: 1e-9,",
    predict: "power of ten",
  },
  {
    name: "step/si-prefix-ignored",
    file: "src/step/context.ts",
    find: "millimetres: factor * 1000 });",
    with: "millimetres: 1000 });",
    predict: "reports the file's own units",
  },
  {
    name: "step/file-accuracy-ignored",
    file: "src/step/context.ts",
    find: "    if (fromFile.ok) effective = coarser(tol, fromFile.value);",
    with: "    if (fromFile.ok) effective = tol;",
    predict: "reports the file's own units",
  },
  {
    name: "step/2d-placements-unsupported",
    file: "src/step/geometry.ts",
    find: '  const flat = recordNamed(found.value, "AXIS2_PLACEMENT_2D");',
    with: "  const flat = null;",
    predict: "cylinder",
  },
  {
    name: "step/cone-radius-decreases-with-v",
    file: "src/step/surface.ts",
    find: "      const r = surface.radius + v * Math.tan(surface.semiAngle);",
    with: "      const r = surface.radius - v * Math.tan(surface.semiAngle);",
    predict: "d.step",
  },
  {
    name: "step/sphere-parameters-swapped",
    file: "src/step/surface.ts",
    find: "      const ring = r * Math.cos(v);",
    with: "      const ring = r * Math.cos(u);",
    predict: "c.step",
  },
  {
    name: "step/seam-always-takes-the-first-branch",
    file: "src/step/face.ts",
    find: "  const chosen = onThisSurface.length > 1 && !alongCurve ? onThisSurface[1] : onThisSurface[0];",
    with: "  const chosen = onThisSurface[0];",
    predict: "rational-curves",
    // ⚠⚠ **Declared EQUIVALENT once, and the runner has now refuted it — which
    // is what the declaration was written to make possible.**
    //
    // The proof said this became equivalent when the pcurve correspondence
    // solve landed, because that search recovers the right branch whichever it
    // is handed; and it named the condition under which it would stop being
    // true: "a file whose two pcurves are not a simple 2π apart would make the
    // solve refuse rather than recover, and the suite has no such file; if this
    // mutant ever becomes killable again the runner will say so."
    //
    // `rational-curves` is that file. A cylinder converted to NURBS has its
    // seam expressed as a rational B-spline pcurve rather than as a line 2π
    // apart, and the mutant died on the first pass after the fixture existed.
    // Second equivalence to expire today at exactly the condition its proof
    // named — the other was the arc normalisation, which revolution killed.
  },
  {
    name: "step/pcurve-parameterisation-assumed-to-match",
    file: "src/step/face.ts",
    find: "    const solved = solveParameter(at, sample.p, s, tol);",
    with: "    const solved = ok(sample.t);",
    predict: "d.step",
  },
  {
    name: "step/edge-direction-flags-not-composed",
    file: "src/step/face.ts",
    find: "  if (alongCurve) return ok({ uv, xyz });",
    with: "  if (!alongCurve) return ok({ uv, xyz });",
    predict: "box",
  },
  {
    name: "step/periodic-edge-does-not-wrap",
    file: "src/step/face.ts",
    find: "  if (periodic && t1.value <= t0.value) return ok([t0.value, t1.value + 2 * Math.PI]);",
    with: "  if (false) return ok([t0.value, t1.value]);",
    predict: "cylinder",
  },
  {
    name: "step/revolution-and-its-curve-transposed",
    file: "src/step/surface.ts",
    find: "      const p = sub(curvePointAt(surface.curve, v), surface.origin);",
    with: "      const p = sub(curvePointAt(surface.curve, u), surface.origin);",
    predict: "swept-surfaces",
  },
  {
    name: "step/revolution-turns-the-axial-component-too",
    file: "src/step/surface.ts",
    find: "        scale(a, along * (1 - Math.cos(u))),",
    with: "        scale(a, 0),",
    predict: "swept-surfaces",
  },
  {
    name: "step/revolution-turns-the-wrong-way",
    file: "src/step/surface.ts",
    find: "        add(scale(p, Math.cos(u)), scale(cross(a, p), Math.sin(u))),",
    with: "        add(scale(p, Math.cos(u)), scale(cross(a, p), -Math.sin(u))),",
    predict: "swept-surfaces",
  },
  {
    name: "step/extrusion-ignores-how-far-it-was-swept",
    file: "src/step/surface.ts",
    find: "      return add(curvePointAt(surface.curve, u), scale(surface.direction, v));",
    with: "      return curvePointAt(surface.curve, u);",
    predict: "swept-surfaces",
  },
  {
    name: "step/revolution-not-periodic-in-u",
    file: "src/step/surface.ts",
    find: '    case "revolution":\n      return { u: turn, v: null };',
    with: '    case "revolution":\n      return { u: null, v: null };',
    predict: "swept-surfaces",
  },
  /**
   * ── src/step/import.ts — the sweep of 2026-09-06 ───────────────────────────
   *
   * ⚠⚠ **Swept because Draft started CONSUMING it this afternoon**, not on a
   * schedule. `importStep` went from a module nobody depended on to the seam a
   * real STEP file draws through, and it is the newest heavily-featured code in
   * the package: eight surface kinds, 19 refusals, a tolerance that is
   * converted into file units and then coarsened by a representation floor.
   *
   * ⚠ `TOROIDAL_SURFACE` had ZERO fixtures until today and writing one found a
   * live defect — a v-seam that never closed, 114 edges used once while the
   * report said `closed: true`. **A module that yielded a defect the first time
   * one of its eight kinds was exercised has seven kinds whose exercise level
   * nobody had measured.** Draft's session named that and it is the reason
   * these exist.
   *
   * Every `predict` below was written BEFORE the first run.
   */
  {
    /** The floor exists so a tolerance finer than the coordinates can carry is
     * not silently promised. Disabling it should be caught by the report test
     * that asserts `representationFloor` names a number. */
    name: "import/representation-floor-never-applied",
    file: "src/step/import.ts",
    find: "  if (floor > working.modelling) {",
    with: "  if (false && floor > working.modelling) {",
    predict: "could not carry the tolerance asked for",
  },
  {
    /**
     * ⚠ The ordering mutant, and the one I have already made by hand once:
     * capturing the requested tolerance AFTER coarsening makes the comparison
     * always false, so the report says the floor never bit.
     */
    name: "import/requested-tolerance-captured-after-coarsening",
    file: "src/step/import.ts",
    find: "  const requestedInFileUnits = working.modelling;\n  if (floor > working.modelling) {\n    const coarsened = tolerance(floor, working.tessellation);\n    if (coarsened.ok) working = coarsened.value;\n  }",
    with: "  if (floor > working.modelling) {\n    const coarsened = tolerance(floor, working.tessellation);\n    if (coarsened.ok) working = coarsened.value;\n  }\n  const requestedInFileUnits = working.modelling;",
    predict: "could not carry the tolerance asked for",
  },
  {
    /**
     * The floor is `2^(exponent-52) * 8`. Dropping the margin to 1 makes it the
     * bare ulp, which no longer bounds the error of an operation.
     *
     * ⚠⚠ **Predicted the report test and was wrong, and the correction is the
     * useful part.** With the margin at 1 the floor still BITES, so
     * `representationFloor` still names a number and the report test is
     * satisfied. What breaks is translation invariance at 1e9 — because the
     * margin's job is bounding the error of an *operation*, not of a
     * representation, and that is what moving a model measures. **The killer
     * test is the right owner; my prediction named the property the constant
     * looks like it is about rather than the one it does.**
     */
    name: "import/representation-floor-has-no-margin",
    file: "src/step/import.ts",
    find: "2 ** (Math.floor(Math.log2(extent)) - 52) * 8",
    with: "2 ** (Math.floor(Math.log2(extent)) - 52) * 1",
    predict: "encloses the same volume",
  },
  {
    /**
     * ⚠⚠ **The crack count keyed on INDEX rather than position** — exactly the
     * trap Draft's session flagged independently. A seam carries two indices
     * for one point, so this reports cracks that are not there. It should die
     * on the torus, which has 115 such positions.
     */
    /**
     * ⚠⚠ **Predicted the TORUS would catch it; the CUBE caught it first.** The
     * torus has 115 duplicated seam positions and looks like the demanding
     * case, but `a.step` — a six-face box — reports a crack it does not have
     * the moment the key stops being positional, and its test runs first. The
     * trivial fixture again, exactly as Draft's session found with the bare
     * field rename, where the torus PASSED and the cube was the case that
     * failed. **The interesting fixture hid it; the boring one found it.**
     */
    name: "import/crack-count-keyed-on-index-not-position",
    file: "src/step/import.ts",
    find: "const key = x < y ? x * STRIDE + y : y * STRIDE + x;",
    with: "const key = a < b ? a * STRIDE + b : b * STRIDE + a;",
    predict: "and the same box with all six faces does not",
  },
  {
    /**
     * ⚠ Predicted to SURVIVE, and recorded as a prediction rather than
     * discovered as one. `isIdentity` is a fast path: a false negative costs an
     * identity transform, which is exact — `p − 0` then `dot(p, (1,0,0))` is
     * `p.x` bit for bit. Nothing should be able to tell. If a test DOES die
     * here, the transform is not exact and that is the finding.
     */
    name: "import/identity-placement-fast-path-disabled",
    file: "src/step/import.ts",
    find: "const isIdentity = (p: Placement): boolean =>\n  p.origin.x === 0 &&",
    with: "const isIdentity = (p: Placement): boolean =>\n  false &&\n  p.origin.x === 0 &&",
    predict: "SURVIVES",
  },
  {
    /** The worst deviation is a maximum over solids; taking the last one
     * instead reports whatever body happened to be read last. */
    name: "import/worst-deviation-is-the-last-not-the-largest",
    file: "src/step/import.ts",
    find: "    worst = Math.max(worst, solid.value.worstDeviation);",
    with: "    worst = solid.value.worstDeviation;",
    predict: "the maximum over its solids",
  },
  {
    name: "step/open-shells-are-not-read",
    file: "src/step/import.ts",
    find: '  for (const model of instancesOf(file, "SHELL_BASED_SURFACE_MODEL")) {',
    with: "  for (const model of []) {",
    predict: "swept-surfaces",
  },
  {
    name: "step/every-shell-is-called-closed",
    file: "src/step/import.ts",
    find: '        closed: recordNamed(shell, "CLOSED_SHELL") !== null,\n        name: name.ok ? name.value : "",\n      });\n    }\n  }\n\n  return out;',
    with: '        closed: true,\n        name: name.ok ? name.value : "",\n      });\n    }\n  }\n\n  return out;',
    predict: "swept-surfaces",
  },
  {
    name: "step/ring-branch-not-continued-from-the-previous-edge",
    file: "src/step/face.ts",
    find: "    const shifted = continueFrom(piece.value, uv[uv.length - 1], period);",
    with: "    const shifted = piece.value;",
    predict: "swept-surfaces",
  },
  {
    name: "step/ring-continuity-rounds-the-wrong-way",
    file: "src/step/face.ts",
    find: "    span === null ? 0 : Math.round((reference - value) / span) * span;",
    with: "    span === null ? 0 : Math.floor((reference - value) / span) * span;",
    predict: "swept-surfaces",
  },
  {
    name: "step/deviation-measured-through-parameter-space",
    file: "src/step/surface.ts",
    find: '  if (surface.kind === "nurbs" || surface.kind === "extrusion" || surface.kind === "revolution") {\n    return null;\n  }',
    with: "  if (true) return null;",
    predict: "sphere-cone — worst surface deviation",
  },
  // ── src/fillet — T3 ───────────────────────────────────────────────────────
  {
    name: "fillet/box-radius-may-reach-half-the-side",
    file: "src/fillet/fillet.ts",
    find: "  if (2 * r > smallest - tol.modelling) {",
    with: "  if (2 * r > smallest + tol.modelling) {",
    predict: "geometry.refuse.filletRadiusTooLarge",
  },
  {
    name: "fillet/known-gaps-report-as-drift",
    file: "src/adapters/draftSolid.ts",
    find: "  if ((KNOWN_UNFILLETABLE as readonly string[]).includes(solid.kind)) {",
    with: "  if (false) {",
    predict: "sphere",
  },
  {
    name: "fillet/booleans-refuse-like-any-other-unsupported-kind",
    file: "src/adapters/draftSolid.ts",
    find: "  if ((MESH_BODIES as readonly string[]).includes(solid.kind)) {",
    with: "  if (false) {",
    predict: "boolean",
  },
  {
    name: "fillet/extrusion-sags-bounded-one-direction-at-a-time",
    file: "src/fillet/mesh.ts",
    find: "    return outline + around;",
    with: "    return Math.max(outline, around);",
    predict: "a filleted PRISM stays inside its tolerance",
  },
  {
    name: "fillet/extrusion-worst-arc-assumed-convex",
    file: "src/fillet/mesh.ts",
    find: "      const widest = m.to >= m.from ? m.radius : m.radius + r;",
    with: "      const widest = m.radius;",
    equivalent:
      "⚠ Equivalent in OUTCOME, not inert — and the distinction is the point. " +
      "A concave arc grows from r to 2r as the section erodes, so taking the " +
      "widest to be r halves that term of the sag bound. No case in the suite " +
      "breaches under it. Tried and failed to kill it: sampling the concave " +
      "cylinder over the whole height rather than the straight band (which is " +
      "where the growth happens), and a case at r/H = 0.4. Both stay inside, " +
      "because `arcSteps` rounds up and the refine loop iterates. ⚠ It is kept " +
      "as the correct expression rather than simplified to the mutant, because " +
      "a bound that is right for the reason it states survives a shape nobody " +
      "has drawn yet; one that is right by a thin margin does not. If a fixture ever " +
      "breaches under it, the runner will say so.",
  },
  {
    name: "fillet/extrusion-shear-and-taper-ignored",
    file: "src/fillet/fillet.ts",
    find: "  if (solid.slide !== undefined || solid.taper !== undefined) {",
    with: "  if (false) {",
    predict: "sheared or tapered extrusion refuses",
  },
  {
    // ⚠ Repointed by spike-4. This loop lived in fillet.ts AND in mesh.ts —
    // two copies of one winding rule — and is now `orientedProfile` in
    // revolve.ts. The mutant's find-string was deleted by that move, so it
    // would have stopped applying while the catalogue still listed it.
    name: "fillet/revolution-orientation-not-normalised",
    file: "src/fillet/revolve.ts",
    find: "  return area < 0 ? points.reverse() : points;",
    with: "  return points;",
    predict: "a clockwise profile is the same solid",
  },
  {
    name: "fillet/unknown-kind-falls-through-to-a-cylinder",
    file: "test/fillet/solids.ts",
    find: "      throw new Error(",
    with: "      return { kind: \"cylinder\", radius: 1, height: 1 }; throw new Error(",
    predict: "the compiler's list is not the work list",
  },
  {
    name: "fillet/draft-solid-fields-not-checked",
    file: "src/adapters/draftSolid.ts",
    find: "    if (missing.length > 0) {",
    with: "    if (false) {",
    predict: "refuses rather than throwing",
  },
  {
    name: "fillet/mesh-not-remeasured-after-sweeping",
    file: "src/fillet/mesh.ts",
    find: "    if (worst <= tol.tessellation) return ok(mesh);",
    with: "    if (true) return ok(mesh);",
    predict: "a REVOLVED fillet stays inside its tolerance too",
  },
  {
    name: "fillet/mesh-sag-taken-at-the-edges-only",
    file: "src/fillet/mesh.ts",
    find: "  if (u >= 0 && w >= 0 && u + w <= 1) return 1 - Math.hypot(foot.x, foot.y, foot.z);",
    with: "  if (false) return 1 - Math.hypot(foot.x, foot.y, foot.z);",
    predict: "stays inside the tolerance it was given",
  },
  {
    name: "mesh/no-bound-on-ring-size",
    file: "src/mesh/triangulate.ts",
    find: "  if (total > MAX_RING_VERTICES) {",
    with: "  if (false) {",
    predict: "geometry.refuse.polygonTooManyVertices",
  },
  {
    name: "mesh/ear-chosen-by-longest-edge-rather-than-shape",
    file: "src/mesh/triangulate.ts",
    find: "    return area === 0 ? Number.POSITIVE_INFINITY : (ab * bc * ca) / (4 * area);",
    with: "    return Math.max(ab, bc, ca);",
    predict: "sphere-cone",
  },
  {
    name: "mesh/coincident-bridge-vertices-block-every-ear",
    file: "src/mesh/triangulate.ts",
    find: "      if ((p.x === a.x && p.y === a.y) || (p.x === b.x && p.y === b.y) || (p.x === c.x && p.y === c.y)) {\n        continue;\n      }",
    with: "      if (false) continue;",
    predict: "plate-with-holes",
  },
  {
    name: "mesh/hole-winding-not-normalised",
    file: "src/mesh/triangulate.ts",
    find: "    if (signedArea(ring.points) > 0) {",
    with: "    if (false) {",
    predict: "leaves a hole",
  },

  // ── src/adapters/draft.ts — the seam ─────────────────────────────────────
  {
    name: "draft/second-derivative-misses-the-square",
    file: "src/adapters/draft.ts",
    find: "      return { x: d.x * width * width, y: d.y * width * width };",
    with: "      return { x: d.x * width, y: d.y * width };",
    predict: "derivatives with respect to Draft's u",
  },
  {
    name: "draft/first-derivative-misses-the-chain-rule",
    file: "src/adapters/draft.ts",
    find: "      return { x: d.x * width, y: d.y * width };\n    },\n    deriv2:",
    with: "      return { x: d.x, y: d.y };\n    },\n    deriv2:",
    predict: "derivatives with respect to Draft's u",
  },
  {
    name: "draft/planar-check-removed",
    file: "src/adapters/draft.ts",
    find: "  if (index >= 0 && !sameScalar(worst, 0, modelling)) {",
    with: "  if (false) {",
    predict: "geometry.refuse.notPlanarXY",
  },
  {
    name: "draft/samples-forget-to-remap-u",
    file: "src/adapters/draft.ts",
    find: "      return result.value.map((s) => ({ u: (s.u - lo) / width, p: flatten(s.p) }));",
    with: "      return result.value.map((s) => ({ u: s.u, p: flatten(s.p) }));",
    predict: "samples within the chord tolerance",
  },
  {
    name: "area/zero-length-edges-not-dropped",
    file: "src/area/area.ts",
    find: "      return Math.hypot(b.x - a.x, b.y - a.y) > modelling;",
    with: "      return true;",
    predict: "normaliseLoop's contract",
  },
  /**
   * ── T7's decision points ────────────────────────────────────────────────
   *
   * ⚠⚠ There were NONE of these until 2026-09-05, for roughly a thousand
   * lines of new code — the same "no cone mutant at all" gap found in the
   * fillet tier hours earlier, repeated in the tier written after it.
   *
   * Draft's session put the question the right way round: not *is this
   * fixture set narrow* but **what would survive it**. That is answerable by
   * mutation and only by feel otherwise. Their own file had one of two
   * correspondences completely unguarded because every fixture was a SQUARE,
   * and area is invariant under the very defect the correspondence prevents.
   */
  {
    // The adjacent-quantity trap by name. tan(θ/2) is dimensionless, agrees at
    // zero, and diverges smoothly — subtly wrong everywhere, exactly right on
    // every straight segment.
    name: "bulge/sweep-is-tan-half-not-quarter",
    file: "src/area/bulge.ts",
    find: "  const sweep = 4 * Math.atan(bulge);",
    with: "  const sweep = 2 * Math.atan(bulge);",
    predict: "area of a square with a 0.5 bulge",
  },
  {
    // ⚠ A REGRESSION GUARD for the defect Draft found on 2026-09-04: the arc
    // drawn the short way round for every reflex bulge.
    name: "bulge/traversal-taken-from-the-endpoint",
    file: "src/area/bulge.ts",
    find: "  const to = from + sweep;",
    with: "  const to = Math.atan2(p2.y - centre.y, p2.x - centre.x);",
    predict: "area of a square with a 1.5 bulge",
  },
  {
    name: "bulge/centre-on-the-wrong-normal",
    file: "src/area/bulge.ts",
    find: "    (p1.x + p2.x) / 2 - uy * apothem,",
    with: "    (p1.x + p2.x) / 2 + uy * apothem,",
    predict: "agrees with Draft's bulgeToArc",
  },
  {
    // ⚠ A discriminant has units of length⁴. Comparing it to a bare epsilon
    // makes the tangency test depend on how big the shape is.
    name: "intersect/tangency-window-is-not-a-length",
    file: "src/area/intersect.ts",
    find: "  const rootGap = disc <= 0 ? 0 : Math.sqrt(disc) / (2 * A) * len;",
    with: "  const rootGap = disc <= 0 ? 0 : Math.abs(disc);",
    // ⚠⚠ The prediction was "a tangent line touches ONCE" and it was WRONG —
    // this mutant SURVIVED all 637 tests when first run. Every intersection
    // fixture used radii of 1 and 5, where |disc| <= 1e-9 and rootGap <= 1e-9
    // happen to agree on every case. They cannot agree in general: a
    // discriminant has units of length⁴. The scale test was written to answer
    // the survivor and is now the only thing standing between this file and a
    // tangency test that depends on how big the drawing is.
    predict: "SMALL circle cut cleanly twice",
  },
  {
    name: "intersect/circle-tangency-window-widened",
    file: "src/area/intersect.ts",
    find: "  if (outerGap > tol.modelling || innerGap > tol.modelling) return [];",
    with: "  if (outerGap > 1e-3 || innerGap > 1e-3) return [];",
    predict: "a thousand tolerances apart definitely misses",
  },
  {
    // ⚠ A partial answer here is a watertight-looking area missing a wall.
    name: "area/an-unclosable-chain-is-returned-anyway",
    file: "src/area/boolean.ts",
    find: "      if (found < 0) return null;",
    with: "      if (found < 0) break;",
    predict: "areaBooleanOpenResult",
  },
  {
    name: "area/a-full-circle-counted-as-empty",
    file: "src/area/area.ts",
    find: "        return e.radius > modelling && Math.abs(e.to - e.from) > modelling;",
    with: "        return Math.hypot(b.x - a.x, b.y - a.y) > modelling;",
    predict: "a full circle is not a zero-length edge",
  },
  {
    name: "area/an-open-loop-passes-validation",
    file: "src/area/boolean.ts",
    find: "  return worst > tol.modelling ? worst : null;",
    with: "  return null;",
    predict: "geometry.refuse.areaLoopNotClosed",
  },
  {
    name: "draft/finding-status-not-read-from-draft",
    file: "test/adapters/contract.test.ts",
    find: "    pattern.test(readFileSync(join(DRAFT_ROOT, path), \"utf8\"));",
    with: "    pattern.test(path);",
    predict: "is FIXED in Draft",
  },
  {
    name: "draft/breaks-stops-at-the-last-coarse-knot",
    file: "src/adapters/draft.ts",
    find: "    if (k <= dlo || k >= dhi) continue;",
    with: "    if (k <= dlo || k >= dhi - (dhi - dlo) / 512) continue;",
    predict: "the adapter DECLARES that span",
  },
  {
    name: "draft/breaks-not-mapped-to-draft-parameter",
    file: "src/adapters/draft.ts",
    find: "    const t = (k - dlo) / (dhi - dlo);",
    with: "    const t = k;",
    predict: "maps breaks into Draft",
  },
  {
    name: "draft/span-does-not-clamp",
    file: "src/adapters/draft.ts",
    find: "      const clamped = Math.max(0, Math.min(d, total));",
    with: "      const clamped = d;",
    predict: "clamps a distance past the end",
  },
  // ── 2026-09-05: the seven fixes, mutated ────────────────────────────────
  //
  // ⚠⚠ Every one of these guards was written the same week as its test, which
  // is exactly the arrangement that produces a test shaped like the fix rather
  // than like the requirement. Predictions written before the run.
  {
    name: "selfintersect/skips-adjacent-pairs-entirely",
    file: "src/area/selfintersect.ts",
    // The bug the endpoint comparison replaced: naming ONE shared vertex.
    find: "      const ends = [edgeStart(e[i]), edgeEnd(e[i])];",
    with: "      const ends = [edgeEnd(e[i])];",
    predict: "a two-edge lens shares both ends",
  },
  {
    name: "selfintersect/broad-phase-uses-the-chord-box",
    file: "src/area/selfintersect.ts",
    find: "      lo[i] = edge.centre.x - edge.radius;\n      hi[i] = edge.centre.x + edge.radius;",
    with: "      lo[i] = Math.min(edgeStart(edge).x, edgeEnd(edge).x);\n      hi[i] = Math.max(edgeStart(edge).x, edgeEnd(edge).x);",
    predict: "finds two arcs that cross where their chords do not overlap",
  },
  {
    name: "selfintersect/no-broad-phase-margin",
    file: "src/area/selfintersect.ts",
    find: "    lo[i] -= eps * 100;\n    hi[i] += eps * 100;",
    with: "    lo[i] -= 0;\n    hi[i] += 0;",
    // ⚠⚠ EXPECTED TO SURVIVE, and the reason is written above the line it
    // mutates. `intersectEdges` reaches ~tol.modelling; the shared-vertex
    // filter is 100x wider, so any pair this margin could rescue is discarded
    // as sharing a vertex anyway. Kept because that ratio is not enforced.
    // ⚠ If this is ever KILLED, the ratio changed — go read the comment.
    expectSurvival: "the shared-vertex window is 100x intersectEdges' reach",
    predict: "agrees with every pair",
  },
  {
    name: "boolean/accepts-a-self-crossing-loop",
    file: "src/area/boolean.ts",
    find: "      if (crossings.length > 0) {",
    with: "      if (crossings.length > 1e9) {",
    predict: "a bow-tie is refused, not measured",
  },
  {
    name: "boolean/measures-before-checking-finiteness",
    file: "src/area/boolean.ts",
    find: "      const bad = nonFiniteEdge(loop);",
    with: "      const bad = null as number | null;",
    predict: "is reported as a coordinate, not as geometry",
  },
  // ── 2026-09-19: the caller-supplied frame ────────────────────────────────
  //
  // ⚠⚠ The defect this parameter answers is a floating-point IDENTITY failure,
  // and identity is exactly what an area-shaped check cannot see — the broken
  // composition's parameter area is exactly 2 and its volume is nearly right.
  // So every prediction below names a test that reads vertices or topology,
  // never one that reads a measurement. Written before the run.
  {
    // ⚠⚠ The whole change, silently undone: the parameter is accepted and
    // ignored. This is the shape a caller cannot see — their code compiles,
    // their frame is passed, and the composition still cracks.
    name: "frame/supplied-frame-is-ignored",
    file: "src/area/boolean.ts",
    find: "  const origin = frame ?? areaFrameOf([a, b]);",
    with: "  const origin = areaFrameOf([a, b]);",
    predict: "WITH one frame every shared vertex is bit-identical",
  },
  {
    // ⚠ The default moved instead of being kept. Backward compatibility is the
    // claim a consumer depends on, so it gets a mutant of its own.
    //
    // ⚠⚠ **MISDIRECTED on its first run, and the correction is informative.**
    // The prediction was "the default frame IS the pair's box corner" — a test
    // that reads `areaFrameOf` directly and which this mutant does not touch,
    // because it changes the DEFAULT inside `areaBoolean` and not the helper.
    // Naming a test about the right subject is not naming a test about the
    // right code.
    //
    // ⚠ What actually dies is the implicit-vs-explicit comparison; the
    // prediction names the per-call check, which is unambiguous about what
    // moved.
    name: "frame/default-is-no-longer-the-pair",
    file: "src/area/boolean.ts",
    find: "  const origin = frame ?? areaFrameOf([a, b]);",
    with: "  const origin = frame ?? { x: 0, y: 0 };",
    predict: "each call on its own is unchanged by naming its own pair's frame",
  },
  {
    // ⚠ `areaFrameOf` stops reading the geometry. Note this does NOT break the
    // implicit-vs-explicit comparison, because both sides call it — which is
    // why "the default frame IS the pair's box corner" exists separately.
    name: "frame/areaFrameOf-ignores-the-areas",
    file: "src/area/boolean.ts",
    find: "  return boundsOf(areas) ?? { x: 0, y: 0 };",
    with: "  return { x: 0, y: 0 };",
    predict: "over a SUPERSET it is the corner of everything",
  },
  {
    name: "frame/no-finiteness-check",
    file: "src/area/boolean.ts",
    find: "  if (frame !== undefined && !(Number.isFinite(frame.x) && Number.isFinite(frame.y))) {",
    with: "  if (false && frame !== undefined) {",
    predict: "geometry.refuse.areaFrameNotFinite",
  },
  {
    // ⚠ Only half the frame checked — the mistake a two-coordinate guard makes.
    name: "frame/finiteness-checks-only-x",
    file: "src/area/boolean.ts",
    find: "  if (frame !== undefined && !(Number.isFinite(frame.x) && Number.isFinite(frame.y))) {",
    with: "  if (frame !== undefined && !Number.isFinite(frame.x)) {",
    predict: "refuses a frame with NaN y",
  },
  {
    // ⚠⚠⚠ **The gate mutated the OTHER way.** A guard wedged permanently shut
    // passes every "it refuses" test above it and breaks every caller, and the
    // three mutants before this one would all still be killed.
    name: "frame/every-frame-refused",
    file: "src/area/boolean.ts",
    find: "  if (frame !== undefined && !(Number.isFinite(frame.x) && Number.isFinite(frame.y))) {",
    with: "  if (frame !== undefined) {",
    predict: "accepts the origin",
  },
  {
    name: "triangulate/rejects-the-degenerate-ear",
    file: "src/mesh/triangulate.ts",
    // Restores the behaviour that refused seven of fourteen rotations.
    find: "    if (!degenerate && cross(a, b, c) <= 0) return prev[i];",
    with: "    if (cross(a, b, c) <= 0) return prev[i];",
    predict: "so does the mesh path",
  },
  {
    name: "triangulate/coincidence-threshold-is-absolute",
    file: "src/mesh/triangulate.ts",
    // Draft's trap: a fixed epsilon means one thing at 1 and another at 1e7.
    find: "  const together = Math.max(extent, 1) * Number.EPSILON * 8;",
    with: "  const together = Number.EPSILON * 8;",
    predict: "holds seven orders of magnitude from the origin",
  },
  {
    name: "fillet/no-finite-check-on-the-solid",
    file: "src/fillet/fillet.ts",
    find: "  const bad = notFinite(solid);",
    with: "  const bad = null as string | null;",
    predict: "geometry.refuse.filletSolidNotFinite",
  },
  {
    name: "fillet/checks-only-the-extrusion-profile",
    file: "src/fillet/fillet.ts",
    // The asymmetry the sibling audit found: revolution left out.
    find: "  if (solid.kind === \"revolution\") return solid.section.map((p) => v2(p.rho, p.z));",
    with: "  if (solid.kind === \"revolution\") return null;",
    // ⚠ The prediction was first written as the refusal KEY and reported
    // MISDIRECTED — the tool matches test TITLES, and the key appears in an
    // assertion rather than a name. A misdirected kill is worse than a
    // survivor precisely because it looks like a pass at a glance.
    predict: "a revolution whose outline crosses itself is refused",
  },
  {
    name: "mesh/no-cap-on-the-triangle-count",
    file: "src/fillet/mesh.ts",
    // ⚠ Two sites by design — `capped()` for the segment-count paths and the
    // revolve loop for the iterative one — so the find string carries the
    // surrounding line. A mutant that patches an ambiguous string is a mutant
    // that does not know what it changed.
    // ⚠ Retargeted. This first mutated the post-build check in `capped()`,
    // survived, and the survivor was right twice over: that check had no test,
    // AND it was in the wrong place — a size check downstream of the allocation
    // it prevents runs after the process is dead. The check moved before the
    // build, `capped()`'s copy became unreachable and was deleted, and this
    // mutant now targets the one that can actually fire.
    find: "    if (estimate > MAX_MESH_TRIANGLES) {",
    with: "    if (estimate > Number.POSITIVE_INFINITY) {",
    predict: "the segment-count mesh path refuses before it allocates",
  },
  {
    name: "mesh/always-claims-the-tolerance-was-met",
    file: "src/fillet/mesh.ts",
    find: "function segmentsSuffice(r: number, tol: Tolerance): boolean {\n  if (tol.tessellation >= r) return true;",
    with: "function segmentsSuffice(r: number, tol: Tolerance): boolean {\n  if (true) return true;",
    predict: "a request the segment cap cannot honour comes back saying so",
  },
  {
    name: "concat/spreads-the-positions",
    file: "src/mesh/mesh.ts",
    // The RangeError that read like recursion.
    find: "    for (const p of mesh.positions) positions.push(p);",
    with: "    positions.push(...mesh.positions);",
    predict: "returns a Result rather than throwing",
  },
  // ── ⚠⚠ THRESHOLDS: numbers a reader has to take on trust ─────────────────
  //
  // Draft's session set the discipline and it is two lines: mutate the constant
  // to something plainly wrong, see what dies, then write down **what the suite
  // establishes and what it does not**. Their own area epsilon came out as "the
  // comparison is relative and the factor is well below a tenth; 1e-9 over 1e-3
  // is a judgement" — less than they would have claimed and more than they
  // could previously prove.
  //
  // ⚠ And their addition, which is the part that makes it an argument rather
  // than a measurement: record what the number COSTS when wrong in each
  // DIRECTION. `MAX_MESH_TRIANGLES` too low refuses work that would have
  // succeeded; too high kills the process. Those are not symmetric, and the
  // asymmetry is the reason for the number.
  {
    name: "mesh/revolve-cap-after-building",
    file: "src/fillet/mesh.ts",
    // The defect: check the size once the mesh exists rather than predicting it.
    // ⚠ It still REFUSES — just after a gigabyte of allocation — so only a test
    // that measures TIME can tell the two apart.
    // ⚠⚠ The true before/after: the guard still REFUSES, it just does so once
    // the mesh exists. Setting `predicted = 0` was the first attempt and it was
    // blunter than the defect — it removed the refusal entirely, so the
    // catalogue test died first and the timing property was never exercised.
    // A mutant that breaks more than the property under test proves less.
    find: "    const plan = sweepPlan(meridian.value, target);\n    const predicted = sweepTriangles(plan);\n    if (predicted > MAX_MESH_TRIANGLES) {",
    with: "    mesh = sweep(meridian.value, target);\n    const predicted = mesh.triangles.length;\n    if (predicted > MAX_MESH_TRIANGLES) {",
    predict: "refuses without building it first",
  },
  {
    name: "threshold/mesh-cap-effectively-absent",
    file: "src/fillet/mesh.ts",
    find: "const MAX_MESH_TRIANGLES = 1_000_000;",
    with: "const MAX_MESH_TRIANGLES = 1e12;",
    predict: "refuses before it allocates",
  },
  {
    name: "threshold/resolvable-no-margin",
    file: "src/area/boolean.ts",
    find: "  const RESOLVABLE = 50;",
    with: "  const RESOLVABLE = 1;",
    predict: "geometry.refuse.areaFeatureBelowTolerance",
  },
  {
    name: "threshold/refine-rounds-too-few",
    file: "src/step/refineFace.ts",
    find: "const MAX_ROUNDS = 24;",
    with: "const MAX_ROUNDS = 2;",
    // ⚠ Corrected after a MISDIRECTED, and the correction is informative: what
    // dies is the INERT-FLAG measurement, because starving refinement changes
    // how many imports miss their tolerance. A pinned measurement of something
    // "inert" turned out to be the most sensitive detector of this constant.
    predict: "0 of 44 imports",
  },
  {
    name: "threshold/refine-focus-is-the-limit-again",
    file: "src/step/refineFace.ts",
    // The pre-fix behaviour: focus on everything over the caller's limit, which
    // at a fine tolerance is the whole mesh.
    find: "    const focus = Math.max(limit, worst / 4);",
    with: "    const focus = limit;",
    predict: "0 of 44 imports",
  },
  {
    name: "threshold/coincidence-is-exact-equality",
    file: "src/mesh/triangulate.ts",
    // Measured: exact equality does NOT fire — the collapsed corners arrive
    // 1.18e-19 apart rather than identical.
    find: "  const together = Math.max(extent, 1) * Number.EPSILON * 8;",
    with: "  const together = 0;",
    predict: "and so does the mesh path",
  },
  {
    name: "threshold/positive-length-accepts-infinity",
    file: "src/step/geometry.ts",
    // The defect itself: !(x > 0) catches NaN and lets Infinity through.
    find: "const positiveLength = (x: number): boolean => Number.isFinite(x) && x > 0;",
    with: "const positiveLength = (x: number): boolean => x > 0;",
    predict: "a CIRCLE of Infinity radius is refused",
  },
  {
    name: "threshold/positive-length-accepts-nan",
    file: "src/step/geometry.ts",
    // The other costume, to prove the test set covers BOTH and not just the
    // one that was broken.
    find: "const positiveLength = (x: number): boolean => Number.isFinite(x) && x > 0;",
    with: "const positiveLength = (x: number): boolean => !Number.isNaN(x) && x > 0;",
    predict: "a CIRCLE of Infinity radius is refused",
  },
  // ── ⚠⚠ the Bernstein check: does exact evidence actually catch anything? ──
  {
    name: "bernstein/derivative-drops-the-degree-factor",
    file: "src/nurbs/evaluate.ts",
    // A Bézier derivative is n(P_{i+1} - P_i). Dropping the n is the classic
    // slip and it is INVISIBLE at degree 1, where n = 1.
    find: "export function derivativesAt(c: NurbsCurve, u: number): Result<CurveJet> {",
    with: "export function derivativesAt(c: NurbsCurve, u: number): Result<CurveJet> {\n  if (c.degree > 1) { const j = derivativesAtUnchecked(c, u); return ok({ ...j, first: scale(j.first, (c.degree - 1) / c.degree) }); }",
    predict: "first derivative matches the Bernstein derivative",
  },
  {
    name: "bohm/basis-uses-the-wrong-span",
    file: "src/nurbs/basis.ts",
    // ⚠ An off-by-one in the span search is invisible on a Bézier — there is
    // only one span — and shows up ONLY on a curve with interior knots. That
    // is precisely the path Böhm closes, so this mutant is the evidence that
    // closing it bought something bernstein.test.ts could not.
    // ⚠⚠ Always return the FIRST span. On a Bézier that is CORRECT — there is
    // only one — so `bernstein.test.ts` cannot see it at any degree. It is
    // wrong for every curve with interior knots, which is exactly the path
    // Böhm closes. If this mutant dies only in `bohm.test.ts`, closing that
    // path bought something no existing test could reach.
    find: "  if (u >= k.knots[n + 1]) return n;",
    with: "  if (true) return p;\n  if (u >= k.knots[n + 1]) return n;",
    predict: "matches its Bézier decomposition",
  },
  {
    name: "winding/fallback-sums-across-loops",
    file: "src/area/split.ts",
    // ⚠ The defect as it stood: sum every loop's turning into ONE total. Right
    // for a counter-wound hole, wrong for a co-wound one — and reached only
    // when a ray hits a vertex, which no caller can predict or provoke.
    find: "    if (Math.abs(total) > Math.PI) inside++;",
    with: "    inside += Math.abs(total) > Math.PI ? 1 : 0;\n    if (loops.length > 1) inside = 1;",
    // ⚠ Names the FALLBACK test, not the ray-casting one. The first prediction
    // named "a co-wound hole is a hole" — which takes the clean-ray path and
    // never reaches this function at all.
    predict: "the winding fallback agrees with ray casting on a co-wound hole",
  },
  // ── T4: the surface evaluator, which had no dedicated test at all ─────────
  {
    name: "surface/swaps-the-two-partials",
    file: "src/nurbs/surface.ts",
    // ⚠ dP/du and dP/dv exchanged. On a SQUARE symmetric patch this is
    // invisible; the fixtures here are deliberately not square.
    // ⚠ The first version of this mutant reordered the INTERFACE fields, which
    // is a no-op — TypeScript is structural and the literal assigns by name. It
    // survived, and a mutant that changes nothing is not evidence of a gap. The
    // values are swapped now.
    // ⚠ Retargeted when slice 2 rewrote the return. A mutant whose `find` no
    // longer matches reports nothing at all — it does not fail loudly — so a
    // stale mutant is a silently retired check.
    find: "    du: su,\n    dv: sv,",
    with: "    du: sv,\n    dv: su,",
    predict: "matches both partial derivatives exactly",
  },
  {
    name: "surface/ignores-the-weights",
    file: "src/nurbs/surface.ts",
    // ⚠⚠ The rational path dropped. Every weight-1 surface is unaffected — and
    // every STEP fixture available IS weight-1, so nothing before this could
    // see it. The cylinder is the only case in the repository that can.
    find: "  const pu = s.degreeU;",
    with: "  s = { ...s, weights: undefined };\n  const pu = s.degreeU;",
    predict: "every point is exactly on the cylinder",
  },
  {
    name: "surface/second-derivative-drops-the-factor-two",
    file: "src/nurbs/surface.ts",
    // ⚠⚠ S_uu = (A_uu - 2 w_u S_u - w_uu S)/w. The 2 is the product rule on
    // w·S. Dropping it is CORRECT for every weight-1 surface — which is every
    // STEP fixture and every real spline — so only the rational cylinder can
    // see it, and only through P·P_uu = -|P_u|².
    find: "    duu: second(A[2][0], W[2][0], [[2 * W[1][0], su]]),",
    with: "    duu: second(A[2][0], W[2][0], [[W[1][0], su]]),",
    // ⚠ Corrected: the IDENTITY test does not catch this — it constrains only
    // the radial component. The finite-difference check does.
    predict: "is the derivative of dP/du",
  },
  {
    name: "surface/second-derivative-drops-a-cross-term",
    file: "src/nurbs/surface.ts",
    // ⚠ S_uv has TWO first-order corrections, one per direction. Keeping only
    // one is the slip a first-derivative implementation generalised by eye
    // makes, and it is again invisible at weight 1.
    find: "    duv: second(A[1][1], W[1][1], [[W[1][0], sv], [W[0][1], su]]),",
    with: "    duv: second(A[1][1], W[1][1], [[W[1][0], sv]]),",
    predict: "d²P/dudv",
  },
  {
    name: "surface/normal-only-tests-parallelism",
    file: "src/nurbs/surface.ts",
    // ⚠⚠ The guard as first written: parallelism only. Correct for parallel
    // partials, and it does NOT fire at a pole — |du| vanishes so the product
    // it is compared against vanishes with it.
    find: "  if (!(Math.min(lu, lv) > tol.modelling * Math.max(lu, lv))) {\n    return refuse(\"geometry.refuse.surfaceNormalUndefined\", { u: num(u), v: num(v) });\n  }\n",
    with: "",
    predict: "has no normal at either pole",
  },
  {
    name: "surface/normal-returns-a-fabricated-direction",
    file: "src/nurbs/surface.ts",
    // ⚠ The forbidden failure: hand back SOMETHING rather than refuse. A unit vector
    // at a pole is a best-effort answer presented as exact.
    find: "  if (!(len > tol.modelling * lu * lv)) {",
    with: "  if (false) {",
    // ⚠ Corrected: the sphere's poles are caught by the OTHER clause, so this
    // one is only reachable through the collinear patch.
    predict: "refuses where the partials are parallel without vanishing",
  },
  {
    name: "isocurve/plain-average-not-weighted",
    file: "src/nurbs/surface.ts",
    // ⚠⚠ The rational slip: combine the control points WITHOUT dividing by the
    // combined weight. Correct for every weight-1 surface — every STEP fixture
    // and every real spline — and correct on a CYLINDER too, whose weights do
    // not vary with v. Only the sphere can see it.
    find: "    controls.push(v3(x / w, y / w, z / w));",
    with: "    controls.push(v3(x, y, z));",
    predict: "a sphere's isocurve is a circle of the right smaller radius",
  },
  {
    name: "isocurve/drops-the-weights",
    file: "src/nurbs/surface.ts",
    // ⚠ The extracted curve told it is polynomial. Again invisible at weight 1.
    find: "  return nurbsCurve(weights.every((x) => x === 1) ? base : { ...base, weights }, tol);",
    with: "  return nurbsCurve(base, tol);",
    predict: "isocurve at v=0.37 is exactly a circle",
  },
  {
    name: "tessellate/measures-at-a-corner-not-the-centre",
    file: "src/nurbs/surface.ts",
    // ⚠ A flat cell touches the surface AT its corners by construction, so
    // measuring there reports zero deviation for any grid — the "instrument
    // that agrees with itself" shape.
    find: "      const on = surfaceJetAt(s, (u0 + u1) / 2, (v0 + v1) / 2).point;",
    with: "      const on = surfaceJetAt(s, u0, v0).point;",
    predict: "the deviation sits just above the analytic sagitta",
  },
  {
    name: "tessellate/always-claims-the-tolerance-was-met",
    file: "src/nurbs/surface.ts",
    find: "  return ok({ positions, triangles, worstDeviation: worst, withinTolerance: met });",
    with: "  return ok({ positions, triangles, worstDeviation: worst, withinTolerance: true });",
    predict: "a request the grid cap cannot meet comes back saying so",
  },
  {
    name: "surface/extent-guard-rejects-a-collapsed-row",
    file: "src/nurbs/surface.ts",
    // ⚠⚠ The over-broad version: refuse if ANY row collapses. That is the
    // bow-tie filletRadiusTooLarge mistake — a sphere's pole row and a cone's
    // apex row are collapsed edges of perfectly good surfaces. It refuses the
    // right input for the wrong reason and takes real surfaces with it.
    find: "  const extent = Math.hypot(hi.x - lo.x, hi.y - lo.y, hi.z - lo.z);",
    // ⚠ The first version measured across ROWS and survived — the sphere's
    // collapse is by COLUMN, so it tested an axis the fixture is not degenerate
    // in. A mutant aimed at the wrong axis proves nothing, which is the same
    // failure the fixtures themselves keep having.
    with: "  const extent = Math.min(...controls[0].map((_, j) => Math.hypot(controls[controls.length - 1][j].x - controls[0][j].x, controls[controls.length - 1][j].y - controls[0][j].y, controls[controls.length - 1][j].z - controls[0][j].z)));",
    predict: "a collapsed EDGE is fine",
  },
  {
    name: "trimmed/area-ignores-the-jacobian",
    file: "src/nurbs/trimmed.ts",
    // ⚠⚠ Integrate the trim without |Sᵤ × Sᵥ|. The result is the loop's area in
    // PARAMETER space — for a cylinder, radians times millimetres. On the test
    // plane the two differ by a factor of 100, so the closed form separates
    // them decisively; on a surface parameterised 1:1 they would coincide and
    // nothing would notice.
    find: "      total += Math.hypot(nx, ny, nz) * du * dv;",
    with: "      total += du * dv;",
    predict: "has the area of a circle, not of its parameter loop",
  },
  {
    name: "trimmed/accepts-a-trim-outside-the-domain",
    file: "src/nurbs/trimmed.ts",
    find: "          return refuse(\"geometry.refuse.trimOutsideDomain\", {",
    with: "          if (false) return refuse(\"geometry.refuse.trimOutsideDomain\", {",
    predict: "refused, not clamped",
  },

  // ── src/nurbs/solidSide.ts — which region of a cut is solid ──────────────
  // ⚠⚠ Two of these fourteen SURVIVED their first pass and both were real gaps
  // in the tests rather than equivalent mutants. Each is marked below with what
  // closed it; they are kept here because a gap that has been closed once is
  // the gap most likely to reopen.
  {
    name: "solidSide/handedness-dropped",
    file: "src/nurbs/solidSide.ts",
    // ⚠ Both loops of the cut cone come out POSITIVELY wound, so the natural
    // fixture cannot tell the handedness term from the traversal term. Only a
    // deliberately reversed loop can.
    find: "return walk === 0 || area === 0 ? 0 : walk * Math.sign(area);",
    with: "return walk === 0 || area === 0 ? 0 : walk;",
    predict: "unmoved by reversing either loop",
  },
  {
    name: "solidSide/traversal-dropped",
    file: "src/nurbs/solidSide.ts",
    find: "return walk === 0 || area === 0 ? 0 : walk * Math.sign(area);",
    with: "return walk === 0 || area === 0 ? 0 : Math.sign(area);",
    predict: "picks the region the plane's equation puts on the kept side",
  },
  {
    name: "solidSide/kept-side-inverted",
    file: "src/nurbs/solidSide.ts",
    find: "const want = kept === \"positiveNormal\" ? 1 : -1;",
    with: "const want = kept === \"positiveNormal\" ? -1 : 1;",
    predict: "picks the region the plane's equation puts on the kept side",
  },
  {
    name: "solidSide/answer-inverted",
    file: "src/nurbs/solidSide.ts",
    find: "const solid = side * sigma[0] === want ? 0 : 1;",
    with: "const solid = side * sigma[0] === want ? 1 : 0;",
    predict: "picks the region the plane's equation puts on the kept side",
  },
  {
    name: "solidSide/left-becomes-right",
    file: "src/nurbs/solidSide.ts",
    find: "return ok(Math.sign(dot(n2, cross(n1, t))));",
    with: "return ok(Math.sign(dot(n2, cross(t, n1))));",
    predict: "picks the region the plane's equation puts on the kept side",
  },
  {
    name: "solidSide/sample-order-ignored",
    file: "src/nurbs/solidSide.ts",
    // ⚠⚠ SURVIVED its first pass. The tracer marches the cut cone one way only,
    // so the sign the sample order supplies was never exercised — and without
    // it the double cone's genuine straddle becomes a confident answer.
    find: "  const t = v3(raw.x * chosen, raw.y * chosen, raw.z * chosen);",
    with: "  const t = v3(raw.x, raw.y, raw.z);",
    predict: "unmoved by reversing the order of the samples",
  },
  {
    name: "solidSide/straddle-accepted",
    file: "src/nurbs/solidSide.ts",
    find: "      return refuse(\"geometry.refuse.cutRegionStraddles\", {",
    with: "      if (false) return refuse(\"geometry.refuse.cutRegionStraddles\", {",
    predict: "refuses a region that is on both sides",
  },
  {
    name: "solidSide/tangency-floor-removed",
    file: "src/nurbs/solidSide.ts",
    find: "  if (!(worst > Number.EPSILON * 8)) {",
    with: "  if (worst < 0) {",
    predict: "refuses a cutter that grazes",
  },
  {
    name: "solidSide/opposition-unchecked",
    file: "src/nurbs/solidSide.ts",
    find: "  if (sigma[0] === 0 || sigma[1] === 0 || sigma[0] === sigma[1]) {",
    with: "  if (false) {",
    predict: "refuses loops that did not come from this cut",
  },
  {
    name: "solidSide/pick-inverted",
    file: "src/nurbs/solidSide.ts",
    find: "  const solid = inside[0] ? 0 : 1;",
    with: "  const solid = inside[0] ? 1 : 0;",
    predict: "retained-point pick lands in the region the normals chose",
  },
  {
    name: "solidSide/pick-boundary-accepted",
    file: "src/nurbs/solidSide.ts",
    find: "  if (sides[0] === \"on\" || sides[1] === \"on\") {",
    with: "  if (false) {",
    predict: "pick that lies ON the cut",
  },
  {
    name: "solidSide/table-subtract-role-ignored",
    file: "src/nurbs/solidSide.ts",
    find: "intent.op === \"unite\" ? true : intent.op === \"intersect\" ? false : intent.role === \"minuend\";",
    with: "intent.op === \"unite\" ? true : intent.op === \"intersect\" ? false : true;",
    predict: "in all eight rows",
  },
  {
    name: "solidSide/table-sense-ignored",
    file: "src/nurbs/solidSide.ts",
    find: "const positive = intent.sense === \"outward\" ? outsideSurvives : !outsideSurvives;",
    with: "const positive = outsideSurvives;",
    predict: "flips every row",
  },
  {
    name: "solidSide/transversality-only-first-sample",
    file: "src/nurbs/solidSide.ts",
    // ⚠⚠ SURVIVED its first pass. The cut cone's first sample is 0.800 and its
    // worst is 0.800 — they differ by 1e-13, so no assertion on the cut itself
    // could tell a one-sample scan from a full one. The test that kills it runs
    // on a SLICE beginning at the most transverse sample, where the gap is 0.2.
    find: "  for (let i = 0; i < curve.length; i++) {\n    const frame = frameAt(patch, cutter, curve[i], tol);",
    with: "  for (let i = 0; i < 1; i++) {\n    const frame = frameAt(patch, cutter, curve[i], tol);",
    predict: "scans the whole cut for its worst",
  },

  /**
   * ══ T5's intersection machinery ═══════════════════════════════════════════
   *
   * ⚠⚠ **Four mutation SURVIVORS are cited as reasons to keep code** — the
   * redundant pivot guards, `solve3`'s partial pivoting, the sagitta
   * subdivision, `stepFrom`'s degeneracy branch — and every one of them was a
   * hand edit somebody made, ran and reverted. A survivor that no harness
   * re-runs cannot go red when the argument for it expires. These are the
   * entries that make it re-runnable.
   *
   * ⚠ So the block below deliberately contains mutants **expected to survive**,
   * and they are not failures. Each is named `…-expected-survivor` where the
   * argument predicts it; a run says which of the four causes — weak test,
   * wrong design, unreachable code, redundant second guard — applies.
   */

  // ── src/nurbs/shell.ts — slice 4, which is combinatorial ─────────────────
  {
    name: "shell/two-corner-face-allowed",
    file: "src/nurbs/shell.ts",
    find: "    if (loop.length < 3) {",
    with: "    if (loop.length < 2) {",
    predict: "refuses a face with too few corners",
  },
  {
    name: "shell/negative-vertex-index-allowed",
    file: "src/nurbs/shell.ts",
    find: "      if (!Number.isInteger(v) || v < 0 || v >= vertices.length) {",
    with: "      if (!Number.isInteger(v) || v >= vertices.length) {",
    predict: "refuses a vertex index that does not exist",
  },
  {
    name: "shell/repeated-corner-tolerated",
    file: "src/nurbs/shell.ts",
    find: "    if (new Set(loop).size !== loop.length) {",
    with: "    if (false && new Set(loop).size !== loop.length) {",
    predict: "refuses a face with too few corners",
  },
  {
    name: "shell/edge-used-once-accepted",
    file: "src/nurbs/shell.ts",
    find: "    if (uses !== 2) {",
    with: "    if (uses > 2) {",
    predict: "refuses an open sheet",
  },
  {
    // ⚠ The subtle one: flipping one face leaves every edge used exactly twice.
    // Only the DIRECTION check separates a solid from a shell whose normals
    // disagree, and `shellVolume`'s sign is what it protects.
    name: "shell/faces-may-disagree-about-out",
    file: "src/nurbs/shell.ts",
    find: "    if (entry.forward !== 1 || entry.backward !== 1) {",
    with: "    if (false && (entry.forward !== 1 || entry.backward !== 1)) {",
    predict: "refuses a shell with one face flipped",
  },
  {
    name: "shell/edge-key-keeps-its-direction",
    file: "src/nurbs/shell.ts",
    find: "const undirected = (a: number, b: number): string => (a < b ? `${a}:${b}` : `${b}:${a}`);",
    with: "const undirected = (a: number, b: number): string => (a < b ? `${a}:${b}` : `${a}:${b}`);",
    predict: "gives χ = 2 and genus 0 for a cube",
  },
  {
    // The live wrong answer of 2026-09-06: a torus came back at genus −56.5
    // because `V` counted positions no face mentions.
    name: "shell/euler-counts-stored-vertices",
    file: "src/nurbs/shell.ts",
    find: "  const V = used.size;",
    with: "  const V = vertices.length;",
    predict: "reports the slack rather than hiding or refusing it",
  },
  {
    name: "shell/unreferenced-always-zero",
    file: "src/nurbs/shell.ts",
    find: "    unreferenced: vertices.length - V,",
    with: "    unreferenced: 0,",
    predict: "reports the slack rather than hiding or refusing it",
  },
  {
    name: "shell/genus-not-halved",
    file: "src/nurbs/shell.ts",
    find: "    genus: (2 - euler) / 2,",
    with: "    genus: 2 - euler,",
    predict: "gives χ = 0 and genus 1 for a torus",
  },
  {
    name: "shell/no-faces-accepted",
    file: "src/nurbs/shell.ts",
    find: "  if (faces.length === 0) {",
    with: "  if (false) {",
    predict: "refuses a shell with no faces at all",
  },
  {
    /**
     * ⚠⚠ **The SIGNED invariant.** A winding bug shipped in this repository
     * because every area measure was `|u × v| / 2` and could not see
     * orientation. `shellVolume` is deliberately not wrapped in `Math.abs`, and
     * this is the mutant that asks whether anything would notice if it were.
     */
    name: "shell/volume-loses-its-sign",
    file: "src/nurbs/shell.ts",
    find: "      total += dot(a, cross(b, c)) / 6;",
    with: "      total += Math.abs(dot(a, cross(b, c))) / 6;",
    predict: "returns a negated volume for a shell wound inside out",
  },
  {
    // The fan, in `shellArea` — anchored on its own body so it cannot match
    // `shellVolume`'s identically-shaped loop above.
    name: "shell/area-fan-drops-a-triangle",
    file: "src/nurbs/shell.ts",
    find: "      const ab = sub(s.vertices[loop[i]], a);",
    with: "      const ab = sub(s.vertices[loop[0]], a);",
    predict: "gives 6s² for the cube's area",
  },

  // ── src/nurbs/trimLoops.ts — the two regions a cut makes ─────────────────
  {
    /**
     * ⚠⚠ The exactness `trimLoops.ts` calls *"not an optimisation"*, mutated at
     * a size the fixture can see. Its companion below is the same mutant one
     * thousand times finer, and the pair measures **how far the pin reaches**
     * rather than only whether it exists.
     */
    name: "trimLoops/side-takes-a-tolerance",
    file: "src/nurbs/trimLoops.ts",
    find: "  if (p.y === r.vHi && p.x >= r.uLo && p.x <= r.uHi) return \"vHi\";",
    with: "  if (Math.abs(p.y - r.vHi) <= 1e-6 && p.x >= r.uLo && p.x <= r.uHi) return \"vHi\";",
    predict: "an end NEARLY on the boundary is refused",
  },
  {
    name: "trimLoops/side-takes-a-tiny-tolerance",
    file: "src/nurbs/trimLoops.ts",
    find: "  if (p.x === r.uHi && p.y >= r.vLo && p.y <= r.vHi) return \"uHi\";",
    with: "  if (Math.abs(p.x - r.uHi) <= 1e-12 && p.y >= r.vLo && p.y <= r.vHi) return \"uHi\";",
    predict: "an end NEARLY on the boundary is refused",
  },
  {
    name: "trimLoops/side-ignores-the-span",
    file: "src/nurbs/trimLoops.ts",
    find: "  if (p.y === r.vLo && p.x >= r.uLo && p.x <= r.uHi) return \"vLo\";",
    with: "  if (p.y === r.vLo) return \"vLo\";",
    predict: "a curve that does not reach the boundary is refused",
  },
  {
    name: "trimLoops/corner-at-an-end-emitted-twice",
    file: "src/nurbs/trimLoops.ts",
    find: "    if (along > 0 && along < span) corners.push({ along, at: pointAtPerimeter(c, r) });",
    with: "    if (along >= 0 && along < span) corners.push({ along, at: pointAtPerimeter(c, r) });",
    predict: "the long way round crosses four corners and the short way none",
  },
  {
    name: "trimLoops/walk-runs-the-other-way",
    file: "src/nurbs/trimLoops.ts",
    find: "  const span = (s1 - s0 + perimeter) % perimeter;",
    with: "  const span = (s0 - s1 + perimeter) % perimeter;",
    predict: "the two regions' areas sum to the domain rectangle",
  },
  {
    name: "trimLoops/both-loops-walk-the-same-way",
    file: "src/nurbs/trimLoops.ts",
    find: "  const loopB: Loop = { edges: [...backward, ...boundaryWalk(start, end, r)] };",
    with: "  const loopB: Loop = { edges: [...backward, ...boundaryWalk(end, start, r)] };",
    predict: "each loop closes exactly, end to start",
  },
  {
    name: "trimLoops/second-loop-not-reversed",
    file: "src/nurbs/trimLoops.ts",
    find: "  const backward = polyline([...curve].reverse());",
    with: "  const backward = polyline([...curve]);",
    predict: "each loop closes exactly, end to start",
  },
  {
    name: "trimLoops/only-the-start-need-reach-the-boundary",
    file: "src/nurbs/trimLoops.ts",
    find: "  if (sideOf(start, r) === null || sideOf(end, r) === null) {",
    with: "  if (sideOf(start, r) === null) {",
    predict: "a curve that does not reach the boundary is refused",
  },
  {
    name: "trimLoops/one-point-curve-allowed",
    file: "src/nurbs/trimLoops.ts",
    find: "  if (curve.length < 2) {",
    with: "  if (curve.length < 1) {",
    predict: "fewer than two points is refused",
  },

  // ── src/nurbs/pairEnds.ts — which ends share a vertex ────────────────────
  {
    /**
     * ⚠ `pairEnds.ts` declares this a survivor in prose: *"dropping the model
     * scale entirely … lands between 6.35e-11 and 3.33e-5, so no fixture
     * separates them."* Registered so the claim can go red.
     */
    name: "pairEnds/agreement-drops-the-model-scale-expected-survivor",
    file: "src/nurbs/pairEnds.ts",
    find: "  const agreement = scale * AGREEMENT_RELATIVE;",
    with: "  const agreement = AGREEMENT_RELATIVE;",
    predict: "keeps branch points distinct when the model dwarfs their separation",
  },
  {
    // The other survivor the same comment declares: `EPSILON^(1/2)` instead of
    // `EPSILON^(2/3)`, which is 1.5e-8 against 3.7e-11 — still inside the valley.
    name: "pairEnds/agreement-exponent-one-half-expected-survivor",
    file: "src/nurbs/pairEnds.ts",
    find: "const AGREEMENT_RELATIVE = 64 * Number.EPSILON ** (2 / 3);",
    with: "const AGREEMENT_RELATIVE = 64 * Number.EPSILON ** (1 / 2);",
    predict: "keeps two vertices 1e-4 apart distinct",
  },
  {
    // The upper side of the valley, which the two survivors above do not reach:
    // 1e9 × EPSILON^(2/3) is 3.7e-2, well past the 3.33e-5 separation of two
    // genuinely distinct vertices.
    name: "pairEnds/agreement-wide-enough-to-weld",
    file: "src/nurbs/pairEnds.ts",
    find: "const AGREEMENT_RELATIVE = 64 * Number.EPSILON ** (2 / 3);",
    with: "const AGREEMENT_RELATIVE = 1e9 * Number.EPSILON ** (2 / 3);",
    predict: "keeps two vertices 1e-4 apart distinct",
  },
  {
    /**
     * ⚠⚠ The hazard, stated by `pairEnds.ts` itself: solving every end
     * regardless is unsafe because Newton crosses from `x = +1.632` to a branch
     * point at `x = −3`, handing an end a vertex from the far side of the body.
     */
    name: "pairEnds/every-end-handed-to-the-solver",
    file: "src/nurbs/pairEnds.ts",
    find: "      if (!nearlyTangent(geometry)) {",
    with: "      if (false && !nearlyTangent(geometry)) {",
    predict: "reports patch-boundary ends as loose, naming the cause",
  },
  {
    name: "pairEnds/closed-curves-give-up-their-ends",
    file: "src/nurbs/pairEnds.ts",
    find: "    if (curve.closed) continue;",
    with: "    if (false && curve.closed) continue;",
    predict: "reports ends it cannot place, with the reason",
  },
  {
    name: "pairEnds/both-ends-read-from-the-front",
    file: "src/nurbs/pairEnds.ts",
    find: "        at: curve.points[curve.points.length - 1],",
    with: "        at: curve.points[0],",
    predict: "records which ends met at each vertex, and more than one did",
  },
  {
    name: "pairEnds/zero-model-scale-accepted",
    file: "src/nurbs/pairEnds.ts",
    find: "  if (!(scale > 0)) {",
    with: "  if (scale < 0) {",
    predict: "refuses an empty set of curves rather than returning no vertices",
  },

  // ── src/nurbs/adjoin.ts — where a curve that ran out of surface goes ─────
  {
    /**
     * ⚠⚠ `adjoin.ts` argues at length that `!(d <= tol)` rather than `d > tol`
     * is what makes a non-finite point match nothing **by construction** rather
     * than by a separate guard. This is that argument, mutated.
     */
    name: "adjoin/nan-point-matches-every-edge",
    file: "src/nurbs/adjoin.ts",
    find: "      if (!(near.deviation <= tol.modelling)) continue;",
    with: "      if (near.deviation > tol.modelling) continue;",
    predict: "a non-finite point matches nothing rather than everything",
  },
  {
    name: "adjoin/origin-patch-is-a-continuation",
    file: "src/nurbs/adjoin.ts",
    find: "  const candidates = edges.value.filter((e) => e.patch !== from.patch);",
    with: "  const candidates = edges.value.filter((e) => e.patch !== -1);",
    predict: "it does not continue back onto the patch it came from",
  },
  {
    name: "adjoin/ambiguity-resolved-by-taking-the-first",
    file: "src/nurbs/adjoin.ts",
    find: "  if (candidates.length > 1) return ok({ kind: \"ambiguous\", candidates });",
    with: "  if (false) return ok({ kind: \"ambiguous\", candidates });",
    predict: "more than one candidate is reported as ambiguous",
  },
  {
    // The orientation correction `adjoin.ts` measured the need for: the join
    // sat 3.16e-12 from the LAST point and 6.219 from the first, and which end
    // it lands on is not predictable.
    name: "adjoin/continuation-oriented-backwards",
    file: "src/nurbs/adjoin.ts",
    find: "    points: forward ? points : [...points].reverse(),",
    with: "    points: forward ? [...points].reverse() : points,",
    predict: "it continues onto the upper patch, oriented from the join",
  },
  {
    // "Return the first candidate instead of the best": `d > best` never holds
    // against an initial `Infinity`, so the scan keeps `t = 0` and the ternary
    // refines inside a bracket at the wrong end of the edge.
    name: "adjoin/nearest-on-edge-takes-the-first-sample",
    file: "src/nurbs/adjoin.ts",
    find: "    if (d < best) {",
    with: "    if (d > best) {",
    predict: "a loose end is resolved onto the adjoining patch's rim",
  },
  {
    name: "adjoin/one-sample-per-control-point",
    file: "src/nurbs/adjoin.ts",
    find: "const SAMPLES_PER_CONTROL = 12;",
    with: "const SAMPLES_PER_CONTROL = 1;",
    predict: "a loose end is resolved onto the adjoining patch's rim",
  },
  {
    name: "adjoin/no-patches-is-an-empty-answer",
    file: "src/nurbs/adjoin.ts",
    find: "  if (patches.length === 0) {",
    with: "  if (false) {",
    predict: "no patches is a refusal, not an empty answer",
  },

  // ── src/nurbs/intersect3.ts — the atom of every intersection ─────────────
  {
    /**
     * ⚠⚠ The recorded argument: mutating that return to `if (false)`
     * **survives anyway**, as does deleting the `Number.isFinite` backstop. Not
     * a fixture gap: the singular solve then yields NaN, the backstop catches
     * it, and the caller gets the same refusal key. Both halves are here, separately —
     * and TOGETHER below, which is the edit that can tell a redundant pair from
     * an untested one.
     */
    name: "intersect3/solve3-zero-pivot-accepted-expected-survivor",
    file: "src/nurbs/intersect3.ts",
    find: "    if (!(Math.abs(m[best][c]) > 0)) return null;",
    with: "    if (false) return null;",
    predict: "refuses for parallel planes, which never meet",
  },
  {
    name: "intersect3/finite-backstop-removed-expected-survivor",
    file: "src/nurbs/intersect3.ts",
    find: "    if (!Number.isFinite(stepSize) || stepSize > 1e8 * (gap / scale + 1)) {",
    with: "    if (stepSize > 1e8 * (gap / scale + 1)) {",
    predict: "refuses for parallel planes, which never meet",
  },
  {
    /**
     * ⚠⚠⚠ **THE PAIR.** Neither guard above dies alone, and the recorded
     * explanation is that each catches what the other would have. If that is
     * true this dies; if it survives, the case is untested and the two
     * survivors above were one gap reported twice.
     */
    name: "intersect3/both-singular-guards-removed",
    file: "src/nurbs/intersect3.ts",
    find: [
      "    if (!(Math.abs(m[best][c]) > 0)) return null;",
      "    if (!Number.isFinite(stepSize) || stepSize > 1e8 * (gap / scale + 1)) {",
    ],
    with: [
      "    if (false) return null;",
      "    if (stepSize > 1e8 * (gap / scale + 1)) {",
    ],
    predict: "refuses for parallel planes, which never meet",
  },
  {
    /**
     * ⚠ Removing partial pivoting from `solve3` was recorded as surviving
     * every test in the tier. Two explanations were produced for it and both were
     * wrong; the measured answer is that this geometry's `JJᵀ` never needs it.
     */
    name: "intersect3/solve3-without-partial-pivoting-expected-survivor",
    file: "src/nurbs/intersect3.ts",
    find: "    for (let r = c + 1; r < 3; r++) if (Math.abs(m[r][c]) > Math.abs(m[best][c])) best = r;",
    with: "    for (let r = c + 1; r < 3; r++) if (false) best = r;",
    predict: "refuses for coincident planes, where every point is a solution",
  },
  {
    /**
     * ⚠ The bound is raised out of reach rather than deleted, and that is not
     * cosmetic: writing `if (!Number.isFinite(stepSize))` leaves `scale`
     * unread, `noUnusedLocals` rejects the file, and the mutant is reported
     * KILLED by a **type error** rather than by a test. That shape accounted
     * for four of one agent's kills in this repository on 2026-09-18, and a
     * pre-flight caught this one.
     */
    name: "intersect3/relative-step-check-removed",
    file: "src/nurbs/intersect3.ts",
    find: "    if (!Number.isFinite(stepSize) || stepSize > 1e8 * (gap / scale + 1)) {",
    with: "    if (!Number.isFinite(stepSize) || stepSize > Number.POSITIVE_INFINITY * (gap / scale + 1)) {",
    predict: "refuses rather than inventing a crossing, at every scale of miss",
  },
  {
    // The clamp measured into existence: a traced sphere–sphere circle came
    // back with `u1 = −0.002609` on a domain of `[0, 4]`, evaluated by
    // extrapolation rather than on the surface.
    name: "intersect3/guess-not-clamped-before-the-loop",
    file: "src/nurbs/intersect3.ts",
    find:
      "  let u1 = clamp(start.u1, d1.u[0], d1.u[1]);\n" +
      "  let v1 = clamp(start.v1, d1.v[0], d1.v[1]);\n" +
      "  let u2 = clamp(start.u2, d2.u[0], d2.u[1]);\n" +
      "  let v2 = clamp(start.v2, d2.v[0], d2.v[1]);",
    with:
      "  let u1 = start.u1;\n" +
      "  let v1 = start.v1;\n" +
      "  let u2 = start.u2;\n" +
      "  let v2 = start.v2;",
    predict: "keeps every parameter inside both surfaces' domains",
  },
  {
    // The tolerance is in MODEL space and it is `modelling`, not the looser
    // `tessellation` — a crossing is a statement about the SAME point.
    name: "intersect3/converges-to-the-tessellation-tolerance",
    file: "src/nurbs/intersect3.ts",
    find: "    if (gap <= tol.modelling) {",
    with: "    if (gap <= tol.tessellation) {",
    predict: "lands on both surfaces to machine precision",
  },

  // ── src/nurbs/branchPoint.ts — solving the vertex, not guessing it ───────
  {
    name: "branchPoint/separation-is-one",
    file: "src/nurbs/branchPoint.ts",
    find: "const SEPARATION = 10;",
    with: "const SEPARATION = 1;",
    predict: "separates every solvable end from every unsolvable one",
  },
  {
    // `normalsAlignAt`'s first half, loosened to accept anything up to a right
    // angle — a sine cannot exceed 1.
    name: "branchPoint/alignment-bound-accepts-perpendicular",
    file: "src/nurbs/branchPoint.ts",
    find: "  if (!(d.normalAlignment <= Math.sqrt(Number.EPSILON))) return false;",
    with: "  if (!(d.normalAlignment <= 1)) return false;",
    predict: "REJECTS the impostor when handed it directly",
  },
  {
    /**
     * ⚠⚠ The remedy of 2026-09-18: at a sphere's south pole one ULP off, the
     * reported `sin θ` is 3.4e-12 against a TRUE `sin θ` of **1**. The old
     * `scale > 0` guard let it through; `frameOutranksAlignment` is what
     * refuses it.
     */
    name: "branchPoint/frame-rank-check-removed",
    file: "src/nurbs/branchPoint.ts",
    find: "  return frameOutranksAlignment(d);",
    with: "  return d !== null;",
    predict: "normalsAlignAt REFUSES a point whose true normals are perpendicular",
  },
  {
    // "The WORSE of the two surfaces" — taking the better one instead.
    name: "branchPoint/frame-collapse-takes-the-better-surface",
    file: "src/nurbs/branchPoint.ts",
    find: "    frameCollapse: Math.min(frameRatio(a.du, a.dv), frameRatio(b.du, b.dv)),",
    with: "    frameCollapse: Math.max(frameRatio(a.du, a.dv), frameRatio(b.du, b.dv)),",
    predict: "frameOutranksAlignment rejects the pole impostor",
  },
  {
    name: "branchPoint/normal-alignment-unnormalised",
    file: "src/nurbs/branchPoint.ts",
    find: "    normalAlignment: scale > 0 ? length(cross(n1, n2)) / scale : Number.NaN,",
    with: "    normalAlignment: scale > 0 ? length(cross(n1, n2)) : Number.NaN,",
    predict: "identifies each case by which ratio is smaller",
  },
  {
    // The first version's mixed-unit stop: three distances and one sine summed
    // and compared to one tolerance. Here the sine criterion is simply removed.
    name: "branchPoint/alignment-criterion-dropped-from-the-stop",
    file: "src/nurbs/branchPoint.ts",
    find: "    if (gap <= tol.modelling && Math.abs(g[3]) <= Math.sqrt(Number.EPSILON)) {",
    with: "    if (gap <= tol.modelling && Math.abs(g[3]) <= 1) {",
    predict: "lands on (±r, 0, 0) from a traced end, at every radius",
  },
  {
    /**
     * ⚠⚠ The bug this file records: a COORDINATE component rather than the
     * cross product's own starting direction "converged" in 5 steps to a point
     * with its two normals 66° apart.
     */
    name: "branchPoint/reference-is-a-coordinate-axis",
    file: "src/nurbs/branchPoint.ts",
    find: "    return { x: c.x / len, y: c.y / len, z: c.z / len };",
    with: "    return { x: 1, y: 0, z: 0 };",
    predict: "lands on (±r, 0, 0) from a traced end, at every radius",
  },
  {
    name: "branchPoint/jacobian-stepped-at-epsilon",
    file: "src/nurbs/branchPoint.ts",
    find: "      const h = Math.max(Math.abs(p[j]), 1) * Math.cbrt(Number.EPSILON);",
    with: "      const h = Math.max(Math.abs(p[j]), 1) * Number.EPSILON;",
    predict: "lands on (±r, 0, 0) from a traced end, at every radius",
  },
  {
    /**
     * ⚠ A candidate redundant pair, mutated alone first: an aligned guess makes
     * `reference` null, and dropping this guard leaves `NaN` in the reference,
     * which `G` propagates into every residual and the finite check below
     * refuses with the SAME key and the same step count.
     */
    name: "branchPoint/degenerate-reference-accepted",
    file: "src/nurbs/branchPoint.ts",
    find: "    if (!(len > 0)) return null;",
    with: "    if (false) return null;",
    predict: "refuses where there is no branch point to find",
  },
  {
    // And the pair: neither the pre-check nor the finite backstop.
    name: "branchPoint/degenerate-reference-and-its-backstop",
    file: "src/nurbs/branchPoint.ts",
    find: ["    if (!(len > 0)) return null;", "    if (!g.every(Number.isFinite)) {"],
    with: ["    if (false) return null;", "    if (false) {"],
    predict: "refuses where there is no branch point to find",
  },
  {
    /**
     * ⚠⚠⚠ **A PAIR that survives together is not automatically a gap — ask
     * whether there is a THIRD.**
     *
     * Registering the pair above was supposed to tell "redundant" from
     * "untested", the way it does in `intersect3.ts`, where neither singular
     * guard dies alone and the two die together. Here the pair survived too,
     * which reads as a hole — and a fixture written for the hole
     * (`test/nurbs/t5MutationGaps.test.ts`, exactly parallel planes) still did
     * not kill it.
     *
     * ⚠ The reason is a third copy of the same check. `G` is evaluated twice
     * per step: once for the residual, whose finite test is the second edit
     * above, and once per column of the numeric Jacobian, whose finite test is
     * this one. A NaN reference reaches both, so removing any two leaves the
     * remaining one to refuse with the SAME key at the SAME step. **Three
     * guards, and the mutant has to take all three before the behaviour moves.**
     *
     * ⚠ So the honest reading of the pair is not "unpinned" — it is that the
     * arity of the redundancy was two when I guessed, and three when measured.
     */
    name: "branchPoint/degenerate-reference-and-both-backstops",
    file: "src/nurbs/branchPoint.ts",
    find: [
      "    if (!(len > 0)) return null;",
      "    if (!g.every(Number.isFinite)) {",
      "      if (!g2.every(Number.isFinite)) {",
    ],
    with: ["    if (false) return null;", "    if (false) {", "      if (false) {"],
    predict: "refuses a start where the normals are EXACTLY parallel",
  },
  {
    /**
     * ⚠⚠⚠ **FOUR guards, and the fourth is the one that actually fires.**
     *
     * The triple above still survived, and the remaining trap is `solve4`'s
     * own pivot check. Traced by hand on two exactly parallel planes with the
     * first three disabled: `reference` is `0/0` so it is a NaN vector, `G`
     * puts NaN in the fourth residual, the numeric Jacobian's fourth ROW is
     * `(NaN − NaN)/h` — all NaN — and elimination carries it into a pivot.
     * `!(Math.abs(pivot) > 0)` is the form that catches NaN as well as zero, so
     * `solve4` returns null and the caller refuses `branchPointDegenerate`
     * with the same key and the same step count as the guard four levels up.
     *
     * ⚠⚠ **That is why every smaller combination survived, and it is a
     * different finding from "untested".** `branchPoint/solve4-zero-pivot-
     * accepted` survives alone for the mirror-image reason. The case is not
     * unreachable and the tests are not silent about it — the OUTPUT is
     * genuinely invariant under removing any three of the four, so no test
     * observing the public result can distinguish them. That is a limit of the
     * instrument, stated where it can be re-measured rather than argued.
     *
     * ⚠ It is observable at all only because `t5MutationGaps.test.ts` supplies
     * the exactly-parallel-plane fixture; before it, nothing in the suite gave
     * this branch a non-finite reference to trap.
     */
    name: "branchPoint/degenerate-reference-and-all-three-backstops",
    file: "src/nurbs/branchPoint.ts",
    find: [
      "    if (!(len > 0)) return null;",
      "    if (!g.every(Number.isFinite)) {",
      "      if (!g2.every(Number.isFinite)) {",
      "    if (!(Math.abs(m[best][c]) > 0)) return null;",
    ],
    with: [
      "    if (false) return null;",
      "    if (false) {",
      "      if (false) {",
      "    if (false) return null;",
    ],
    predict: "refuses a start where the normals are EXACTLY parallel",
  },
  {
    name: "branchPoint/solve4-zero-pivot-accepted",
    file: "src/nurbs/branchPoint.ts",
    find: "    if (!(Math.abs(m[best][c]) > 0)) return null;",
    with: "    if (false) return null;",
    predict: "refuses where there is no branch point to find",
  },

  // ── src/nurbs/traceCrossing.ts — marching the curve ──────────────────────
  {
    /**
     * ⚠ Disabling the sagitta subdivision was recorded as surviving every
     * test; instrumented, it fires once in 8,450 steps. Kept because the curve that
     * needs it is the one nobody has traced yet — which is an argument with a
     * shelf life, and this is what gives it one.
     */
    name: "traceCrossing/sagitta-subdivision-disabled-expected-survivor",
    file: "src/nurbs/traceCrossing.ts",
    find: "      if (sag > tol.tessellation) {",
    with: "      if (false && sag > tol.tessellation) {",
    predict: "keeps the sagitta inside the tessellation tolerance it was given",
  },
  {
    /**
     * ⚠ The second recorded survivor here is `stepFrom`'s own degeneracy
     * branch: to take it the march would have to be standing ON a degeneracy,
     * and the pre-loop direction check and the tangent-flip test between them
     * prevent that. Mutated to a DIFFERENT stop rather than to
     * none, so it still compiles and the question stays "does anything read
     * this cause".
     */
    name: "traceCrossing/step-degeneracy-reported-as-crossing-lost-expected-survivor",
    file: "src/nurbs/traceCrossing.ts",
    find: "    if (t === null) return { stop: \"degeneracy\" };",
    with: "    if (t === null) return { stop: \"crossingLost\" };",
    predict: "distinguishes the fragment from the real curve by why each stopped",
  },
  {
    // The branch-switch guard: where two ellipses cross, the march must not
    // hop onto the other one.
    name: "traceCrossing/tangent-flip-not-detected",
    file: "src/nurbs/traceCrossing.ts",
    find: "      if (tHere === null || tFar === null || dot(tHere, tFar) <= 0) {",
    with: "      if (tHere === null || tFar === null) {",
    predict: "never switches branch at the point where the two ellipses cross",
  },
  {
    /**
     * ⚠⚠ `crossingNear` CLAMPS, so a parameter at the edge is bit-exactly ON
     * the bound. A strict comparison therefore never fires and the march runs
     * until the point budget stops it.
     */
    name: "traceCrossing/edge-test-is-strict",
    file: "src/nurbs/traceCrossing.ts",
    find: "    const e = (x: number, lo: number, hi: number): boolean => x <= lo || x >= hi;",
    with: "    const e = (x: number, lo: number, hi: number): boolean => x < lo || x > hi;",
    predict: "comes back as one meridian, stopped at each pole, and flagged open",
  },
  {
    name: "traceCrossing/closure-checked-from-the-first-step",
    file: "src/nurbs/traceCrossing.ts",
    find: "      if (pts.length > 2 && distanceToSegment(start.point, here.point, far.point) <= tol.tessellation) {",
    with: "      if (pts.length > 0 && distanceToSegment(start.point, here.point, far.point) <= tol.tessellation) {",
    predict: "has the length of the circle it is approximating",
  },
  {
    name: "traceCrossing/step-grows-unconditionally",
    file: "src/nurbs/traceCrossing.ts",
    find: "      if (sag < tol.tessellation / 8) h *= 2;",
    with: "      h *= 2;",
    predict: "keeps the sagitta inside the tessellation tolerance it was given",
  },
  {
    /**
     * ⚠⚠ The exclusion that stops a curve ending on a collapsed iso-line being
     * called closed: both ends are AT the pole, so they coincide, and a
     * distance test alone would report a meridian as a loop.
     */
    name: "traceCrossing/collapse-end-may-close-the-curve",
    file: "src/nurbs/traceCrossing.ts",
    find: "  const onCollapse = backward.stop === \"degenerateBound\" || forward.stop === \"degenerateBound\";",
    with: "  const onCollapse = backward.stop === \"closed\" && forward.stop === \"closed\";",
    predict: "never reports a `closed` end on an open curve, anywhere",
  },
  {
    name: "traceCrossing/stalled-curve-returned",
    file: "src/nurbs/traceCrossing.ts",
    find: "  if (extentOf(points) <= tol.tessellation) {",
    with: "  if (false) {",
    predict: "refuses to invent a curve through",
  },
  {
    // The tangent's magnitude floor: a cross product of two nearly parallel
    // normals is noise pointing somewhere arbitrary.
    name: "traceCrossing/tangent-magnitude-floor-removed",
    file: "src/nurbs/traceCrossing.ts",
    find: "    if (!(scale > 0) || !(len > scale * Number.EPSILON * 8)) return null;",
    with: "    if (!(scale > 0)) return null;",
    predict: "refuses to invent a curve through",
  },
  {
    name: "traceCrossing/collapse-sign-test-inverted",
    file: "src/nurbs/traceCrossing.ts",
    find: "      if (!((k.bound.at - at) * (at - was) > 0)) continue;",
    with: "      if (!((k.bound.at - at) * (at - was) < 0)) continue;",
    predict: "the shortfall is EXACTLY zero at four tolerances",
  },
  {
    /**
     * ⚠ `budget < 0` rather than `false`, for the same reason the relative step
     * check above is raised rather than deleted: `false` leaves `budget`
     * unread and `noUnusedLocals` turns the mutant into a compile error wearing
     * a kill's clothes. A distance is never negative, so this disables the
     * guard and reads as what it is.
     */
    name: "traceCrossing/collapse-continuity-guard-removed",
    file: "src/nurbs/traceCrossing.ts",
    find: "      if (!(dist(here.point, k.bound.point) <= budget)) continue;",
    with: "      if (budget < 0) continue;",
    predict: "the shortfall is EXACTLY zero at four tolerances",
  },
  {
    name: "traceCrossing/collapse-gap-unchecked",
    file: "src/nurbs/traceCrossing.ts",
    find: "      if (!(gap <= tol.modelling)) continue;",
    with: "      if (false) continue;",
    predict: "refuses to call a constant end row a pole when the bound is not isolated",
  },
];

const filter = process.argv[2];
const selected = filter ? MUTANTS.filter((m) => m.name.includes(filter)) : MUTANTS;
if (selected.length === 0) {
  console.error(`no mutant matches "${filter}"`);
  process.exit(1);
}

/**
 * ⚠⚠⚠ **Tests that measure the REPOSITORY rather than the geometry, and which
 * must not be read as evidence about a mutant.**
 *
 * A test that asserts a figure about the repository itself — a bundle size, a
 * digest of the source, anything that *asserts the repository has not changed*
 * — fails for every mutant by construction, because a mutation is a change to
 * the repository. It moves that number by nothing to do with what the edit
 * MEANS.
 *
 * ⚠⚠ That is not a harmless extra failure. It is the difference between
 * SURVIVED and MISDIRECTED, and **SURVIVED is the verdict this whole tool
 * exists to produce** — four survivors are cited as reasons to keep code. A
 * gate that converts every survivor into a misdirected kill hides precisely the
 * finding being looked for, and it does it silently, because MISDIRECTED looks
 * like a result rather than like noise.
 *
 * ⚠ So these are excluded from the VERDICT and **not** from the baseline: the
 * suite must still be entirely green before a mutant is applied, because a
 * figure that is already wrong is a real problem with the repository. What
 * changes is only what counts as this mutant's doing.
 *
 * ⚠ Matched on the test's own title, and reported separately rather than
 * dropped, so a run always says how many it set aside. The suite has no such
 * test today, so the list is empty; a test of that shape added later belongs
 * here, by title.
 */
const SELF_REPORT = [];

/**
 * One mutant's edits, as a list, whether it declared one or several.
 *
 * ⚠ The length check is here rather than at the use site because two lists of
 * the same length is exactly the shape that goes wrong silently: a `with` one
 * entry short would leave the last edit replacing a line with `undefined`,
 * which parses as an identifier and reports SURVIVED.
 */
const editsOf = (m) => {
  if (!Array.isArray(m.find)) {
    if (Array.isArray(m.with)) throw new Error(`${m.name}: "with" is an array but "find" is not`);
    return [{ find: m.find, with: m.with }];
  }
  if (!Array.isArray(m.with) || m.with.length !== m.find.length) {
    throw new Error(
      `${m.name}: find has ${m.find.length} edit(s) and with has ` +
        `${Array.isArray(m.with) ? m.with.length : "a single string"}`,
    );
  }
  return m.find.map((find, i) => ({ find, with: m.with[i] }));
};

/**
 * How long one mutated run of the suite may take before it is called hung.
 *
 * ⚠⚠ **A mutant can hang the suite, and a hang is not a survivor.** Vitest's
 * per-test timeout cannot interrupt SYNCHRONOUS code — it fires from the event
 * loop, and a blocked event loop never reaches it. A mutant that makes
 * `samples()` return a hundred thousand points, handed to a consumer whose
 * intersection is quadratic in sample count, is ten billion segment-pair tests
 * inside one synchronous call.
 *
 * This happened: a full pass sat for thirty-one minutes with no progress, and
 * without a deadline the only signal was that nothing was happening. Four
 * minutes is about twenty times the clean run.
 */
const RUN_TIMEOUT_MS = 4 * 60 * 1000;

/**
 * Run the suite; return the titles of the tests that failed, or `null` if the
 * run never finished.
 */
/**
 * The tests that failed, and HOW MANY RAN — or `null` if the run produced no
 * readable result.
 *
 * ⚠⚠ **"Nothing failed" and "nothing ran" are different answers and this used
 * to give the same one for both.** A mutant that leaves the file unparseable
 * makes vitest fail to collect: it writes a report with no assertions, the
 * filter below returns an empty list, and the run was reported as **SURVIVED,
 * 0 failing** — which is the verdict that sends someone off to write a test
 * that already exists. Verified by planting a mutant that inserts `{{{`.
 *
 * That is this harness catching the disease it exists to detect: an instrument
 * reporting on itself as well as on the thing. The count of tests that ran is
 * the difference, so it is returned and checked.
 */
function failingTests() {
  const reportPath = join(repo, ".mutation.json");
  rmSync(reportPath, { force: true });
  try {
    execFileSync("npx", ["vitest", "run", "--reporter=json", "--outputFile=.mutation.json"], {
      cwd: repo,
      stdio: "pipe",
      timeout: RUN_TIMEOUT_MS,
      killSignal: "SIGKILL",
    });
  } catch (e) {
    // A non-zero exit is the normal case — the report is on disk either way.
    // A timeout is not: nothing was written, and saying so beats reading a
    // stale report from the previous mutant and calling it this one's.
    if (e?.signal === "SIGKILL" || e?.code === "ETIMEDOUT") return null;
  }
  let report;
  try {
    report = JSON.parse(readFileSync(reportPath, "utf8"));
  } catch {
    return null;
  }
  const assertions = report.testResults.flatMap((file) => file.assertionResults ?? []);
  /**
   * ⚠⚠ **A test that never reported is not a test that passed, and vitest's
   * JSON lists both.**
   *
   * A mutant that makes the runner run out of memory kills its worker. The
   * tests in flight get no status at all — vitest prints `30 passed (33)` and
   * `Errors 1 error` — while `assertionResults` still contains all 33 entries.
   * Counting them as "ran" and filtering for `status === "failed"` therefore
   * finds ZERO failures, and the tool reports **SURVIVED** for the most severe
   * mutant it can possibly encounter.
   *
   * Measured: moving the revolve size check to after the mesh is built makes a
   * filleted cone exhaust the heap. `npm test` exits **2**, which the gate
   * catches — and this tool called it a survivor.
   *
   * ⚠ Three instances of one shape in a single investigation: the runner
   * reported a crash as a count, this tool read the count, and I verified it by
   * grepping the count instead of the exit code. **The failure was real every
   * time and its description was in a different channel every time.**
   */
  const settled = assertions.filter((t) => t.status === "passed" || t.status === "failed");
  return {
    ran: settled.length,
    failures: assertions
      .filter((t) => t.status === "failed")
      .map((t) => t.fullName ?? t.title),
  };
}

/**
 * ⚠⚠ **Restore on the way out, however we leave.**
 *
 * Each mutant is applied by writing a broken file and undone in a `finally`.
 * That is enough for a mutant that merely fails, and NOT enough for a run that
 * is killed — and killing one is easy, because a full pass takes minutes and
 * looks like a hang. This happened: two runs were interrupted and left
 * `vec.ts` and `tessellate.ts` mutated in the working tree, where the next
 * `npm test` passed anyway because the tests that kill those mutants had been
 * run already and the suite was green for the wrong reason.
 *
 * A signal handler is the difference between a tool that is safe to interrupt
 * and one that quietly corrupts the tree it was checking.
 */
/**
 * ⚠⚠ **A SIGKILL cannot be caught, so a killed run leaves the source MUTATED
 * and says nothing.** The handlers below cover SIGINT, SIGTERM and SIGHUP; they
 * cannot cover the one that matters most, because a full pass takes minutes,
 * looks like a hang, and gets killed.
 *
 * This has now happened three times. The first time `vec.ts` and
 * `tessellate.ts` were left mutated and the next `npm test` PASSED, because the
 * tests that kill those mutants had been the ones selected away. The second
 * time a background pass was killed and left `curve/knot-count-unchecked`
 * applied; `npm test` caught it, which is the backstop working, but only by
 * luck of which mutant was in flight.
 *
 * ⚠⚠ The third time was a full pass started by accident — a missing filter —
 * and killed with SIGKILL, which no handler can catch. **The sentinel did its
 * job perfectly and I defeated it**: `git status` showed a modified
 * `evaluate.ts`, I ran `git checkout` on it by reflex, and only then read the
 * sentinel that had been naming that exact file all along.
 *
 * ⚠ So the sentinel is not only for the case where nobody notices. It is for
 * the case where somebody notices and **tidies the evidence before reading
 * it** — which is the more likely one, because a stray modified file looks like
 * a mistake to undo rather than a message to read.
 *
 * So a sentinel is written before the first mutation and removed on the way
 * out. If it is still there at startup, the previous run did not finish and the
 * file it names may still be mutated — evidence instead of a silent edit.
 */
const SENTINEL = join(repo, ".mutation-in-flight");
if (existsSync(SENTINEL)) {
  console.error(
    `a previous run did not finish: ${readFileSync(SENTINEL, "utf8").trim()}\n` +
      "That file may still be mutated. Check `git diff` before trusting anything, " +
      `then remove ${SENTINEL}.`,
  );
  process.exit(1);
}

const inFlight = new Map();
const restoreAll = () => {
  for (const [path, text] of inFlight) writeFileSync(path, text);
  inFlight.clear();
  rmSync(SENTINEL, { force: true });
};
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    restoreAll();
    console.error(`\n${signal}: restored ${mutantsApplied} mutated file(s) before exiting.`);
    process.exit(130);
  });
}
process.on("exit", restoreAll);
let mutantsApplied = 0;

// ⚠⚠ **The suite must be GREEN before a single mutant is applied, and this
// check exists because it very nearly was not.**
//
// Every outcome this tool reports is "did a test fail?". If a test is ALREADY
// failing — a peer repository changed under a cross-repo test, a fixture went
// stale, someone left an edit half-finished — then every mutant is reported as
// killed, by a failure that has nothing to do with it, and the run reads as a
// perfect score. It is the exact inverse of a suite green for the wrong reason,
// and it is worse, because a green mutation report is the thing that gets
// quoted.
//
// This nearly happened: a peer session pushed a change to a repository these
// tests execute, in the middle of a pass.
/**
 * ⚠⚠ **A mutant whose `find` string lands in a COMMENT patches prose and
 * reports SURVIVED** — a gap in the mutant wearing the costume of a gap in the
 * tests, which is the verdict that sends someone off to write a test that
 * already exists.
 *
 * The duplicate check above catches a string that appears twice. It cannot
 * catch one that appears once, in a comment: this file's mutants quote real
 * source lines, and a source line quoted in a nearby explanation is exactly the
 * kind of thing that happens here, where the explanations are long.
 *
 * ⚠ It is a CATEGORY confusion rather than a value one — `indexOf` cannot tell
 * a statement from a sentence about a statement — and this repository has now
 * met that shape twice: a union sweep whose `grep -L` would have excluded a file
 * for merely discussing a case label, and this.
 *
 * Zero mutants trip it today. That is worth nothing on its own, so it was
 * checked by planting one whose `find` was a phrase from a doc comment, which
 * it named.
 */
for (const mutant of MUTANTS) {
  const source = readFileSync(join(repo, mutant.file), "utf8");
  for (const edit of editsOf(mutant)) {
    const at = source.indexOf(edit.find);
    if (at < 0) continue; // the existing find-count check reports this properly
    const lineStart = source.lastIndexOf("\n", at) + 1;
    const line = source.slice(lineStart, source.indexOf("\n", at)).trimStart();
    if (line.startsWith("//") || line.startsWith("*") || line.startsWith("/*")) {
      console.error(
        `${mutant.name}: its find string is inside a COMMENT in ${mutant.file}, so it ` +
          `would patch prose and report SURVIVED.\n  ${line.slice(0, 90)}`,
      );
      process.exit(1);
    }
  }
}

let baselineRan = 0;
{
  const baseline = failingTests();
  if (baseline === null || baseline.ran === 0) {
    console.error(
      "the suite produced no readable result before mutating — nothing ran, or " +
        "the run timed out. Refusing to mutate against a baseline that cannot be read.",
    );
    process.exit(1);
  }
  if (baseline.failures.length > 0) {
    console.error(
      `the suite is not green before mutating: ${baseline.failures.length} test(s) already failing.\n` +
        `Every mutant would be reported as killed by these.\n  ${baseline.failures.slice(0, 5).join("\n  ")}`,
    );
    process.exit(1);
  }
  baselineRan = baseline.ran;
  console.log(`baseline green — ${baseline.ran} tests, ${selected.length} mutant(s) to run\n`);
}

const rows = [];
for (const mutant of selected) {
  const path = join(repo, mutant.file);
  const original = readFileSync(path, "utf8");

  const edits = editsOf(mutant);
  const stale = edits
    .map((edit) => ({ edit, n: original.split(edit.find).length - 1 }))
    .filter((e) => e.n !== 1);
  const occurrences = stale.length === 0 ? 1 : stale[0].n;
  if (occurrences !== 1) {
    const anchor = stale[0].edit.find;
    /**
     * ⚠⚠ **Printed in the SAME SHAPE as a result line, deliberately.**
     *
     * This check has always been here and it has always exited 1. It still got
     * past me: slice 2 rewrote a return statement, the swap mutant's anchor
     * stopped matching, and I read the run through `grep -E "^✓|^✗"` — which
     * filtered the error out and showed nothing. **The tool was loud and the
     * instrument reading it was deaf.**
     *
     * That is the third time in one day: a crashed vitest worker read as a
     * count, `npm test` read through a pipe that swallowed its exit code, and
     * now this. The common shape is **reading a filtered view of an output
     * instead of its status**, and the durable fix is not "remember to check" —
     * it is to make the failure land inside the filter people actually use.
     *
     * ⚠ So it leads with `✗`, on stdout, and still exits 1.
     */
    console.log(
      `✗ ${"STALE ANCHOR".padEnd(11)} ${mutant.name.padEnd(52)} ` +
        `matches ${occurrences}× in ${mutant.file} — this mutant tested NOTHING`,
    );
    console.error(`${mutant.name}: "${anchor}" appears ${occurrences}× in ${mutant.file}`);
    process.exit(1);
  }

  inFlight.set(path, original);
  mutantsApplied = inFlight.size;
  writeFileSync(SENTINEL, `${mutant.name} was being applied to ${mutant.file}\n`);
  /**
   * ⚠⚠ **Print what was APPLIED, not what was declared.** Two of this
   * repository's three mutation misreports were the tool doing something other
   * than the table said and reporting against the table; a run whose edits are
   * on stdout can be checked against `git diff` by anyone who doubts it, which
   * is the whole of the remedy.
   */
  let mutated = original;
  for (const edit of edits) mutated = mutated.replace(edit.find, edit.with);
  writeFileSync(path, mutated);
  if (edits.length > 1) {
    console.log(`  ${mutant.name}: ${edits.length} edits in ${mutant.file}`);
    for (const edit of edits) console.log(`    - ${edit.find.split("\n")[0].trim().slice(0, 96)}`);
  }
  let failures;
  try {
    failures = failingTests();
  } finally {
    writeFileSync(path, original);
    inFlight.delete(path);
  }

  // An EQUIVALENT mutant is one proven to produce identical output; the proof
  // is in the table above, and the expectation is inverted. Reporting it as a
  // survivor would bury a real gap in a list of known ones — and asserting that
  // it survives turns the proof into something the suite can falsify, which is
  // strictly more than deleting the mutant would have given.
  // ⚠⚠ A run that produced no readable result is UNREADABLE, never "survived".
  // A harness that cannot tell "nothing failed" from "nothing ran" blames the
  // tests for its own gap — and SURVIVED is precisely the verdict that sends
  // someone to write a test that is already there.
  // ⚠⚠ **The signal is that the count COLLAPSED, not that it reached zero.**
  // Probed with a mutant that inserts `{{{`: vitest still runs every other file
  // and reports **61 of 466** tests, all passing — so "nothing ran" never
  // happens and the naive check never fires. A mutant cannot add tests, so any
  // shortfall means the suite did not fully run and the result is not evidence
  // about the mutant.
  const unreadable = failures === null || failures.ran < baselineRan;
  // ⚠ Set aside the repository's self-reports BEFORE the verdict — see
  // SELF_REPORT above. They are counted so a run never drops them silently.
  const raw = unreadable ? [] : failures.failures;
  const failed = raw.filter((t) => !SELF_REPORT.some((s) => t.includes(s)));
  const setAside = raw.length - failed.length;
  const predicted =
    unreadable || mutant.equivalent ? [] : failed.filter((t) => t.includes(mutant.predict));
  const outcome = unreadable
    ? failures === null
      ? "HUNG"
      : "UNREADABLE"
    : mutant.equivalent
      ? failed.length === 0
        ? "equivalent"
        : "PROOF WRONG"
      : failed.length === 0
        ? "SURVIVED"
        : predicted.length > 0
          ? "killed"
          : "MISDIRECTED";

  rows.push({ ...mutant, outcome, failures: failed.length, first: failed[0] ?? "" });
  /**
   * ⚠⚠ **A KILLED that names nothing is not self-evidencing either.**
   *
   * `6 failing of 482` says a mutant died and hands the reader nothing to look
   * at. The rule that made MISDIRECTED worth having — *a verdict is
   * self-evidencing when it NAMES the evidence* — applies to the verdict it was
   * built to protect, and this line did not follow it.
   *
   * ⚠ It names the test that MATCHED the prediction, not the first failure.
   * The Draft session's first version of this printed the first, and a held
   * prediction read like a miss because two tests died and it showed the other
   * one — the same disease one level down, a name that is not evidence about
   * the thing it appears to be evidence about.
   */
  const by = predicted[0] ?? failed[0] ?? "";
  const mark = outcome === "killed" || outcome === "equivalent" ? "✓" : "✗";
  console.log(
    `${mark} ${outcome.padEnd(11)} ${mutant.name.padEnd(52)} ` +
      (failures === null
        ? `no result in ${RUN_TIMEOUT_MS / 1000}s`
        : failures.ran < baselineRan
          ? `only ${failures.ran} of ${baselineRan} tests reported — the mutant either does not parse or KILLED THE RUNNER`
          : `${failed.length} failing of ${failures.ran}` +
            (setAside ? ` (+${setAside} self-report)` : "") +
            (by ? `, by: ${by.slice(0, 70)}` : "")),
  );
  if (outcome === "MISDIRECTED") console.log(`      predicted "${mutant.predict}", got "${rows[rows.length - 1].first}"`);
  /**
   * ⚠⚠ **Every failing test NAMED, once the list is short enough to read.**
   *
   * `2 failing, by: <one name>` is how a mutant killed by a self-report gate
   * and a mutant killed by geometry look identical from the outside — and it
   * cost a re-run per verdict to tell them apart. A verdict is self-evidencing
   * when it names its evidence; above four names that stops being readable, so
   * the count stands alone and the reader re-runs one mutant by filter.
   */
  if (failed.length > 0 && failed.length <= 4 && outcome !== "killed") {
    for (const t of failed) console.log(`      failed: ${t.slice(0, 96)}`);
  }
}

const bad = rows.filter((r) => r.outcome !== "killed" && r.outcome !== "equivalent");
const equivalents = rows.filter((r) => r.outcome === "equivalent").length;
console.log(
  `\n${rows.length - bad.length - equivalents}/${rows.length - equivalents} killed as predicted` +
    (equivalents ? `, plus ${equivalents} proven equivalent` : ""),
);
if (bad.length > 0) {
  console.log("\n⚠ A survivor is a gap in the test; a misdirected kill is worse.");
  for (const r of bad) console.log(`  ${r.outcome} — ${r.name}`);
}
process.exit(bad.length === 0 ? 0 : 1);
