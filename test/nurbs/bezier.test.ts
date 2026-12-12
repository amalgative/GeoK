import { describe, expect, it } from "vitest";

import { ORACLE_CASES } from "../oracle/cases";
import { bezierSegments, pointCount, project, subdivide, type Vec4 } from "../../src/nurbs/bezier";
import { nurbsCurve, domainOf, type NurbsCurve } from "../../src/nurbs/curve";
import { pointAt } from "../../src/nurbs/evaluate";
import { tolerance, type Tolerance } from "../../src/core/tolerance";
import { dist, length as norm, v3 } from "../../src/core/vec";

/**
 * The Bézier extraction, checked against the evaluator the oracle already
 * checked.
 *
 * ⚠ **This is a consistency test, not an oracle test, and the difference
 * matters** (a structural check passes over geometry that is simply wrong). It earns its place because one of the two sides is already tied to an
 * independent implementation: `pointAt` agrees with geomdl to 1e-16 across the
 * whole case list, so a blossom that agrees with `pointAt` agrees with geomdl
 * too. What it cannot do is catch an error the two share, and they share their
 * knot vector handling — which is why the tessellation deviation test, which
 * measures the geometry rather than comparing two evaluators, is the one that
 * actually guards this file.
 */

function tol(): Tolerance {
  const t = tolerance(1e-12, 1e-9);
  if (!t.ok) throw new Error("unreachable");
  return t.value;
}

function build(input: (typeof ORACLE_CASES)[number], t: Tolerance): NurbsCurve {
  const built = nurbsCurve(
    {
      degree: input.degree,
      controls: input.controls.map((p) => v3(p[0], p[1], p[2])),
      knots: input.knots,
      ...(input.weights === undefined ? {} : { weights: input.weights }),
    },
    t,
  );
  if (!built.ok) throw new Error(`${input.name}: ${built.refusal.key}`);
  return built.value;
}

/** de Casteljau on homogeneous points, projected at the end. */

/**
 * ⚠ Segments store points as a flat `Float64Array` — 190 bytes per point as
 * objects against 32 as numbers, which was 159 MB across one real drawing.
 * This rebuilds the `Vec4[]` view the assertions below are written against.
 */
function pointsOf(seg: { xs: Float64Array }): Vec4[] {
  const out: Vec4[] = [];
  for (let i = 0; i * 4 < seg.xs.length; i++) {
    out.push({ x: seg.xs[i * 4], y: seg.xs[i * 4 + 1], z: seg.xs[i * 4 + 2], w: seg.xs[i * 4 + 3] });
  }
  return out;
}

function bezierAt(points: readonly Vec4[], t: number) {
  let level = [...points];
  while (level.length > 1) {
    const next: Vec4[] = [];
    for (let i = 0; i + 1 < level.length; i++) {
      const a = level[i];
      const b = level[i + 1];
      next.push({
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        z: a.z + (b.z - a.z) * t,
        w: a.w + (b.w - a.w) * t,
      });
    }
    level = next;
  }
  return project(level[0]);
}

describe("Bézier extraction by blossoming", () => {
  for (const input of ORACLE_CASES) {
    const t = tol();

    it(`${input.name} — the segments reproduce the curve`, () => {
      const c = build(input, t);
      const segments = bezierSegments(c);

      const [lo, hi] = domainOf(c);
      expect(segments[0].u0).toBe(lo);
      expect(segments[segments.length - 1].u1).toBe(hi);
      segments.forEach((s) => expect(pointCount(s)).toBe(c.degree + 1));

      // Scale-relative, for the same reason the oracle test is: `circle-tiny`
      // and `circle-huge-offset` differ by ten orders of magnitude and one
      // absolute number cannot mean the same thing to both.
      const scale = Math.max(...c.controls.map((p) => norm(p)), 1e-300);

      let worst = 0;
      for (const segment of segments) {
        for (let i = 0; i <= 32; i++) {
          const t01 = i / 32;
          const u = segment.u0 + (segment.u1 - segment.u0) * t01;
          const truth = pointAt(c, u);
          if (!truth.ok) throw new Error("unreachable");
          worst = Math.max(worst, dist(bezierAt(pointsOf(segment), t01), truth.value) / scale);
        }
      }
      expect(worst, `${input.name}`).toBeLessThan(1e-12);
    });

    it(`${input.name} — de Casteljau splits without moving the curve`, () => {
      const c = build(input, t);
      const scale = Math.max(...c.controls.map((p) => norm(p)), 1e-300);
      let worst = 0;
      for (const segment of bezierSegments(c)) {
        const [left, right] = subdivide(segment);
        expect(left.u1).toBe(right.u0);
        for (const half of [left, right]) {
          for (let i = 0; i <= 16; i++) {
            const t01 = i / 16;
            const u = half.u0 + (half.u1 - half.u0) * t01;
            const truth = pointAt(c, u);
            if (!truth.ok) throw new Error("unreachable");
            worst = Math.max(worst, dist(bezierAt(pointsOf(half), t01), truth.value) / scale);
          }
        }
      }
      expect(worst, `${input.name}`).toBeLessThan(1e-12);
    });
  }
});
