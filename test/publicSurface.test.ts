import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import * as kernel from "../src/index";



/**
 * ⚠⚠ **Exercised through the ENTRY POINT, because that is what a consumer
 * depends on and almost nothing here had ever touched it.**
 *
 * A whole tier shipped unreachable because `packaging.test.ts` checked that
 * `index.ts` ships and nothing checked that anything reaches it. Fixing that
 * with `exports.test.ts` closed the door; this closes the corridor. Measured
 * when it was written: **1 of 69 test files imported via the entry point.** The
 * other 68 import source paths directly, so they prove the modules work and say
 * nothing about whether the surface does.
 *
 * ⚠ `tsc` already guarantees the re-exports resolve and typecheck. What it
 * cannot tell you is whether the thing behind a name behaves — an alias
 * pointing at the wrong symbol of the right type typechecks perfectly.
 *
 * ⚠ This is a SMOKE test and says so: one call per capability, checked against
 * a value that could not come from a different function. It is not a second
 * copy of the tier's tests and must not grow into one.
 */
describe("the public surface, exercised as a consumer would", () => {
  const tol = () => {
    const t = kernel.tolerance(1e-9, 1e-4);
    if (!t.ok) throw new Error("tolerance");
    return t.value;
  };

  it("builds a tolerance and refuses a bad one", () => {
    expect(kernel.tolerance(1e-9, 1e-4).ok).toBe(true);
    expect(kernel.tolerance(-1, 1e-4).ok).toBe(false);
  });

  it("evaluates a NURBS curve at a known point", () => {
    const c = kernel.nurbsCurve(
      { degree: 1, knots: [0, 0, 1, 1], controls: [kernel.v3(0, 0, 0), kernel.v3(10, 0, 0)] },
      tol(),
    );
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    // Halfway along a straight line is the midpoint, and nothing else is.
    const at = kernel.pointAt(c.value, 0.5);
    expect(at.ok).toBe(true);
    if (!at.ok) return;
    expect(at.value.x).toBeCloseTo(5, 12);
  });

  it("measures an area and runs a boolean on it", () => {
    const square = (s: number) => ({
      outer: {
        edges: [
          kernel.edgeFromBulge(kernel.v2(0, 0), kernel.v2(s, 0), 0 as never, 1e-9),
          kernel.edgeFromBulge(kernel.v2(s, 0), kernel.v2(s, s), 0 as never, 1e-9),
          kernel.edgeFromBulge(kernel.v2(s, s), kernel.v2(0, s), 0 as never, 1e-9),
          kernel.edgeFromBulge(kernel.v2(0, s), kernel.v2(0, 0), 0 as never, 1e-9),
        ],
      },
      holes: [],
    });
    expect(kernel.areaOf(square(3))).toBeCloseTo(9, 9);
    const r = kernel.areaBoolean(square(3), square(3), "union", tol());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(kernel.areaOf(r.value[0])).toBeCloseTo(9, 6);

    /**
     * ⚠ The frame, reached as a consumer reaches it. A composition that needs
     * several booleans to agree cannot spell that without `areaFrameOf`, so an
     * `areaBoolean` that takes a frame and an `areaFrameOf` that is unreachable
     * would be the same delivery failure `filletDraftSolid` was.
     *
     * ⚠ Checked against a value that could not come from another function: the
     * box corner of a square at the origin is the origin, and a `null` or an
     * `undefined` here would be a different symbol behind the right name.
     */
    const frame: kernel.AreaFrame = kernel.areaFrameOf([square(3)]);
    expect(frame).toEqual({ x: 0, y: 0 });
    const framed = kernel.areaBoolean(square(3), square(3), "union", tol(), frame);
    expect(framed.ok).toBe(true);
    if (!framed.ok) return;
    expect(kernel.areaOf(framed.value[0])).toBeCloseTo(9, 6);
  });

  /**
   * ⚠ The T5 and mesh surface — the part that was unreachable. One call each,
   * against a closed form, so a mis-aliased export cannot pass.
   */
  describe("the surface that was exported for the first time", () => {
    const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => ({
      vertices: [
        kernel.v3(x0, y0, z0), kernel.v3(x1, y0, z0), kernel.v3(x1, y1, z0), kernel.v3(x0, y1, z0),
        kernel.v3(x0, y0, z1), kernel.v3(x1, y0, z1), kernel.v3(x1, y1, z1), kernel.v3(x0, y1, z1),
      ],
      triangles: [
        [0, 3, 2], [0, 2, 1], [4, 5, 6], [4, 6, 7],
        [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5],
        [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7],
      ] as [number, number, number][],
    });

    it("meshBoolean subtracts to a known volume", () => {
      const r = kernel.meshBoolean(
        box(0, 0, 0, 2, 2, 2),
        box(1, 0, 0, 3, 2, 2),
        "subtract",
        tol(),
      );
      expect(r.ok).toBe(true);
      if (!r.ok || r.value.kind !== "solid") return;
      expect(r.value.volume).toBeCloseTo(4, 9);
    });

    it("shell reports the Euler characteristic of a cube", () => {
      const b = box(0, 0, 0, 1, 1, 1);
      const s = kernel.shell(b.vertices, b.triangles.map((t) => ({ loop: [...t] })));
      expect(s.ok).toBe(true);
      if (!s.ok) return;
      expect(s.value.euler).toBe(2);
      expect(kernel.shellVolume(s.value)).toBeCloseTo(1, 12);
    });

    it("sliceAt cuts a box into a square of known area", () => {
      const r = kernel.sliceAt(box(0, 0, 0, 2, 2, 2), { normal: kernel.v3(0, 0, 1), offset: 1 }, tol());
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value).toHaveLength(1);
      expect(Math.abs(kernel.loopArea(r.value[0]))).toBeCloseTo(4, 9);
    });

    it("trimByPlane halves a box", () => {
      const r = kernel.trimByPlane(box(0, 0, 0, 2, 2, 2), { normal: kernel.v3(0, 0, 1), offset: 1 });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const s = kernel.shell(r.value.vertices, r.value.triangles.map((t) => ({ loop: [...t] })));
      expect(s.ok).toBe(true);
      if (!s.ok) return;
      expect(kernel.shellVolume(s.value)).toBeCloseTo(4, 9);
    });

    it("crossingNear and traceCrossing reach a known circle", () => {
      const t = tol();
      const W = Math.SQRT1_2;
      const ring = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]];
      const mer = [[0, -5], [5, -5], [5, 0], [5, 5], [0, 5]];
      const sph = kernel.nurbsSurface(
        {
          degreeU: 2,
          degreeV: 2,
          controls: ring.map(([cx, cy]) => mer.map(([rho, z]) => kernel.v3(cx * rho, cy * rho, z))),
          weights: ring.map((_, i) => [1, W, 1, W, 1].map((m) => (i % 2 === 1 ? W : 1) * m)),
          knotsU: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4],
          knotsV: [0, 0, 0, 1, 1, 2, 2, 2],
        },
        t,
      );
      const pl = kernel.nurbsSurface(
        {
          degreeU: 1,
          degreeV: 1,
          controls: [
            [kernel.v3(-8, -8, 2), kernel.v3(-8, 8, 2)],
            [kernel.v3(8, -8, 2), kernel.v3(8, 8, 2)],
          ],
          knotsU: [0, 0, 1, 1],
          knotsV: [0, 0, 1, 1],
        },
        t,
      );
      expect(sph.ok && pl.ok).toBe(true);
      if (!sph.ok || !pl.ok) return;
      const start = kernel.crossingNear(sph.value, pl.value, { u1: 0.4, v1: 1, u2: 0.5, v2: 0.5 }, t);
      expect(start.ok).toBe(true);
      if (!start.ok) return;
      // On the sphere of radius 5 and on the plane z = 2, so at radius √21.
      expect(Math.hypot(start.value.point.x, start.value.point.y)).toBeCloseTo(Math.sqrt(21), 9);

      const curve = kernel.traceCrossing(sph.value, pl.value, start.value, t);
      expect(curve.ok).toBe(true);
      if (!curve.ok) return;
      expect(curve.value.closed).toBe(true);
    });

    it("trimmedSurface and trimmedArea measure a trimmed plane", () => {
      const t = tol();
      const pl = kernel.nurbsSurface(
        {
          degreeU: 1,
          degreeV: 1,
          controls: [
            [kernel.v3(0, 0, 0), kernel.v3(0, 10, 0)],
            [kernel.v3(10, 0, 0), kernel.v3(10, 10, 0)],
          ],
          knotsU: [0, 0, 1, 1],
          knotsV: [0, 0, 1, 1],
        },
        t,
      );
      expect(pl.ok).toBe(true);
      if (!pl.ok) return;
      const half = {
        outer: {
          edges: [
            kernel.edgeFromBulge(kernel.v2(0, 0), kernel.v2(0.5, 0), 0 as never, 1e-9),
            kernel.edgeFromBulge(kernel.v2(0.5, 0), kernel.v2(0.5, 1), 0 as never, 1e-9),
            kernel.edgeFromBulge(kernel.v2(0.5, 1), kernel.v2(0, 1), 0 as never, 1e-9),
            kernel.edgeFromBulge(kernel.v2(0, 1), kernel.v2(0, 0), 0 as never, 1e-9),
          ],
        },
        holes: [],
      };
      const ts = kernel.trimmedSurface(pl.value, half, t);
      expect(ts.ok).toBe(true);
      if (!ts.ok) return;
      const area = kernel.trimmedArea(ts.value, t);
      expect(area.ok).toBe(true);
      if (!area.ok) return;
      // Half of a 10×10 plane.
      expect(area.value.area).toBeCloseTo(50, 0);
    });
  });
});

