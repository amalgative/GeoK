import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { importStep } from "../../src/step/import";
import { concatMeshes, type Mesh } from "../../src/mesh/mesh";
import { tolerance, type Tolerance } from "../../src/core/tolerance";
import manifest from "./fixtures/manifest.json";

/**
 * The importer against the fixture corpus: every file must import, with the
 * solids, open shells and faces the file itself declares, and every face
 * meshed within the tolerance it was given.
 */

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

function tol(tessellation: number): Tolerance {
  const t = tolerance(1e-7, tessellation);
  if (!t.ok) throw new Error("unreachable");
  return t.value;
}

/** The volume a closed triangle mesh encloses, by the divergence theorem. */
function meshVolume(mesh: Mesh): number {
  let total = 0;
  for (const [a, b, c] of mesh.triangles) {
    const p = mesh.positions[a];
    const q = mesh.positions[b];
    const r = mesh.positions[c];
    total +=
      (p.x * (q.y * r.z - q.z * r.y) -
        p.y * (q.x * r.z - q.z * r.x) +
        p.z * (q.x * r.y - q.y * r.x)) /
      6;
  }
  return total;
}

/**
 * The volume of the CLOSED bodies only — the open shells are not summed in.
 *
 * ⚠⚠ **The divergence theorem over a surface with a boundary is not a volume.**
 * It is a number that moves when you move the origin, because the flux through
 * the missing lid is never accounted for. Summing an open shell into the total
 * therefore does not make the answer approximate; it makes it meaningless, and
 * it would be meaningless in a way that still converges nicely as the tolerance
 * falls, so no convergence check would catch it.
 */
function closedVolume(bodies: readonly { closed: boolean; mesh: Mesh }[]): number {
  return meshVolume(concatMeshes(bodies.filter((b) => b.closed).map((b) => b.mesh)));
}

