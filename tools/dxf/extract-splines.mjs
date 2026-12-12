/**
 * Real NURBS curves, out of real drawings.
 *
 * ⚠⚠ **Every curve this package had been tested on was written by this package
 * or by its fixture generator.** The T0 suite is synthetic, chosen to be adversarial by someone
 * who already knew where the code was weak, and the STEP fixtures come from one
 * preprocessor. Neither is a drawing a person made. A DXF `SPLINE` is a NURBS
 * curve with degree, knots, control points and optional weights — the same
 * object `src/nurbs/curve.ts` validates — so a set of real drawings is a source
 * of curves nobody chose to be easy or hard.
 *
 * ⚠ **This is not DXF support and must not grow into it.** It reads exactly one
 * entity type, ignores blocks, transforms, layers and every other thing a DXF
 * means, and lives in `tools/` because its only job is to feed the oracle. A
 * drawing's curves are geometry regardless of what the drawing does with them.
 *
 *   node tools/dxf/extract-splines.mjs <file.dxf> [more.dxf ...] > curves.json
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";

/** DXF group codes, for the one entity this reads. */
const FLAGS = 70;
const DEGREE = 71;
const KNOT_COUNT = 72;
const CONTROL_COUNT = 73;
const KNOT = 40;
const WEIGHT = 41;
const X = 10;
const Y = 20;
const Z = 30;

/** ⚠ Bit 4 of code 70. A spline without it has no code 41 at all. */
const RATIONAL = 4;
const CLOSED = 1;
const PERIODIC = 2;

/**
 * The (code, value) pairs of a DXF file, in order.
 *
 * ⚠ A DXF is line-oriented and every value is on the line after its code, so
 * this is the whole format as far as this tool is concerned. Values are kept as
 * strings; only the codes this reads are ever converted.
 */
function* pairs(text) {
  const lines = text.split("\n");
  for (let i = 0; i + 1 < lines.length; i += 2) {
    yield [Number(lines[i].trim()), lines[i + 1].trim()];
  }
}

function splinesIn(text, source) {
  const out = [];
  let current = null;

  const finish = () => {
    if (current === null) return;
    const { degree, knots, weights, controls, flags, knotCount, controlCount } = current;
    // Only what a NURBS curve needs, plus enough to say why one was skipped.
    out.push({
      source,
      index: out.length,
      degree,
      flags,
      closed: (flags & CLOSED) !== 0,
      periodic: (flags & PERIODIC) !== 0,
      rational: (flags & RATIONAL) !== 0,
      // ⚠ Declared counts kept beside the actual ones. A file whose header
      // disagrees with its body is a thing that happens, and silently trusting
      // either one would hide it.
      declared: { knots: knotCount, controls: controlCount },
      knots,
      weights: weights.length > 0 ? weights : null,
      controls,
    });
    current = null;
  };

  let axis = null;
  for (const [code, value] of pairs(text)) {
    if (code === 0) {
      finish();
      current = value === "SPLINE" ? { degree: 0, knots: [], weights: [], controls: [], flags: 0, knotCount: 0, controlCount: 0 } : null;
      axis = null;
      continue;
    }
    if (current === null) continue;
    switch (code) {
      case FLAGS: current.flags = Number(value); break;
      case DEGREE: current.degree = Number(value); break;
      case KNOT_COUNT: current.knotCount = Number(value); break;
      case CONTROL_COUNT: current.controlCount = Number(value); break;
      case KNOT: current.knots.push(Number(value)); break;
      case WEIGHT: current.weights.push(Number(value)); break;
      // ⚠ 10/20/30 also carry FIT points on codes 11/21/31, which this does not
      // read — a fit point is a point the curve passes through, not a control
      // point, and interpolating them is a different operation entirely.
      case X: axis = [Number(value), 0, 0]; current.controls.push(axis); break;
      case Y: if (axis) axis[1] = Number(value); break;
      case Z: if (axis) axis[2] = Number(value); break;
    }
  }
  finish();
  return out;
}

const files = process.argv.slice(2);
if (files.length === 0) throw new Error("usage: extract-splines.mjs <file.dxf> ...");

const all = [];
for (const file of files) {
  const found = splinesIn(readFileSync(file, "latin1"), basename(file));
  process.stderr.write(`${basename(file).padEnd(30)} ${found.length} splines\n`);
  all.push(...found);
}
process.stderr.write(`\n${all.length} splines from ${files.length} file(s)\n`);
process.stdout.write(JSON.stringify(all));
