import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { parseStepFile } from "../../src/step/parse";
import { readContext } from "../../src/step/context";
import { meshFace, readFaceRings } from "../../src/step/face";
import { surfacePeriods, type StepSurface } from "../../src/step/surface";
import { tolerance } from "../../src/core/tolerance";
import type { Mesh } from "../../src/mesh/mesh";
import { v2, type Vec2 } from "../../src/core/vec";
import type { StepFile } from "../../src/step/parse";
import type { StepContext } from "../../src/step/context";

/**
 * ⚠⚠⚠ **A face's AREA against the exact area of the region the FILE asks for —
 * the measure that was missing when a cap shipped as the wrong region of the
 * right sphere.**
 *
 * `worstDeviation` asks *how far the triangles are from the surface*, and a wrong
 * region of the right surface answers **zero**. The topology oracles ask *does
 * the face close its rim*, and a wrong region answers **yes**. Neither has a term
 * for WHICH PART of the surface was meshed, so neither could have caught it at
 * any tolerance — see `capDirection.test.ts`.
 *
 * ## How the exact area is obtained without a second mesher
 *
 * Green's theorem. With `dA = f(u,v) du dv`, the area of a parametric region is
 * `∮ P du` over its boundary with `P = −∫f dv`:
 *
 *     plane      f = 1                      P = −v
 *     cylinder   f = R                      P = −R·v
 *     cone       f = (R + v·tan α)/cos α    P = −(R·v + v²tan α/2)/cos α
 *     sphere     f = R² cos v               P = −R² sin v
 *     torus      f = r(R + r cos v)         P = −r(R·v + r·sin v)
 *
 * ⚠⚠ **The hard part is that a face's rings are NOT its parametric boundary**, and
 * a first version of this missed it: measured 2026-09-17, closing every ring in
 * parameter space gave **contour ZERO on 96 of 144 faces** — cone 0/4, torus 0/6.
 * A periodic face's ring advances one full period in `u` and closes only in 3D;
 * wrapping `u` back cancels the integral exactly. So the domain is closed in three
 * steps instead:
 *
 * 1. Every ring is closed by its own last-to-first chord, reduced to the
 *    nearest period. A ring whose total travel is then a whole period
 *    **WRAPS**. ⚠ (Until 2026-09-23 this was a window of "within 1.5 median
 *    steps of the period", which read the dropped step's length off the
 *    median step; `readLoop` drops each edge's last point, so a full-turn rim
 *    measures `2π − one step`.)
 * 2. A ring point AT a pole is split into the two ends of the degenerate edge
 *    (see `snapPoles`).
 * 3. If the ring travels then sum to a non-zero net, the domain has a
 *    **DEGENERATE edge** — a pole or apex, a point in space and a line in
 *    parameter space. Add it at the `v` where the `u`-scale vanishes, carrying
 *    the remaining travel.
 *
 * ⚠⚠⚠ **Which pole, without consulting the rule under test.** A sphere has two
 * candidates and picking with `spherePoleV` would make this agree with the code
 * by construction. It is not needed: the **SIGN** of the closed contour settles
 * it, because putting the degenerate edge on the wrong side reverses the loop's
 * orientation in parameter space. Measured on `#304` — far pole `+4.030186`,
 * near pole `−0.878553`. Same input as the direction rule, independent
 * mathematics. ⚠ For a cone there is only one apex, so the sign has nothing to
 * choose and is not consulted.
 *
 * ## What it is worth, measured
 *
 * ⛔ With the old pole rule restored, `#304` and `#353` are caught at ratio
 * **0.21696** — mesh 0.8744 against an exact 4.0302 — and the correct pole is
 * still identified. **This oracle would have caught the shipped defect on the
 * day it was written**, which the two guards that existed could not.
 *
 * ## ⚠⚠ What it CANNOT see, measured rather than reasoned
 *
 * Three mutations were run against this file before 2026-09-23:
 *
 *     the old pole rule        CAUGHT — the constant-v assertion fails
 *     refineFace's seam mean   CAUGHT — faces refuse, the survey count drops
 *     the winding flip         NOT CAUGHT — all seven still pass
 *
 * And against the oracle's own 2026-09-23 rewrite: removing the pole split,
 * the extrapolation, the half-turn routing or the whole-surface case each
 * fails a test here. ⚠ Going back to the trapezoid rule fails NOTHING — once
 * poles are split no fixture needs Gauss — so that choice is unguarded.
 *
 * ⚠⚠ **An area is orientation-blind**: `|∂u × ∂v|/2` per triangle is the same
 * whichever way round the triangle is wound, so a face meshed inside out has
 * exactly the right area. That is not a gap to close here — it is
 * `torusBand.test.ts`'s *"no directed edge is walked twice the same way"*, which
 * catches it at the shell where orientation actually means something.
 *
 * ⚠ Stated as a measurement because a note about what a guard cannot see is a
 * claim that goes stale: re-run those three mutations before trusting this
 * paragraph.
 */
