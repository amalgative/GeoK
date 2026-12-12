import { num, ok, refuse, type Result } from "../core/refusal";
import { coarser, tolerance, type Tolerance } from "../core/tolerance";
import { instancesOf, isA, numberAt, recordNamed, refListAt, stringAt, instance } from "./model";
import type { StepFile, StepInstance } from "./parse";
import { DEFAULT_TRIANGLE_BUDGET } from "./refineFace";

/**
 * What a STEP file says about its own units and its own precision — T6, and
 * the neatest thing in it.
 *
 * ⚠⚠ **A STEP file states the tolerance it was built at**, in as many words:
 *
 *     #117 = UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-07),#114,
 *              'distance_accuracy_value','confusion accuracy');
 *
 * That is the modelling tolerance, written by the system that made the file.
 * Tolerance travels with geometry so that *"a body built at 0.01 is
 * not silently compared at 1e-9"* — and here is a body arriving from another
 * program with its own answer to that question. `coarser` is what to do with it:
 * the importer takes the LESS certain of the caller's tolerance and the file's,
 * because a file built at 1e-4 cannot be interrogated at 1e-9 no matter what the
 * caller asks for.
 *
 * **Units are reported, not applied.** A STEP file in inches is not rescaled on
 * the way in. Scaling silently is how a 25.4× error gets into a drawing with
 * nothing to point at; the factor is returned and the decision belongs to
 * whoever knows what the drawing's units are.
 */

export interface LengthUnit {
  /** As the file names it — `MILLI METRE`, `INCH`. For the report, not for maths. */
  readonly name: string;
  /** How many millimetres one unit of the file's coordinates is. */
  readonly millimetres: number;
}

export interface StepContext {
  readonly lengthUnit: LengthUnit;
  /** Radians per unit of the file's angle values. `1` for `.RADIAN.`. */
  readonly radiansPerAngleUnit: number;
  /**
   * The tolerance to work at, **in the FILE'S OWN LENGTH UNIT** — the caller's
   * request, coarsened by the file's `UNCERTAINTY_MEASURE_WITH_UNIT` where it
   * states one, then converted into the frame the geometry is read in.
   *
   * ⚠⚠ In the file's units, not the caller's, and that is deliberate: every
   * consumer of this type measures against coordinates taken straight from the
   * file. A context in millimetres beside coordinates in inches is the middle
   * position this reader spent a day removing.
   */
  readonly tolerance: Tolerance;
  /** What the file claimed, before combining — for the degradation report. */
  readonly statedUncertainty: number | null;
  /**
   * Where a face's trimming loop comes from.
   *
   * ⚠⚠⚠ **CORRECTED 2026-09-19. This comment said `"fromFileOnly"` is the
   * DEFAULT and is what ships today, and had said so since before the default
   * changed.** The construction 180 lines below sets `"fromFileElseInvert"`,
   * and has since 2026-09-06. A doc comment asserting the opposite of the code
   * it sits on is worse than none: it was the first thing read when asking why
   * a pcurve-free file meshes.
   *
   * ⚠ `"fromFileOnly"` refuses an edge with no pcurve on this surface. It is
   * no longer the default and is kept as the conservative setting.
   *
   * ⚠⚠ `"fromFileElseInvert"` — **THE DEFAULT** — reads the file's pcurves and
   * inverts the surface only for edges that have none. Ruled on
   * 2026-09-06, **paired with all-or-nothing acceptance in `import.ts`**: the
   * derivation is what makes a partially-built body possible, and withholding
   * is what stops one being shown. The two are one decision and should not be
   * changed separately.
   *
   * ⚠ The old comment's evidence — *"it meshed 104 of NIST's 144 faces and
   * left the shell cracked"* — is also stale. NIST's file carries **zero**
   * `PCURVE` entities and today meshes **144 of 144** with no refusals.
   *
   * ⚠⚠ `"alwaysInvert"` ignores the pcurves a file DOES carry and derives the
   * loop anyway. **It exists to be an oracle, and it is the only strong test
   * this repository can run on the inverse.** The fifteen fixtures from one
   * third-party exporter state the answer; deriving it independently and
   * meshing the same solid is a comparison against a producer nobody here has
   * read. Draft's session put the reason sharply: *two files that agree with each other are two witnesses of
   * one shape, not two shapes* — and the NIST files are both from one exporter.
   */
  /**
   * ⚠⚠ `"fromFileUnlessUnusable"` also derives when the file's pcurve is
   * PRESENT and DISAGREES with the 3D curve it accompanies, rather than only
   * when it is absent. **Measured, not the default** — see the field's note.
   */
  readonly loops:
    | "fromFileOnly"
    | "fromFileElseInvert"
    | "fromFileUnlessUnusable"
    | "alwaysInvert";
  /**
   * The most triangles ONE face may be refined into — a memory ceiling, not a
   * tolerance.
   *
   * ⚠ Overridden the way `loops` is, by spreading a context: the caller owns its
   * own memory and the kernel should not guess. Raising it lets a finer
   * tolerance converge where the default refuses; `DEFAULT_TRIANGLE_BUDGET`
   * carries the measurements behind the default and why auto-sizing it from
   * available memory was rejected.
   */
  readonly triangleBudget: number;
  /**
   * What to do with a body some of whose faces refused.
   *
   * ⚠⚠ `"withhold"` is the DEFAULT and is the ruling of 2026-09-06: *a part
   * with one face missing is not a part with a hole in it; it is a wrong shape
   * shown confidently*, and a drafter shown 96% of a bracket concludes the FILE
   * is damaged rather than that this reader is incomplete. The counts are
   * untouched either way, and `step.lost.incompleteBodyWithheld` says what
   * happened.
   *
   * ⚠⚠⚠ **The ruling was made when nothing could reach it.** `import.ts`
   * carried a measurement — *files with refusals refuse every face* — true
   * across 80 imports of a corpus that was 20/22 one exporter. On 2026-09-19
   * the first file from another writer measured here meshed **384** faces and
   * refused **25**, so withholding now discards 94% of a body that read
   * perfectly well; two more foreign files lose 68% and 70%.
   *
   * ⚠ `"deliver"` hands back the partial mesh. **It is not a better default and
   * is not proposed as one** — the reasoning behind the ruling is untouched by
   * the new evidence, and Draft deliberately gives this case no headline
   * because it expects no geometry. It exists so the data is reachable at all:
   * a tool, a test, or an oracle could not see those 384 faces without editing
   * the kernel, which is how the staleness above survived.
   */
  readonly partialBodies: "withhold" | "deliver";
}

