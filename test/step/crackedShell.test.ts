import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { importStep, unsharedEdgeCount } from "../../src/step/import";
import { tolerance } from "../../src/core/tolerance";
import { v3 } from "../../src/core/vec";

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

const tol = () => {
  const t = tolerance(1e-7, 0.05);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/**
 * ⚠⚠ **`closed` is what the FILE asserts; watertightness is what the MESH is.**
 *
 * `closed` comes from `recordNamed(shell, "CLOSED_SHELL")` and is never derived,
 * while `import.ts` uses it to decide whether a volume is meaningful. So a file
 * that declares a closed shell this reader cannot mesh watertight yields a
 * confident wrong volume unless somebody is told.
 *
 * ⚠ That is not hypothetical: an untrimmed torus imported with 114 edges used
 * once and `closed: true`, and it went unnoticed because no fixture contained a
 * `TOROIDAL_SURFACE`. The seam is fixed; this is the check that does not depend
 * on us having thought of the input.
 *
 * ⚠ `test/step/watertight.test.ts` asserts the same agreement across the
 * manifest and finds none broken — 23 bodies, 15 files. **That is a statement
 * about the corpus, not about the reader**, which is why the check also runs at
 * import time on files nobody here wrote.
 */

/**
 * `a.step` with ONE pcurve moved 5 units PERPENDICULAR to itself: five faces
 * mesh, one refuses with `stepParameterCurveDisagrees`, and the body is
 * withheld. The only input here that reaches the partial-body path.
 *
 * ⚠ Built in memory rather than dropped in `fixtures/`, because
 * `test/fillet/importedTally.test.ts` globs that directory and pins per-edge
 * counts across everything in it. A negative fixture that shifts a corpus
 * tally by eight edges makes two unrelated numbers wrong, and the next
 * person has to work out whether that was a regression.
 *
 * ⚠ Sliding the pcurve ALONG its own direction is accepted instead, and
 * correctly — same line, reparameterised. Measured both ways before choosing,
 * because a fixture that refuses for the wrong reason tests the wrong thing.
 */
/**
 * ⚠⚠⚠ **`loops` pinned, because the DEFAULT stopped producing a refusal here.**
 *
 * `fromFileUnlessUnusable` became the default on 2026-09-20, and its whole
 * purpose is to derive a loop where the file's pcurve disagrees — which is
 * exactly what `partiallyRefusing()` constructs. Under the default the fixture
 * HEALS: zero faces refuse, the partial-body path is never taken, and every
 * test below quietly stops testing anything.
 *
 * ⚠ The vacuity guard caught it, in the words it was written with: *"no face
 * refused — the fixture healed"*. Changing a default can empty a test suite
 * without emptying a single test, and only an assertion about REACHING the path
 * says so.
 */
const PARTIAL_LOOPS = { loops: "fromFileElseInvert" } as const;

const partiallyRefusing = (): string => {
  const src = fixture("a.step");
  const origin = "#39 = CARTESIAN_POINT('',(0.,0.));";
  expect(src.split(origin).length - 1, "a.step changed shape under this test").toBe(1);
  return src.replace(origin, "#39 = CARTESIAN_POINT('',(0.,5.));");
};


describe("a file can assert a closed shell it does not have", () => {
  it("⚠⚠ says so, rather than reporting a confident wrong volume", () => {
    const broken = importStep(fixture("cracked-shell.step"), tol());
    if (!broken.ok) throw new Error(broken.refusal.key);
    expect(broken.value.report.facesMeshed).toBe(5);
    expect(broken.value.report.closedShellsWithCracks).toBe(1);
    expect(broken.value.report.lost).toContain("step.lost.closedShellHasCracks");
    // ⚠ Still reported as a solid, because the FILE says so and that is what
    // the field means. The loss is what tells the difference.
    expect(broken.value.solids[0].closed).toBe(true);
  });

  it("⚠ and the same box with all six faces does not", () => {
    // `cracked-shell.step` is `a.step` with one face dropped from the shell's
    // list and nothing else changed, so this pair isolates the missing face.
    const whole = importStep(fixture("a.step"), tol());
    if (!whole.ok) throw new Error(whole.refusal.key);
    expect(whole.value.report.facesMeshed).toBe(6);
    expect(whole.value.report.closedShellsWithCracks).toBe(0);
    expect(whole.value.report.lost).not.toContain("step.lost.closedShellHasCracks");
  });

  describe("unsharedEdgeCount", () => {
    // A tetrahedron: four triangles, six edges, each shared by exactly two.
    const tetra = {
      positions: [v3(0, 0, 0), v3(1, 0, 0), v3(0, 1, 0), v3(0, 0, 1)],
      triangles: [
        [0, 2, 1],
        [0, 1, 3],
        [0, 3, 2],
        [1, 2, 3],
      ] as [number, number, number][],
    };

    it("is zero on a closed body and positive on an open one", () => {
      expect(unsharedEdgeCount(tetra)).toBe(0);
      const open = { positions: tetra.positions, triangles: tetra.triangles.slice(0, 3) };
      expect(unsharedEdgeCount(open)).toBe(3);
    });

    it("⚠⚠ counts by POSITION, so a seam of duplicated vertices is not a crack", () => {
      // The same tetrahedron with vertex 0 duplicated: two indices, one point,
      // exactly what a seam or a twice-evaluated pole produces. An index-keyed
      // count would report six cracks here; there are none.
      const seamed = {
        positions: [...tetra.positions, v3(0, 0, 0)],
        triangles: [
          [0, 2, 1],
          [4, 1, 3],
          [4, 3, 2],
          [1, 2, 3],
        ] as [number, number, number][],
      };
      expect(unsharedEdgeCount(seamed)).toBe(0);
    });

    it("⚠ ignores triangles collapsed to a line or a point", () => {
      const withDegenerate = {
        positions: tetra.positions,
        triangles: [...tetra.triangles, [1, 1, 2], [3, 3, 3]] as [number, number, number][],
      };
      expect(unsharedEdgeCount(withDegenerate)).toBe(0);
    });

    it("⚠ counts a fold — an edge used by three triangles — as unshared", () => {
      const folded = {
        positions: [...tetra.positions, v3(1, 1, 1)],
        triangles: [...tetra.triangles, [1, 2, 4]] as [number, number, number][],
      };
      // Edge 1–2 now has three users; edges 1–4 and 2–4 have one each.
      expect(unsharedEdgeCount(folded)).toBe(3);
    });
  });
});

describe("⚠⚠⚠ and now the crack is DESCRIBED, not just counted", () => {
  /**
   * `closedShellsWithCracks` answers "how many bodies are broken?" and nothing
   * else. That was measured, and it costs this much: injected into a
   * clean solid, a gap of 1e-18, a gap of 5 mm and a missing face were all the
   * same observation. `ImportedSolid.defects` carries the description.
   *
   * ⚠ Wired here rather than left as an exported function nobody calls. The
   * diagnostic existed for one commit with zero callers in `src/`, which is
   * "built is not delivered" — a caller would have had to know to fetch the
   * mesh, rebuild the face lookup, and call it themselves.
   */
  it("⚠⚠ the repo's one broken fixture names the faces around the hole", () => {
    const broken = importStep(fixture("cracked-shell.step"), tol());
    expect(broken.ok).toBe(true);
    if (!broken.ok) return;
    const solid = broken.value.solids.find((s) => s.defects.length > 0);
    expect(solid, "a cracked shell reported no defects").toBeDefined();
    const faces = [...new Set(solid!.defects.flatMap((d) => d.faces))];
    // The face removed from the CLOSED_SHELL was bounded by four others.
    expect(faces.length).toBe(4);
    for (const f of faces) expect(f).toBeGreaterThan(0);
  });

  it("⚠⚠⚠ missing material reads as MODEL scale, which is how it differs from a gap", () => {
    const broken = importStep(fixture("cracked-shell.step"), tol());
    expect(broken.ok).toBe(true);
    if (!broken.ok) return;
    const solid = broken.value.solids.find((s) => s.defects.length > 0)!;
    const near = solid.defects.flatMap((d) =>
      d.kind === "openEdge" && d.nearest !== null ? [d.nearest.distance] : [],
    );
    expect(near.length).toBeGreaterThan(0);
    /**
     * ⚠ The whole point. A weldable gap puts a partner a rounding error away;
     * here the nearest candidate is a box edge away, so a caller comparing
     * against `statedUncertainty` (1e-7 mm for this file) refuses instead of
     * welding. This module never made that decision — it supplied the number.
     */
    expect(Math.min(...near)).toBeGreaterThan(1);
  });

  it("⚠⚠ the count and the description cannot disagree", () => {
    // Two answers to one question that could drift apart would be worse than
    // either alone, so they are gated on the same condition.
    for (const name of ["a.step", "cracked-shell.step", "h.step", "c.step"]) {
      const r = importStep(fixture(name), tol());
      expect(r.ok, name).toBe(true);
      if (!r.ok) continue;
      const withDefects = r.value.solids.filter((s) => s.defects.length > 0).length;
      expect(withDefects, `${name}: count and description disagree`).toBe(
        r.value.report.closedShellsWithCracks,
      );
    }
  });

  it("⚠ an OPEN shell is not flooded with its own rim", () => {
    // Rim edges are used once by design. Reporting them would bury a real
    // finding under hundreds of non-findings.
    const r = importStep(fixture("h.step"), tol());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const open = r.value.solids.filter((s) => !s.closed);
    expect(open.length, "h.step no longer has an open shell").toBeGreaterThan(0);
    for (const s of open) expect(s.defects).toEqual([]);
  });

  it("⚠⚠⚠ the distances are MILLIMETRES, on a file that is not", () => {
    /**
     * The frame trap this repository already has a retired loss key for. The
     * defects are computed from the SCALED mesh, so an inch file's gap must
     * come back 25.4x its value in file units — measured, not asserted from
     * the code's shape.
     */
    const D = 0.001;
    const gap = (src: string): string => {
      const vp = /#(\d+) = VERTEX_POINT\('',#(\d+)\);/.exec(src)!;
      const pt = new RegExp(`#${vp[2]} = CARTESIAN_POINT\\('',\\(([^)]*)\\)\\);`).exec(src)!;
      const nums = pt[1]!.split(",").map(Number);
      let done = false;
      const out = src.replace(new RegExp(`(#\\d+ = EDGE_CURVE\\('',)#${vp[1]}(,)`), (m, a, b) =>
        done ? m : ((done = true), `${a}#90002${b}`),
      );
      return out.replace(
        "ENDSEC;\nEND-ISO-10303-21;",
        `#90001 = CARTESIAN_POINT('',(${nums[0]! + D},${nums[1]},${nums[2]}));\n#90002 = VERTEX_POINT('',#90001);\nENDSEC;\nEND-ISO-10303-21;`,
      );
    };
    const nearest = (name: string): number => {
      const r = importStep(gap(fixture(name)), tol());
      expect(r.ok, name).toBe(true);
      if (!r.ok) throw new Error("unreachable");
      const ds = r.value.solids.flatMap((s) =>
        s.defects.flatMap((d) =>
          d.kind === "openEdge" && d.nearest !== null ? [d.nearest.distance] : [],
        ),
      );
      expect(ds.length, `${name} produced no gap`).toBeGreaterThan(0);
      return Math.min(...ds);
    };
    expect(nearest("a.step")).toBeCloseTo(D, 12);
    // ⚠ The same 0.001 in a file that measures in inches is 0.0254 mm.
    expect(nearest("a-inch.step")).toBeCloseTo(D * 25.4, 12);
  });
});

describe("⚠⚠⚠ faceSpans must describe the mesh it indexes", () => {
  /**
   * Found by the first file from a commercial modeller ever run through this
   * reader. A body with
   * some faces refused has its mesh WITHHELD — deliberately, with
   * `step.lost.incompleteBodyWithheld` — and the withholding is written as a
   * spread:
   *
   *     { ...solid.value, mesh: { positions: [], triangles: [] } }
   *
   * ⚠ **A spread in a transform is a whitelist of the fields you thought
   * about.** `faceSpans` was added the same day and rode straight past it, so
   * the result carried 384 spans describing an array with nothing in it. No
   * fixture caught it, because on this corpus the branch is never taken.
   *
   * The invariant below is deliberately structural rather than tied to that
   * one path: any future field that summarises the mesh has the same hazard,
   * and this fails the moment the two stop agreeing.
   */
  const everyFixture = [
    "a.step", "b.step", "c.step", "d.step", "e.step", "f.step", "g.step",
    "h.step", "i.step", "j.step", "k.step", "l.step", "m.step", "n.step",
    "o.step", "torus.step", "cracked-shell.step", "a-inch.step",
    "a-no-pcurve.step", "nist-ftc-06-inch.stp",
  ];


  it("⚠⚠ the spans cover exactly the triangles, on every fixture", () => {
    for (const name of [...everyFixture, "<partially refusing>"]) {
      const r = importStep(name.startsWith("<") ? partiallyRefusing() : fixture(name), tol(), PARTIAL_LOOPS);
      expect(r.ok, name).toBe(true);
      if (!r.ok) continue;
      for (const s of r.value.solids) {
        const total = s.faceSpans.reduce((n, sp) => n + sp.count, 0);
        expect(total, `${name}: spans cover ${total} of ${s.mesh.triangles.length} triangles`).toBe(
          s.mesh.triangles.length,
        );
        for (const sp of s.faceSpans) {
          expect(sp.from, `${name}: span starts before the mesh`).toBeGreaterThanOrEqual(0);
          expect(
            sp.from + sp.count,
            `${name}: span ${sp.id} runs past the end of the mesh`,
          ).toBeLessThanOrEqual(s.mesh.triangles.length);
        }
      }
    }
  });

  it("⚠⚠⚠ the partial-body path is REACHED, so the two tests above are not vacuous", () => {
    /**
     * The guard on the guard. `a-pcurve-disagrees.step` is `a.step` with one
     * pcurve moved perpendicular to itself: five faces mesh, one refuses, and
     * the body is withheld with `step.lost.incompleteBodyWithheld`.
     *
     * ⚠ Sliding that pcurve ALONG its own direction instead is accepted, and
     * correctly — it is the same line, reparameterised. Measured both ways
     * before choosing the perturbation, because a fixture that refuses for the
     * wrong reason tests the wrong thing.
     */
    const r = importStep(partiallyRefusing(), tol(), PARTIAL_LOOPS);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.report.facesMeshed, "no face meshed — wrong kind of break").toBeGreaterThan(0);
    expect(r.value.report.facesRefused, "no face refused — the fixture healed").toBeGreaterThan(0);
    expect(r.value.report.lost).toContain("step.lost.incompleteBodyWithheld");
  });

  it("⚠ and an empty mesh carries no spans at all", () => {
    // The specific shape of the defect: 384 spans, 0 triangles.
    for (const name of [...everyFixture, "<partially refusing>"]) {
      const r = importStep(name.startsWith("<") ? partiallyRefusing() : fixture(name), tol(), PARTIAL_LOOPS);
      if (!r.ok) continue;
      for (const s of r.value.solids) {
        if (s.mesh.triangles.length === 0) expect(s.faceSpans, name).toEqual([]);
      }
    }
  });
});

