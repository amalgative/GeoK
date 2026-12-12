import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { parseStepFile } from "../../src/step/parse";
import { readContext } from "../../src/step/context";
import { meshFace, readFaceRings } from "../../src/step/face";
import { surfacePeriods } from "../../src/step/surface";
import { tolerance } from "../../src/core/tolerance";

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

/**
 * ⚠⚠ **A band whose far edge is not flat**, and the last four faces holding
 * NIST's 144-face part open.
 *
 * The census called these "an area ring that does not wrap" and treated them as
 * structurally distinct from the 36 bands. Reading the file says otherwise:
 * `#283` has one `EDGE_LOOP` of a single closed edge — the rim, at constant `v`
 * — and a second of **four** edges that also goes all the way round in `u` while
 * varying in `v` by 1.0. It is a band. Its top edge is simply not a circle.
 *
 * ⚠ So `bandLimits` was too strict rather than the face being a different
 * shape: it required BOTH rings to be at constant `v`, which is a property of
 * the 36 it was written from and not of a band. **A rule inferred from the cases
 * that motivated it** — the same shape as the pcurve assumption, one level down.
 *
 * ⚠⚠ Written before the implementation and red at the moment of commitment,
 * which is the rule now in force after two skipped steps in one day.
 */
describe("⚠⚠ a band whose far edge is not flat", () => {
  const tol = () => {
    const t = tolerance(1e-7, 0.05);
    if (!t.ok) throw new Error("tolerance");
    return t.value;
  };

  const FACES = [283, 295, 297, 299] as const;

  const parsed = () => {
    const file = parseStepFile(fixture("nist-ftc-06-inch.stp"));
    if (!file.ok) throw new Error("parse");
    const ctx = readContext(file.value, tol());
    if (!ctx.ok) throw new Error(ctx.refusal.key);
    return { file: file.value, ctx: { ...ctx.value, loops: "fromFileElseInvert" as const } };
  };

  /**
   * ⚠⚠ **The control, without which everything below could pass by testing
   * nothing.** Both rings must go all the way round in `u`, and exactly one of
   * them must have real extent in `v` — that is what makes these a band with an
   * uneven edge rather than an outer boundary with a hole in it.
   */
  it("⚠⚠ the fixture really is two full-turn rings, one of them not flat", () => {
    const { file, ctx } = parsed();
    for (const id of FACES) {
      const rings = readFaceRings(file, id, ctx);
      expect(rings.ok, `#${id} rings`).toBe(true);
      if (!rings.ok) continue;
      expect(rings.value.rings.length, `#${id}`).toBe(2);
      const turn = surfacePeriods(rings.value.surface).u;
      expect(turn).not.toBeNull();
      if (turn === null) continue;

      let flat = 0;
      for (const r of rings.value.rings) {
        const us = r.uv.map((p) => p.x);
        const vs = r.uv.map((p) => p.y);
        /**
         * ⚠⚠ **A closed ring wraps iff its span reaches the period to within
         * its LARGEST step**, and this is the third formulation — the first two
         * were both wrong at a boundary.
         *
         * The ring is closed, so the only stretch of `u` its samples do not
         * cover is the closing segment, and that segment's extent is at most
         * the largest step observed. So `span ≥ turn − maxStep` is exact rather
         * than tuned.
         *
         * ⚠ "Span plus one median step equals the period" held for a ring made
         * of ONE closed edge, where `readLoop` drops the single last point. It
         * fails for `#283`'s four-edge loop, whose joins are all present, so its
         * span is the full period already and adding a step OVERSHOOTS. The
         * first version of this assertion failed by exactly one step.
         */
        const steps = us.slice(1).map((x, i) => Math.abs(x - us[i]));
        const maxStep = Math.max(...steps);
        const span = Math.max(...us) - Math.min(...us);
        expect(span, `#${id}: a ring does not wrap`).toBeGreaterThanOrEqual(
          turn - maxStep - turn * Number.EPSILON * 8,
        );
        if (Math.max(...vs) - Math.min(...vs) < 1e-9) flat++;
      }
      expect(flat, `#${id}: expected exactly one flat ring`).toBe(1);
    }
  });

  /**
   * ⚠⚠ **They mesh, and getting here took three attempts at one idea.**
   *
   * `bandLimits` had to stop requiring both rings flat — that is a property of
   * the 36 faces it was written from, not of a band. Then the rims had to be
   * paired by position round the turn rather than by fractional progress along
   * each. Then the mechanism for aligning them had to stop being a ROTATION:
   * rotating a cyclic ring is right as a cycle and wrong as an array, and the
   * wrapped points landed a full period below the start, so the merge paired
   * points **diametrically opposite on the cylinder.**
   *
   * ⚠ The refusal in between said `stepFaceOutsideTolerance` and **the tolerance
   * was never the cause.** What identified it was the bimodality: every failing
   * band deviated by 0.85–0.97 times its own radius, and nothing deviated a
   * little. A face at tolerance or off by its whole radius is a topology fault.
   */
  it("⚠⚠ mesh, inside the tolerance actually used", () => {
    const { file, ctx } = parsed();
    for (const id of FACES) {
      const m = meshFace(file, id, ctx);
      expect(m.ok, m.ok ? "" : `#${id}: ${m.refusal.key}`).toBe(true);
      if (!m.ok) continue;
      // ⚠ In the FILE's units, which `readContext` now guarantees.
      expect(m.value.worstDeviation, `#${id}`).toBeLessThanOrEqual(ctx.tolerance.tessellation);
    }
  });

  /**
   * ⚠⚠ **Every ring point must survive into the mesh, exactly** — the faces
   * across those rings tessellated the same 3D curves, and a band that moved or
   * dropped one of its own boundary points is a crack.
   *
   * ⚠ Asserted on `#303`, a band that SHIPS, rather than on the four that
   * refuse. The four have no mesh to inspect any more, and asserting a
   * watertightness property on a face nobody receives would be testing
   * something no consumer can meet.
   */
  it("⚠⚠ and a band that SHIPS keeps every point of both its rings", () => {
    const { file, ctx } = parsed();
    const SHIPPING_BAND = 303;
    const rings = readFaceRings(file, SHIPPING_BAND, ctx);
    const m = meshFace(file, SHIPPING_BAND, ctx);
    expect(rings.ok).toBe(true);
    expect(m.ok, m.ok ? "" : `#${SHIPPING_BAND}: ${m.refusal.key}`).toBe(true);
    if (!rings.ok || !m.ok) return;
    // ⚠ The control: two rings, or this is not the band case at all.
    expect(rings.value.rings.length).toBe(2);
    const have = new Set(m.value.mesh.positions.map((p) => `${p.x},${p.y},${p.z}`));
    for (const r of rings.value.rings) {
      for (const p of r.xyz) {
        expect(have.has(`${p.x},${p.y},${p.z}`), "a ring point is not in the mesh").toBe(true);
      }
    }
  });

  /**
   * ⚠⚠⚠ **Every triangle faces the same way.** Each of the four has a rim that
   * STEPS — at `u = 0.12533` it drops from `v = 1` to `v = 0`, and it closes
   * with a step back up at the angle it began at — and the strip walker, which
   * pairs the rims by `u`, has no `u` order between the two points of a step.
   * It joined the drop to the far rim's point at `u = 0.06684`, on the wrong
   * side: one triangle per face wound backwards, lying over the region below
   * `v = 1` that is not in the face, so the face measured **0.9% too large at
   * 0.05 and never converged** (0.19% at 5e-4). Nothing else saw it: the
   * deviation was inside tolerance and the solid was closed.
   *
   * ⚠ Asserted in 3D against the cylinder's own radial direction, not in
   * `(u, v)`, so the check does not share the walker's idea of which way is
   * forward. At two tolerances, because the walk is rebuilt at each.
   */
  it("⚠⚠⚠ no triangle of a stepped band is wound backwards", () => {
    for (const tess of [0.05, 0.005]) {
      const t = tolerance(1e-7, tess);
      if (!t.ok) throw new Error("tolerance");
      const file = parseStepFile(fixture("nist-ftc-06-inch.stp"));
      if (!file.ok) throw new Error("parse");
      const ctx = readContext(file.value, t.value);
      if (!ctx.ok) throw new Error(ctx.refusal.key);
      for (const id of FACES) {
        const rings = readFaceRings(file.value, id, ctx.value);
        const m = meshFace(file.value, id, ctx.value);
        expect(rings.ok && m.ok, `#${id} at ${tess}`).toBe(true);
        if (!rings.ok || !m.ok) continue;
        const s = rings.value.surface;
        expect(s.kind).toBe("cylinder");
        if (s.kind !== "cylinder") continue;
        // ⚠ The control: a rim with two consecutive points at one `u` and a
        // full unit apart in `v`, or this fixture no longer has the step.
        const stepped = rings.value.rings.some((r) =>
          r.uv.some((p, i) => {
            const q = r.uv[(i + 1) % r.uv.length];
            return p.x === q.x && Math.abs(p.y - q.y) === 1;
          }),
        );
        expect(stepped, `#${id} has no step`).toBe(true);
        const { origin: o, z } = s.placement;
        const P = m.value.mesh.positions;
        let outward = 0;
        let inward = 0;
        for (const [a, b, c] of m.value.mesh.triangles) {
          const u = { x: P[b].x - P[a].x, y: P[b].y - P[a].y, z: P[b].z - P[a].z };
          const w = { x: P[c].x - P[a].x, y: P[c].y - P[a].y, z: P[c].z - P[a].z };
          const n = { x: u.y * w.z - u.z * w.y, y: u.z * w.x - u.x * w.z, z: u.x * w.y - u.y * w.x };
          const g = {
            x: (P[a].x + P[b].x + P[c].x) / 3 - o.x,
            y: (P[a].y + P[b].y + P[c].y) / 3 - o.y,
            z: (P[a].z + P[b].z + P[c].z) / 3 - o.z,
          };
          const along = g.x * z.x + g.y * z.y + g.z * z.z;
          const radial = n.x * (g.x - along * z.x) + n.y * (g.y - along * z.y) + n.z * (g.z - along * z.z);
          if (radial > 0) outward++;
          else inward++;
        }
        expect(Math.min(outward, inward), `#${id} at ${tess}: ${outward} out, ${inward} in`).toBe(0);
      }
    }
  });
});
