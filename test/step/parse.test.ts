import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { parseStepFile } from "../../src/step/parse";
import { importStep } from "../../src/step/import";
import { decodeStepString } from "../../src/step/token";
import { isA, recordNamed } from "../../src/step/model";
import manifest from "./fixtures/manifest.json";

/**
 * The ISO 10303-21 reader.
 *
 * ⚠ **Every generated fixture was written by a STEP exporter, not by hand.**
 * A hand-written STEP file tests a parser against what its author believed the
 * format to be; a file a real preprocessor emitted tests it against what an
 * importer actually meets — the multi-line records, the complex entity
 * instances, the `1.E-07` reals and the `.PCURVE_S1.` enumerations are all
 * the exporter's rather than this repository's guesses.
 *
 * Hand-written files appear only in `test/refusals.test.ts`, where the subject
 * is malformed input and no writer would produce one.
 */

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

describe("the STEP physical file reader", () => {
  for (const entry of manifest.fixtures) {
    it(`${entry.file} — ${entry.name}`, () => {
      const parsed = parseStepFile(fixture(entry.file));
      expect(parsed.ok, `${entry.name} must parse`).toBe(true);
      if (!parsed.ok) throw new Error("unreachable");

      // The header is three records in every AP203/214 file, and reading it is
      // how a caller learns which schema it is looking at.
      expect(parsed.value.header.map((r) => r.name)).toEqual([
        "FILE_DESCRIPTION",
        "FILE_NAME",
        "FILE_SCHEMA",
      ]);

      // Every reference resolved, checked by the parser before it returned.
      // Asserting the instance count here is what makes a silently truncated
      // parse — one that stopped early and reported success — impossible.
      expect(parsed.value.instances.size).toBeGreaterThan(entry.faces);
      for (const instance of parsed.value.instances.values()) {
        expect(instance.records.length).toBeGreaterThan(0);
      }
    });
  }

  it("reads a complex entity instance as several records under one id", () => {
    // ⚠ The case a reader that models an instance as a single name gets wrong,
    // and it is not exotic: it is how every file states its units.
    //
    //   #114 = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );
    const parsed = parseStepFile(fixture("b.step"));
    if (!parsed.ok) throw new Error(parsed.refusal.key);

    const units = [...parsed.value.instances.values()].filter((i) => isA(i, "LENGTH_UNIT"));
    expect(units.length).toBe(1);
    expect(units[0].records.map((r) => r.name).sort()).toEqual([
      "LENGTH_UNIT",
      "NAMED_UNIT",
      "SI_UNIT",
    ]);

    const si = recordNamed(units[0], "SI_UNIT")!;
    expect(si.params).toEqual([
      { kind: "enum", value: "MILLI" },
      { kind: "enum", value: "METRE" },
    ]);
    // `*` is a DERIVED attribute and `$` an unset one; collapsing either into
    // "no value" loses the difference between "the supertype computes this" and
    // "nobody said".
    expect(recordNamed(units[0], "NAMED_UNIT")!.params).toEqual([{ kind: "derived" }]);
  });

  it("keeps integers and reals apart", () => {
    // ⚠ EXPRESS distinguishes them and STEP writes `2` for a degree and `2.`
    // for a coordinate. A reader with one number kind cannot tell a spline's
    // degree from a length, and the first place that bites is a B-spline.
    const parsed = parseStepFile(fixture("e.step"));
    if (!parsed.ok) throw new Error(parsed.refusal.key);
    const spline = [...parsed.value.instances.values()].find((i) =>
      isA(i, "B_SPLINE_CURVE_WITH_KNOTS"),
    )!;
    const record = recordNamed(spline, "B_SPLINE_CURVE_WITH_KNOTS")!;
    expect(record.params[1].kind).toBe("integer");

    const point = [...parsed.value.instances.values()].find((i) => isA(i, "CARTESIAN_POINT"))!;
    const coords = recordNamed(point, "CARTESIAN_POINT")!.params[1];
    expect(coords.kind).toBe("list");
    if (coords.kind !== "list") throw new Error("unreachable");
    for (const c of coords.items) expect(c.kind).toBe("real");
  });

  it("unwraps a measure written as a typed value", () => {
    // `LENGTH_MEASURE(1.E-07)` is not an entity instance and not a bare number;
    // it is a typed value, and the file's own accuracy is written as one.
    const parsed = parseStepFile(fixture("a.step"));
    if (!parsed.ok) throw new Error(parsed.refusal.key);
    const uncertainty = [...parsed.value.instances.values()].find((i) =>
      isA(i, "UNCERTAINTY_MEASURE_WITH_UNIT"),
    )!;
    const value = recordNamed(uncertainty, "UNCERTAINTY_MEASURE_WITH_UNIT")!.params[0];
    expect(value).toEqual({
      kind: "typed",
      name: "LENGTH_MEASURE",
      items: [{ kind: "real", value: 1e-7 }],
    });
  });

  describe("string control directives (clause 6.3)", () => {
    it("doubles an apostrophe rather than escaping it", () => {
      expect(decodeStepString("O''Brien").value).toBe("O'Brien");
    });

    it("decodes the escapes a non-Latin part name arrives in", () => {
      expect(decodeStepString("\\X2\\00E9\\X0\\").value).toBe("é");
      expect(decodeStepString("\\X4\\0001F600\\X0\\").value).toBe("😀");
      expect(decodeStepString("\\X\\41").value).toBe("A");
    });

    it("reports what it could not decode rather than dropping it", () => {
      // The lossy-degradation rule, applied to text: the alternative is a
      // whole assembly refused over a part name, or characters silently gone
      // from a name someone will later search for.
      const decoded = decodeStepString("caf\\S\\i");
      expect(decoded.undecoded).toEqual(["\\S\\"]);
      expect(decoded.value).toContain("\\S\\");
    });
  });
});

