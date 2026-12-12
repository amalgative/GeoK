/**
 * ⚠⚠⚠ **INCH twins of fixtures that already carry the untested surface kinds.**
 *
 * Draft is building a unit transform for `StepSurface`'s eight kinds, and three
 * of them — `nurbs`, `extrusion`, `revolution` — have no witness in Draft's
 * corpus. ⚠ They are NOT missing from this repository: `h.step` carries
 * `SURFACE_OF_LINEAR_EXTRUSION` and `SURFACE_OF_REVOLUTION`, and `e.step` and
 * `i.step` carry `B_SPLINE_SURFACE`. What was missing is those kinds **in a
 * non-millimetre file**, which is the frame the transform has to cross.
 *
 * ⚠⚠ So this rewrites ONE entity — the length unit — and changes nothing else.
 * The source file is the millimetre CONTROL, already in the corpus and already
 * covered by every existing test; the twin declares the identical numbers as
 * INCHES. **The two therefore describe solids that differ by exactly 25.4× in
 * every length**, which is a sharper invariant than "the meshes match" and it
 * cannot be satisfied by a transform applied to the wrong side.
 *
 * ⚠ MANUFACTURED, and by rewriting a declaration rather than by a CAD system.
 * An independent implementation is not an independent authority, and a
 * text edit is not even that. **It says the kernel reads what it is told; it
 * says nothing about what commercial modellers actually emit.** A real supplier file
 * supersedes it.
 *
 * ⚠ Setting the unit in the exporter that wrote the originals was tried first
 * and abandoned: it could not be set at the source.
 *
 * ⚠ Written to `fixtures/units/` rather than beside the originals, and that is
 * not tidiness: every corpus sweep globs `fixtures/*.step`, and a twin sitting
 * there makes each sweep mesh the same geometry twice. Dropped in beside them,
 * these two doubled the cost of the most expensive pair in the corpus and timed
 * a 30-second test out at 84 seconds.
 *
 *   node --import tsx tools/step/make-unit-fixture.mjs
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");
const DIR = join(repo, "test", "step", "fixtures");

/**
 * ⚠ The same spelling `j.step` uses, because that is the form the reader is
 * already known to accept — inventing a second valid spelling would test the
 * generator's imagination rather than Draft's transform.
 */
const INCH_BLOCK = (id) => `#${id} = ( CONVERSION_BASED_UNIT('INCH',#${id}61) LENGTH_UNIT() NAMED_UNIT(#${id}62) );
#${id}61 = LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),#${id}63);
#${id}62 = DIMENSIONAL_EXPONENTS(1.,0.,0.,0.,0.,0.,0.);
#${id}63 = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );`;

for (const [source, out, why] of [
  ["h.step", "units-inch-sweeps.step", "SURFACE_OF_LINEAR_EXTRUSION + SURFACE_OF_REVOLUTION"],
  ["i.step", "units-inch-bspline.step", "B_SPLINE_SURFACE"],
]) {
  const text = readFileSync(join(DIR, source), "utf8");
  // The LENGTH unit entity: an SI_UNIT that is a LENGTH_UNIT. The angle units
  // are SI_UNITs too and must not be touched, so the match requires both.
  const m = text.match(/#(\d+) = \( LENGTH_UNIT\(\) NAMED_UNIT\(\*\) SI_UNIT\(\.MILLI\.,\.METRE\.\) \);/);
  if (!m) { console.log(`FIX ${source}: no millimetre LENGTH_UNIT entity found — left alone`); continue; }
  const swapped = text.replace(m[0], INCH_BLOCK(m[1]));
  if (swapped === text) { console.log(`FIX ${source}: substitution did nothing`); continue; }
  writeFileSync(join(DIR, "units", out), swapped);
  const kinds = ["SURFACE_OF_LINEAR_EXTRUSION", "SURFACE_OF_REVOLUTION", "B_SPLINE_SURFACE"]
    .filter((k) => swapped.includes(k));
  console.log(`FIX wrote ${out} from ${source} — ${kinds.join(", ") || "no target kinds"} (${why})`);
}
