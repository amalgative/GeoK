import { readFileSync } from "node:fs";

import type { Refusal, RefusalKey } from "../../src/core/refusal";
import { tolerance, type Tolerance } from "../../src/core/tolerance";
import { v2, v3 } from "../../src/core/vec";
import { nurbsCurve } from "../../src/nurbs/curve";
import { nurbsSurface } from "../../src/nurbs/surface";
import { triangulate } from "../../src/mesh/triangulate";
import { parseStepFile, type StepFile } from "../../src/step/parse";
import { readContext, type StepContext } from "../../src/step/context";
import { paramAtPoint, readCurve } from "../../src/step/geometry";
import { readSurface } from "../../src/step/surface";
import { meshFace, readFaceRings } from "../../src/step/face";
import { uvAlongSurface } from "../../src/step/invert";

/**
 * Reaching every refusal the STEP reader and the mesher can produce — every
 * refusal key must be reachable by a test.
 *
 * ⚠ **Malformed files are written by hand here, and only here.** Everywhere else
 * in `test/step/` the fixtures come from a STEP exporter, because a hand-written file tests
 * a parser against its author's beliefs. That argument does not apply to
 * invalid input: no writer emits a file with a duplicate instance name, so the
 * only way to have one is to write it.
 *
 * ⚠ **The valid-file cases are MUTATIONS of a real fixture**, one string each,
 * rather than hand-built STEP. A file that is well formed everywhere except the
 * one thing under test is what an importer actually meets — a supplier's file
 * with one unsupported surface in it — and it is the only way to be sure the
 * refusal comes from the thing named rather than from something else the
 * hand-written file also got wrong.
 */