/**
 * SI prefixes, ISO 10303-41's `si_prefix`.
 *
 * ⚠⚠ **Fifteen of these sixteen arms are exercised by no fixture, and cannot
 * be.** Mapping `CENTI` or `KILO` to a wrong factor broke no test while doing
 * the same to `MILLI` broke twelve — because nine of eleven fixtures are
 * millimetres and a twelfth for every prefix would be absurd. `k.step` adds
 * CENTI, so the path is proven for more than one value and is demonstrably
 * reading the enum rather than ignoring it.
 *
 * ⚠ The remaining fourteen rest on this table being typed correctly, which is a
 * different and much smaller risk than an untested code path — a typo here is a
 * wrong constant, not a wrong behaviour. `test/step/context.test.ts` checks the
 * structure that a typo would break: every value a power of ten, every exponent
 * distinct, and the key set exactly ISO's enumeration. That would not catch
 * `CENTI: 1e-1`, and nothing here would; it is stated rather than implied.
 */
export const SI_PREFIX: Readonly<Record<string, number>> = {
  EXA: 1e18, PETA: 1e15, TERA: 1e12, GIGA: 1e9, MEGA: 1e6, KILO: 1e3, HECTO: 1e2,
  DECA: 1e1, DECI: 1e-1, CENTI: 1e-2, MILLI: 1e-3, MICRO: 1e-6, NANO: 1e-9,
  PICO: 1e-12, FEMTO: 1e-15, ATTO: 1e-18,
};

/**
 * Read the file's global context.
 *
 * The context is a COMPLEX instance — `GEOMETRIC_REPRESENTATION_CONTEXT` and
 * `GLOBAL_UNIT_ASSIGNED_CONTEXT` and usually `GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT`
 * in one `#113` — which is why `parse.ts` models an instance as a LIST of
 * records. A reader that kept only the first name would find a geometric context
 * with no units attached and have nothing to say about scale.
 */