const FIXTURE = "nist-ftc-06-inch.stp";

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

/** `P(u, v) = −∫ f dv`, where the area element is `f(u,v) du dv`. */
function potential(s: StepSurface, v: number): number | null {
  switch (s.kind) {
    case "plane":
      return -v;
    case "cylinder":
      return -s.radius * v;
    case "cone": {
      const k = Math.tan(s.semiAngle);
      return -(s.radius * v + (k * v * v) / 2) / Math.cos(s.semiAngle);
    }
    case "sphere":
      return -s.radius * s.radius * Math.sin(v);
    case "torus":
      return -s.minor * (s.major * v + s.minor * Math.sin(v));
    default:
      return null;
  }
}

/**
 * The `v` values where `|∂u|` vanishes, so the surface has a degenerate edge
 * there. A cylinder's radius is constant and a plane is not periodic, so neither
 * has one; a torus only if its tube reaches the axis.
 */
function degenerateVs(s: StepSurface): number[] {
  if (s.kind === "sphere") return [-Math.PI / 2, Math.PI / 2];
  if (s.kind === "cone") {
    const k = Math.tan(s.semiAngle);
    return Math.abs(k) < 1e-12 ? [] : [-s.radius / k];
  }
  if (s.kind === "torus") return s.major <= s.minor ? [Math.acos(-s.major / s.minor)] : [];
  return [];
}

/**
 * `∫ P du` along the STRAIGHT (u, v) chord from `a` to `b`, by 5-point
 * Gauss–Legendre. ⚠ The trapezoid rule this replaced is exact only where `P` is
 * linear in `v` (plane, cylinder); on a sphere it was a third of the error.
 */
const GX = [0, -0.5384693101056831, 0.5384693101056831, -0.906179845938664, 0.906179845938664];
const GW = [0.5688888888888889, 0.47862867049936625, 0.47862867049936625, 0.23692688505618908, 0.23692688505618908];
function chord(s: StepSurface, a: Vec2, b: Vec2): number {
  let sum = 0;
  for (let k = 0; k < 5; k++) sum += (GW[k] / 2) * (potential(s, a.y + ((b.y - a.y) * (1 + GX[k])) / 2) ?? Number.NaN);
  return sum * (b.x - a.x);
}

interface Exact {
  readonly area: number;
  /** The degenerate `v` used to close the domain, or null if none was needed. */
  readonly degenerate: number | null;
}

/**
 * ⚠⚠ **A pole has no `u`.** A ring vertex AT a pole or apex is split into the two
 * ends of the degenerate edge (`u` of its neighbours, `v` of the pole), and a
 * chord that turns exactly HALF a period passes through the axis in space — a
 * meridian over a pole the tessellation happened not to sample, which depends on
 * the PARITY of the sample count — so it is routed via the nearer pole. Measured:
 * this was ALL of the sphere error (`#351` 7.6e-3, `#360/#361` 2.4e-2 at 0.05).
 */