/**
 * ⚠⚠ **This file exists because `slice` and `trimByPlane` once shipped
 * unexported — and it missed the whole T4 surface API for the same reason.**
 *
 * Until 2026-09-06 the package exported `nurbsSurface`, `surfaceJetAt`,
 * `surfacePointAt`, `surfaceNormalAt` and `surfaceDomain`, and nothing else from
 * `nurbs/surface`. **A consumer could evaluate a surface and could not build
 * one, mesh one, or take a safe normal** — and `surfaceNormalAt` is the RAW
 * cross product, zero at a pole and silent, while `unitNormalAt`, which refuses
 * there, was withheld. **The export list published the trap and kept the guard.**
 *
 * Found by the Draft session reading only the package, after this kernel
 * recommended a path — surface → tessellate → weld → silhouette — that **could
 * not be written from the public surface at all.**
 *
 * ⚠ The lesson is about this file rather than about the exports: **a gate
 * written from one incident tests that incident.** It exercised curves, areas,
 * booleans and shells, and never touched a surface. This describes the whole
 * documented path a consumer would take.
 */
describe("⚠⚠ the T4 surface path, exercised as a consumer must write it", () => {
  it("builds, meshes and normals a surface using ONLY package exports", () => {
    const t = kernel.tolerance(1e-9, 1e-3);
    expect(t.ok).toBe(true);
    if (!t.ok) return;
    const s2 = Math.SQRT1_2;

    // A half-circle meridian, revolved: the only way to MAKE a surface without
    // hand-writing a control net, and it was not reachable before today.
    const meridian = kernel.nurbsCurve(
      {
        degree: 2,
        controls: [
          kernel.v3(0, 0, 5), kernel.v3(5, 0, 5), kernel.v3(5, 0, 0),
          kernel.v3(5, 0, -5), kernel.v3(0, 0, -5),
        ],
        weights: [1, s2, 1, s2, 1],
        knots: [0, 0, 0, 0.5, 0.5, 1, 1, 1],
      },
      t.value,
    );
    expect(meridian.ok).toBe(true);
    if (!meridian.ok) return;

    const surface = kernel.revolveSurface(meridian.value, t.value);
    expect(surface.ok).toBe(true);
    if (!surface.ok) return;

    const mesh = kernel.tessellateSurface(surface.value, t.value);
    expect(mesh.ok).toBe(true);
    if (!mesh.ok) return;
    /**
     * ⚠⚠ **A public consumer cannot reach the mesh without saying which branch
     * it is on**, which is the whole point of the shape. `mesh.value.positions`
     * is a COMPILE ERROR here, and this file exists to check the public surface
     * from outside — so if that ever stops being true, this is where it shows.
     */
    const got = mesh.value.met ? mesh.value.mesh : mesh.value.coarse;
    expect(got.positions.length).toBeGreaterThan(100);
    expect(got.triangles.length).toBeGreaterThan(100);

    // ⚠ The guard must be reachable, and must still refuse at a pole. Exporting
    // the raw normal without this one is what made the list a trap.
    expect(kernel.unitNormalAt(surface.value, 0, 0, t.value).ok).toBe(false);
    expect(kernel.unitNormalAt(surface.value, 1, 0.5, t.value).ok).toBe(true);

    // And the domain, so a consumer can build a trim without guessing.
    const d = kernel.surfaceDomain(surface.value);
    expect(d.u[1]).toBeGreaterThan(d.u[0]);
    expect(d.v[1]).toBeGreaterThan(d.v[0]);
  });

  it("⚠ the other two constructions are reachable too", () => {
    const t = kernel.tolerance(1e-9, 1e-3);
    if (!t.ok) return;
    const line = kernel.nurbsCurve(
      { degree: 1, controls: [kernel.v3(0, 0, 0), kernel.v3(10, 0, 0)], knots: [0, 0, 1, 1] },
      t.value,
    );
    if (!line.ok) return;
    expect(kernel.extrudeSurface(line.value, kernel.v3(0, 5, 0), t.value).ok).toBe(true);
    const line2 = kernel.nurbsCurve(
      { degree: 1, controls: [kernel.v3(0, 5, 0), kernel.v3(10, 5, 3)], knots: [0, 0, 1, 1] },
      t.value,
    );
    if (!line2.ok) return;
    expect(kernel.ruledSurface(line.value, line2.value, t.value).ok).toBe(true);
  });
});