export function readContext(file: StepFile, tol: Tolerance): Result<StepContext> {
  const contexts = instancesOf(file, "GLOBAL_UNIT_ASSIGNED_CONTEXT");
  if (contexts.length === 0) {
    return refuse("geometry.refuse.stepNoUnitContext", { entity: "GLOBAL_UNIT_ASSIGNED_CONTEXT" });
  }
  // A file may carry several contexts — a 2D one for parameter space beside the
  // 3D one for the model. The 3D one is the file's own scale; the 2D one is
  // dimensionless and would report metres for a parameter.
  const context = contexts.find((c) => is3d(c)) ?? contexts[0];

  const record = recordNamed(context, "GLOBAL_UNIT_ASSIGNED_CONTEXT");
  if (record === null) return refuse("geometry.refuse.stepNoUnitContext", { entity: "units" });
  const unitIds = refListAt(context, record, 0);
  if (!unitIds.ok) return unitIds;

  let length: LengthUnit | null = null;
  let radiansPerAngle = 1;
  for (const id of unitIds.value) {
    const unit = instance(file, id);
    if (!unit.ok) return unit;
    if (isA(unit.value, "LENGTH_UNIT")) {
      const read = readLengthUnit(file, unit.value);
      if (!read.ok) return read;
      length = read.value;
    } else if (isA(unit.value, "PLANE_ANGLE_UNIT")) {
      const read = readAngleUnit(file, unit.value);
      if (!read.ok) return read;
      radiansPerAngle = read.value;
    }
  }
  if (length === null) {
    return refuse("geometry.refuse.stepNoUnitContext", { entity: "LENGTH_UNIT" });
  }

  const stated = readUncertainty(file, context);
  if (!stated.ok) return stated;

  let effective = tol;
  if (stated.value !== null) {
    /**
     * ⚠⚠ **`* length.millimetres`, because the caller's tolerance is in
     * MILLIMETRES and the file's uncertainty is in the FILE'S OWN UNIT** — and
     * until 2026-09-06 this line compared them as bare numbers.
     *
     * Measured on an inch file, caller asking `modelling` 1e-9:
     *
     *     report.statedUncertainty     2.54e-5 mm   correct, converted
     *     report.tolerance.modelling   1e-6         the raw 1e-6 INCHES,
     *                                               reported as millimetres
     *
     * **The same report carried both numbers and they disagreed by exactly
     * 25.4.** `coarser` then picked the wrong one, so the reader worked 25.4×
     * finer than the file says its own coordinates support, and told the caller
     * a modelling tolerance that was never the effective one.
     *
     * ⚠ On a millimetre file `millimetres === 1` and the two frames coincide,
     * which is why fifteen fixtures and thirteen hundred tests never saw it.
     *
     * ⚠⚠ Fourth time this project has met **an absolute epsilon whose FRAME
     * went unsaid** — after the region boolean's 1e-6, the solid boolean's, and
     * the STEP reader's tessellation tolerance. Every one was a number that did
     * not say what it was measured in. Draft's session counted them.
     *
     * ⚠ `statedUncertainty` below stays RAW: `import.ts` converts it with
     * `toMm` for the report, so converting here as well would apply the factor
     * twice. Only the comparison moves frames.
     */
    const fromFile = tolerance(stated.value * length.millimetres, tol.tessellation);
    // A file that states a nonsensical uncertainty — zero, or negative — is
    // stating nothing usable, and the caller's tolerance stands. Refusing the
    // whole assembly over a malformed accuracy record would be the wrong trade.
    if (fromFile.ok) effective = coarser(tol, fromFile.value);
  }

  /**
   * ⚠⚠ **Converted into the FILE'S units here, so that every context this
   * function hands out is already in the frame the geometry is read in.**
   *
   * It used to be returned in the caller's millimetres and converted by
   * `importStep` afterwards — correct for `importStep` and **a trap for
   * everything else.** On 2026-09-06 a harness of mine called `readContext`
   * and `meshFace` directly and measured face deviations on an INCH file at a
   * tolerance 25.4× too coarse: real numbers, internally consistent, and
   * meaningless against what the caller asked for. I nearly reported them.
   *
   * ⚠ That is the unit defect fixed earlier the same day, met again in a
   * harness that bypassed the fix — the fix was in the callee and the harness
   * called something else. Draft's session had the identical shape in their DWG
   * reader, where the caller passed one version constant while the reader
   * itself was right.
   *
   * ⚠⚠ **The remedy is that there is no longer a context in the wrong frame to
   * obtain.** A guard that detects the misuse would still leave the misuse
   * expressible; moving the conversion in here means every caller of this
   * function gets the same answer `importStep` gets, and a harness cannot
   * disagree with the shipping path by accident.
   *
   * ⚠ `statedUncertainty` stays RAW, in the file's units, because `import.ts`
   * converts it with `toMm` for the report. Converting here as well would apply
   * the factor twice.
   */
  const perUnit = length.millimetres;
  let inFileUnits = effective;
  if (perUnit !== 1) {
    const converted = tolerance(effective.modelling / perUnit, effective.tessellation / perUnit);
    if (converted.ok) inFileUnits = converted.value;
  }

  return ok({
    lengthUnit: length,
    radiansPerAngleUnit: radiansPerAngle,
    tolerance: inFileUnits,
    statedUncertainty: stated.value,
    /**
     * ⚠⚠ **`fromFileUnlessUnusable` since 2026-09-20** — ruled on with the
     * measurement below. Before that `fromFileElseInvert` since 2026-09-06,
     * paired with all-or-nothing acceptance in `import.ts`; before that
     * `fromFileOnly`, reachable only by a caller who set this field.
     *
     * ⚠⚠⚠ **What the change buys and what it costs**, measured over 31 real
     * files from four writers at `7d973f5`:
     *
     *     refusals                     83  ->  57
     *     stepParameterCurveDisagrees  39  ->   0
     *     surfaceInversionDidNotConverge 0 ->   9
     *
     * Net **−26**, not −39: 13 of the 39 faces still refuse, under another key
     * — 9 as `surfaceInversionDidNotConverge`, 2 each as `polygonNotSimple` and
     * `stepNoParameterCurve`. ⚠⚠ **RELABELLED, not caused** — this said
     * "caused by" until 2026-09-23, when a face-by-face diff over all 31 files
     * found **no face that meshes under `fromFileElseInvert` and refuses
     * here.** The 9 are edges lying 2e-5 to 1.2e-2 off their B-spline surface:
     * the pcurve route and the inverse both see that one fact and each names it
     * in its own words. Seven bodies go from cracked
     * to watertight and every fixture here is byte-for-byte identical, because
     * the fallback fires only where a file already contradicts itself.
     *
     * ⚠ Most of the affected files come from an older version of the writer
     * behind twenty of this repository's fixtures. This is a
     * vintage problem, not a foreign-exporter one.
     */
    loops: "fromFileUnlessUnusable",
    triangleBudget: DEFAULT_TRIANGLE_BUDGET,
    // ⚠ The ruling of 2026-09-06, unchanged. See the field.
    partialBodies: "withhold",
  });
}

