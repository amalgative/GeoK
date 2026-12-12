import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { parseStepFile } from "../../src/step/parse";
import { readContext } from "../../src/step/context";
import { meshFace, readFaceRings, spherePoleV } from "../../src/step/face";
import { surfaceAt } from "../../src/step/surface";
import { tolerance } from "../../src/core/tolerance";

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

const tol = () => {
  const t = tolerance(1e-7, 0.05);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};
const read = (text: string) => {
  const file = parseStepFile(text);
  if (!file.ok) throw new Error("parse");
  const ctx = readContext(file.value, tol());
  if (!ctx.ok) throw new Error(ctx.refusal.key);
  return { file: file.value, ctx: ctx.value };
};

/**
 * ⚠⚠⚠ **Which pole a spherical cap closes on — the rule, its premise, and both
 * traversal directions.**
 *
 * This replaces a rule that was **measured from the two cases in front of it and
 * wrong on both of them.** It put NIST's 130° undercut faces on the near pole,
 * meshing 50° domes buried inside their own stems, and nothing caught it for
 * four days: the tolerance guard measures distance to the SURFACE, and a wrong
 * region of the right surface lies exactly on it.
 *
 * The replacement is DERIVED from ISO 10303-42 — `n × t` points into the face's
 * interior — and collapses to `sameSense === rising`. Three things have to hold
 * for that derivation, and the first two are premises rather than conclusions,
 * so they are asserted here rather than trusted.
 */