function snapPoles(uv: readonly Vec2[], poles: readonly number[]): Vec2[] {
  if (poles.length === 0) return [...uv];
  const n = uv.length;
  const out: Vec2[] = [];
  const nearest = (v: number) => poles.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));
  for (let i = 0; i < n; i++) {
    const p = uv[i];
    const prev = uv[(i - 1 + n) % n];
    const next = uv[(i + 1) % n];
    const pole = poles.find((v) => Math.abs(p.y - v) < 1e-9);
    if (pole !== undefined) {
      out.push(v2(prev.x, pole), v2(next.x, pole));
      continue;
    }
    out.push(p);
    const du = Math.abs(next.x - p.x) % (2 * Math.PI);
    if (Math.abs(du - Math.PI) < 1e-9 && poles.every((v) => Math.abs(next.y - v) >= 1e-9)) {
      const q = nearest((p.y + next.y) / 2);
      out.push(v2(p.x, q), v2(next.x, q));
    }
  }
  return out;
}

/** The area of the (u, v) POLYGON the rings describe, on the surface. */
function polygonArea(s: StepSurface, rings: readonly { readonly uv: readonly Vec2[] }[]): Exact | null {
  if (potential(s, 0) === null) return null;
  const period = surfacePeriods(s);
  // ⚠ No bounds on a closed surface is the WHOLE surface — d.step's ball,
  // torus.step's ring. The old oracle scored these contour 0 and skipped them.
  if (rings.length === 0) {
    if (period.u === null) return null;
    const [lo, hi] = s.kind === "sphere" ? [-Math.PI / 2, Math.PI / 2] : period.v !== null ? [0, period.v] : [NaN, NaN];
    if (!Number.isFinite(lo)) return null;
    return { area: Math.abs(period.u * ((potential(s, lo) ?? NaN) - (potential(s, hi) ?? NaN))), degenerate: null };
  }
  const reduce = (d: number, p: number | null): number => (p === null ? d : d - p * Math.round(d / p));
  let contour = 0;
  let net = 0;
  const poles = degenerateVs(s);
  for (const ring of rings) {
    const uv = snapPoles(ring.uv, poles);
    if (uv.length < 2) continue;
    let tu = 0;
    let tv = 0;
    for (let i = 0; i + 1 < uv.length; i++) {
      tu += uv[i + 1].x - uv[i].x;
      tv += uv[i + 1].y - uv[i].y;
      contour += chord(s, uv[i], uv[i + 1]);
    }
    // ⚠⚠ The closure is the ring's own CLOSING CHORD — last point back to the
    // first — taken on the branch nearest the last point. Whether the ring wraps
    // is then arithmetic: its total travel is a whole number of periods. This
    // replaces a "within 1.5 median steps" window, which reads the dropped step's
    // length off the MEDIAN step, and closed at the last point's v.
    const a = uv[uv.length - 1];
    const cu = reduce(uv[0].x - a.x, period.u);
    const cv = reduce(uv[0].y - a.y, period.v);
    if (period.v !== null && Math.round((tv + cv) / period.v) !== 0) return null; // wraps in v: unhandled, and unseen
    contour += chord(s, a, v2(a.x + cu, a.y + cv));
    net += period.u === null ? 0 : Math.round((tu + cu) / period.u) * period.u;
  }
  if (Math.abs(net) < 1e-9) return { area: Math.abs(contour), degenerate: null };

  const candidates = degenerateVs(s).map((v) => {
    const p = potential(s, v);
    return { v, signed: p === null ? Number.NaN : contour + p * -net };
  });
  if (candidates.length === 0) return null;
  // ⚠ The sign only DISAMBIGUATES. With one candidate there is nothing to choose.
  if (candidates.length === 1) {
    return { area: Math.abs(candidates[0].signed), degenerate: candidates[0].v };
  }
  const positive = candidates.filter((c) => c.signed > 0);
  if (positive.length !== 1) return null;
  return { area: positive[0].signed, degenerate: positive[0].v };
}