/**
 * ⚠⚠ **`importStepFile` is `importStep` without the parse**, asked for by Draft
 * so one parse can feed both `importStep` and its own `meshFace` pass. Checked
 * on an INCH file, where the import converts units and the face pass does not,
 * so the two readers disagree about everything but the file they share.
 */
describe("⚠⚠ importStepFile: one parse, both readers", () => {
  const text = readFileSync(new URL("./step/fixtures/a-inch.step", import.meta.url), "utf8");
  const t = () => {
    const r = kernel.tolerance(1e-7, 5e-2);
    if (!r.ok) throw new Error("tolerance");
    return r.value;
  };
  const dump = (f: kernel.StepFile): string => JSON.stringify([...f.instances.entries()]);

  // ⚠ `importStep` now CALLS `importStepFile`, so this cannot fail today; it is
  // here for the day someone gives the two separate bodies. The next test is the
  // one with teeth: it fails if the import writes to the file (measured).
  it("⚠⚠ gives exactly what importStep gives", () => {
    const parsed = kernel.parseStepFile(text);
    if (!parsed.ok) throw new Error(parsed.refusal.key);
    const a = kernel.importStep(text, t());
    const b = kernel.importStepFile(parsed.value, t());
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(JSON.stringify(b.value)).toBe(JSON.stringify(a.value));
    // ⚠ Vacuity guard: an import that delivered nothing would also agree.
    expect(a.value.solids.reduce((n, s) => n + s.mesh.triangles.length, 0)).toBeGreaterThan(0);
    expect(a.value.report.lengthUnit.millimetres).toBeCloseTo(25.4, 12);
  });

  it("⚠⚠ leaves the parsed file as it found it, so meshFace can read it after", () => {
    const parsed = kernel.parseStepFile(text);
    if (!parsed.ok) throw new Error(parsed.refusal.key);
    const before = dump(parsed.value);
    expect(kernel.importStepFile(parsed.value, t()).ok).toBe(true);
    expect(dump(parsed.value)).toBe(before);

    const fresh = kernel.parseStepFile(text);
    if (!fresh.ok) throw new Error(fresh.refusal.key);
    const reused = kernel.readContext(parsed.value, t());
    const clean = kernel.readContext(fresh.value, t());
    if (!reused.ok || !clean.ok) throw new Error("context");
    const faces = [...parsed.value.instances.values()].filter((i) => JSON.stringify(i).includes("ADVANCED_FACE"));
    expect(faces.length).toBe(6);
    for (const face of faces) {
      const x = kernel.meshFace(parsed.value, face.id, reused.value);
      const y = kernel.meshFace(fresh.value, face.id, clean.value);
      expect(JSON.stringify(x)).toBe(JSON.stringify(y));
    }
  });
});