describe("⚠⚠ a spherical cap closes on the pole its traversal names", () => {
  /**
   * ⚠⚠ **PREMISE 1, and the one most likely to rot: `∂u × ∂v` is OUTWARD.**
   *
   * The derivation writes `n = sameSense ? r̂ : −r̂`, which is only true if the
   * surface's parametric normal points away from its centre — and that rests on
   * the placement frame `(x, y, z)` being right-handed, which is a property of
   * the READER, not of the geometry. Measured by finite differences rather than
   * re-deriving it, so a change to how placements are built fails here.
   */
  it("⚠⚠ the premise: every sphere's parametric normal points outward", () => {
    const { file, ctx } = read(fixture("nist-ftc-06-inch.stp"));
    const spheres = [304, 351, 353, 360, 361];
    let checked = 0;
    for (const id of spheres) {
      const r = readFaceRings(file, id, ctx);
      if (!r.ok) continue;
      const s = r.value.surface;
      if (s.kind !== "sphere") continue;
      const u = 0.7;
      const v = 0.3;
      const e = 1e-6;
      const d = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => ({
        x: (a.x - b.x) / (2 * e),
        y: (a.y - b.y) / (2 * e),
        z: (a.z - b.z) / (2 * e),
      });
      const du = d(surfaceAt(s, u + e, v), surfaceAt(s, u - e, v));
      const dv = d(surfaceAt(s, u, v + e), surfaceAt(s, u, v - e));
      const n = {
        x: du.y * dv.z - du.z * dv.y,
        y: du.z * dv.x - du.x * dv.z,
        z: du.x * dv.y - du.y * dv.x,
      };
      const p = surfaceAt(s, u, v);
      const rx = (p.x - s.placement.origin.x) / s.radius;
      const ry = (p.y - s.placement.origin.y) / s.radius;
      const rz = (p.z - s.placement.origin.z) / s.radius;
      const cos = (n.x * rx + n.y * ry + n.z * rz) / Math.hypot(n.x, n.y, n.z);
      expect(cos).toBeCloseTo(1, 6);
      checked++;
    }
    // ⚠ Vacuity guard: the loop `continue`s twice, so a reader change that made
    // every sphere unreadable would pass this test having measured nothing.
    expect(checked).toBe(5);
  });

  /**
   * ⚠⚠ **PREMISE 2: the rule is the truth table, all four rows.**
   *
   * `sameSense` is `.T.` on every face in the corpus, so two of these rows are
   * unwitnessed by any file and would be a rule extracted from half its own
   * domain — the exact mistake this replaces. They are asserted against the
   * derivation directly instead.
   */
  it("⚠⚠ the rule: interior lies toward +v exactly when sameSense === rising", () => {
    const rising = [0, 1, 2];
    const falling = [2, 1, 0];
    expect(spherePoleV(rising, true)).toBeCloseTo(Math.PI / 2, 12);
    expect(spherePoleV(falling, true)).toBeCloseTo(-Math.PI / 2, 12);
    expect(spherePoleV(rising, false)).toBeCloseTo(-Math.PI / 2, 12);
    expect(spherePoleV(falling, false)).toBeCloseTo(Math.PI / 2, 12);
  });

  /** ⚠ A rim of equal endpoints is `rising` by the `>=`, and must not be a third case. */
  it("⚠ a closed rim whose ends coincide is treated as rising, not as ambiguous", () => {
    expect(spherePoleV([1, 1], true)).toBeCloseTo(Math.PI / 2, 12);
  });

  const meshOf = (text: string, faceId: number) => {
    const { file, ctx } = read(text);
    const m = meshFace(file, faceId, ctx);
    if (!m.ok) throw new Error(`#${faceId} ${m.refusal.key}`);
    return m.value;
  };
  const yRange = (text: string, faceId: number) => {
    const ys = meshOf(text, faceId).mesh.positions.map((p) => p.y);
    return { low: Math.min(...ys), high: Math.max(...ys) };
  };

  /**
   * ⚠⚠ **BOTH directions, which is what was missing.** The superseded note in
   * `cone.test.ts` said a second direction needed "a file somebody else wrote in
   * the other handedness". One flag reverses the traversal and nothing else, and
   * each direction now meshes the region its own file describes — so neither is
   * a rule extrapolated from the other.
   */
  const FLIPPED = () =>
    fixture("nist-ftc-06-inch.stp").replace(
      "#205=FACE_OUTER_BOUND('',#696,.T.);",
      "#205=FACE_OUTER_BOUND('',#696,.F.);",
    );

  it("⚠⚠ the file as written meshes the 130° region — rim to the FAR pole", () => {
    const { low, high } = yRange(fixture("nist-ftc-06-inch.stp"), 304);
    expect(low).toBeCloseTo(2.09872166, 6); // the rim
    expect(high).toBeCloseTo(3.125, 6); // the far pole
  });

  it("⚠⚠ reversing the traversal meshes the OTHER region — the near pole to the rim", () => {
    expect(FLIPPED()).not.toBe(fixture("nist-ftc-06-inch.stp"));
    const { low, high } = yRange(FLIPPED(), 304);
    expect(low).toBeCloseTo(1.875, 6); // the near pole
    expect(high).toBeCloseTo(2.09872166, 6); // the rim
  });

  /**
   * ⚠⚠⚠ **The geometric oracle, and the one that would have caught the original
   * defect on day one.** It asks a question no tolerance does: not *how far from
   * the surface* but *WHICH PART of it* — by checking the face against a
   * neighbour it must not occupy. The stem's axis and radius are taken from the
   * stem's OWN mesh rather than transcribed.
   */
  it("⚠⚠⚠ the cap does not enter the stem it sits on", () => {
    const text = fixture("nist-ftc-06-inch.stp");
    const stem = meshOf(text, 305).mesh.positions;
    const ax = stem.reduce((s, p) => s + p.x, 0) / stem.length;
    const az = stem.reduce((s, p) => s + p.z, 0) / stem.length;
    const radii = stem.map((p) => Math.hypot(p.x - ax, p.z - az));
    // ⚠ Control: if this is not a cylinder, the axis it yields means nothing.
    expect(Math.max(...radii) - Math.min(...radii)).toBeLessThan(1e-9);
    const wall = Math.min(...radii);
    const top = Math.max(...stem.map((p) => p.y));

    for (const faceId of [304, 353]) {
      const cap = meshOf(text, faceId).mesh.positions;
      expect(cap.length).toBeGreaterThan(100); // ⚠ vacuity: every filter below passes on an empty mesh
      const inside = cap.filter(
        (p) => p.y < top && Math.hypot(p.x - (faceId === 304 ? ax : -ax), p.z - az) < wall - 1e-9,
      );
      expect(inside).toHaveLength(0);
      // ⚠ And it reaches past its own rim to the equator, which the buried dome
      // never did: 0.47917 at the rim against the sphere's full 0.625.
      const reach = Math.max(...cap.map((p) => Math.hypot(p.x - (faceId === 304 ? ax : -ax), p.z - az)));
      expect(reach).toBeGreaterThan(0.62);
    }
  });

  /**
   * ⚠⚠⚠ **An EQUATORIAL rim, which every size- or proximity-based rule is
   * undefined on** — both candidate regions are hemispheres, so a wrong pick is
   * a 180° inversion rather than a near miss, and it is the case Draft's PM
   * raised as a hole in the class definition.
   *
   * ⚠ The derived rule does not consult the rim's latitude at all, so there is
   * nothing here for it to be ambiguous about — but "the rule has no term for it"
   * is an argument, and this is the measurement. The corpus has no constant-`v`
   * great-circle rim, so one is built: `#2090`'s radius to the sphere's own
   * 0.625 and its centre and vertex onto the centre plane. Three values, and the
   * rim is then exactly `v = 0`.
   */
  const EQUATOR = (flip: boolean) => {
    const s = fixture("nist-ftc-06-inch.stp")
      .replace("#2090=CIRCLE('',#3232,0.479166666666894);", "#2090=CIRCLE('',#3232,0.625);")
      .replace(
        "#4718=CARTESIAN_POINT('',(4.5,2.09872166074489,-4.25));",
        "#4718=CARTESIAN_POINT('',(4.5,2.5,-4.25));",
      )
      .replace(
        "#4719=CARTESIAN_POINT('',(4.5,2.09872166074489,-3.77083333333311));",
        "#4719=CARTESIAN_POINT('',(4.5,2.5,-3.625));",
      );
    return flip
      ? s.replace("#205=FACE_OUTER_BOUND('',#696,.T.);", "#205=FACE_OUTER_BOUND('',#696,.F.);")
      : s;
  };

  it("⚠⚠ the control: the built rim really is the equator, at v = 0 exactly", () => {
    const { file, ctx } = read(EQUATOR(false));
    const r = readFaceRings(file, 304, ctx);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const vs = r.value.rings[0].uv.map((p) => p.y);
    expect(Math.max(...vs)).toBeCloseTo(0, 12);
    expect(Math.min(...vs)).toBeCloseTo(0, 12);
    expect(EQUATOR(false)).not.toBe(fixture("nist-ftc-06-inch.stp"));
  });

  it("⚠⚠⚠ an equatorial rim gives the hemisphere its traversal names, both ways", () => {
    const upper = yRange(EQUATOR(false), 304);
    expect(upper.low).toBeCloseTo(2.5, 6); // the equator
    expect(upper.high).toBeCloseTo(3.125, 6); // the far pole

    const lower = yRange(EQUATOR(true), 304);
    expect(lower.low).toBeCloseTo(1.875, 6); // the near pole
    expect(lower.high).toBeCloseTo(2.5, 6);

    // ⚠ Symmetric by construction, so an asymmetry here is a defect in the
    // mesher rather than in the direction rule — they are hemispheres of one
    // sphere and must cost the same.
    const a = meshOf(EQUATOR(false), 304);
    const b = meshOf(EQUATOR(true), 304);
    expect(a.mesh.triangles.length).toBe(b.mesh.triangles.length);
    expect(a.worstDeviation).toBeCloseTo(b.worstDeviation, 12);
  });
});

