import { describe, expect, it } from "vitest";

import { dist, v2, type Vec3 } from "../../src/core/vec";
import { crossingNear, type SurfaceCrossing } from "../../src/nurbs/intersect3";
import { branchPointNear } from "../../src/nurbs/branchPoint";
import { pairEnds } from "../../src/nurbs/pairEnds";
import { surfaceDomain, surfacePointAt, type NurbsSurface } from "../../src/nurbs/surface";
import { traceCrossing, type CrossingCurve } from "../../src/nurbs/traceCrossing";
import { trimLoopsFromCurve } from "../../src/nurbs/trimLoops";
import { trimmedArea, trimmedSurface } from "../../src/nurbs/trimmed";
import type { Edge, Loop } from "../../src/area/area";
import { cone45, cylinderZ, plane, planeZ, sphere, tol } from "./quadrics";

/**
 * ⚠⚠⚠ **What a B-rep boolean would hit — measured, at `9cb0016`.**
 *
 * ⚠ Nothing here is chosen to succeed: every fixture
 * is a case an ordinary part produces — a drilled hole, two bodies that almost
 * touch, two faces lying on one another, a cut through a cone's apex, a pair of
 * surfaces meeting in two separate curves.
 *
 * ⚠⚠ **Several assertions PIN A KNOWN-WRONG ANSWER.** Each says so at the site
 * and names what the right answer would be. A pin going red is the news; read
 * the new behaviour before editing the number.
 *
 * ⚠ `PROBE_LOG=1` prints every measurement this file's prose cites.
 */

const LOG = process.env.PROBE_LOG === "1";
const log = (...a: unknown[]): void => {
  if (LOG) console.log(...a);
};

const APEX: Vec3 = { x: 0, y: 0, z: 0 };

/**
 * The seeding stage a B-rep boolean needs and this package does not have.
 *
 * ⚠ Written HERE rather than in `src/` on purpose: it is a probe instrument,
 * not a proposal. Its only job is to show what a caller must supply before
 * `crossingNear` can be called at all, and what an obvious first attempt finds.
 */
function gridSeed(
  s1: NurbsSurface,
  s2: NurbsSurface,
  n: number,
): { readonly u1: number; readonly v1: number; readonly u2: number; readonly v2: number; readonly gap: number } {
  const d1 = surfaceDomain(s1);
  const d2 = surfaceDomain(s2);
  const par = (d: readonly [number, number], i: number): number => d[0] + ((d[1] - d[0]) * i) / (n - 1);
  const at = (s: NurbsSurface, d: ReturnType<typeof surfaceDomain>, i: number, j: number): Vec3 =>
    surfacePointAt(s, par(d.u, i), par(d.v, j));
  let best = { u1: 0, v1: 0, u2: 0, v2: 0, gap: Number.POSITIVE_INFINITY };
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const p = at(s1, d1, i, j);
      for (let k = 0; k < n; k++) {
        for (let l = 0; l < n; l++) {
          const g = dist(p, at(s2, d2, k, l));
          if (g < best.gap) {
            best = { u1: par(d1.u, i), v1: par(d1.v, j), u2: par(d2.u, k), v2: par(d2.v, l), gap: g };
          }
        }
      }
    }
  }
  return best;
}

const polyLength = (pts: readonly SurfaceCrossing[], closed: boolean): number => {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += dist(pts[i - 1].point, pts[i].point);
  if (closed && pts.length > 1) s += dist(pts[pts.length - 1].point, pts[0].point);
  return s;
};

/**
 * ⚠⚠ SIGNED. `∮ (x dy − y dx)/2` about the z axis, which REVERSES when the loop
 * does — where `|u × v|/2` would not.
 *
 * A boolean reads an edge's direction to decide which side of it is solid, so
 * an orientation-blind measure here would pass an implementation that cannot
 * answer the question the boolean actually asks. Probe A uses it to show that
 * the two circles of one surface pair are traversed in OPPOSITE senses, which
 * an unsigned area would report as the same number twice.
 */
const signedAreaXY = (pts: readonly SurfaceCrossing[]): number => {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i].point;
    const b = pts[(i + 1) % pts.length].point;
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
};

const extentOf = (c: CrossingCurve): number =>
  Math.max(...c.points.map((p) => dist(p.point, c.points[0].point)));

const key = (r: { readonly ok: boolean; readonly refusal?: { readonly key: string } }): string =>
  r.ok ? "ok" : (r as { refusal: { key: string } }).refusal.key;

const short = (k: string): string => k.replace("geometry.refuse.", "");

/** Seed and march in one call, so every probe reports the same shape. */
function traceFrom(
  s1: NurbsSurface,
  s2: NurbsSurface,
  guess: { readonly u1: number; readonly v1: number; readonly u2: number; readonly v2: number },
  t: ReturnType<typeof tol>,
  budget = 200_000,
): { readonly seed: string; readonly trace: string; readonly curve: CrossingCurve | null; readonly at: Vec3 | null } {
  const s = crossingNear(s1, s2, guess, t);
  if (!s.ok) return { seed: short(key(s)), trace: "—", curve: null, at: null };
  const tr = traceCrossing(s1, s2, s.value, t, budget);
  return { seed: "ok", trace: tr.ok ? "ok" : short(key(tr)), curve: tr.ok ? tr.value : null, at: s.value.point };
}