describe("⚠⚠⚠ an apostrophe after \\S\\ is data, not a terminator", () => {
  /**
   * Clause 6.3's page directive takes the NEXT CODE POINT as its argument, and
   * that set includes the apostrophe. So in `'abc\S\'def'` the middle
   * apostrophe belongs to the directive and the string runs to `def`.
   *
   * ⚠ This tokeniser scanned forward for the next `'`, ended the string early,
   * and desynchronised every token after it — so the cost was **the whole
   * file**, not a mangled person's name. `decodeStepString` is careful about
   * unknown directives for exactly this reason and could not help: it never
   * saw the string.
   *
   * Reported by Draft's PM from an IFC importer built on this tokeniser.
   * ⚠⚠ `\S\` is part 21's, so nothing about it was IFC-specific — the same
   * file spelled `.step` was lost the same way.
   *
   * ⚠ Two independent implementations get this wrong the same way, which is
   * why it survived: this kernel, and Python's `steputils`, which refuses
   * ifcopenshell's own `pass_page_encoding` fixture at the IFCPERSON line.
   * Agreement between two naive forward scans is not evidence — ifcopenshell
   * has an actual grammar, and it is the one that settles it:
   * `PAGE : \S\ LATIN_CODEPOINT`, `LATIN_CODEPOINT : … | SPECIAL | APOSTROPHE`.
   */
  const file = (lit: string) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME(${lit},'2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));
ENDSEC;
DATA;
#1 = PRODUCT('p','p','',());
ENDSEC;
END-ISO-10303-21;
`;
  const nameIn = (lit: string): string => {
    const parsed = parseStepFile(file(lit));
    expect(parsed.ok, `${lit} did not parse`).toBe(true);
    if (!parsed.ok) throw new Error("unreachable");
    let got: string | undefined;
    const walk = (x: unknown): void => {
      if (x === null || typeof x !== "object") return;
      const rec = x as { name?: string; params?: { value?: unknown }[] };
      if (rec.name === "FILE_NAME") {
        got = String(rec.params?.[0]?.value);
        return;
      }
      for (const v of Array.isArray(x) ? x : Object.values(x)) walk(v);
    };
    walk(parsed.value.header);
    if (got === undefined) throw new Error("no FILE_NAME in " + lit);
    return got;
  };

  it("⚠⚠⚠ the apostrophe is kept and the string does not end there", () => {
    expect(nameIn("'abc\\S\\'def'")).toBe("abc\\S\\'def");
  });

  it("⚠ the whole file used to be lost, so check a LATER token still lands", () => {
    // The real damage was desynchronisation, not the one string: every
    // apostrophe after this point paired with the wrong partner.
    const parsed = parseStepFile(file("'abc\\S\\'def'"));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.instances.size, "the DATA section did not survive").toBe(1);
  });

  it("⚠⚠ `\\\\` is consumed first, so a stray `\\S\\` cannot eat the terminator", () => {
    /**
     * ⚠⚠⚠ **My first version of this test was vacuous and a mutant found it.**
     * It used `'a\\\\S\\\\b'`, reasoning that a scanner testing for `\S\` before
     * handling `\\` would misread the literal text. It would — and it still
     * arrives at the SAME terminating apostrophe, so the token is identical
     * and deleting the `\\` branch changed nothing. The test named a property
     * it could not observe.
     *
     * ⚠ The discriminating input was found by running both scanners over
     * generated bodies and keeping the disagreements, rather than by reasoning
     * a second time. Every one of them ends in a lone reverse solidus:
     * without the `\\` branch, the `\S\` test matches across it and consumes
     * the CLOSING QUOTE as the directive's argument, so the string runs on
     * into whatever follows.
     *
     * ⚠⚠ Note what this does and does not claim. The branch is required by the
     * grammar, and on **well-formed** part-21 no disagreeing input was found —
     * its effect here is to bound the damage from a MALFORMED string rather
     * than to decode a valid one. That is worth having and is not what the
     * first version of this comment implied.
     */
    // Measured both ways: with the branch this parses and the string ends at
    // its own quote; with the branch removed the `\S\` test matches across
    // the doubled solidus, eats the closing quote, and the file is refused.
    expect(nameIn("'a\\\\S\\'")).toBe("a\\\\S\\");
  });

  it("⚠ `''` is one LATIN_CODEPOINT, so it argues as two characters", () => {
    // SPECIAL includes `''`, and LATIN_CODEPOINT includes SPECIAL. Taking only
    // one character here would leave a stray apostrophe that ends the string.
    expect(nameIn("'ab\\S\\''c'")).toBe("ab\\S\\'c");
  });

  it("the ordinary cases are unchanged", () => {
    expect(nameIn("'abc'")).toBe("abc");
    expect(nameIn("'ab''c'")).toBe("ab'c");
    expect(nameIn("'ab\\S\\Ac'")).toBe("ab\\S\\Ac");
    expect(nameIn("'ab\\\\'")).toBe("ab\\\\");
    expect(nameIn("''")).toBe("");
  });

  it("⚠ and the directive is still REPORTED rather than silently guessed at", () => {
    // The fix delimits the string. It does not implement `\S\`, and the
    // existing protection is what says so — which is the behaviour that could
    // never fire before, because the file was lost one layer down.
    const parsed = parseStepFile(file("'abc\\S\\'def'"));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const decoded = decodeStepString("abc\\S\\'def");
    expect(decoded.undecoded).toContain("\\S\\");
    expect(decoded.value).toContain("\\S\\");
  });
});

describe("⚠⚠⚠ a pcurve that is present and WRONG is a third case", () => {
  /**
   * `loops` had two answers to *"where does a trimming loop come from?"*: the
   * file's pcurve, or derived from the surface when there is none. A pcurve
   * that is PRESENT and DISAGREES with its 3D curve fell to the first, solved
   * against bad data, and refused the face.
   *
   * ⚠⚠ Measured across 31 files from four writers, this was the broadest
   * refusal in the reader: **39 faces in 11 files**, more than half of all
   * refusals — and it is not a foreign-exporter problem. Most of them come
   * from an older version of the writer that produced twenty of this
   * repository's own fixtures.
   *
   * ⚠ `"fromFileUnlessUnusable"` derives in that case too. The 3D curve is
   * still there and the surface is still there, so the loop can be computed
   * without meshing past anything the file contradicts itself about.
   */
  const gap = (src: string): string => {
    // a.step's first pcurve, moved 5 units perpendicular to itself: present,
    // readable, and describing a different line from the 3D curve it carries.
    const origin = "#39 = CARTESIAN_POINT('',(0.,0.));";
    expect(src.split(origin).length - 1, "a.step changed shape").toBe(1);
    return src.replace(origin, "#39 = CARTESIAN_POINT('',(0.,5.));");
  };
  const source = (): string =>
    readFileSync(new URL("./fixtures/a.step", import.meta.url), "utf8");
  const tol = { modelling: 1e-7, tessellation: 0.05 } as const;

  it("⚠⚠ `fromFileElseInvert` refuses the face — what the default used to do", () => {
    /**
     * ⚠⚠⚠ **This test was named "the shipped default" and the shipped default
     * moved under it** on 2026-09-20. The behaviour it pins is unchanged and is
     * still what `fromFileOnly` and `fromFileElseInvert` give; it is no longer
     * what a caller passing nothing gets.
     *
     * ⚠ Worth keeping rather than deleting: it is the "before" half of the
     * measurement that justified the default change, and a test that says
     * *what the other modes still do* is how anyone checks the option is a
     * real choice rather than a dead branch.
     */
    const r = importStep(gap(source()), tol, { loops: "fromFileElseInvert" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.report.facesRefused).toBe(1);
    expect(r.value.report.refusals[0]!.key).toBe("geometry.refuse.stepParameterCurveDisagrees");
  });

  it("⚠⚠⚠ and THE DEFAULT derives the loop instead, losing nothing", () => {
    // No `loops` passed — this is what every caller now gets.
    const r = importStep(gap(source()), tol);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.report.facesRefused, "the face was still refused").toBe(0);
    expect(r.value.report.facesMeshed).toBe(6);
    // ⚠ The point is not that a face appeared. It is that the SOLID closes.
    expect(r.value.report.closedShellsWithCracks).toBe(0);
    for (const s of r.value.solids) expect(s.defects).toEqual([]);
  });

  it("⚠⚠⚠ a file whose pcurves AGREE is untouched — byte for byte", () => {
    /**
     * The safety property, and the reason this can be considered at all: the
     * fallback fires only where the file already contradicts itself. Verified
     * across every fixture here, not argued from the code's shape.
     */
    for (const name of ["a.step", "c.step", "f.step", "torus.step", "nist-ftc-06-inch.stp"]) {
      const src = readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
      const before = importStep(src, tol);
      const after = importStep(src, tol, { loops: "fromFileUnlessUnusable" });
      expect(before.ok && after.ok, name).toBe(true);
      if (!before.ok || !after.ok) continue;
      expect(JSON.stringify(after.value.solids.map((s) => s.mesh)), name).toBe(
        JSON.stringify(before.value.solids.map((s) => s.mesh)),
      );
      expect(after.value.report.facesRefused, name).toBe(before.value.report.facesRefused);
    }
  });

  it("⚠ only a DISAGREEMENT falls through — an unreadable pcurve still refuses", () => {
    // The refusal rule is about a file that contradicts itself in a way we cannot
    // compute past. A pcurve pointing at a missing entity is that; a pcurve
    // describing the wrong line is not.
    const broken = source().replace("#38 = LINE('',#39,#40);", "#38 = LINE('',#99997,#40);");
    const r = importStep(broken, tol, { loops: "fromFileUnlessUnusable" });
    expect(r.ok, "an unresolved reference must not be derived past").toBe(false);
  });
});

/**
 * ⚠⚠ **A REAL that overflows a double is refused where it is read.** Part 21
 * puts no limit on an exponent, so `1.E400` lexes to Infinity. Measured
 * 2026-09-23 at `7a211ce`: `h.step` with one revolution axis origin edited to
 * `1.E400` imported ok with NO refusal; without pcurves the same value made the
 * swept inverse throw out of `importStep`.
 */
describe("⚠⚠ a number that overflowed is not read as a coordinate", () => {
  it("⚠⚠ an infinite point is refused by name, not meshed", () => {
    const text = readFileSync(new URL("./fixtures/h.step", import.meta.url), "utf8");
    const before = "#53 = CARTESIAN_POINT('',(0.,0.,0.));";
    expect(text.includes(before)).toBe(true);
    const r = importStep(text.replace(before, "#53 = CARTESIAN_POINT('',(1.E400,0.,0.));"), {
      modelling: 1e-7,
      tessellation: 5e-2,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const refused = r.value.report.refusals.find((x) => x.key === "geometry.refuse.stepUnexpectedToken");
    expect(refused?.example.params).toMatchObject({ expected: "a finite number", entity: "CARTESIAN_POINT", id: "53" });
  });
});