/**
 * ⚠⚠⚠ **THE MEASURE THAT WAS MISSING — a face's AREA against the exact area of
 * the region it claims.**
 *
 * The cap-direction defect survived four days because every instrument pointed
 * the wrong way. `worstDeviation` asks *how far are the triangles from the
 * surface*, and a wrong region of the right surface answers **zero**; the
 * topology oracles ask *does the face close its rim*, and a wrong region answers
 * **yes**. Neither has a term for WHICH PART of the surface was meshed, so
 * neither could ever have caught it, at any tolerance.
 *
 * Area can. A spherical zone between two latitudes has an exact area
 * `2πR²(sin v₂ − sin v₁)`, and the two candidate regions for NIST's cap differ
 * by **4.58×** — not a near miss in any tolerance. Measured:
 *
 * | region | mesh area @0.05 | @0.005 | exact |
 * | --- | --- | --- | --- |
 * | 130°, as written | 4.026909 | 4.029853 | 4.030186 |
 * | 50°, reversed | 0.874374 | 0.878120 | 0.878553 |
 *
 * ⚠ Inscribed triangles UNDER-measure a convex surface, so the ratio approaches
 * 1 from below — 0.99919 then 0.99992. That one-sidedness is itself an
 * assertion: an area ABOVE the exact figure means the mesh is not inscribed,
 * which is a different defect and worth failing on.
 *
 * ⚠⚠⚠ **I wrote here that this "generalises to every analytic surface" and that
 * "the rest is arithmetic, not research". MEASURED 2026-09-17: that is FALSE for
 * the cases that matter, and the reason is instructive.**
 *
 * The general form is Green's theorem: with `dA = f(u,v) du dv`, a face's exact
 * area is `|∮ P du|` with `P = −∫f dv`, integrated over the face's own rings —
 * `−v` for a plane, `−R·v` for a cylinder, `−R² sin v` for a sphere,
 * `−r(R·v + r·sin v)` for a torus. Implemented and run over all 144 faces of
 * NIST's part:
 *
 *     plane      71 faces   ratio 1.00000 on every one — EXACT
 *     cylinder   58 faces   25 within 1%, the rest CONTOUR ZERO
 *     sphere      5         1 within 1%
 *     cone        4         0
 *     torus       6         0
 *
 * ⚠⚠ **The zeros are the seam again.** A periodic face's ring advances by one
 * full period in `u` and closes only in 3D; closing it in PARAMETER space wraps
 * `u` back and the contour cancels to exactly zero. Counted: rings that close in
 * parameter space versus rings that advance a period — cylinder 28/30, sphere
 * 2/3, cone 0/4, torus 0/6. **The oracle is exact precisely for the rings that
 * close, and blind precisely for the rings that wrap.**
 *
 * ⛔⛔ **And that is the awkward part, which is why this note is long.** The
 * defect this whole file exists for was on a sphere with a WRAPPING rim — so the
 * automated general oracle **cannot see the defect that motivated it.** The zone
 * formula below works only because a human supplied the missing pole edge by
 * hand. Generalising properly means constructing the parametric domain's seam and
 * degenerate edges, which is the same problem `apexCap` exists to solve — not
 * arithmetic, and not free.
 *
 * ⚠ So the sphere-specific check below is kept and the general one is NOT added:
 * an oracle covering 71 planar faces where no defect has ever been seen, while
 * structurally unable to reach the class where one shipped, is cover rather than
 * coverage.
 *
 * ✅ **SUPERSEDED — the general oracle WAS built** (`9df5fa5`, 2026-09-17, by
 * constructing the domain's seam and degenerate edges) and made exact on
 * 2026-09-23 in `faceArea.test.ts`. The table above is the 2026-09-17 record. This file's sphere
 * zone check stays as the direct witness for the shipped defect.
 *
 * ⚠ Left as a test oracle rather than a runtime guard on purpose. A runtime
 * version would refuse, and refusing on an area mismatch risks a capability
 * regression across 68 imports for a measure that has never been run in anger —
 * the same mistake `withinTolerance` made when it was first applied to every
 * face and turned `h.step`'s documented, reported tolerance miss into lost
 * geometry.
 */
