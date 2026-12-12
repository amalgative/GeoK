import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { parseStepFile } from "../../src/step/parse";
import { instancesOf, recordNamed, refAt } from "../../src/step/model";
import { readContext } from "../../src/step/context";
import { readSurface, surfaceAt } from "../../src/step/surface";
import { uvAlongSurface, worstRoundTrip } from "../../src/step/invert";
import { importStep } from "../../src/step/import";
import { meshFace } from "../../src/step/face";
import { tolerance } from "../../src/core/tolerance";
import { v3, type Vec3 } from "../../src/core/vec";

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const tol = () => {
  const t = tolerance(1e-7, 0.05);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/**
 * ⚠⚠ **A B-spline surface has no closed-form inverse, so this one is SOLVED.**
 *
 * `invert.ts` recovers an analytic surface's parameters in closed form —
 * `atan2` gives a cylinder's `u` outright — and the only question is which
 * branch. **Nothing about that carries over to a B-spline of general degree.**
 * What does carry over is the SEQUENCE: for an analytic surface, continuity
 * along the edge chose between two spellings of a point; here it chooses between
 * several *solutions* Newton could land on. **Same information, different job.**
 *
 * ⚠ The Jacobian is exact, from `surfaceJetAt`'s first *and second* partials,
 * which exist only because T5's surface–surface intersection needed them.
 *
 * ⚠⚠ **What this file can and cannot claim, agreed with Draft BEFORE it was
 * written**: the corpus holds **seven** NURBS faces, degrees `1×1`, `1×2`, `2×1`
 * — none above 2 — and control nets no larger than `7×2`. Every freeform part a
 * drafter imports is degree 3 with a large net and **there is not one here.**
 * Degree-3 surfaces are **untested, not unsupported**, and the difference is a
 * refusal on non-convergence: a drafter meeting one gets a named reason, never a
 * wrong surface.
 *
 * ⚠ Newton's characteristic failure is converging to a different equidistant
 * point, which needs a surface that comes back near itself. **This corpus cannot
 * produce that**, so it cannot exhibit the failure it would need to validate
 * against — stated in advance rather than discovered afterwards.
 */
describe("⚠⚠ inverting a B-spline surface by solving, not by formula", () => {
  const nurbsFaces = () => {
    const out: { file: string; id: number; surface: ReturnType<typeof readSurface> }[] = [];
    for (const name of ["e.step", "i.step"]) {
      const file = parseStepFile(fixture(name));
      if (!file.ok) continue;
      const ctx = readContext(file.value, tol());
      if (!ctx.ok) continue;
      for (const inst of instancesOf(file.value, "ADVANCED_FACE")) {
        const rec = recordNamed(inst, "ADVANCED_FACE");
        if (rec === null) continue;
        const sid = refAt(inst, rec, 2);
        if (!sid.ok) continue;
        const surf = readSurface(file.value, sid.value, ctx.value);
        if (!surf.ok || surf.value.kind !== "nurbs") continue;
        out.push({ file: name, id: inst.id, surface: surf });
      }
    }
    return out;
  };

  /**
   * ⚠⚠ **The control, and it is the corpus census.** If the fixtures stopped
   * containing NURBS faces every assertion below would pass by testing nothing —
   * and the count is pinned because "seven, all of degree ≤ 2" is the whole
   * limit of what this file may claim.
   */
  it("⚠⚠ the corpus really holds seven NURBS faces, none above degree 2", () => {
    const faces = nurbsFaces();
    expect(faces.length).toBe(7);
    for (const f of faces) {
      if (!f.surface.ok || f.surface.value.kind !== "nurbs") continue;
      const s = f.surface.value.surface;
      expect(Math.max(s.degreeU, s.degreeV), `${f.file}#${f.id}`).toBeLessThanOrEqual(2);
    }
  });

  /**
   * ⚠ Points taken FROM the surface and handed back, which is the round trip the
   * whole method rests on. Walked as a sequence, because that is how an edge
   * arrives and because each sample seeds the next.
   */
  it("⚠⚠ recovers parameters for points on the surface, to 1e-9", () => {
    let checked = 0;
    for (const f of nurbsFaces()) {
      if (!f.surface.ok || f.surface.value.kind !== "nurbs") continue;
      const s = f.surface.value.surface;
      const uLo = s.knotsU[s.degreeU];
      const uHi = s.knotsU[s.knotsU.length - 1 - s.degreeU];
      const vLo = s.knotsV[s.degreeV];
      const vHi = s.knotsV[s.knotsV.length - 1 - s.degreeV];
      const walk: Vec3[] = [];
      for (let i = 0; i <= 12; i++) {
        const t = i / 12;
        walk.push(surfaceAt(f.surface.value, uLo + (uHi - uLo) * t, vLo + (vHi - vLo) * t));
      }
      const uv = uvAlongSurface(f.surface.value, walk, tol());
      expect(uv.ok, uv.ok ? "" : `${f.file}#${f.id}: ${uv.refusal.key}`).toBe(true);
      if (!uv.ok) continue;
      checked++;
      expect(worstRoundTrip(f.surface.value, walk, uv.value), `${f.file}#${f.id}`).toBeLessThan(
        1e-9,
      );
    }
    // ⚠ Non-vacuity: seven faces, or the loop proved nothing.
    expect(checked).toBe(7);
  });

  /**
   * ⚠⚠ **The refusal the analytic path never needed.** Closed-form inversion
   * cannot fail; a solve can. A point that is not on the surface has no
   * parameters, and Newton will happily return the nearest place instead —
   * which is a plausible answer to a question nobody asked.
   */
  it("⚠⚠ refuses a point that is not on the surface, rather than returning the nearest one", () => {
    const faces = nurbsFaces();
    const f = faces[0];
    expect(f).toBeDefined();
    if (!f?.surface.ok || f.surface.value.kind !== "nurbs") return;
    const s = f.surface.value;
    const on = surfaceAt(s, s.surface.knotsU[s.surface.degreeU], s.surface.knotsV[s.surface.degreeV]);
    const off = v3(on.x + 1000, on.y, on.z);
    const r = uvAlongSurface(s, [off], tol());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.key).toBe("geometry.refuse.surfaceInversionDidNotConverge");
  });
});