describe("probe: what a B-rep boolean would hit", () => {
  /**
   * ⚠⚠ **Two disjoint intersection curves, and one seed finds one of them.**
   *
   * A sphere and a cylinder through it meet in TWO circles. `traceCrossing`
   * marches from one seed and returns one curve; nothing in its result says a
   * second exists, and no function in this package enumerates them.
   */
  it("A — two disjoint curves; one seed finds one, and they wind oppositely", () => {
    const t = tol(1e-11, 1e-5);
    const sph = sphere(5, 0, t);
    const cyl = cylinderZ(2, -10, 10, t);
    // x²+y²=4 with x²+y²+z²=25 gives z = ±√21: two circles of radius 2.
    const zExact = Math.sqrt(21);
    const circumference = 2 * Math.PI * 2;

    const grid = gridSeed(sph, cyl, 12);
    const fromGrid = traceFrom(sph, cyl, grid, t);
    const upper = traceFrom(sph, cyl, { u1: 0.5, v1: 1.8, u2: 0.5, v2: 0.72 }, t);
    const lower = traceFrom(sph, cyl, { u1: 0.5, v1: 0.2, u2: 0.5, v2: 0.27 }, t);
    expect([fromGrid.trace, upper.trace, lower.trace]).toEqual(["ok", "ok", "ok"]);
    if (!fromGrid.curve || !upper.curve || !lower.curve) throw new Error("unreachable");

    const zOf = (c: CrossingCurve): number => c.points.reduce((a, p) => a + p.point.z, 0) / c.points.length;
    log("A 12³ grid seed gap", grid.gap, "-> curve at z =", zOf(fromGrid.curve), "exact ±", zExact);
    log("A upper z", zOf(upper.curve), "lower z", zOf(lower.curve));
    log("A lengths", polyLength(upper.curve.points, true), polyLength(lower.curve.points, true), "exact", circumference);
    log("A SIGNED areas", signedAreaXY(upper.curve.points), signedAreaXY(lower.curve.points), "exact |πr²|", Math.PI * 4);

    for (const c of [upper.curve, lower.curve]) {
      expect(c.closed).toBe(true);
      expect(Math.abs(polyLength(c.points, true) / circumference - 1)).toBeLessThan(1e-5);
    }
    // ⚠⚠ The SIGNED check: `n₁ × n₂` flips between the two circles, so they are
    // traversed in opposite senses. An orientation-blind area passes this file
    // with both signs positive; this does not.
    expect(Math.sign(signedAreaXY(upper.curve.points))).toBe(1);
    expect(Math.sign(signedAreaXY(lower.curve.points))).toBe(-1);

    // ⚠ The grid seeder lands on exactly one of the two, and the caller has no
    // way to learn about the other.
    expect(Math.abs(zOf(fromGrid.curve) - zExact)).toBeLessThan(1e-9);
  });

  /**
   * ⚠⚠⚠ **A near-tangency returns a two-point polyline as an ordinary answer.**
   *
   * This is what a boolean meets whenever two bodies almost touch — a boss
   * landing on a face, a shaft in a hole at nominal fit.
   */
  it("B — near-tangency returns a two-point curve, unrefused", () => {
    const t = tol(1e-11, 1e-5);
    const sph = sphere(5, 0, t);
    const rows = new Map<number, { n: number; closed: boolean; frac: number; stop: string; trace: string }>();
    for (const delta of [1e-2, 1e-4, 1e-6, 1e-7, 1e-8, 1e-9, 1e-10]) {
      // A plane δ below the sphere's pole cuts a circle of radius √(2Rδ − δ²).
      const exact = 2 * Math.PI * Math.sqrt(10 * delta - delta * delta);
      const r = traceFrom(sph, planeZ(5 - delta, t), { u1: 0.5, v1: 1.99, u2: 0.5, v2: 0.5 }, t);
      rows.set(delta, {
        n: r.curve ? r.curve.points.length : 0,
        closed: r.curve ? r.curve.closed : false,
        frac: r.curve ? polyLength(r.curve.points, r.curve.closed) / exact : 0,
        stop: r.curve ? `${r.curve.stoppedBecause.first}/${r.curve.stoppedBecause.last}` : "—",
        trace: r.trace,
      });
    }
    for (const [d, r] of rows) log("B δ=", d, r.trace, "n=", r.n, "closed=", r.closed, "fraction of true circle=", r.frac.toFixed(6), r.stop);

    // Down to δ = 1e-6 the circle is right to better than a part in a thousand.
    for (const d of [1e-2, 1e-4, 1e-6]) {
      const r = rows.get(d)!;
      expect(r.closed, `δ=${d}`).toBe(true);
      expect(Math.abs(r.frac - 1), `δ=${d}`).toBeLessThan(1e-3);
    }
    /**
     * ⚠⚠⚠ **THE PIN WENT RED AND THIS IS THE NEWS.** It read: *at δ = 1e-8 and
     * below the march returns TWO points spanning a fraction of the true circle
     * and does not refuse; at 1e-10 it calls them `closed`* — measured 0.121825,
     * 0.121813 and 0.243791 of the true circumference. It now returns **the real
     * circle**: 17, 10 and 7 points, closed, at 0.9936, 0.9831 and 0.9629.
     *
     * ⚠ Two defects in `traceCrossing`, each needed for a different δ. The
     * sagitta witness was refined from a half-step along the TANGENT, and when
     * the step overshot the feature the refiner pulled it onto the step's own
     * far endpoint — measured 1.4e-11 from `far`, reporting a sagitta of
     * 1.297e-11 where the true sagitta of that 45° arc is 2.406e-5, a factor of
     * 1.9e6. And the tangent-flip test was read BEFORE the sagitta certified the
     * step, so a first step of `extent/1000` — half this whole circle — produced
     * a reversal that was reported as a branch point.
     *
     * ⚠⚠ The guard this probe proposed — *"a curve of two points is a chord,
     * not a curve"* — was NOT what fixed it, and would have returned a refusal
     * where the real circle was available. Recorded because a proposal that
     * turns out to be second-best is worth as much as one that lands.
     *
     * The regression lives in `test/nurbs/tangencyPlacement.test.ts`; this stays
     * as the before-and-after.
     */
    for (const d of [1e-8, 1e-9, 1e-10]) {
      const r = rows.get(d)!;
      expect(r.trace, `δ=${d}`).toBe("ok");
      expect(r.n, `δ=${d} point count — it was 2`).toBeGreaterThan(4);
      expect(r.closed, `δ=${d} must close`).toBe(true);
      expect(r.frac, `δ=${d} fraction of the true circle — it was ~0.12`).toBeGreaterThan(0.95);
    }
  });

  /**
   * ⚠⚠ **And the window where it goes wrong is set by the TESSELLATION
   * tolerance — tightening which makes it worse.**
   *
   * At τ = 1e-3 the stall guard catches every degenerate case probed. At 1e-5
   * and 1e-7 it does not, because the guard compares the traced extent against
   * τ and a smaller τ admits a smaller sliver as a real curve.
   */
  it("B2 — a finer tessellation tolerance ADMITS the wrong answer", () => {
    const table: Record<string, Record<string, string>> = {};
    for (const tau of [1e-3, 1e-5, 1e-7]) {
      const t = tol(1e-11, tau);
      const sph = sphere(5, 0, t);
      table[`${tau}`] = {};
      for (const delta of [1e-4, 1e-6, 1e-8, 1e-10, 1e-12]) {
        const exact = 2 * Math.PI * Math.sqrt(10 * delta - delta * delta);
        const r = traceFrom(sph, planeZ(5 - delta, t), { u1: 0.5, v1: 1.99, u2: 0.5, v2: 0.5 }, t);
        table[`${tau}`][`${delta}`] = r.curve
          ? `n=${r.curve.points.length} frac=${(polyLength(r.curve.points, r.curve.closed) / exact).toFixed(4)}`
          : r.trace;
      }
    }
    for (const tau of Object.keys(table)) log("B2 τ=" + tau, JSON.stringify(table[tau]));
    /**
     * ⚠⚠⚠ **THE PIN WENT RED.** It read: *the coarse tolerance refuses all three
     * degenerate separations, and the two finer ones return a short curve
     * instead* — `n=2 frac=0.1218` at τ = 1e-5 and `n=2 frac=0.6586` at 1e-7.
     *
     * The coarse row is unchanged and is right: a circle whose whole diameter is
     * below the tessellation tolerance has no extent at the resolution asked
     * for. What changed is the two fine rows, which now hold either the real
     * circle or a refusal, never a sliver — and the refusal that appears at
     * τ = 1e-7 is `crossingNotPlaceable`, which compares the caller's two
     * tolerances rather than the traced extent. ⚠ **Asking for more accuracy now
     * moves a cell towards refusing rather than towards answering wrongly**,
     * which was the whole complaint.
     */
    for (const d of ["1e-8", "1e-10", "1e-12"]) expect(table["0.001"][d]).toBe("crossingTraceStalled");
    expect(table["0.00001"]["1e-8"]).toContain("frac=0.99");
    expect(table["0.00001"]["1e-12"]).toBe("crossingTraceStalled");
    expect(table["1e-7"]["1e-8"]).toBe("crossingNotPlaceable");
    expect(table["1e-7"]["1e-12"]).toBe("crossingTraceStalled");
    // ⚠ Vacuity: not one cell of the table may be a fraction of the truth.
    let curves = 0;
    for (const tau of Object.keys(table)) {
      for (const d of Object.keys(table[tau])) {
        const v = table[tau][d];
        if (!v.startsWith("n=")) continue;
        curves++;
        expect(Number(v.split("frac=")[1]), `τ=${tau} δ=${d}`).toBeGreaterThan(0.95);
      }
    }
    expect(curves, "vacuity: the table must contain curves").toBeGreaterThan(5);
  });

  /**
   * ⚠⚠⚠ **The confusion table: which distinct situations share an outcome.**
   *
   * A boolean's face-pair loop has to branch on what it is looking at. This is
   * the information available to branch on, and it does not partition the
   * cases — three pairs of situations needing OPPOSITE treatment arrive with
   * the same key, and three outcomes depend on the caller's GUESS rather than
   * on the geometry.
   */
  it("C — the outcome does not identify the situation, and sometimes not the geometry", () => {
    const t = tol(1e-11, 1e-5);
    const cyl = cylinderZ(2, -5, 5, t);
    const sph = sphere(5, 0, t);
    const tangentPlane = plane([2, 0, 0], [0, 1, 0], [0, 0, 1], 12, t);
    const cases: { name: string; s1: NurbsSurface; s2: NurbsSurface; g: { u1: number; v1: number; u2: number; v2: number } }[] = [
      { name: "transversal (control)", s1: sph, s2: planeZ(3, t), g: { u1: 0.5, v1: 1.7, u2: 0.5, v2: 0.5 } },
      { name: "disjoint planes 1mm apart", s1: planeZ(0, t), s2: planeZ(1, t), g: { u1: 0.5, v1: 0.5, u2: 0.5, v2: 0.5 } },
      { name: "coincident planes, guess ON", s1: planeZ(0, t), s2: planeZ(0, t), g: { u1: 0.5, v1: 0.5, u2: 0.5, v2: 0.5 } },
      { name: "coincident planes, guess OFF", s1: planeZ(0, t), s2: planeZ(0, t), g: { u1: 0.3, v1: 0.7, u2: 0.6, v2: 0.2 } },
      { name: "sphere ∩ far plane (disjoint)", s1: sph, s2: plane([40, 0, 0], [0, 1, 0], [0, 0, 1], 12, t), g: { u1: 0.5, v1: 1.0, u2: 0.5, v2: 0.5 } },
      { name: "partially coincident cylinders", s1: cylinderZ(2, 0, 10, t), s2: cylinderZ(2, 5, 15, t), g: { u1: 1.0, v1: 0.7, u2: 1.0, v2: 0.2 } },
      { name: "point tangency (plane on pole)", s1: sph, s2: planeZ(5, t), g: { u1: 0.5, v1: 1.9, u2: 0.5, v2: 0.5 } },
      { name: "line tangency, seed ON the line", s1: cyl, s2: tangentPlane, g: { u1: 0, v1: 0.5, u2: 0.5, v2: 0.5 } },
      { name: "line tangency, seed 0.02 off", s1: cyl, s2: tangentPlane, g: { u1: 0.02, v1: 0.5, u2: 0.5, v2: 0.5 } },
      { name: "line tangency, seed far side", s1: cyl, s2: tangentPlane, g: { u1: 2.0, v1: 0.5, u2: 0.5, v2: 0.5 } },
      { name: "self, guess agreeing", s1: cyl, s2: cyl, g: { u1: 1.0, v1: 0.3, u2: 1.0, v2: 0.3 } },
      { name: "self, guess elsewhere", s1: cyl, s2: cyl, g: { u1: 1.0, v1: 0.3, u2: 2.7, v2: 0.8 } },
      { name: "cone cut through its apex", s1: cone45(5, t), s2: plane([0, 0, 0], [0, 1, 0], [0, 0, 1], 12, t), g: { u1: 0.5, v1: 1.5, u2: 0.5, v2: 0.5 } },
    ];
    const outcome = new Map<string, string>();
    for (const c of cases) {
      const r = traceFrom(c.s1, c.s2, c.g, t);
      const verdict = r.seed !== "ok" ? `seed:${r.seed}` : r.trace !== "ok" ? `trace:${r.trace}` : `curve n=${r.curve!.points.length}`;
      outcome.set(c.name, verdict);
      log("C", c.name.padEnd(32), verdict);
    }

    // ⚠⚠ Collision 1 — a COINCIDENT pair and a DISJOINT pair, one key.
    // A boolean keeps one copy of a coincident face and does nothing at all
    // with a disjoint pair. Nothing here tells them apart.
    expect(outcome.get("coincident planes, guess OFF")).toBe("seed:crossingStepUnbounded");
    expect(outcome.get("disjoint planes 1mm apart")).toBe("seed:crossingStepUnbounded");

    // ⚠⚠ Collision 2 — a COINCIDENT pair, an exact TANGENCY, and a surface
    // against ITSELF, one key. The first contributes a face, the second
    // contributes nothing, the third is an error in the input.
    expect(outcome.get("partially coincident cylinders")).toBe("trace:crossingHasNoDirection");
    expect(outcome.get("line tangency, seed ON the line")).toBe("trace:crossingHasNoDirection");
    expect(outcome.get("self, guess agreeing")).toBe("trace:crossingHasNoDirection");
    /**
     * ⚠⚠⚠ **THE PIN WENT RED, AND COLLISION 2 IS NOW THREE SITUATIONS RATHER
     * THAN FOUR.** The cut through a cone's APEX used to arrive here too — the
     * one of the four that contributes four edges and a vertex rather than a
     * face or nothing. It is separable on an observation the loop can make:
     * the cone's `S_u` vanishes identically along the collapsed row, so surface
     * 1 has no normal there at all, where a tangency and a coincidence both have
     * two normals that happen to be parallel.
     *
     * ⚠ The remaining three are NOT separable from local information, and
     * `intersect3.ts` argues at length why claiming otherwise is the
     * `surfacesTangent` mistake. They stay under one key on purpose.
     */
    expect(outcome.get("cone cut through its apex")).toBe("trace:crossingSurfaceHasNoNormal");

    // ⚠⚠⚠ Seed dependence — ONE surface pair, three outcomes. A boolean
    // generates its own guesses, so it cannot choose which branch it gets.
    expect(outcome.get("line tangency, seed ON the line")).toBe("trace:crossingHasNoDirection");
    expect(outcome.get("line tangency, seed far side")).toBe("seed:crossingStepUnbounded");
    expect(outcome.get("line tangency, seed 0.02 off")).toBe("curve n=21");
    expect(outcome.get("coincident planes, guess ON")).toBe("trace:crossingHasNoDirection");
  });

  /**
   * ⚠⚠⚠ **At a tangency `gap` does not bound the distance to the true
   * intersection**, and `gap` is the only accuracy the result reports.
   *
   * A cylinder of radius 2 tangent to the plane `x = 2` meets it exactly along
   * `x = 2, y = 0`. Seeded a little off, the march returns that line to within
   * its own reported gap — and several hundred thousand times further out in
   * the direction that matters.
   */
  it("I — the reported gap understates the position error by ~10⁶ at a tangency", () => {
    const t = tol(1e-11, 1e-5);
    const cyl = cylinderZ(2, -5, 5, t);
    const pl = plane([2, 0, 0], [0, 1, 0], [0, 0, 1], 12, t);
    const rows: { seed: string; verdict: string; maxY: number; maxGap: number; len: number }[] = [];
    for (const g of [
      { u1: 0, v1: 0.5 },
      { u1: 0.02, v1: 0.5 },
      { u1: 0.2, v1: 0.5 },
      { u1: 1.0, v1: 0.5 },
      { u1: 2.0, v1: 0.5 },
      { u1: 3.9, v1: 0.3 },
      { u1: 3.9, v1: 0.5 },
    ]) {
      const label = `u1=${g.u1} v1=${g.v1}`;
      const r = traceFrom(cyl, pl, { ...g, u2: 0.5, v2: 0.5 }, t);
      if (!r.curve) {
        rows.push({ seed: label, verdict: r.seed !== "ok" ? `seed:${r.seed}` : `trace:${r.trace}`, maxY: 0, maxGap: 0, len: 0 });
        continue;
      }
      rows.push({
        seed: label,
        verdict: `curve ${r.curve.stoppedBecause.first}/${r.curve.stoppedBecause.last}`,
        maxY: Math.max(...r.curve.points.map((p) => Math.abs(p.point.y))),
        maxGap: Math.max(...r.curve.points.map((p) => p.gap)),
        len: polyLength(r.curve.points, r.curve.closed),
      });
    }
    for (const r of rows) log("I", r.seed.padEnd(16), r.verdict.padEnd(34), "len(true 10)=", r.len.toFixed(6), "max|y|(true 0)=", r.maxY.toExponential(3), "max gap=", r.maxGap.toExponential(3));

    const by = new Map(rows.map((r) => [r.seed, r]));
    /**
     * ⚠⚠⚠ **FOUR outcomes from ONE surface pair, chosen by the guess.** A
     * boolean generates its own guesses, so it cannot pick a branch.
     */
    expect(by.get("u1=0 v1=0.5")!.verdict).toBe("trace:crossingHasNoDirection");
    expect(by.get("u1=2 v1=0.5")!.verdict).toBe("seed:crossingStepUnbounded");
    expect(by.get("u1=0.02 v1=0.5")!.verdict).toBe("curve patchBoundary/patchBoundary");
    // ⚠ PINNED BROKEN: HALF the tangent line, both ends `crossingLost`, handed
    // back as an ordinary open curve. The right answer is the whole line or a
    // refusal; `crossingLost` is documented in `traceCrossing.ts` as spanning
    // "a real geometric end" and "an instrument failure", and this is the
    // second, arriving on geometry a boolean meets routinely.
    expect(by.get("u1=3.9 v1=0.5")!.verdict).toBe("curve crossingLost/crossingLost");
    expect(Math.abs(by.get("u1=3.9 v1=0.5")!.len - 5.11)).toBeLessThan(1e-6);
    // The same pair, the same seed `u1`, a different `v1`: the whole line.
    expect(Math.abs(by.get("u1=3.9 v1=0.3")!.len - 10)).toBeLessThan(1e-9);

    /**
     * ⚠⚠ **And where a curve IS returned, `gap` does not bound the distance to
     * the true intersection.** The tangent line is exactly `x = 2, y = 0`; the
     * returned points sit 3.5e-6 to 4.7e-6 off it in `y` while reporting gaps
     * of 3.3e-12 to 6.0e-12, inside `tol.modelling = 1e-11`. Near-parallel
     * normals make a large transverse error produce a tiny gap, and `gap` is
     * the only accuracy a `SurfaceCrossing` carries.
     */
    for (const r of rows.filter((x) => x.verdict.startsWith("curve"))) {
      expect(r.maxGap, r.seed).toBeLessThan(t.modelling);
      expect(r.maxY, r.seed).toBeGreaterThan(1e-6);
      expect(r.maxY / r.maxGap, r.seed).toBeGreaterThan(1e5);
    }
  });

  /**
   * ⚠⚠⚠ **A cut through a cone's apex: four edges, no vertex, and the hole
   * does not shrink when the tolerance does.**
   *
   * `x = 0` on `x² + y² = z²` is `z = ±y` — four rays meeting at one vertex.
   */
  it("D — an intersection through a vertex, and the vertex cannot be solved", () => {
    const t = tol(1e-11, 1e-5);
    const cone = cone45(5, t);
    const cut = plane([0, 0, 0], [0, 1, 0], [0, 0, 1], 12, t);

    // (i) Seeds spread over the patch all converge INTO the vertex, which is
    // the one point on the curve where the march has no direction to take.
    for (const g of [
      { u1: 0.5, v1: 1.5, u2: 0.5, v2: 0.5 },
      { u1: 2.5, v1: 1.5, u2: 0.5, v2: 0.5 },
      { u1: 0.5, v1: 0.5, u2: 0.5, v2: 0.5 },
      { u1: 2.5, v1: 0.5, u2: 0.5, v2: 0.5 },
    ]) {
      const s = crossingNear(cone, cut, g, t);
      expect(s.ok).toBe(true);
      if (!s.ok) continue;
      expect(dist(s.value.point, APEX)).toBeLessThan(1e-9);
      /**
       * ⚠⚠⚠ **THE PIN WENT RED, and the new key is the point of the change.**
       * This used to be `crossingHasNoDirection`, shared with a tangency, two
       * coincident faces and a surface against itself. A cut through a VERTEX
       * needs the opposite treatment from all three — it contributes four edges
       * and a vertex — and it is the only one of the four the loop can identify,
       * because the cone's `S_u` vanishes identically at the apex and the
       * others have two perfectly good normals that happen to be parallel.
       */
      expect(key(traceCrossing(cone, cut, s.value, t))).toBe(
        "geometry.refuse.crossingSurfaceHasNoNormal",
      );
    }
    log("D all four spread seeds converge to the apex and refuse");

    // (ii) Seeded ON each ray, all four march — and all four stop short.
    const curves: CrossingCurve[] = [];
    for (const g of [
      { u1: 1.0, v1: 1.6, u2: 0.604, v2: 0.604 },
      { u1: 1.0, v1: 0.4, u2: 0.604, v2: 0.396 },
      { u1: 3.0, v1: 1.6, u2: 0.396, v2: 0.604 },
      { u1: 3.0, v1: 0.4, u2: 0.396, v2: 0.396 },
    ]) {
      const r = traceFrom(cone, cut, g, t);
      expect(r.trace).toBe("ok");
      if (!r.curve) continue;
      curves.push(r.curve);
      const ends = [r.curve.points[0].point, r.curve.points[r.curve.points.length - 1].point];
      const shortfall = Math.min(...ends.map((p) => dist(p, APEX)));
      log("D ray", g.u1, g.v1, "n=", r.curve.points.length, JSON.stringify(r.curve.stoppedBecause), "shortfall", shortfall, "reach", JSON.stringify(r.curve.reach));
      // ⚠ On a cone of height 5 the four edges stop 1.04–1.45 short of the
      // vertex they share: a fifth of each ray is missing.
      expect(shortfall).toBeGreaterThan(1);
      expect(shortfall).toBeLessThan(1.5);
    }
    expect(curves.length).toBe(4);

    /**
     * (iii) ⚠⚠ `pairEnds` places NO vertex, so the four edges stay
     * disconnected. All eight ends are loose.
     *
     * ⚠ **Four of them read `branchPointUnsolved` until 2026-09-18 and now read
     * `degeneracy`, and the change is a label rather than a behaviour.**
     * `pairEnds` used to solve every `degeneracy` end and relabel the ones the
     * solver refused; it now asks `nearlyTangent` at the end first, and here the
     * cone and the plane cross at a hearty angle — the degeneracy is the cone's
     * APEX, a parametric one — so the solver is never asked. Reporting what the
     * march said is the honest answer; `branchPointUnsolved` named a solver
     * failure where there was nothing to solve. The vertex count, the loose
     * count and the direct refusal below are unchanged.
     */
    const pe = pairEnds(cone, cut, curves, t);
    expect(pe.ok).toBe(true);
    if (pe.ok) {
      log("D pairEnds vertices", pe.value.vertices.length, "loose", pe.value.loose.map((l) => l.why).join(","));
      expect(pe.value.vertices.length).toBe(0);
      expect(pe.value.loose.length).toBe(8);
      expect(pe.value.loose.filter((l) => l.why === "branchPointUnsolved").length).toBe(0);
      expect(pe.value.loose.filter((l) => l.why === "degeneracy").length).toBe(4);
      expect(pe.value.loose.filter((l) => l.why === "patchBoundary").length).toBe(4);
    }
    // And directly: the solver refuses at the cone's apex, which is a
    // PARAMETRIC degeneracy rather than the tangential branch point it solves.
    const nearEnd = curves[0].points[curves[0].points.length - 1];
    expect(key(branchPointNear(cone, cut, nearEnd, t))).toBe("geometry.refuse.branchPointDegenerate");

    /**
     * ⚠⚠⚠ **Refine and watch: it does not converge.** The shortfall and the
     * point count are IDENTICAL across five orders of τ, because the
     * intersection is exactly straight — the measured sagitta is `0`, so the
     * adaptive step never subdivides and doubles every step instead. The
     * tolerance never enters, and a finer one buys nothing.
     *
     * ⚠ That is the common case rather than an exotic one: two planar faces
     * meet in a straight line, and prismatic parts are mostly planar faces.
     */
    const sweep: { tau: number; n: number; shortfall: number; deviation: number }[] = [];
    for (const tau of [1e-2, 1e-3, 1e-4, 1e-5, 1e-6, 1e-7]) {
      const tt = tol(1e-11, tau);
      const c2 = cone45(5, tt);
      const p2 = plane([0, 0, 0], [0, 1, 0], [0, 0, 1], 12, tt);
      const r = traceFrom(c2, p2, { u1: 1.0, v1: 1.6, u2: 0.604, v2: 0.604 }, tt, 400_000);
      expect(r.trace).toBe("ok");
      if (!r.curve) continue;
      const ends = [r.curve.points[0].point, r.curve.points[r.curve.points.length - 1].point];
      sweep.push({
        tau,
        n: r.curve.points.length,
        shortfall: Math.min(...ends.map((p) => dist(p, APEX))),
        deviation: r.curve.deviation,
      });
    }
    for (const s of sweep) log("D τ=", s.tau, "n=", s.n, "shortfall=", s.shortfall, "deviation=", s.deviation);
    expect(sweep.length).toBe(6);
    for (const s of sweep) {
      expect(s.deviation, `τ=${s.tau}: a straight curve has zero sagitta`).toBe(0);
      expect(s.n).toBe(sweep[0].n);
      expect(s.shortfall).toBe(sweep[0].shortfall);
    }
  });

  /**
   * ⚠ A surface against itself. Every point is a solution, so `crossingNear`
   * answers "yes, here" wherever the guess already agrees — an answer that
   * type-checks and carries no information.
   */
  it("E — a surface against itself", () => {
    const t = tol(1e-11, 1e-5);
    const s = cylinderZ(2, -5, 5, t);
    const agreeing = crossingNear(s, s, { u1: 1.0, v1: 0.3, u2: 1.0, v2: 0.3 }, t);
    const elsewhere = crossingNear(s, s, { u1: 1.0, v1: 0.3, u2: 2.7, v2: 0.8 }, t);
    log("E guess agreeing:", key(agreeing), "| guess elsewhere:", key(elsewhere));
    expect(key(agreeing)).toBe("ok");
    if (agreeing.ok) {
      expect(agreeing.value.gap).toBe(0);
      expect(key(traceCrossing(s, s, agreeing.value, t))).toBe("geometry.refuse.crossingHasNoDirection");
    }
    // ⚠ And the same pair from a guess whose two points differ: the budget runs
    // out, which says nothing about the surfaces being the same surface.
    expect(key(elsewhere)).toBe("geometry.refuse.crossingDidNotConverge");
  });

  /**
   * ⚠⚠⚠ **The drilled hole — the commonest boolean there is — cannot become a
   * trim.** `trimLoopsFromCurve` divides a patch only with a curve whose two
   * ends lie on the domain rectangle, so a CLOSED intersection curve is
   * refused. The `Area` it produces does carry holes, so the representation
   * exists; the constructor does not.
   */
  it("F — a closed curve cannot become a trim, though it can BE one by hand", () => {
    const t = tol(1e-11, 1e-3);
    const face = plane([0, 0, 0], [1, 0, 0], [0, 1, 0], 12, t); // 24 × 24
    const drill = cylinderZ(2, -5, 5, t);
    const r = traceFrom(face, drill, { u1: 0.6, v1: 0.5, u2: 0.5, v2: 0.5 }, t);
    expect(r.trace).toBe("ok");
    if (!r.curve) throw new Error("unreachable");
    expect(r.curve.closed).toBe(true);
    log("F traced hole:", r.curve.points.length, "points, closed, length", polyLength(r.curve.points, true), "exact", 2 * Math.PI * 2);

    const uv = r.curve.points.map((p) => v2(p.u1, p.v1));
    // ⚠ PINNED: refused, and the reason names the ENDS rather than the shape —
    // a caller cannot tell "this curve closed" from "this curve ran out".
    expect(key(trimLoopsFromCurve(face, uv, t))).toBe("geometry.refuse.parameterOutsideDomain");

    // The very same curve, assembled by hand into the hole of an `Area`, works.
    const d = surfaceDomain(face);
    const rect: Loop = {
      edges: [
        { kind: "line", from: v2(d.u[0], d.v[0]), to: v2(d.u[1], d.v[0]) },
        { kind: "line", from: v2(d.u[1], d.v[0]), to: v2(d.u[1], d.v[1]) },
        { kind: "line", from: v2(d.u[1], d.v[1]), to: v2(d.u[0], d.v[1]) },
        { kind: "line", from: v2(d.u[0], d.v[1]), to: v2(d.u[0], d.v[0]) },
      ],
    };
    const holeEdges: Edge[] = [];
    for (let i = 0; i < uv.length; i++) holeEdges.push({ kind: "line", from: uv[i], to: uv[(i + 1) % uv.length] });
    const trimmed = trimmedSurface(face, { outer: rect, holes: [{ edges: holeEdges }] }, t);
    expect(key(trimmed)).toBe("ok");
    if (!trimmed.ok) throw new Error("unreachable");
    const area = trimmedArea(trimmed.value, t, 256);
    const exact = 24 * 24 - Math.PI * 4;
    log("F area of the drilled face:", area.ok ? area.value.area : key(area), "exact", exact);
    expect(area.ok).toBe(true);
    // ⚠ The check that the hole is really a hole: without it the area would be
    // 576, which is 2.2% high — well outside this bound.
    if (area.ok) expect(Math.abs(area.value.area / exact - 1)).toBeLessThan(2e-3);
  });

  /**
   * ⚠ SIGNED, and a convention a boolean has to fix: the traced edge runs along
   * `n₁ × n₂`, so swapping the two surfaces reverses it.
   */
  it("G — edge direction follows argument order", () => {
    const t = tol(1e-11, 1e-5);
    const sph = sphere(5, 0, t);
    const cyl = cylinderZ(2, -10, 10, t);
    const fwd = traceFrom(sph, cyl, { u1: 0.5, v1: 1.8, u2: 0.5, v2: 0.72 }, t);
    const rev = traceFrom(cyl, sph, { u1: 0.5, v1: 0.72, u2: 0.5, v2: 1.8 }, t);
    expect([fwd.trace, rev.trace]).toEqual(["ok", "ok"]);
    if (!fwd.curve || !rev.curve) throw new Error("unreachable");
    const a = signedAreaXY(fwd.curve.points);
    const b = signedAreaXY(rev.curve.points);
    log("G signed area (s1,s2) =", a, "(s2,s1) =", b, "exact πr² =", Math.PI * 4);
    expect(Math.sign(a)).toBe(1);
    expect(Math.sign(b)).toBe(-1);
    expect(Math.abs(Math.abs(a) - Math.abs(b))).toBeLessThan(1e-4);
  });

  /**
   * ⚠ A candidate discriminator, measured on both sides and reported as too
   * narrow to use.
   *
   * `CrossingCurve` already carries `reach` — how far the curve may extend
   * beyond each end. Comparing it to the curve's own EXTENT is a comparison
   * between two measured quantities in the same units, so no
   * unit-mixing objection applies. It does separate the sliver from the real curves, but by
   * **eight times**, on six fixtures — and it cannot see the closed sliver at
   * all, because a closed curve reports `reach = 0`.
   */
  it("J — extent-versus-reach separates, but only by 8×, and misses the closed case", () => {
    const t = tol(1e-11, 1e-5);
    const sph = sphere(5, 0, t);
    const rows: { name: string; ratio: number; good: boolean }[] = [];
    const add = (name: string, good: boolean, c: CrossingCurve | null): void => {
      if (!c) return;
      const reach = Math.max(c.reach.first, c.reach.last);
      rows.push({ name, ratio: reach > 0 ? extentOf(c) / reach : Number.POSITIVE_INFINITY, good });
    };
    add("cone ∩ tilted plane (parabola)", true, traceFrom(cone45(5, t), plane([0, 0, 4], [1, 0, 1], [0, 1, 0], 12, t), { u1: 0.2, v1: 1.5, u2: 0.5, v2: 0.5 }, t).curve);
    add("line tangency, seed off", true, traceFrom(cylinderZ(2, -5, 5, t), plane([2, 0, 0], [0, 1, 0], [0, 0, 1], 12, t), { u1: 0.02, v1: 0.5, u2: 0.5, v2: 0.5 }, t).curve);
    add("cone ray to the apex", true, traceFrom(cone45(5, t), plane([0, 0, 0], [0, 1, 0], [0, 0, 1], 12, t), { u1: 1.0, v1: 1.6, u2: 0.604, v2: 0.604 }, t).curve);
    add("near tangency δ=1e-8", false, traceFrom(sph, planeZ(5 - 1e-8, t), { u1: 0.5, v1: 1.99, u2: 0.5, v2: 0.5 }, t).curve);
    add("near tangency δ=1e-9", false, traceFrom(sph, planeZ(5 - 1e-9, t), { u1: 0.5, v1: 1.99, u2: 0.5, v2: 0.5 }, t).curve);
    add("near tangency δ=1e-10 (closed)", false, traceFrom(sph, planeZ(5 - 1e-10, t), { u1: 0.5, v1: 1.99, u2: 0.5, v2: 0.5 }, t).curve);
    for (const r of rows) log("J", r.good ? "good" : "BAD ", r.name.padEnd(32), r.ratio);

    const worstGood = Math.min(...rows.filter((r) => r.good).map((r) => r.ratio));
    const openBad = rows.filter((r) => !r.good && Number.isFinite(r.ratio)).map((r) => r.ratio);
    log("J worst good ratio", worstGood, "worst open bad", Math.max(...openBad), "margin", worstGood / Math.max(...openBad));
    expect(worstGood).toBeGreaterThan(Math.max(...openBad));
    // ⚠ PINNED AS INSUFFICIENT: under ten, which is a chosen number, not a valley.
    expect(worstGood / Math.max(...openBad)).toBeLessThan(10);
    // ⚠ And the closed sliver reports reach 0, so the ratio cannot see it.
    expect(rows.find((r) => r.name.includes("closed"))!.ratio).toBe(Number.POSITIVE_INFINITY);
  });
});
