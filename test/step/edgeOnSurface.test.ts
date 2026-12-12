import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { dot, sub, type Vec3 } from "../../src/core/vec";
import { readContext } from "../../src/step/context";
import { curvePointAt, readCurve, type StepCurve } from "../../src/step/geometry";
import { instancesOf, recordNamed, refAt, refListAt } from "../../src/step/model";
import { parseStepFile } from "../../src/step/parse";
import { readSurface, type StepSurface } from "../../src/step/surface";

/**
 * **Every edge's curve must lie on BOTH the surfaces it separates.**
 *
 * ⚠⚠ **The only one of the four B-rep oracles that checks the ASSOCIATION rather
 * than the topology.** An edge can be correctly counted, correctly used twice,
 * and contribute correctly to the Euler characteristic — while being attached to
 * the wrong pair of faces. Every topological check passes; the geometry is
 * wrong. ⚠ And a selected-edge fillet evaluates exactly those two surfaces along
 * exactly that edge, so a wrong association is a wrong fillet that no count
 * would have caught.
 *
 * Draft's PM named it as the fourth route, and it is measured here before the
 * B-rep retention it is meant to guard exists — so the oracle is known to work
 * on real files before anything is built against it.
 *
 * ## ⚠⚠ The bound is the FILE's own stated uncertainty, not a chosen number
 *
 * `nist-ftc-06-inch.stp` declares `7.8740157480315E-7` in its
 * `UNCERTAINTY_MEASURE_WITH_UNIT`, and the worst departure measured across its
 * 310 edges is **2.87e-10** — some 2,700× tighter than the file asks to be held
 * to. Every other fixture sits at or below **4e-15**.
 */

const FIXTURES = [
  "a.step", "b.step", "c.step", "e.step", "f.step", "g.step",
  "j.step", "k.step", "l.step", "m.step", "o.step", "nist-ftc-06-inch.stp",
];

/**
 * ⚠ A SECOND implementation of the point-to-surface distance, written here so
 * the check does not call `distanceToSurface` and then agree with itself. It is
 * also why the cone's far-nappe caveat recorded in `analyticFaces.test.ts` does
 * not reach this file: nothing here shares that code.
 */
function departure(s: StepSurface, p: Vec3): number | null {
  if (s.kind === "nurbs" || s.kind === "extrusion" || s.kind === "revolution") return null;
  const local = sub(p, s.placement.origin);
  const axial = dot(local, s.placement.z);
  const radial = Math.hypot(dot(local, s.placement.x), dot(local, s.placement.y));
  switch (s.kind) {
    case "plane":
      return Math.abs(axial);
    case "cylinder":
      return Math.abs(radial - s.radius);
    case "sphere":
      return Math.abs(Math.hypot(radial, axial) - s.radius);
    case "cone": {
      const slope = Math.tan(s.semiAngle);
      return Math.abs(radial - s.radius - axial * slope) / Math.hypot(1, slope);
    }
    case "torus":
      return Math.abs(Math.hypot(radial - s.major, axial) - s.minor);
  }
}

/** Where to sample a curve, in its own parameter. */
const along = (c: StepCurve): number[] =>
  c.kind === "circle" || c.kind === "ellipse"
    ? [0.1, 0.35, 0.6, 0.9].map((f) => f * 2 * Math.PI)
    : [0.1, 0.35, 0.6, 0.9];