/**
 * ⚠⚠ **A straight edge has two samples, and a seed carried from a point a whole
 * patch away is no seed at all.**
 *
 * Seeding from the previous sample is what replaces the analytic path's
 * unwrapping — and it silently assumes the samples are CLOSE. A line needs no
 * subdivision, so the tessellator emits exactly its two endpoints, and the
 * second is then seeded from the far corner of the patch.
 *
 * ⚠ `e.step#139` is a two-point edge from `(12, −7.2, 30)` to `(16.8, 12, 30)`,
 * **both exactly on the surface**, refusing at a residual of **19.79** while its
 * three sibling patches — identical in degree and net size, whose edges curve and
 * are sampled densely — all meshed.
 *
 * ⚠⚠ **Every component was individually correct.** The surface, the points, the
 * solver and the walk each checked out; the fault was in the composition, and no
 * further component test could have found it. What found it was a **differential
 * between the two pipelines** — the same face down the pcurve path and the
 * pcurve-less path, compared at each stage — after the obvious candidate (the
 * vertex substitution) was measured and **exonerated**: 19.791 with it and
 * without it, to the digit.
 */
describe("⚠⚠ a two-point edge, where the carried seed is worthless", () => {
  it("⚠⚠ e.step imports IN FULL with its parameter curves removed", () => {
    const stripped = fixture("e.step").split("PCURVE(").join("PCURVE_MISSING(");
    const r = importStep(stripped, tol());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.report.facesMeshed).toBe(6);
    expect(r.value.report.facesRefused).toBe(0);
    expect(r.value.solids[0].mesh.triangles.length).toBeGreaterThan(0);
  });

  it("⚠ and so does i.step, whose faces are all NURBS", () => {
    const stripped = fixture("i.step").split("PCURVE(").join("PCURVE_MISSING(");
    const r = importStep(stripped, tol());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.report.facesMeshed).toBe(3);
    expect(r.value.report.facesRefused).toBe(0);
  });

  /**
   * ⚠⚠ **The control: the file must still CONTAIN a two-point edge**, or this is
   * asserting about a case the fixture no longer has. `#139`'s failing call
   * carried exactly two points.
   */
  it("⚠⚠ #139 still meshes from an edge of exactly two samples", () => {
    const stripped = fixture("e.step").split("PCURVE(").join("PCURVE_MISSING(");
    const file = parseStepFile(stripped);
    if (!file.ok) throw new Error("parse");
    const ctx = readContext(file.value, tol());
    if (!ctx.ok) throw new Error(ctx.refusal.key);
    const m = meshFace(file.value, 139, ctx.value);
    expect(m.ok, m.ok ? "" : m.refusal.key).toBe(true);
    if (!m.ok) return;
    // ⚠ The straight edge's two endpoints are both in the mesh, unmoved.
    const has = (x: number, y: number, z: number) =>
      m.value.mesh.positions.some(
        (p) => Math.abs(p.x - x) < 1e-9 && Math.abs(p.y - y) < 1e-9 && Math.abs(p.z - z) < 1e-9,
      );
    expect(has(12, -7.2, 30)).toBe(true);
    expect(has(16.8, 12, 30)).toBe(true);
  });
});