/** Is this the 3D model context rather than a 2D parameter-space one? */
function is3d(context: StepInstance): boolean {
  const geometric = recordNamed(context, "GEOMETRIC_REPRESENTATION_CONTEXT");
  if (geometric === null) return false;
  const dimension = numberAt(context, geometric, 0);
  return dimension.ok && dimension.value === 3;
}

/**
 * ⚠⚠ **A unit is refused unless it is a finite, POSITIVE number of millimetres.**
 * Measured 2026-09-23 on `a-inch.step` with its factor edited: `0.` imported
 * ok with ZERO triangles and `met: true`; `-25.4` delivered a mirrored solid
 * (volume −98,322,384) with `met: true`; `1.E400` gave non-finite positions and
 * a NaN deviation. None of those is a unit, so none reaches the geometry.
 *
 * ⚠ And a conversion unit names another unit as its base, so a file can make
 * that a cycle. `seen` stops it, where the recursion used to exhaust the stack
 * and THROW out of a function that returns a `Result`.
 */
function readLengthUnit(
  file: StepFile,
  unit: StepInstance,
  seen: ReadonlySet<number> = new Set(),
): Result<LengthUnit> {
  const read = readLengthUnitOnce(file, unit, new Set([...seen, unit.id]));
  if (!read.ok) return read;
  if (!(Number.isFinite(read.value.millimetres) && read.value.millimetres > 0)) {
    return refuse("geometry.refuse.stepUnknownUnit", { unit: read.value.name, id: num(unit.id) });
  }
  return read;
}