describe("⚠⚠ every edge lies on both faces it separates", () => {
  let totalEdges = 0;
  let totalSamples = 0;

  for (const name of FIXTURES) {
    it(name, () => {
      const parsed = parseStepFile(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
      expect(parsed.ok, `${name} must parse`).toBe(true);
      if (!parsed.ok) return;
      const file = parsed.value;
      const t = tolerance(1e-9, 0.05);
      if (!t.ok) throw new Error("tolerance");
      const context = readContext(file, t.value);
      expect(context.ok).toBe(true);
      if (!context.ok) return;

      /**
       * ⚠⚠ **The bound the FILE asks to be held to.** A STEP file states its own
       * `UNCERTAINTY_MEASURE_WITH_UNIT`, and holding it tighter than that is
       * holding an exporter to a promise it did not make. Where none is stated
       * the modelling tolerance stands in.
       */
      const bound = context.value.statedUncertainty ?? t.value.modelling;

      // edge id -> the surfaces of the faces that use it
      const adjacency = new Map<number, Set<number>>();
      for (const face of instancesOf(file, "ADVANCED_FACE")) {
        const fr = recordNamed(face, "ADVANCED_FACE");
        if (!fr) continue;
        const surfaceId = refAt(face, fr, 2);
        const bounds = refListAt(face, fr, 1);
        if (!surfaceId.ok || !bounds.ok) continue;
        for (const boundId of bounds.value) {
          const bound2 = file.instances.get(boundId);
          const br = bound2
            ? (recordNamed(bound2, "FACE_OUTER_BOUND") ?? recordNamed(bound2, "FACE_BOUND"))
            : null;
          if (!bound2 || !br) continue;
          const loopId = refAt(bound2, br, 1);
          if (!loopId.ok) continue;
          const loop = file.instances.get(loopId.value);
          const lr = loop ? recordNamed(loop, "EDGE_LOOP") : null;
          if (!loop || !lr) continue;
          const oriented = refListAt(loop, lr, 1);
          if (!oriented.ok) continue;
          for (const orientedId of oriented.value) {
            const o = file.instances.get(orientedId);
            const or = o ? recordNamed(o, "ORIENTED_EDGE") : null;
            if (!o || !or) continue;
            const edgeId = refAt(o, or, 3);
            if (!edgeId.ok) continue;
            const at = adjacency.get(edgeId.value) ?? new Set<number>();
            at.add(surfaceId.value);
            adjacency.set(edgeId.value, at);
          }
        }
      }

      let worst = 0;
      let worstAt = "";
      let samples = 0;
      for (const [edgeId, surfaceIds] of adjacency) {
        const inst = file.instances.get(edgeId);
        const er = inst ? recordNamed(inst, "EDGE_CURVE") : null;
        if (!inst || !er) continue;
        const geometry = refAt(inst, er, 3);
        if (!geometry.ok) continue;
        const curve = readCurve(file, geometry.value, context.value);
        if (!curve.ok) continue;
        totalEdges++;
        for (const surfaceId of surfaceIds) {
          const surface = readSurface(file, surfaceId, context.value);
          if (!surface.ok) continue;
          for (const u of along(curve.value)) {
            const d = departure(surface.value, curvePointAt(curve.value, u));
            if (d === null) continue;
            samples++;
            if (d > worst) {
              worst = d;
              worstAt = `edge #${edgeId} (${curve.value.kind}) on #${surfaceId} (${surface.value.kind})`;
            }
          }
        }
      }
      totalSamples += samples;
      expect(samples, `${name} produced no samples`).toBeGreaterThan(0);
      expect(worst, `${name}: worst at ${worstAt}, file allows ${bound}`).toBeLessThan(bound);
    });
  }

  /**
   * ⚠⚠ **The worst case in the corpus is the FILE disagreeing with ITSELF, and
   * naming it is the point of reporting a distribution instead of a maximum.**
   *
   * Draft's PM asked whether NIST's 2.87e-10 was 310 edges at 1e-12 or one edge
   * at 1e-10 and 309 at 1e-15 — because a maximum hides whether you have a scale
   * effect or an outlier. It is an outlier: **8 samples of 2,448, on exactly TWO
   * edges, both a circle on a cone.** 1,177 samples are exactly zero and 1,263
   * more are at or below 1e-14.
   *
   * Chased to the arithmetic: the file writes that cone's half-angle as
   * `0.16514867722592308` where `atan(1/6)` is `0.16514867741462683`. Over the
   * circle's 1.5 axial offset that 1.9e-10 becomes 2.9e-10, so the cone computes
   * a radius of `0.6249999997` where the circle declares exactly `0.625`.
   *
   * ⚠ **The reader is exact and the DATA is inconsistent** — which is also the
   * argument for bounding this by the file's own stated uncertainty rather than
   * by machine epsilon. NIST asks to be held to 7.874e-7; it is inconsistent
   * with itself by 2.9e-10, some 2,700× inside its own promise.
   */
  it("⚠⚠ the sweep swept — and the corpus-wide counts are pinned", () => {
    expect(totalEdges, "edges checked across the fixture set").toBe(502);
    expect(totalSamples, "curve samples checked against an adjacent surface").toBe(3920);
  });
});