/**
 * ⚠⚠⚠ **The FACE's area, not its polygon's.** The rings are a chord polyline of
 * the true (u, v) boundary with every vertex ON it, so the polygon's error is the
 * chord–arc slivers: `O(τ)`, measured linear (×10.5 per decade on NIST `#360`).
 * The oracle therefore reads the rings at ITS OWN two tolerances — never the
 * mesh's, which is what made the old planes "agree exactly": both sides were
 * the same polygon — and Richardson-extrapolates.
 */
const ORACLE_TAUS = [5e-5, 5e-6] as const;
interface FaceExact extends Exact {
  /** `|extrapolated − finest polygon| / area`: the oracle's own error bar. */
  readonly correction: number;
}
function exactArea(file: StepFile, faceId: number, contexts: readonly StepContext[]): FaceExact | null {
  const levels = contexts.map((ctx) => {
    const r = readFaceRings(file, faceId, ctx);
    return r.ok ? polygonArea(r.value.surface, r.value.rings) : null;
  });
  const [coarse, fine] = levels;
  if (coarse === null || fine === null || coarse.degenerate !== fine.degenerate) return null;
  const area = fine.area + (fine.area - coarse.area) / 9;
  return { area, degenerate: fine.degenerate, correction: Math.abs(area - fine.area) / area };
}