describe("⚠⚠⚠ a meshed face's area matches the region it claims", () => {
  const zone = (radius: number, vLow: number, vHigh: number): number =>
    2 * Math.PI * radius * radius * (Math.sin(vHigh) - Math.sin(vLow));

  const meshArea = (m: {
    positions: readonly { x: number; y: number; z: number }[];
    triangles: readonly (readonly [number, number, number])[];
  }): number => {
    let total = 0;
    for (const [i, j, k] of m.triangles) {
      const p = m.positions[i];
      const q = m.positions[j];
      const r = m.positions[k];
      const ux = q.x - p.x;
      const uy = q.y - p.y;
      const uz = q.z - p.z;
      const vx = r.x - p.x;
      const vy = r.y - p.y;
      const vz = r.z - p.z;
      total += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
    }
    return total;
  };

  const capArea = (text: string, faceId: number, tess: number) => {
    const t = tolerance(1e-7, tess);
    if (!t.ok) throw new Error("tolerance");
    const file = parseStepFile(text);
    if (!file.ok) throw new Error("parse");
    const ctx = readContext(file.value, t.value);
    if (!ctx.ok) throw new Error(ctx.refusal.key);
    const rings = readFaceRings(file.value, faceId, ctx.value);
    if (!rings.ok) throw new Error(rings.refusal.key);
    const surface = rings.value.surface;
    if (surface.kind !== "sphere") throw new Error(`#${faceId} is a ${surface.kind}`);
    const vRim = rings.value.rings[0].uv[0].y;
    const m = meshFace(file.value, faceId, ctx.value);
    if (!m.ok) throw new Error(`#${faceId} ${m.refusal.key}`);
    return {
      measured: meshArea(m.value.mesh),
      toFarPole: zone(surface.radius, -Math.PI / 2, vRim),
      toNearPole: zone(surface.radius, vRim, Math.PI / 2),
    };
  };

  it("⚠⚠⚠ both caps mesh the 130° zone, to within 0.1% of its exact area", () => {
    for (const faceId of [304, 353]) {
      const { measured, toFarPole, toNearPole } = capArea(fixture("nist-ftc-06-inch.stp"), faceId, 0.05);
      expect(measured / toFarPole).toBeGreaterThan(0.999);
      // ⚠ Inscribed, so never above the exact area.
      expect(measured / toFarPole).toBeLessThanOrEqual(1);
      // ⚠⚠ And nowhere near the region the old rule chose — the check has to be
      // shown to DISCRIMINATE, not merely to pass.
      expect(measured / toNearPole).toBeGreaterThan(4);
    }
  });

  it("⚠⚠ refining moves the area toward the exact figure, not away", () => {
    const coarse = capArea(fixture("nist-ftc-06-inch.stp"), 304, 0.05);
    const fine = capArea(fixture("nist-ftc-06-inch.stp"), 304, 0.005);
    expect(fine.toFarPole).toBeCloseTo(coarse.toFarPole, 12);
    expect(coarse.measured).toBeLessThan(fine.measured);
    expect(fine.measured / fine.toFarPole).toBeGreaterThan(coarse.measured / coarse.toFarPole);
  });

  it("⚠⚠ the reversed traversal meshes the 50° zone's area, equally exactly", () => {
    const flipped = fixture("nist-ftc-06-inch.stp").replace(
      "#205=FACE_OUTER_BOUND('',#696,.T.);",
      "#205=FACE_OUTER_BOUND('',#696,.F.);",
    );
    const { measured, toFarPole, toNearPole } = capArea(flipped, 304, 0.05);
    expect(measured / toNearPole).toBeGreaterThan(0.995);
    expect(measured / toNearPole).toBeLessThanOrEqual(1);
    expect(measured / toFarPole).toBeLessThan(0.25);
  });
});