const SKELETON = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA((''));
ENDSEC;
DATA;
#1 = CARTESIAN_POINT('',(0.,0.,0.));
ENDSEC;
END-ISO-10303-21;
`;

const cylinder = (): string =>
  readFileSync(new URL("./fixtures/b.step", import.meta.url), "utf8");

/** The one-string mutation, applied where it is expected to appear exactly once. */
function mutate(text: string, from: string, to: string): string {
  const count = text.split(from).length - 1;
  if (count !== 1) throw new Error(`"${from}" appears ${count}× — the mutation is ambiguous`);
  return text.replace(from, to);
}

function refusalOfParse(text: string): Refusal {
  const parsed = parseStepFile(text);
  if (parsed.ok) throw new Error("expected a refusal, got a file");
  return parsed.refusal;
}

function tol(): Tolerance {
  const t = tolerance(1e-7, 0.05);
  if (!t.ok) throw new Error("unreachable");
  return t.value;
}

function parsed(text: string): StepFile {
  const file = parseStepFile(text);
  if (!file.ok) throw new Error(`fixture must parse: ${file.refusal.key}`);
  return file.value;
}

/** Mesh the cylinder's side face after a mutation, expecting a refusal. */
function refusalOfFace(
  text: string,
  faceId = 17,
  loops?: StepContext["loops"],
): Refusal {
  const file = parsed(text);
  const context = readContext(file, tol());
  if (!context.ok) throw new Error(context.refusal.key);
  const meshed = meshFace(file, faceId, loops ? { ...context.value, loops } : context.value);
  if (meshed.ok) throw new Error("expected a refusal, got a mesh");
  return meshed.refusal;
}

export const STEP_REACH: Partial<Record<RefusalKey, () => Refusal>> = {
  // ── The exchange structure (ISO 10303-21) ────────────────────────────────
  "geometry.refuse.stepNotAPart21File": () => refusalOfParse("not a step file at all\n"),
  "geometry.refuse.stepUnterminatedString": () =>
    refusalOfParse(SKELETON.replace("FILE_SCHEMA((''));", "FILE_SCHEMA(('oops);")),
  "geometry.refuse.stepUnterminatedComment": () => refusalOfParse(`/* never closed\n${SKELETON}`),
  "geometry.refuse.stepUnexpectedCharacter": () =>
    refusalOfParse(mutate(SKELETON, "#1 = CARTESIAN_POINT", "% = CARTESIAN_POINT")),
  "geometry.refuse.stepUnexpectedToken": () =>
    refusalOfParse(mutate(SKELETON, "#1 = CARTESIAN_POINT('',(0.,0.,0.));", "#1 = ;")),
  "geometry.refuse.stepMissingSection": () => refusalOfParse(SKELETON.replace("HEADER;\n", "")),
  "geometry.refuse.stepDuplicateInstance": () =>
    refusalOfParse(
      mutate(
        SKELETON,
        "#1 = CARTESIAN_POINT('',(0.,0.,0.));",
        "#1 = CARTESIAN_POINT('',(0.,0.,0.));\n#1 = CARTESIAN_POINT('',(1.,0.,0.));",
      ),
    ),
  "geometry.refuse.stepUnresolvedReference": () =>
    refusalOfParse(
      mutate(SKELETON, "#1 = CARTESIAN_POINT('',(0.,0.,0.));", "#1 = VERTEX_POINT('',#9);"),
    ),
  "geometry.refuse.stepTruncated": () =>
    refusalOfParse(SKELETON.replace("END-ISO-10303-21;\n", "")),

  // ── Units and the file's own accuracy ────────────────────────────────────
  "geometry.refuse.stepNoUnitContext": () => {
    // A well-formed file that simply never says what its numbers mean.
    const context = readContext(parsed(SKELETON), tol());
    if (context.ok) throw new Error("expected a refusal");
    return context.refusal;
  },
  "geometry.refuse.stepUnknownUnit": () => {
    // A length measured in grams. Files do not do this; readers that assume
    // metres without looking do.
    const context = readContext(
      parsed(mutate(cylinder(), "SI_UNIT(.MILLI.,.METRE.)", "SI_UNIT(.MILLI.,.GRAM.)")),
      tol(),
    );
    if (context.ok) throw new Error("expected a refusal");
    return context.refusal;
  },

  // ── Geometry this tier does not carry (by design, not a gap) ─────────────
  "geometry.refuse.stepUnsupportedCurve": () => {
    const file = parsed(mutate(cylinder(), "#25 = CIRCLE('',#26,8.);", "#25 = POLYLINE('',(#27));"));
    const context = readContext(file, tol());
    if (!context.ok) throw new Error(context.refusal.key);
    const curve = readCurve(file, 25, context.value);
    if (curve.ok) throw new Error("expected a refusal");
    return curve.refusal;
  },
  /**
   * ⚠⚠⚠ **DRAFT DEPENDS ON `OFFSET_SURFACE` STAYING REFUSED.** Since
   * 2026-09-23, Draft's `fixtures/step/partial-body-offset-surface.step` (a
   * box fixture with one plane wrapped in a zero-distance `OFFSET_SURFACE`)
   * is Draft's ONLY witness for a partially built, withheld
   * body. It took that job over from `nist-ftc-11-mm.stp` once the closed-circle
   * fix made that file build.
   *
   * ▶ Whoever makes the kernel read offset surfaces breaks this witness AND
   * Draft's, in the same commit. Name that file in the change, and give Draft
   * a replacement before the pin moves.
   */
  "geometry.refuse.stepUnsupportedSurface": () => {
    const file = parsed(
      mutate(cylinder(), "#31 = CYLINDRICAL_SURFACE('',#32,8.);", "#31 = OFFSET_SURFACE('',#32,8.,.T.);"),
    );
    const context = readContext(file, tol());
    if (!context.ok) throw new Error(context.refusal.key);
    const surface = readSurface(file, 31, context.value);
    if (surface.ok) throw new Error("expected a refusal");
    return surface.refusal;
  },
  "geometry.refuse.stepDegenerateGeometry": () => {
    const file = parsed(mutate(cylinder(), "#25 = CIRCLE('',#26,8.);", "#25 = CIRCLE('',#26,0.);"));
    const context = readContext(file, tol());
    if (!context.ok) throw new Error(context.refusal.key);
    const curve = readCurve(file, 25, context.value);
    if (curve.ok) throw new Error("expected a refusal");
    return curve.refusal;
  },
  "geometry.refuse.stepPointNotOnCurve": () => {
    // Recovering an edge's parameter range means projecting its vertices onto
    // its curve. A vertex that is not on the curve is a malformed edge, and
    // "the nearest parameter" would be an answer to a different question.
    const built = nurbsCurve(
      {
        degree: 3,
        controls: [v3(0, 0, 0), v3(1, 4, 0), v3(5, 4, 0), v3(6, 0, 0)],
        knots: [0, 0, 0, 0, 1, 1, 1, 1],
      },
      tol(),
    );
    if (!built.ok) throw new Error("unreachable");
    const found = paramAtPoint(
      { kind: "bspline", id: 1, curve: built.value },
      v3(100, 100, 100),
      tol(),
    );
    if (found.ok) throw new Error("expected a refusal");
    return found.refusal;
  },

  // ── Topology and trimming ────────────────────────────────────────────────
  "geometry.refuse.stepUnsupportedTopology": () =>
    refusalOfFace(mutate(cylinder(), "#19 = EDGE_LOOP(", "#19 = POLY_LOOP(")),
  "geometry.refuse.stepFaceNotClosed": () =>
    refusalOfFace(mutate(cylinder(), "#17 = ADVANCED_FACE('',(#18),#31,.T.);", "#17 = ADVANCED_FACE('',(),#31,.T.);")),
  /**
   * ⚠⚠ **A B-SPLINE face with its pcurves renamed away, and it used to be a
   * cylinder.**
   *
   * ⚠⚠ **Re-pointed THREE times as the inverse learned more, and each move
   * narrowed the claim.** A pcurve-less cylinder stopped reaching it when the
   * analytic inversion landed; a `B_SPLINE_SURFACE` stopped reaching it when the
   * Newton inversion landed. **What is left is `h.step`'s `SURFACE_OF_REVOLUTION`
   * — a swept surface, which this reader cannot invert by either method.**
   *
   * ⚠ The catalogue's demand that every refusal be REACHED is what forced the
   * question each time, rather than leaving a key nobody could trigger.
   *
   * ⚠ The refusal is unchanged and its meaning has narrowed: it no longer says
   * "this file omits parameter curves", it says **"this file omits them for a
   * surface this reader cannot invert"**. That is a smaller claim and a truer
   * one.
   */
  /**
   * ⚠⚠ **Re-pointed 2026-09-23.** Stripping `h.step`'s pcurves used to reach
   * this under the default, because face 32 is a SURFACE_OF_REVOLUTION and the
   * inverse had no route for swept surfaces. It has one now (`uvOnSwept`), so
   * the same file meshes. What still refuses a missing pcurve is a caller
   * who asked for pcurves only, `loops: "fromFileOnly"`, which is the honest
   * residue of this key. The other residue is an extrusion of a line along
   * itself, witnessed in `invert.test.ts`.
   */
  "geometry.refuse.stepNoParameterCurve": () =>
    refusalOfFace(
      readFileSync(new URL("./fixtures/h.step", import.meta.url), "utf8")
        .split("PCURVE(")
        .join("PCURVE_MISSING("),
      32,
      "fromFileOnly",
    ),
  /**
   * ⚠⚠ **A face the band mesher builds and `meshFace` then rejects**, because
   * the result is 382× outside the tolerance it was handed.
   *
   * ⚠ Reached through the REAL fixture rather than a hand-written one, unlike
   * every other case in this file. The malformed-file cases here are written by
   * hand because no writer emits them; this one is the opposite — it is a
   * conformant file from a commercial CAD system that this reader cannot yet
   * mesh correctly, and inventing a small file to stand in for it would be
   * inventing the very thing the refusal exists to report.
   */
  /**
   * ⚠⚠ **Reached by asking for a FINER tolerance than the division cap can
   * meet**, which is the last thing still reaching it and is the honest cause.
   *
   * Every face of NIST's part meshes at τ = 0.005 and coarser. At **τ = 0.001**
   * two of them cannot: the rows through a curved band are bounded by
   * `MAX_DOMAIN_DIVISIONS`, a structural cap rather than a tolerance, and past
   * that point the mesher has nothing left to try.
   *
   * ⚠ It has been re-pointed twice as the work advanced — from four cylinders
   * whose fault was the rim pairing, then from a toroidal band that needed rows.
   * **Each move narrowed the claim**, and the catalogue's reach requirement is
   * what forced the question each time rather than leaving a key nobody could
   * trigger.
   */
  /**
   * ⚠⚠ Reached by asking for τ = 1e-5 on a toroidal band, where the
   * construction would need **11.7 million triangles for one face.** Predicted
   * and refused before anything is allocated — running it exhausts the heap,
   * and a crash is the one failure mode that cannot report itself.
   */
  /**
   * ⚠⚠ Reached by asking where a point that is NOT on a B-spline surface sits on
   * it. Newton converges happily to the nearest place instead, which is a
   * plausible answer to a question nobody asked — only the residual against the
   * point actually asked about can tell the two apart.
   *
   * ⚠ `e.step`'s face `#139` reaches it for real, with its pcurves removed and a
   * residual of **19.79**. That is not a convergence subtlety; the solve never
   * gets near, and the cause is not yet established.
   */
  /**
   * ⚠⚠ **Re-pointed once already.** `e.step#139` reached this until the seed was
   * made a hint rather than a commitment — its two-point straight edge seeded
   * the second point from the far corner of the patch. **It meshes now**, so the
   * case is a point that is genuinely NOT on the surface: 1000 units off it, at
   * which no seed in the domain can reach it.
   *
   * ⚠ That is the honest residue of this refusal. It no longer means "the solver
   * had a bad start"; it means **the point does not lie on the face it is
   * claimed to lie on.**
   */
  "geometry.refuse.surfaceInversionDidNotConverge": () => {
    const file = parsed(readFileSync(new URL("./fixtures/i.step", import.meta.url), "utf8"));
    const context = readContext(file, tol());
    if (!context.ok) throw new Error(context.refusal.key);
    const rings = readFaceRings(file, 17, context.value);
    if (!rings.ok) throw new Error(rings.refusal.key);
    const p = rings.value.rings[0].xyz[0];
    const off = v3(p.x + 1000, p.y, p.z);
    const r = uvAlongSurface(rings.value.surface, [off], context.value.tolerance);
    if (r.ok) throw new Error("expected a refusal, got parameters");
    return r.refusal;
  },
  "geometry.refuse.stepMeshTooLarge": () => {
    const file = parsed(
      readFileSync(new URL("./fixtures/nist-ftc-06-inch.stp", import.meta.url), "utf8"),
    );
    const fine = tolerance(1e-9, 1e-5);
    if (!fine.ok) throw new Error("tolerance");
    const context = readContext(file, fine.value);
    if (!context.ok) throw new Error(context.refusal.key);
    const meshed = meshFace(file, 339, context.value);
    if (meshed.ok) throw new Error("expected a refusal, got a mesh");
    return meshed.refusal;
  },
  "geometry.refuse.stepFaceOutsideTolerance": () => {
    const file = parsed(
      readFileSync(new URL("./fixtures/nist-ftc-06-inch.stp", import.meta.url), "utf8"),
    );
    const fine = tolerance(1e-9, 0.001);
    if (!fine.ok) throw new Error("tolerance");
    const context = readContext(file, fine.value);
    if (!context.ok) throw new Error(context.refusal.key);
    for (const id of [304, 353, 339, 340]) {
      const meshed = meshFace(file, id, context.value);
      if (!meshed.ok) return meshed.refusal;
    }
    throw new Error("expected a refusal, got a mesh");
  },
  "geometry.refuse.stepParameterCurveDisagrees": () => {
    // ⚠ The surface moved and the pcurves did not. A file like this is
    // internally inconsistent — the parameter-space curves no longer land on
    // the surface they claim to lie in — and the correspondence solve is the
    // only thing that can notice.
    const file = parsed(
      mutate(cylinder(), "#31 = CYLINDRICAL_SURFACE('',#32,8.);", "#31 = CYLINDRICAL_SURFACE('',#32,9.5);"),
    );
    const context = readContext(file, tol());
    if (!context.ok) throw new Error(context.refusal.key);
    /**
     * ⚠⚠⚠ **`loops` pinned, because the DEFAULT no longer produces this.**
     * `fromFileUnlessUnusable` became the default on 2026-09-20 and its whole
     * purpose is to derive a loop instead of refusing here — so under it this
     * key has no witness at all, and the reachability gate said so the moment
     * the default moved. That is the gate working: **changing a default can
     * retire a refusal without anyone deciding to.**
     *
     * ⚠ The key is NOT retired. It is still what `fromFileOnly` and
     * `fromFileElseInvert` give, and it is still the signal the fallback acts
     * on internally. Pinning the mode here says which caller can still see it.
     */
    const rings = readFaceRings(file, 17, { ...context.value, loops: "fromFileElseInvert" });
    if (rings.ok) throw new Error("expected a refusal");
    return rings.refusal;
  },

  // ── Triangulating the trimmed face ───────────────────────────────────────
  "geometry.refuse.polygonTooSmall": () => {
    const result = triangulate([v2(0, 0), v2(1, 0)], []);
    if (result.ok) throw new Error("expected a refusal");
    return result.refusal;
  },
  "geometry.refuse.polygonTooManyVertices": () => {
    // ⚠ A ring, not a mess — this refusal is about COST, not about the shape
    // being wrong. 4001 points on a circle is a perfectly good trimming loop
    // and the ear clipper would produce a perfectly good triangulation of it,
    // in about four seconds for the one face. Refusing with the number in it
    // lets the caller ask for a coarser tolerance instead of waiting.
    const ring = Array.from({ length: 4001 }, (_, i) => {
      const angle = (2 * Math.PI * i) / 4001;
      return v2(Math.cos(angle), Math.sin(angle));
    });
    const result = triangulate(ring, []);
    if (result.ok) throw new Error("expected a refusal");
    return result.refusal;
  },
  "geometry.refuse.polygonHoleNotInside": () => {
    const result = triangulate(
      [v2(0, 0), v2(1, 0), v2(1, 1), v2(0, 1)],
      [[v2(5, 5), v2(6, 5), v2(6, 6)]],
    );
    if (result.ok) throw new Error("expected a refusal");
    return result.refusal;
  },
  "geometry.refuse.polygonNotSimple": () => {
    // A loop with no interior at all — four collinear points. Every candidate
    // ear has zero area, so none is convex and none can be cut. A trimming loop
    // that collapses like this is a degenerate face, and shape healing on
    // malformed input is not done here.
    const result = triangulate([v2(0, 0), v2(1, 0), v2(2, 0), v2(3, 0)], []);
    if (result.ok) throw new Error("expected a refusal");
    return result.refusal;
  },

  // ── Surfaces ─────────────────────────────────────────────────────────────
  "geometry.refuse.controlNetNotRectangular": () => {
    const built = nurbsSurface(
      {
        degreeU: 1,
        degreeV: 1,
        controls: [
          [v3(0, 0, 0), v3(1, 0, 0)],
          [v3(0, 1, 0)],
        ],
        knotsU: [0, 0, 1, 1],
        knotsV: [0, 0, 1, 1],
      },
      tol(),
    );
    if (built.ok) throw new Error("expected a refusal");
    return built.refusal;
  },
};