function meshArea(mesh: Mesh): number {
  let total = 0;
  for (const [i, j, k] of mesh.triangles) {
    const p = mesh.positions[i];
    const q = mesh.positions[j];
    const r = mesh.positions[k];
    const ux = q.x - p.x;
    const uy = q.y - p.y;
    const uz = q.z - p.z;
    const vx = r.x - p.x;
    const vy = r.y - p.y;
    const vz = r.z - p.z;
    total += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  return total;
}

const contextAt = (text: string, tess: number) => {
  const t = tolerance(1e-7, tess);
  if (!t.ok) throw new Error("tolerance");
  const file = parseStepFile(text);
  if (!file.ok) throw new Error("parse");
  const ctx = readContext(file.value, t.value);
  if (!ctx.ok) throw new Error(ctx.refusal.key);
  return { file: file.value, ctx: ctx.value };
};

describe("⚠⚠⚠ a meshed face covers the region the file asks for", () => {
  const read = () => contextAt(fixture(FIXTURE), 0.05);

  interface Row {
    readonly id: number;
    readonly kind: string;
    readonly ratio: number;
    readonly degenerate: number | null;
    readonly correction: number;
    readonly exact: number;
  }

  let cached: Row[] | null = null;
  const survey = (): Row[] => {
    if (cached) return cached;
    const { file, ctx } = read();
    const oracle = ORACLE_TAUS.map((t) => contextAt(fixture(FIXTURE), t).ctx);
    const out: Row[] = [];
    for (let id = 1; id < 4000; id++) {
      const rings = readFaceRings(file, id, ctx);
      if (!rings.ok) continue;
      if (potential(rings.value.surface, 0) === null) continue;
      const m = meshFace(file, id, ctx);
      if (!m.ok) continue;
      const exact = exactArea(file, id, oracle);
      if (exact === null || exact.area <= 0) continue;
      out.push({
        id,
        kind: rings.value.surface.kind,
        ratio: meshArea(m.value.mesh) / exact.area,
        degenerate: exact.degenerate,
        correction: exact.correction,
        exact: exact.area,
      });
    }
    return (cached = out);
  };

  it("⚠⚠ the survey reaches every analytic surface kind in the part", () => {
    const rows = survey();
    expect(rows.length).toBe(144);
    const byKind = new Map<string, number>();
    for (const r of rows) byKind.set(r.kind, (byKind.get(r.kind) ?? 0) + 1);
    expect([...byKind.keys()].sort()).toEqual(["cone", "cylinder", "plane", "sphere", "torus"]);
    expect(byKind.get("plane")).toBe(71);
    expect(byKind.get("cylinder")).toBe(58);
    expect(byKind.get("torus")).toBe(6);
    expect(byKind.get("sphere")).toBe(5);
    expect(byKind.get("cone")).toBe(4);
  });

  it("⚠⚠ the degenerate-edge closure fires on the caps, and only there", () => {
    const rows = survey();
    const closed = rows.filter((r) => r.degenerate !== null);
    expect(closed.map((r) => r.id).sort((a, b) => a - b)).toEqual([304, 353, 368, 370]);
    for (const r of closed.filter((x) => x.kind === "sphere")) {
      expect(r.degenerate).toBeCloseTo(-Math.PI / 2, 12);
    }
  });

  /**
   * ⚠⚠ **The instrument's own error bar, asserted.** The Richardson correction
   * is the size of what the finest polygon still misses; measured worst 2.1e-6
   * (`#360`).
   */
  it("⚠⚠ the oracle's own correction is small on every face — measured worst 2.1e-6", () => {
    for (const r of survey()) expect(r.correction, `face #${r.id} ${r.kind}`).toBeLessThan(1e-5);
  });

  /**
   * ⚠⚠⚠ **An inscribed mesh under-measures; an OVER-measure is a defect.** Holes
   * make a face slightly larger than its true area (the hole's inscribed polygon
   * is smaller than the hole) — measured worst 1.000961 on plane `#262` at 0.05
   * — so the ceiling is 1 + 2e-3, not 1. Measured under side: 0.97179 (`#381`,
   * six triangles on a 0.016-radius cylinder: the MESH's chord error, the oracle
   * is exact to 1e-15 on that face).
   */
  it("⚠⚠⚠ no face outside the inscribed band at 0.05", () => {
    for (const r of survey()) {
      expect(r.ratio, `face #${r.id} ${r.kind} over-measures`).toBeLessThan(1 + 2e-3);
      expect(r.ratio, `face #${r.id} ${r.kind} short`).toBeGreaterThan(0.97);
    }
  });

  it("⚠⚠⚠ the wrong region would be caught — 4.58x, not a near miss", () => {
    const { file, ctx } = read();
    const rings = readFaceRings(file, 304, ctx);
    expect(rings.ok).toBe(true);
    if (!rings.ok) return;
    const s = rings.value.surface;
    expect(s.kind).toBe("sphere");
    if (s.kind !== "sphere") return;
    const vRim = rings.value.rings[0].uv[0].y;
    const toFar = 2 * Math.PI * s.radius ** 2 * (Math.sin(vRim) + 1);
    const toNear = 2 * Math.PI * s.radius ** 2 * (1 - Math.sin(vRim));
    expect(toFar / toNear).toBeGreaterThan(4.5);
    const exact = exactArea(file, 304, ORACLE_TAUS.map((t) => contextAt(fixture(FIXTURE), t).ctx));
    expect(exact).not.toBeNull();
    expect(exact?.area).toBeCloseTo(toFar, 9);
  });

  /** ⚠ Faces with no bounds at all: the old oracle returned contour 0 and skipped them. */
  it("⚠ a whole ball and a whole torus are 4πR² and 4π²Rr", () => {
    for (const [name, id] of [["d.step", 32], ["torus.step", 32]] as const) {
      const { file, ctx } = contextAt(fixture(name), 5e-3);
      const r = readFaceRings(file, id, ctx);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const s = r.value.surface;
      const want = s.kind === "sphere" ? 4 * Math.PI * s.radius ** 2 : s.kind === "torus" ? 4 * Math.PI ** 2 * s.major * s.minor : NaN;
      const exact = exactArea(file, id, ORACLE_TAUS.map((t) => contextAt(fixture(name), t).ctx));
      expect(exact?.area).toBeCloseTo(want, 9);
      const m = meshFace(file, id, ctx);
      expect(m.ok).toBe(true);
      if (m.ok) expect(meshArea(m.value.mesh) / want).toBeGreaterThan(0.999);
    }
  });
});

/**
 * ⚠⚠⚠ **`StepContext.triangleBudget` is a LIVE parameter, exercised at two
 * values — because a configurable ceiling that nothing ever configures is a dead
 * parameter that reads as a feature.**
 *
 * It became adjustable on 2026-09-17: a triangle budget is a memory decision
 * belonging to the consumer, the same reasoning that keeps `tolerance` a
 * caller's argument. ⚠ The DEFAULT stays 100_000 on measurement — 250_000
 * refuses the same two faces while doing 2.6× the work, and 500_000 builds the
 * part whole but breaks five tests by timeout and doubles the suite. The figures
 * are on `DEFAULT_TRIANGLE_BUDGET`.
 *
 * ⚠⚠ Overridden by spreading the context, which is how `loops` has always been
 * overridden — no new argument on `readContext`, and none of the 144
 * `tolerance()` call sites had to change.
 */
describe("⚠⚠⚠ the triangle budget is the caller's to set", () => {
  const at = (tess: number, budget: number) => {
    const t = tolerance(1e-7, tess);
    if (!t.ok) throw new Error("tolerance");
    const file = parseStepFile(fixture(FIXTURE));
    if (!file.ok) throw new Error("parse");
    const ctx = readContext(file.value, t.value);
    if (!ctx.ok) throw new Error(ctx.refusal.key);
    return meshFace(file.value, 304, { ...ctx.value, triangleBudget: budget });
  };

  /**
   * ⚠⚠ **The same face, the same tolerance, two budgets, opposite outcomes** —
   * which is the whole claim. `#304` needs 204,918 triangles at τ = 0.001; the
   * default cannot reach it and 250,000 can.
   */
  it("⚠⚠⚠ raising the budget converges a face the default refuses", () => {
    const refused = at(0.001, 100_000);
    expect(refused.ok, "the default is expected to refuse #304 at τ=0.001").toBe(false);
    if (refused.ok) return;
    expect(refused.refusal.key).toBe("geometry.refuse.stepFaceOutsideTolerance");

    const met = at(0.001, 250_000);
    expect(met.ok, "250_000 is expected to converge it").toBe(true);
    if (!met.ok) return;
    expect(met.value.mesh.triangles.length).toBe(204918);
    // ⚠ And it CONVERGES rather than merely returning: within the tolerance asked.
    expect(met.value.worstDeviation).toBeLessThanOrEqual(0.001 / 25.4);
  });

  /**
   * ⚠ The control in the other direction: a budget is a ceiling, not a target.
   * At a coarse tolerance the face converges well under the default, so raising
   * the budget must change NOTHING — otherwise the parameter is doing something
   * other than capping.
   */
  it("⚠ a budget above what the face needs changes nothing", () => {
    const low = at(0.05, 100_000);
    const high = at(0.05, 500_000);
    expect(low.ok && high.ok).toBe(true);
    if (!low.ok || !high.ok) return;
    expect(high.value.mesh.triangles.length).toBe(low.value.mesh.triangles.length);
    expect(high.value.worstDeviation).toBeCloseTo(low.value.worstDeviation, 15);
  });

  /** ⚠ And the default really is the default, so the two paths agree. */
  it("⚠ an unmodified context uses DEFAULT_TRIANGLE_BUDGET", () => {
    const t = tolerance(1e-7, 0.001);
    if (!t.ok) throw new Error("tolerance");
    const file = parseStepFile(fixture(FIXTURE));
    if (!file.ok) throw new Error("parse");
    const ctx = readContext(file.value, t.value);
    if (!ctx.ok) throw new Error(ctx.refusal.key);
    expect(ctx.value.triangleBudget).toBe(100_000);
    expect(meshFace(file.value, 304, ctx.value).ok).toBe(at(0.001, 100_000).ok);
  });
});