function readLengthUnitOnce(file: StepFile, unit: StepInstance, seen: ReadonlySet<number>): Result<LengthUnit> {
  const si = recordNamed(unit, "SI_UNIT");
  if (si !== null) {
    const nameValue = si.params[1];
    const base = nameValue !== undefined && nameValue.kind === "enum" ? nameValue.value : "METRE";
    if (base !== "METRE") {
      return refuse("geometry.refuse.stepUnknownUnit", { unit: base, id: num(unit.id) });
    }
    const prefixValue = si.params[0];
    const prefix = prefixValue !== undefined && prefixValue.kind === "enum" ? prefixValue.value : null;
    const factor = prefix === null ? 1 : SI_PREFIX[prefix];
    if (factor === undefined) {
      return refuse("geometry.refuse.stepUnknownUnit", { unit: prefix ?? "", id: num(unit.id) });
    }
    // One metre is 1000 mm; the prefix scales the metre.
    return ok({ name: `${prefix ?? ""} ${base}`.trim(), millimetres: factor * 1000 });
  }

  // CONVERSION_BASED_UNIT — how an inch is written. Its second parameter is a
  // measure WITH a unit, so the factor is relative to whatever that unit is and
  // has to be resolved rather than assumed to be metres.
  const conversion = recordNamed(unit, "CONVERSION_BASED_UNIT");
  if (conversion !== null) {
    const label = stringAt(unit, conversion, 0);
    if (!label.ok) return label;
    const measureId = conversion.params[1];
    if (measureId === undefined || measureId.kind !== "ref") {
      return refuse("geometry.refuse.stepUnknownUnit", { unit: label.value, id: num(unit.id) });
    }
    const measure = instance(file, measureId.id);
    if (!measure.ok) return measure;
    const measureRecord = recordNamed(measure.value, "LENGTH_MEASURE_WITH_UNIT");
    if (measureRecord === null) {
      return refuse("geometry.refuse.stepUnknownUnit", { unit: label.value, id: num(unit.id) });
    }
    const factor = numberAt(measure.value, measureRecord, 0);
    if (!factor.ok) return factor;
    const baseId = measureRecord.params[1];
    if (baseId === undefined || baseId.kind !== "ref") {
      return refuse("geometry.refuse.stepUnknownUnit", { unit: label.value, id: num(unit.id) });
    }
    if (seen.has(baseId.id)) {
      return refuse("geometry.refuse.stepUnknownUnit", { unit: label.value, id: num(unit.id) });
    }
    const base = instance(file, baseId.id);
    if (!base.ok) return base;
    const baseUnit = readLengthUnit(file, base.value, seen);
    if (!baseUnit.ok) return baseUnit;
    return ok({ name: label.value, millimetres: factor.value * baseUnit.value.millimetres });
  }

  return refuse("geometry.refuse.stepUnknownUnit", { unit: "length", id: num(unit.id) });
}

function readAngleUnit(file: StepFile, unit: StepInstance): Result<number> {
  const si = recordNamed(unit, "SI_UNIT");
  if (si !== null) {
    const nameValue = si.params[1];
    const base = nameValue !== undefined && nameValue.kind === "enum" ? nameValue.value : "RADIAN";
    if (base !== "RADIAN") {
      return refuse("geometry.refuse.stepUnknownUnit", { unit: base, id: num(unit.id) });
    }
    return ok(1);
  }
  const conversion = recordNamed(unit, "CONVERSION_BASED_UNIT");
  if (conversion !== null) {
    const measureId = conversion.params[1];
    if (measureId !== undefined && measureId.kind === "ref") {
      const measure = instance(file, measureId.id);
      if (!measure.ok) return measure;
      const measureRecord = recordNamed(measure.value, "PLANE_ANGLE_MEASURE_WITH_UNIT");
      if (measureRecord !== null) {
        const factor = numberAt(measure.value, measureRecord, 0);
        // ⚠ The same rule as a length unit: a zero, negative or non-finite
        // angle unit is not a unit.
        if (!factor.ok || (Number.isFinite(factor.value) && factor.value > 0)) return factor;
        return refuse("geometry.refuse.stepUnknownUnit", { unit: "plane angle", id: num(unit.id) });
      }
    }
  }
  return refuse("geometry.refuse.stepUnknownUnit", { unit: "plane angle", id: num(unit.id) });
}

/** The file's own `distance_accuracy_value`, in the file's length unit. */
function readUncertainty(file: StepFile, context: StepInstance): Result<number | null> {
  const record = recordNamed(context, "GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT");
  if (record === null) return ok(null);
  const ids = refListAt(context, record, 0);
  if (!ids.ok) return ids;
  for (const id of ids.value) {
    const measure = instance(file, id);
    if (!measure.ok) return measure;
    const uncertainty = recordNamed(measure.value, "UNCERTAINTY_MEASURE_WITH_UNIT");
    if (uncertainty === null) continue;
    const value = numberAt(measure.value, uncertainty, 0);
    if (!value.ok) return value;
    return ok(value.value);
  }
  return ok(null);
}