describe("⚠⚠⚠ partialBodies — the ruling, and the door out of it", () => {
  /**
   * A body arrives whole or not at all: the ruling of 2026-09-06, paired in
   * the same decision with turning the loop derivation on. The derivation is
   * what makes a partially-built body possible; withholding is what stops one
   * being shown.
   *
   * ⚠⚠ The ruling was made when nothing could reach it — `import.ts` carried a
   * measurement saying files with refusals refuse EVERY face. The first
   * commercial-modeller file measured here meshes 384 and refuses 25. The
   * default is unchanged; the option exists because the data was unreachable
   * without a source edit, which is how that measurement stayed stale for
   * thirteen days.
   */
  it("⚠⚠ the default is withhold, and it is not a mesh with holes", () => {
    const r = importStep(partiallyRefusing(), tol(), PARTIAL_LOOPS);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.report.facesMeshed).toBeGreaterThan(0);
    for (const s of r.value.solids) expect(s.mesh.triangles).toEqual([]);
    expect(r.value.report.lost).toContain("step.lost.incompleteBodyWithheld");
  });

  it("⚠⚠⚠ deliver hands back the geometry the ruling withholds", () => {
    const r = importStep(partiallyRefusing(), tol(), { ...PARTIAL_LOOPS, partialBodies: "deliver" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const tris = r.value.solids.reduce((n, s) => n + s.mesh.triangles.length, 0);
    expect(tris, "deliver returned nothing").toBeGreaterThan(0);
    // And the spans describe it, rather than describing an emptied array.
    for (const s of r.value.solids) {
      expect(s.faceSpans.reduce((n, sp) => n + sp.count, 0)).toBe(s.mesh.triangles.length);
    }
  });

  it("⚠⚠⚠ and the loss key does not claim a withholding that did not happen", () => {
    /**
     * `incompleteBodyWithheld` names an ACTION. Pushing it when the mesh was
     * delivered would report something that did not occur — the failure this
     * file already warns about in its own words: *withholding the mesh while
     * lying about the count would be the same failure one level down.*
     *
     * ⚠ The caller still learns the body is short: `refusedFaces` is pushed
     * either way, and that is the key that means what it says here.
     */
    const delivered = importStep(partiallyRefusing(), tol(), { ...PARTIAL_LOOPS, partialBodies: "deliver" });
    expect(delivered.ok).toBe(true);
    if (!delivered.ok) return;
    expect(delivered.value.report.lost).not.toContain("step.lost.incompleteBodyWithheld");
    expect(delivered.value.report.lost).toContain("step.lost.refusedFaces");
  });

  it("⚠ the counts are identical either way — only the mesh differs", () => {
    // The ruling's own words: the COUNTS are untouched.
    const a = importStep(partiallyRefusing(), tol(), PARTIAL_LOOPS);
    const b = importStep(partiallyRefusing(), tol(), { ...PARTIAL_LOOPS, partialBodies: "deliver" });
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.value.report.facesMeshed).toBe(b.value.report.facesMeshed);
    expect(a.value.report.facesRefused).toBe(b.value.report.facesRefused);
  });

  it("⚠ a file with no refusals is unaffected by the option", () => {
    for (const mode of ["withhold", "deliver"] as const) {
      const r = importStep(fixture("a.step"), tol(), { partialBodies: mode });
      expect(r.ok, mode).toBe(true);
      if (!r.ok) continue;
      expect(r.value.solids[0]!.mesh.triangles.length, mode).toBe(12);
    }
  });
});