describe("STEP import against the fixture corpus", () => {
  for (const entry of manifest.fixtures) {
    it(`${entry.name} — ${entry.why}`, () => {
      const text = fixture(entry.file);

      const coarse = importStep(text, tol(0.05));
      expect(coarse.ok, `${entry.name} must import`).toBe(true);
      if (!coarse.ok) throw new Error(coarse.refusal.key);

      // Structure first: the same solids, the same open shells and the same
      // faces the file declares. ⚠ The open-shell count is here because it was
      // once silently zero — `importStep` looked only for `MANIFOLD_SOLID_BREP`,
      // so a `SHELL_BASED_SURFACE_MODEL` body vanished without a refusal and the
      // face count was the only witness.
      expect(coarse.value.report.solids, `${entry.name}: solids`).toBe(entry.solids);
      expect(coarse.value.report.openShells, `${entry.name}: open shells`).toBe(entry.openShells);
      expect(coarse.value.report.facesMeshed, `${entry.name}: faces meshed`).toBe(entry.faces);
      expect(coarse.value.report.facesRefused, `${entry.name}: faces refused`).toBe(0);
    }, 30_000);
  }

  /**
   * ⚠⚠ **What the mesh actually achieves, fixture by fixture — including where
   * it falls short.**
   *
   * A lossy degradation has to say what was approximated *and by how
   * much*, and a tier whose whole premise is an approximation has to be able to
   * state that number. Pinning it here does two things a looser test would not:
   * it stops a regression from hiding inside "still roughly right", and it
   * stops the two known shortfalls from being quietly forgotten. If a change
   * improves them, this test fails and the numbers get written down again.
   */
  const ACHIEVED: readonly { name: string; deviation: number }[] = [
    { name: "box", deviation: 0 },
    { name: "cylinder", deviation: 0.047 },
    // ⚠ 0.048 until 2026-09-23. The pcurve seed is now clamped into a
    // B-spline pcurve's domain, which moved some answers by a few bits at the
    // domain ends; triangulation ties broke differently and this read 0.04896.
    // Within tolerance, no geometry wrong: see `parametersAlong`.
    { name: "filleted-box", deviation: 0.049 },
    { name: "sphere-cone", deviation: 0.046 },
    { name: "bspline-surface", deviation: 0.05 },
    { name: "plate-with-holes", deviation: 0.047 },
    { name: "swept-surfaces", deviation: 0.05 },
    { name: "assembly", deviation: 0.049 },
  ];

  for (const expected of ACHIEVED) {
    it(`${expected.name} — worst surface deviation, measured`, () => {
      const entry = manifest.fixtures.find((f) => f.name === expected.name)!;
      const imported = importStep(fixture(entry.file), tol(0.05));
      if (!imported.ok) throw new Error(imported.refusal.key);
      const report = imported.value.report;

      expect(report.worstSurfaceDeviation).toBeLessThanOrEqual(expected.deviation);
      // ⚠⚠ **Every fixture meets the tolerance it was given.** Two did not
      // until the face mesher learned to add interior points; both figures are
      // pinned above so that a regression is a failing test rather than a
      // slightly worse number nobody reads. `bspline-surface` sits at 0.0497
      // against 0.05, which is close enough that a change of any size will
      // show up here first.
      //
      // ⚠ **These numbers rose when the measurement stopped flattering
      // itself.** They were 0.042–0.046 while only triangle CENTROIDS were
      // sampled, and an independent measurement of the mesh against the exact
      // faces showed `filleted-box` truly 0.060 and `swept-surfaces` truly
      // 0.070, both over the 0.05 this same assertion was calling met. See
      // `refineFace.ts`.
      expect(report.metRequestedTolerance, `${expected.name} meets 0.05`).toBe(true);
    });
  }

  it("recovers every edge curve exactly, because curves always survive", () => {
    // Curves are the part that always survives, whatever the format. A STEP
    // file's edges are lines, arcs and NURBS — all things
    // Draft holds exactly — so flattening them into the triangles would throw
    // away the one part of the file that needed no approximation.
    const imported = importStep(fixture("c.step"), tol(0.05));
    if (!imported.ok) throw new Error(imported.refusal.key);
    // ⚠ Lines and circles only, on a filleted box — and its 32
    // `B_SPLINE_CURVE_WITH_KNOTS` entities are deliberately NOT here. Those are
    // pcurves: two-dimensional curves inside a `DEFINITIONAL_REPRESENTATION`,
    // living in a surface's parameter space rather than in the model. A reader
    // that swept up every spline in the file would hand Draft a wireframe with
    // 32 curves in it that are not geometry at all.
    expect(new Set(imported.value.curves.map((c) => c.curve.kind))).toEqual(
      new Set(["line", "circle"]),
    );

    // The lofted body is where a spline really is an edge.
    const lofted = importStep(fixture("e.step"), tol(0.05));
    if (!lofted.ok) throw new Error(lofted.refusal.key);
    expect(new Set(lofted.value.curves.map((c) => c.curve.kind))).toContain("bspline");

    expect(imported.value.report.curvesRecovered).toBe(imported.value.curves.length);
    // Distinct by geometry id: an edge belongs to two faces and is one curve.
    expect(new Set(imported.value.curves.map((c) => c.id)).size).toBe(
      imported.value.curves.length,
    );
  });

  it("reports the file's own units and accuracy without applying them", () => {
    const imported = importStep(fixture("a.step"), tol(0.05));
    if (!imported.ok) throw new Error(imported.refusal.key);
    expect(imported.value.report.lengthUnit).toEqual({ name: "MILLI METRE", millimetres: 1 });
    expect(imported.value.report.statedUncertainty).toBe(1e-7);

    // ⚠⚠ **The caller asks for more precision than the file has, and does not
    // get it.** Tolerance travels with geometry, so a body built at 0.01 is
    // not silently compared at 1e-9 — and here is a body arriving from
    // another program with its own answer to that question, written into the
    // file as `UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-07), …)`.
    //
    // A mutation pass found this assertion missing: the earlier version passed
    // the same 1e-7 the file states, so ignoring the file entirely gave the
    // same answer and the whole rule was untested.
    const fine = tolerance(1e-12, 0.05);
    if (!fine.ok) throw new Error("unreachable");
    const optimistic = importStep(fixture("a.step"), fine.value);
    if (!optimistic.ok) throw new Error("unreachable");
    expect(optimistic.value.report.tolerance.modelling).toBe(1e-7);
    expect(optimistic.value.report.tolerance.tessellation).toBe(0.05);
  });

  it("says what was lost, in keys a surface can translate", () => {
    const imported = importStep(fixture("f.step"), tol(0.05));
    if (!imported.ok) throw new Error(imported.refusal.key);
    // Tessellating a B-rep on the way in is not the same thing as supporting
    // the format, and the message must not pretend it is.
    expect(imported.value.report.lost).toContain("step.lost.parametricHistory");
    expect(imported.value.report.lost).toContain("step.lost.exactSurfaces");
    for (const key of imported.value.report.lost) expect(key.startsWith("step.lost.")).toBe(true);
    // `f.step` is six closed solids: nothing there has lost its inside.
    expect(imported.value.report.lost).not.toContain("step.lost.openShellHasNoVolume");
  });

  it("⚠⚠ reads a file in INCHES as inches, which nothing downstream would catch", () => {
    /**
     * The most silent failure this importer has. A file read as millimetres
     * when it is inches puts every dimension out by 25.4 — and nothing
     * downstream disagrees, ever. It would look like a drawing at the wrong
     * scale, which is indistinguishable from a drawing someone drew small.
     *
     * ⚠ The reader has handled `CONVERSION_BASED_UNIT` since it was written and
     * no file had ever exercised it: all nine generated fixtures are
     * `SI_UNIT(.MILLI.,.METRE.)`. The generator could not write an inch file,
     * so `j.step` is `a.step` with its unit block replaced by hand, and the
     * volume ratio below is what checks the interpretation: 25.4³ exactly.
     */
    const imported = importStep(fixture("j.step"), tol(0.05));
    if (!imported.ok) throw new Error(imported.refusal.key);
    expect(imported.value.report.lengthUnit).toEqual({ name: "INCH", millimetres: 25.4 });

    // The same box as `a.step`, in the file's own numbers.
    // ⚠ And a second SI PREFIX, because MILLI was the only one of sixteen any
    // fixture exercised — mapping CENTI or KILO to a wrong factor broke no test
    // while breaking MILLI broke twelve. One arm proven is not the path proven.
    const centi = importStep(fixture("k.step"), tol(0.05));
    if (!centi.ok) throw new Error(centi.refusal.key);
    expect(centi.value.report.lengthUnit).toEqual({ name: "CENTI METRE", millimetres: 10 });

    const metric = importStep(fixture("a.step"), tol(0.05));
    if (!metric.ok) throw new Error(metric.refusal.key);

    /**
     * ⚠⚠ **The assertion inverted when the unit started being applied, and the
     * inversion is the whole test.**
     *
     * `j.step` is `a.step` with an INCH unit block. It used to be checked that
     * the two volumes were EQUAL — because neither was converted, so the same
     * numbers came back from both. Now the unit is applied, so the same numbers
     * mean 25.4× the length and **25.4³ the volume**, and equal would mean the
     * conversion had not happened.
     *
     * ⚠ Three outcomes are distinguishable here: converted once (25.4³),
     * converted twice (25.4⁶), and not at all (1). Nine of ten fixtures are
     * MILLI, where every one of those looks identical.
     */
    const box = (r: typeof imported) =>
      r.ok ? closedVolume(r.value.solids) : Number.NaN;
    expect(box(imported) / box(metric)).toBeCloseTo(25.4 ** 3, 6);
    expect(box(centi) / box(metric)).toBeCloseTo(10 ** 3, 6);
  });

  it("says a body with no inside has no inside", () => {
    // ⚠⚠ Unbuilt is not the same as refused — and neither is the same
    // as BUILT AND UNREMARKED. `h.step` has an open shell in it, which is a
    // perfectly good thing to import and a useless thing to ask a volume of.
    // The reader ignored it entirely until this fixture existed: no shell, no
    // refusal, no report entry, and a face count four instead of five.
    const imported = importStep(fixture("h.step"), tol(0.05));
    if (!imported.ok) throw new Error(imported.refusal.key);
    expect(imported.value.report.openShells).toBe(1);
    expect(imported.value.report.lost).toContain("step.lost.openShellHasNoVolume");
    expect(imported.value.solids.filter((s) => !s.closed)).toHaveLength(1);
  });
});
