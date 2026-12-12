import { describe, expect, it } from "vitest";

import { v2, v3, type Vec2, type Vec3 } from "../../src/core/vec";
import { areaBoolean, areaFrameOf } from "../../src/area/boolean";
import { areaOf, edgeEnd, edgeStart, type Area, type Loop } from "../../src/area/area";
import { boundsOf } from "../../src/area/split";
import type { Mesh } from "../../src/mesh/mesh";
import { crossingNear } from "../../src/nurbs/intersect3";
import { divideTrim } from "../../src/nurbs/halfSpaceCut";
import { shell, shellVolume, type ShellFace } from "../../src/nurbs/shell";
import { solidSideFromCut, type CutIntent } from "../../src/nurbs/solidSide";
import {
  nurbsSurface,
  seamBetween,
  seamsOf,
  surfaceDomain,
  surfacePointAt,
  type NurbsSurface,
} from "../../src/nurbs/surface";
import { traceCrossing, type CrossingCurve } from "../../src/nurbs/traceCrossing";
import { trimLoopsFromCurve, type TrimLoops } from "../../src/nurbs/trimLoops";
import { trimmedMesh } from "../../src/nurbs/trimmedMesh";
import { trimmedSurface } from "../../src/nurbs/trimmed";
import { conePatch } from "./cutCone";
import { RING, RING_KNOTS, RING_W, cone45, cylinderZ, plane, planeZ, sphere, tol } from "./quadrics";

/**
 * ⚠⚠⚠ **A HALF-SPACE SUBTRACTED FROM A CLOSED SHELL — χ = 2, genus 0, and a
 * signed volume on the frustum's closed form.**
 *
 * This is the experiment B-rep boolean scoping named as the smallest honest
 * first step toward a B-rep boolean, run as written: take the capped cut
 * cone `closedShell.test.ts` already builds, subtract a half-space, and require
 * `shell()` to accept what comes back.
 *
 * ⚠ **The document predicted it would fail at composing the second cut with the
 * existing trim, and gave that as the reason to run it.** It does not fail
 * there. `trimmed.ts` chose `Area` for a trim so that T7's planar boolean would
 * be available, and it is: the composition IS `areaBoolean`, and it is exact
 * when the two halves come out of one operand pair. It fails twice elsewhere —
 * see `src/nurbs/halfSpaceCut.ts`, whose two exports are those two failures —
 * and both failures are pinned below so that fixing either upstream goes red
 * here.
 *
 * ## ⚠⚠ Why this fixture can distinguish
 *
 * - The cut is HORIZONTAL, so both halves are frusta with the exact volume
 *   `π h (r₀² + r₀r₁ + r₁²)/3`. No oracle appears anywhere.
 * - The mesh is INSCRIBED — every vertex is on the cone or on a rim — so the
 *   ratio may only approach 1 FROM BELOW. A ratio above one is a defect and not
 *   a rounding, which is the one-sided argument `closedShell.test.ts` uses.
 * - The two halves' volumes are **27.227** and **102.625**, so keeping the
 *   wrong side is not a small error, and the two must sum to the uncut
 *   frustum's **129.852**.
 * - The composition runs a NEW cut across an EXISTING trim curve: the first
 *   cut's parabola dips to `z = 2`, the second cuts at `z = 3`, so they cross
 *   twice and the surviving faces share a sub-arc of the first cut. A cut that
 *   missed the existing trim would not test composition at all, and `z = 1.5`
 *   below is exactly that case, kept and labelled as the control.
 */

const t = (e = 1e-3) => tol(1e-11, e);

/** The cone `x² + y² = z²` between `z = 1` and `z = 5`, from the shared fixture. */
const patch = conePatch(1, 5);
const domain = surfaceDomain(patch);

/** `z = 1 + 4v` on this patch, so a height is a `v` and the caps are flat. */
const vOf = (z: number) => (z - 1) / 4;

/** `π h (r₀² + r₀r₁ + r₁²) / 3`, with `r = z` on a 45° cone. */
const FRUSTUM = (z0: number, z1: number) => (Math.PI / 3) * (z1 - z0) * (z0 * z0 + z0 * z1 + z1 * z1);

interface Cut {
  readonly curve: CrossingCurve;
  readonly uv: readonly Vec2[];
  readonly rejoined: boolean;
  readonly loops: TrimLoops;
}

/**
 * Trace one plane against the patch and divide the domain with it.
 *
 * ⚠ Memoised by its own arguments. Meshing dominates the cost, but the τ = 1e-5
 * trace below is 3,089 points and the sweeps ask for the same cuts repeatedly.
 */
const cache = new Map<string, Cut>();
function cutWith(cutter: NurbsSurface, seedV: number, tess: number, key: string): Cut {
  const hit = cache.get(key);
  if (hit) return hit;
  let curve: CrossingCurve | null = null;
  /**
   * ⚠ Four seeds, because a seed is a guess and `crossingNear` can land on a
   * quadrant boundary of the rational ring and refuse. The same four
   * `cutCone.ts` uses, so the cuts here are the ones that file already made.
   */
  for (const u1 of [0.2, 1.2, 2.2, 3.2]) {
    const s = crossingNear(patch, cutter, { u1, v1: seedV, u2: 0.5, v2: 0.5 }, t(tess));
    if (!s.ok) continue;
    const c = traceCrossing(patch, cutter, s.value, t(tess), 400_000);
    if (!c.ok) continue;
    curve = c.value;
    break;
  }
  if (curve === null) throw new Error(`no cut for ${key}`);
  /**
   * ⚠⚠ **The curve is handed over UNCHANGED.** Nothing is appended here and
   * nothing is moved: a cut across the seam arrives with both its ends on the
   * domain bounds because `traceCrossing` stopped deleting one of them. This
   * helper used to call `cutAcrossSeam` to put it back, and a fixture that
   * patches its input up is a fixture testing itself.
   */
  const uv = curve.points.map((p) => v2(p.u1, p.v1));
  const loops = trimLoopsFromCurve(patch, uv, t());
  if (!loops.ok) throw new Error(`${key}: ${loops.refusal.key}`);
  // ⚠ `s1` is the PATCH — `traceCrossing(patch, cutter, …)`. The cutter is a
  // plane and has no seam, but asking the wrong one would be a silent pass.
  const made: Cut = { curve, uv, rejoined: curve.acrossSeam.s1 !== null, loops: loops.value };
  cache.set(key, made);
  return made;
}

/** The first cut: the plane `z = x + 4`, exactly the one `cutCone.ts` uses. */
const firstCutter = plane([0, 0, 4], [1, 0, 1], [0, 1, 0], 12, t());
const firstCut = () => cutWith(firstCutter, 0.5, 1e-3, "first");

/** The half-space's plane, and the cut it makes. */
const levelCut = (z: number) => cutWith(planeZ(z, t()), vOf(z), 1e-3, `z=${z}`);

// ── assembly, the same shapes `closedShell.test.ts` uses ────────────────────

/** ⚠ EXACT position equality, never proximity — see `cutCone.ts`'s header. */
function merge(meshes: readonly Mesh[]): {
  readonly vertices: readonly Vec3[];
  readonly faces: readonly { readonly loop: readonly number[] }[];
} {
  const vertices: Vec3[] = [];
  const seen = new Map<string, number>();
  const faces: { loop: number[] }[] = [];
  const at = (p: Vec3): number => {
    const k = `${p.x},${p.y},${p.z}`;
    let i = seen.get(k);
    if (i === undefined) {
      i = vertices.length;
      vertices.push(p);
      seen.set(k, i);
    }
    return i;
  };
  for (const m of meshes) {
    for (const [i, j, k] of m.triangles) {
      faces.push({ loop: [at(m.positions[i]), at(m.positions[j]), at(m.positions[k])] });
    }
  }
  return { vertices, faces };
}

interface Boundary {
  readonly cycles: readonly (readonly number[])[];
  readonly openEdges: number;
  readonly disagreeing: number;
  readonly nonManifold: number;
  readonly interior: number;
}

/** ⚠ Entirely combinatorial — no position is read. See `closedShell.test.ts`. */
function boundaryOf(faces: readonly { readonly loop: readonly number[] }[]): Boundary {
  const par = new Map<string, { forward: number; backward: number }>();
  for (const f of faces) {
    const loop = f.loop;
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % loop.length];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const e = par.get(key) ?? { forward: 0, backward: 0 };
      if (a < b) e.forward++;
      else e.backward++;
      par.set(key, e);
    }
  }
  const next = new Map<number, number>();
  let openEdges = 0;
  let disagreeing = 0;
  let nonManifold = 0;
  let interior = 0;
  for (const [key, e] of par) {
    const [a, b] = key.split(":").map(Number);
    const uses = e.forward + e.backward;
    if (uses > 2) nonManifold++;
    else if (uses === 2 && e.forward === 1 && e.backward === 1) interior++;
    else if (uses === 2) disagreeing++;
    else {
      openEdges++;
      if (e.forward === 1) next.set(a, b);
      else next.set(b, a);
    }
  }
  const cycles: number[][] = [];
  const seen = new Set<number>();
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const cycle = [start];
    seen.add(start);
    for (let at = next.get(start); at !== undefined && at !== start; at = next.get(at)) {
      if (seen.has(at)) break;
      seen.add(at);
      cycle.push(at);
    }
    cycles.push(cycle);
  }
  return { cycles, openEdges, disagreeing, nonManifold, interior };
}

/** ⚠ Backwards is the closure condition, not a convention — `closedShell.ts`. */
const capFaces = (cycles: readonly (readonly number[])[]): ShellFace[] =>
  cycles.map((c) => ({ loop: [c[0], ...c.slice(1).reverse()] }));

/**
 * ⚠⚠⚠ **Every face's tolerance verdict travels out with its mesh, because the
 * two sweeps below measure a CONVERGENCE and a convergence resting on a
 * budget-limited mesh is a claim about the budget.**
 *
 * `trimmedMesh` used to return a bare `Mesh`, so this helper could not ask —
 * and what that cost was measured on the ball: a ratio
 * of **0.99913766 at τ = 4e-3 and 0.99912817 at τ = 1e-3**, *worse* at the finer
 * tolerance, from a mesh pinned at 99,996 triangles against a 100,000 budget at
 * both. Nothing in the return value said so.
 *
 * ⚠ The mesh is still built either way rather than thrown: the shell, Euler and
 * winding checks below are about TOPOLOGY and remain worth making on a coarse
 * mesh. It is the volume ratio that may not be believed, and `coarse` is
 * reported beside it so the assertion can name which face and by how much.
 */
interface MeshedRegions {
  readonly meshes: Mesh[];
  /** Faces whose mesh did NOT meet the tolerance asked for, described. */
  readonly coarse: readonly string[];
  /**
   * ⚠ Faces whose verdict WAS read. The vacuity guard for `coarse`: an empty
   * list of misses proves nothing if nothing was ever asked, and an emptiness
   * that typechecks is a shape this repository has shipped before.
   */
  readonly met: number;
}

const meshOf = (regions: readonly Area[], tess: number): MeshedRegions => {
  const meshes: Mesh[] = [];
  const coarse: string[] = [];
  let met = 0;
  regions.forEach((a, i) => {
    const ts = trimmedSurface(patch, a, t(tess));
    if (!ts.ok) throw new Error(`trim: ${ts.refusal.key}`);
    const m = trimmedMesh(ts.value, t(tess));
    if (!m.ok) throw new Error(`mesh: ${m.refusal.key}`);
    if (m.value.met) {
      met++;
      meshes.push(m.value.mesh);
      return;
    }
    meshes.push(m.value.coarse);
    coarse.push(
      `face ${i} at τ=${tess}: ${m.value.worstDeviation.toExponential(3)} > ${m.value.asked} ` +
        `(${(m.value.worstDeviation / m.value.asked).toFixed(2)}x), stopped on ${m.value.stoppedBecause}`,
    );
  });
  return { meshes, coarse, met };
};

/**
 * The half-space subtraction, end to end.
 *
 * `subtractAbove` names which half-space is REMOVED, and it reaches the kernel
 * as a `CutIntent` rather than as an index so that `solidSide.ts` makes the
 * choice and this file never names a region.
 */
function subtractHalfSpace(z: number, subtractAbove: boolean, tess: number) {
  const first = firstCut();
  const level = levelCut(z);
  /**
   * ⚠⚠ The cutter's normal is `(1,0,0) × (0,1,0) = (0,0,1)`, so it points INTO
   * the half-space above it and OUT of the one below. `sense` carries exactly
   * that, and nothing else in this file names a side.
   */
  const intent: CutIntent = {
    op: "subtract",
    role: "minuend",
    sense: subtractAbove ? "inward" : "outward",
  };
  const side = solidSideFromCut(patch, planeZ(z, t()), level.loops, level.curve.points, intent, t());
  if (!side.ok) throw new Error(`side: ${side.refusal.key}`);
  const keep: Loop = level.loops.loops[side.value.solid];

  /**
   * ⚠⚠⚠ **One operand pair, both halves.** `divideTrim(keep, firstRegion0)`
   * gives `keep ∩ region0` and `keep ∖ region0`, and the second of those IS
   * `keep ∩ region1` because the first cut's two regions partition the domain.
   * Spelling it as two intersections with two different pairs is the pinned
   * defect below.
   */
  const divided = divideTrim({ outer: keep, holes: [] }, first.loops.loops[0], t());
  if (!divided.ok) throw new Error(`divide: ${divided.refusal.key}`);
  const regions = [...divided.value.inside, ...divided.value.outside];

  const meshed = meshOf(regions, tess);
  const { vertices, faces } = merge(meshed.meshes);
  const boundary = boundaryOf(faces);
  const s = shell(vertices, [
    ...faces.map((f) => ({ loop: [...f.loop] })),
    ...capFaces(boundary.cycles),
  ]);
  return {
    side: side.value,
    regions,
    vertices,
    faces,
    boundary,
    shell: s,
    keep,
    coarse: meshed.coarse,
    met: meshed.met,
  };
}

describe("⚠⚠⚠ a seam is not a hole", () => {
  it("⚠⚠ seamsOf reads the seam off the control net, and the plane has none", () => {
    const seams = [
      ["cone patch", patch],
      ["sphere", sphere(5, 0, t())],
      ["cylinder", cylinderZ(2, -5, 5, t())],
      ["double cone", cone45(5, t())],
    ] as const;
    for (const [name, s] of seams) {
      const found = seamsOf(s);
      expect(found.map((x) => x.along), name).toEqual(["u"]);
      expect(found[0], name).toEqual({ along: "u", lo: 0, hi: 4 });
      /**
       * ⚠⚠ **The claim the exactness rests on, measured rather than asserted.**
       * `trimLoops.ts` decides which side of the domain a curve ends on by
       * `===`, so a seam that merely agrees within a tolerance would be no use
       * — `closedDirections` already answers that weaker question.
       */
      const d = surfaceDomain(s);
      let exact = 0;
      for (let i = 0; i <= 20; i++) {
        const v = d.v[0] + ((d.v[1] - d.v[0]) * i) / 20;
        const a = surfacePointAt(s, d.u[0], v);
        const b = surfacePointAt(s, d.u[1], v);
        if (a.x === b.x && a.y === b.y && a.z === b.z) exact++;
      }
      expect(exact, `${name}: S(uLo, v) === S(uHi, v)`).toBe(21);
    }
    // ⚠ Vacuity: a patch with no seam must report none, or the test above is
    // measuring a function that says "u" to everything.
    expect(seamsOf(plane([0, 0, 0], [1, 0, 0], [0, 1, 0], 12, t()))).toEqual([]);
  });

  /**
   * ⚠⚠⚠ **Two identical end ROWS are not one iso-LINE unless both bounds are
   * isolated**, which is the same trap `sphereShell.test.ts` builds a surface
   * for on the `degenerateBounds` side. On a UNIFORM knot vector the domain
   * bound sits inside a span where several rows blend, so rows that agree do
   * not make `S(uLo, v)` and `S(uHi, v)` agree.
   *
   * ⚠ Every other fixture here is clamped, so nothing else can witness the
   * check. Built rather than assumed: mutating the multiplicity test away
   * survives the rest of this file.
   */
  it("⚠⚠⚠ refuses to call matching end rows a seam when the bounds are not isolated", () => {
    const ends = [v3(0, 0, 0), v3(0, 0, 1), v3(0, 0, 2)];
    const built = nurbsSurface(
      {
        degreeU: 2,
        degreeV: 2,
        /**
         * ⚠ Row 0 and row 3 are identical; rows 1 and 2 differ from each other,
         * which is what makes the two bounds different points. ⚠⚠ The first
         * draft used THREE rows and could not distinguish: with `row0 === row2`
         * a uniform quadratic blends `(½, ½, 0)` at one bound and `(0, ½, ½)` at
         * the other, so both come out `½·row0 + ½·row1` and the fixture agreed
         * with the answer it was built to refute. Measured before trusting.
         */
        controls: [
          ends,
          [v3(6, 0, 0), v3(6, 0, 1), v3(6, 0, 2)],
          [v3(0, 6, 0), v3(0, 6, 1), v3(0, 6, 2)],
          ends,
        ],
        // ⚠ UNIFORM, not clamped, in `u`.
        knotsU: [0, 1, 2, 3, 4, 5, 6],
        knotsV: [0, 0, 0, 1, 1, 1],
      },
      t(),
    );
    expect(built.ok ? "" : built.refusal.key).toBe("");
    if (!built.ok) return;
    const s = built.value;
    const d = surfaceDomain(s);
    expect([d.u[0], d.u[1]], "both bounds are interior knots of a uniform vector").toEqual([2, 4]);
    // ⚠⚠ The vacuity that makes this a test: the two bounds really are
    // different loci, so calling them a seam would be wrong rather than merely
    // unproven.
    const a = surfacePointAt(s, d.u[0], 0.5);
    const b = surfacePointAt(s, d.u[1], 0.5);
    expect(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)).toBeGreaterThan(1);
    // ⚠ And the rows it would have read DO match, so nothing else explains the
    // answer below.
    expect(s.controls[0]).toEqual(s.controls[3]);
    expect(seamsOf(s)).toEqual([]);
  });

  /**
   * ⚠⚠⚠ **Two mutants survived the rest of this file, so these two fixtures
   * exist.**
   *
   * A mutation sweep over `halfSpaceCut.ts` killed eight of ten and left:
   * *"compare only the row's FIRST control point"* and *"accept any weights"*.
   * Every closed surface in `quadrics.ts` is a ring whose rows agree at every
   * index and whose weights agree too, so nothing here could tell a whole-row
   * comparison from a one-point one — which is `a fixture that cannot
   * distinguish`, arriving as a silent pass rather than as a red test.
   *
   * ⚠ Both fixtures are built so the two bounds really are different loci, and
   * both are CLAMPED so the multiplicity check above cannot be what refuses
   * them.
   */
  it("⚠⚠⚠ a matching first point is not a matching row, and equal points are not equal weights", () => {
    const shared = v3(0, 0, 0);
    const middle = [v3(5, 0, 0), v3(5, 0, 4)];

    // (1) ⚠ Rows 0 and 2 share their FIRST control point and differ at the
    // second, so the two bounds meet at `v = 0` and separate after it.
    const byPoint = nurbsSurface(
      {
        degreeU: 2,
        degreeV: 1,
        controls: [[shared, v3(0, 0, 4)], middle, [shared, v3(0, 9, 4)]],
        knotsU: [0, 0, 0, 1, 1, 1],
        knotsV: [0, 0, 1, 1],
      },
      t(),
    );
    expect(byPoint.ok ? "" : byPoint.refusal.key).toBe("");
    if (!byPoint.ok) return;
    // ⚠ Vacuity, both ways: they agree where the shared point is and differ
    // elsewhere, so a one-point reader would say seam and be wrong.
    expect(surfacePointAt(byPoint.value, 0, 0)).toEqual(surfacePointAt(byPoint.value, 1, 0));
    const mid = [0, 1].map((u) => surfacePointAt(byPoint.value, u, 0.5));
    expect(Math.hypot(mid[0].x - mid[1].x, mid[0].y - mid[1].y, mid[0].z - mid[1].z)).toBeGreaterThan(1);
    expect(seamsOf(byPoint.value)).toEqual([]);

    // (2) ⚠⚠ Rows 0 and 2 are the SAME points with different weights. A weight
    // is not a coordinate, so nothing about the positions can see this — and
    // the iso-lines really do differ, because the weights are not a common
    // factor.
    const byWeight = nurbsSurface(
      {
        degreeU: 2,
        degreeV: 1,
        controls: [[shared, v3(0, 0, 4)], middle, [shared, v3(0, 0, 4)]],
        weights: [[1, 1], [1, 1], [1, 2]],
        knotsU: [0, 0, 0, 1, 1, 1],
        knotsV: [0, 0, 1, 1],
      },
      t(),
    );
    expect(byWeight.ok ? "" : byWeight.refusal.key).toBe("");
    if (!byWeight.ok) return;
    expect(byWeight.value.controls[0]).toEqual(byWeight.value.controls[2]);
    const half = [0, 1].map((u) => surfacePointAt(byWeight.value, u, 0.5));
    // ⚠ Measured 0.6667 — a third of the patch's own `z` extent, asserted at
    // 0.5 so the claim is "substantially" rather than "by an ulp".
    expect(Math.abs(half[0].z - half[1].z)).toBeGreaterThan(0.5);
    expect(seamsOf(byWeight.value)).toEqual([]);
  });

  /**
   * ⚠⚠⚠ **A seam in `v`, which nothing in this repository has — and until it
   * did, the axis `seamBetween` reads was never exercised.**
   *
   * Every closed quadric in `quadrics.ts` closes in `u`: the rational ring is
   * always the `u` direction. So `seamsOf`'s `v` branch and `seamBetween`'s
   * choice of parameter were both answered correctly for every fixture by code
   * that never had to look at `along` — the shape of *"a fixture that cannot
   * distinguish, arriving as a silent pass rather than as a red test"*.
   *
   * ⚠ Measured: a mutant reading `b.u` where it should read `b.v` SURVIVED the
   * whole seam sweep before this fixture existed. It is a transposed cylinder —
   * the same nine ring control points, put in the `v` direction — so nothing
   * about it is new geometry, only a new parameterisation.
   */
  it("⚠⚠⚠ a surface closed in V: seamsOf names the axis, and seamBetween reads it", () => {
    const r = 2;
    const ring = (z: number) => RING.map(([cx, cy]) => v3(cx * r, cy * r, z));
    const built = nurbsSurface(
      {
        degreeU: 1,
        degreeV: 2,
        // ⚠ `controls[i][j]` with `i` along U: two rows, nine columns — the
        // transpose of `cylinderZ`.
        controls: [ring(-5), ring(5)],
        weights: [RING_W, RING_W],
        knotsU: [0, 0, 1, 1],
        knotsV: RING_KNOTS,
      },
      t(),
    );
    expect(built.ok ? "" : built.refusal.key).toBe("");
    if (!built.ok) return;
    const s = built.value;
    const d = surfaceDomain(s);

    // ⚠ The axis, named. A `u` answer here would be the transpose of the truth.
    expect(seamsOf(s)).toEqual([{ along: "v", lo: d.v[0], hi: d.v[1] }]);

    /**
     * ⚠⚠ And the claim the exactness rests on, measured on THIS surface rather
     * than inherited: `S(u, vLo)` and `S(u, vHi)` are the same point bit for
     * bit, so a trim may name either bound and mean the same locus.
     */
    for (const u of [0, 0.25, 0.5, 0.75, 1]) {
      expect(surfacePointAt(s, u, d.v[0]), `u=${u}`).toEqual(surfacePointAt(s, u, d.v[1]));
    }
    // ⚠ Vacuity: the OTHER pair of bounds is two real rims, ten apart.
    expect(surfacePointAt(s, d.u[0], 1).z).toBe(-5);
    expect(surfacePointAt(s, d.u[1], 1).z).toBe(5);

    /**
     * ⚠⚠⚠ **The mutant's target.** `seamBetween` must compare the `v`
     * components of the two parameters here, not the `u` ones. Both ends sit at
     * `u = 0.5`, which is on no bound at all, so a guard reading `u` finds
     * nothing and a guard reading `v` finds the seam.
     */
    expect(seamBetween(s, { u: 0.5, v: d.v[0] }, { u: 0.5, v: d.v[1] })).toEqual({
      along: "v",
      lo: d.v[0],
      hi: d.v[1],
    });
    // ⚠ Opposite bounds only, on this axis as on the other.
    expect(seamBetween(s, { u: 0.5, v: d.v[0] }, { u: 0.5, v: d.v[0] })).toBe(null);
    // ⚠ And the `u` bounds are NOT a seam here, which is what makes the axis
    // choice load-bearing rather than incidental.
    expect(seamBetween(s, { u: d.u[0], v: 1 }, { u: d.u[1], v: 1 })).toBe(null);
  });

  /**
   * ⚠⚠⚠ **The pin FIRED, and this is what it left behind.**
   *
   * It used to read: *"this test pins the CURRENT, WRONG behaviour
   * deliberately. If `traceCrossing` learns to skip the comparison at a seam as
   * it does at a pole, `cutAcrossSeam` will find nothing to rejoin and the first
   * half of this test goes red — which is the news."* It went red on
   * 2026-09-19. The news is below, and `cutAcrossSeam` is gone: with the end no
   * longer deleted it would have appended a SECOND copy of it, so the
   * "correct either way" the pin predicted was not available after all.
   *
   * ⚠⚠ What the pin measured is kept, inverted. A plane cutting a closed-in-`u`
   * patch right across is the commonest cut a half-space makes; the march
   * reaches `u = uHi` and `u = uLo`, `crossingNear` clamps so both come back
   * bit-true, and the model-space closure test used to fire and take one of
   * them with it. The shortfall it left behind was 2.8651e-2, 5.2924e-3,
   * 4.5633e-3 at τ = 1e-2, 1e-3, 1e-4 — converging on zero, non-monotonically,
   * and never arriving. **It is now exactly zero at all three**, because the
   * end is the domain's own number and not one a refiner reached.
   */
  it("⚠⚠⚠ a cut across the seam arrives WHOLE — both ends on the bound, exactly", () => {
    const seen: string[] = [];
    for (const tess of [1e-2, 1e-3, 1e-4]) {
      const s = crossingNear(patch, planeZ(3, t()), { u1: 0.2, v1: 0.5, u2: 0.5, v2: 0.5 }, t(tess));
      expect(s.ok).toBe(true);
      if (!s.ok) return;
      const c = traceCrossing(patch, planeZ(3, t()), s.value, t(tess), 400_000);
      expect(c.ok).toBe(true);
      if (!c.ok) return;
      // ⚠ Still closed, and rightly: in MODEL space the circle does close. The
      // defect was never the flag — it was the deletion that followed it.
      expect(c.value.closed, `τ=${tess}: a cut across the seam closes in MODEL space`).toBe(true);
      // ⚠⚠ And now the curve says WHICH seam, read off the control net.
      expect(c.value.acrossSeam, `τ=${tess}`).toEqual({ s1: { along: "u", lo: 0, hi: 4 }, s2: null });

      const uv = c.value.points.map((p) => v2(p.u1, p.v1));
      /**
       * ⚠⚠⚠ **`toBe`, not `toBeCloseTo`.** The whole argument is that these are
       * the domain's own numbers; a near miss here is the defect returning in a
       * form a proximity test would accept.
       */
      expect(uv[0].x, `τ=${tess}`).toBe(domain.u[1]);
      expect(uv[uv.length - 1].x, `τ=${tess}`).toBe(domain.u[0]);
      const last = uv[uv.length - 1].x;
      const shortfall = Math.min(Math.abs(last - domain.u[0]), Math.abs(last - domain.u[1]));
      expect(shortfall, `τ=${tess}`).toBe(0);

      /**
       * ⚠⚠ Nothing was moved to achieve that: the two ends evaluate to the SAME
       * point of the surface, bit for bit, because that is what a seam is.
       */
      const there = surfacePointAt(patch, uv[uv.length - 1].x, uv[uv.length - 1].y);
      const start = surfacePointAt(patch, uv[0].x, uv[0].y);
      expect([there.x, there.y, there.z]).toEqual([start.x, start.y, start.z]);

      const good = trimLoopsFromCurve(patch, uv, t());
      expect(good.ok ? "" : good.refusal.key, `τ=${tess}`).toBe("");
      if (!good.ok) return;
      /**
       * ⚠⚠ **The exact invariant `trimLoops.ts` says it is really written
       * against**: the two regions' parameter areas sum to the domain
       * rectangle's. `4 × 1 = 4`, and a cut at `z = 3` halves it.
       */
      expect(good.value.areas[0] + good.value.areas[1]).toBeCloseTo(4, 12);
      expect(good.value.areas[0]).toBeCloseTo(2, 9);
      seen.push(`τ=${tess} n=${uv.length} shortfall=${shortfall}`);
    }
    // ⚠ Vacuity: three tolerances measured, not a loop that skipped them all.
    expect(seen, seen.join(" | ")).toHaveLength(3);
  }, 60_000);

  /**
   * ⚠ The sphere's three latitude cuts, which this file used to carry as the
   * refutation of `closedShell.test.ts`'s route-(a) note, now live in THAT file
   * — the claim was retired where it was made, so there is one producer of
   * those areas and not two. `test/nurbs/sphereShell.test.ts` carries the shell
   * an arbitrary plane builds from them.
   */

  it("⚠⚠ a curve is `acrossSeam` only with a seam, a closure, and BOTH bounds", () => {
    /**
     * ⚠ Four separate gates, one per clause of the guard, because a tracer
     * that kept both ends of EVERY closed curve would pass the tests above
     * and would leave a duplicate end on every drilled hole.
     */
    // (1) No seam. Probe F's drilled hole: a cylinder through a plane. The curve
    // closes, and the plane has no seam, so there is no other bound to name.
    const pl = plane([0, 0, 0], [1, 0, 0], [0, 1, 0], 12, t());
    const seed = crossingNear(pl, cylinderZ(2, -5, 5, t()), { u1: 0.6, v1: 0.5, u2: 0.2, v2: 0.5 }, t());
    expect(seed.ok).toBe(true);
    if (!seed.ok) return;
    const hole = traceCrossing(pl, cylinderZ(2, -5, 5, t()), seed.value, t(), 400_000);
    expect(hole.ok).toBe(true);
    if (!hole.ok) return;
    expect(hole.value.closed, "a drilled hole closes").toBe(true);
    expect(seamsOf(pl)).toEqual([]);
    // ⚠ The PLANE's domain: no seam, nothing straddled — a hole. ⚠⚠ The
    // CYLINDER's is a different answer for the same curve, and the field says
    // so rather than picking one; see `closedShell.test.ts`.
    expect(hole.value.acrossSeam.s1).toBe(null);
    expect(hole.value.acrossSeam.s2).toEqual({ along: "u", lo: 0, hi: 4 });

    // (2) Not closed. The first cut's parabola ends on the domain boundary
    // twice and needs nothing done to it.
    const first = firstCut();
    expect(first.curve.acrossSeam).toEqual({ s1: null, s2: null });
    expect(first.rejoined).toBe(false);
    expect(first.uv.length).toBe(first.curve.points.length);
    expect(first.curve.closed).toBe(false);

    /**
     * ⚠⚠ **(3) On the bound by `===`, and one ulp off is off.** The whole
     * exactness argument is that a seam bound is a number the domain states, so
     * a curve ending NEAR it is a different curve. `seamBetween` is asked
     * directly here, because a nudged `CrossingCurve` cannot be re-traced.
     */
    const nudged = domain.u[1] - Number.EPSILON * 2;
    expect(nudged).not.toBe(domain.u[1]);
    const level = levelCut(3);
    expect(level.curve.points[0].u1).toBe(domain.u[1]);
    expect(level.rejoined).toBe(true);
    expect(seamBetween(patch, { u: nudged, v: 0.5 }, { u: domain.u[0], v: 0.5 })).toBe(null);
    // ⚠ Vacuity for that: un-nudged, the same pair IS the seam.
    expect(seamBetween(patch, { u: domain.u[1], v: 0.5 }, { u: domain.u[0], v: 0.5 })).toEqual({
      along: "u",
      lo: 0,
      hi: 4,
    });

    /**
     * (4) ⚠⚠ **Both bounds, not one.** Two ends on the SAME bound of a seam are
     * one point OF THE SURFACE when they coincide in space, so the closure test
     * is right about them and the slice must still happen. A guard that fired
     * on either bound alone would keep a duplicate end on a genuine loop.
     */
    expect(seamBetween(patch, { u: domain.u[0], v: 0.3 }, { u: domain.u[0], v: 0.7 })).toBe(null);
    expect(seamBetween(patch, { u: domain.u[1], v: 0.3 }, { u: domain.u[1], v: 0.7 })).toBe(null);
  }, 60_000);
});

describe("⚠⚠⚠ a half-space subtracted from a closed shell", () => {
  /**
   * ⚠⚠ Measured alone on this machine with `--reporter=verbose`: **15.60 s**
   * for the three tolerances below, **22.58 s** for the three that follow,
   * 7.22 s for the control and 3.65 s for the pinned failure. The cuts are
   * memoised, so the traces are paid once and meshing is the whole cost.
   *
   * ⚠⚠ **180 s, not the 120 s `closedShell.test.ts` uses, and the difference is
   * arithmetic rather than taste.** `vitest.config.ts` measured contention
   * stretching one test **7.5×**; 22.58 × 7.5 is 169 s, so 120 s would have
   * been 5.3× — *below* the worst factor this repository has actually seen, on
   * a test twice as slow as the one that ceiling was set for.
   *
   * ⚠ It is a claim about the worst case and it stops being true the moment a
   * slower case is added here. Re-measure rather than trust it.
   */
  it("⚠⚠⚠ subtracting z > 3 leaves a frustum: euler 2, genus 0, volume from below", () => {
    const seen: string[] = [];
    let last = 0;
    for (const tess of [2e-2, 4e-3, 1e-3]) {
      const r = subtractHalfSpace(3, true, tess);

      /**
       * ⚠⚠ `solidSide` answered the keep-side question with nothing it does not
       * have: three exact signs, agreeing at every sample of the cut.
       */
      expect(r.side.kept).toBe("negativeNormal");
      expect(r.side.agreed, `τ=${tess}`).toBeGreaterThan(100);
      expect(r.side.transversality).toBeCloseTo(Math.SQRT1_2, 12);
      // ⚠ And the region it chose is the one below the plane, checked against
      // the plane's own equation rather than against `solidSide`.
      const vs = r.keep.edges.flatMap((e) => [edgeStart(e).y, edgeEnd(e).y]);
      expect(Math.max(...vs)).toBeLessThan(vOf(3) + 1e-12);
      expect(Math.min(...vs)).toBe(0);

      /**
       * ⚠⚠⚠ **The composition, measured as an EXACT parameter area.** The two
       * surviving faces are `keep ∩ region0` and `keep ∩ region1`; their
       * parameter areas must sum to the kept half of the domain, which is
       * exactly 2. No tolerance is available to hide a lost sliver in.
       */
      expect(r.regions.reduce((s, a) => s + areaOf(a), 0)).toBeCloseTo(2, 9);
      // ⚠ Vacuity: BOTH faces must be present, or this is not a composition.
      // The parabola dips to z = 2, so the cut at z = 3 crosses it twice and
      // each of the first cut's regions contributes.
      expect(r.regions.length).toBe(2);
      for (const a of r.regions) expect(areaOf(a)).toBeGreaterThan(0.2);

      expect(r.boundary.nonManifold, `τ=${tess}`).toBe(0);
      expect(r.boundary.disagreeing, `τ=${tess}`).toBe(0);
      expect(r.boundary.interior, `τ=${tess}`).toBeGreaterThan(1000);
      // ⚠⚠ Two rims and no more: the cut rim at z = 3 and the base at z = 1.
      // Six is what an unwelded composition gives, and it is pinned below.
      expect(r.boundary.cycles, `τ=${tess}`).toHaveLength(2);
      expect(r.boundary.cycles.reduce((n, c) => n + c.length, 0)).toBe(r.boundary.openEdges);
      const rims = r.boundary.cycles
        .map((c) => ({ z: r.vertices[c[0]].z, flat: Math.max(...c.map((i) => Math.abs(r.vertices[i].z - r.vertices[c[0]].z))) }))
        .sort((a, b) => a.z - b.z);
      expect(rims.map((x) => Math.round(x.z))).toEqual([1, 3]);
      for (const rim of rims) expect(rim.flat, `rim z≈${Math.round(rim.z)}`).toBeLessThan(1e-12);

      expect(r.shell.ok ? "" : r.shell.refusal.key).toBe("");
      if (!r.shell.ok) return;
      expect(r.shell.value.euler, `τ=${tess}`).toBe(2);
      expect(r.shell.value.genus, `τ=${tess}`).toBe(0);
      expect(r.shell.value.unreferenced).toBe(0);
      const V = r.vertices.length - r.shell.value.unreferenced;
      expect(r.shell.value.euler).toBe(V - r.shell.value.edgeCount + r.shell.value.faces.length);
      expect(r.shell.value.faces.length).toBeGreaterThan(10_000);

      /**
       * ⚠⚠⚠ **The SIGNED check, which is the whole reason this experiment was
       * chosen.** A boolean's commonest failure is keeping the wrong side, and
       * the wrong side here would measure 102.6 rather than 27.2.
       */
      /**
       * ⚠⚠⚠ **The convergence below is only a claim about the GEOMETRY if every
       * face actually met the tolerance it was given.** A mesh that stopped on
       * the triangle budget stops improving, and the ratio then measures
       * `DEFAULT_TRIANGLE_BUDGET` — which is how a ball cut by a half-space
       * got *worse* at a finer tolerance while
       * every assertion in sight stayed green. This is the assertion that was
       * unavailable then.
       */
      expect(r.coarse, r.coarse.join(" | ")).toHaveLength(0);
      // ⚠ Vacuity: two faces' verdicts were actually READ, not zero of them.
      expect(r.met, `τ=${tess}`).toBe(2);

      const volume = shellVolume(r.shell.value);
      const exact = FRUSTUM(1, 3);
      expect(volume, "a positive volume means the faces wind outward").toBeGreaterThan(0);
      expect(volume, "an inscribed shell may not exceed the frustum").toBeLessThan(exact);
      const ratio = volume / exact;
      expect(ratio, `τ=${tess} must improve on ${last}`).toBeGreaterThan(last);
      last = ratio;
      seen.push(`τ=${tess} vol=${volume.toFixed(6)} exact=${exact.toFixed(6)} ratio=${ratio.toFixed(8)}`);
    }
    expect(seen, seen.join(" | ")).toHaveLength(3);
    /**
     * ⚠ And it must get CLOSE, not merely improve: 0.99518 → 0.99880 → 0.99964.
     *
     * ⚠⚠ **Re-pinned from 0.9998 on 2026-09-24, when B-spline triangles began
     * to be measured to the NEAREST surface point, and the move is the measure
     * getting honest rather than the mesh getting worse.** Before, 0.99725 →
     * 0.99940 → 0.99983 on 25,108 / 32,138 / 51,066 triangles, each face
     * REPORTED at 0.9994–0.9998τ while an exact check (`|√(x²+y²) − z|/√2` at 45
     * points of every triangle) found it at 0.67–0.70τ: this cone's rational
     * quadratic slips its interpolated parameter ALONG the surface, and the old
     * figure read that slip as distance, so every face was refined about 1.4×
     * further than asked. Now 24,818 / 30,112 / 43,220 triangles, reported 1.0τ
     * and found at 0.952τ, 0.998τ and 0.998τ — never above what is reported.
     * ⚠ The floor that tolerance alone guarantees, the lateral area times τ
     * over the volume, is 0.97387, 0.99478 and 0.99870: the ratios above
     * clear it at every level.
     */
    expect(last).toBeGreaterThan(0.9996);
  }, 180_000);

  /**
   * ⚠⚠⚠ **The other half-space, and it is the harder one.**
   *
   * Subtracting `z < 3` keeps the piece whose top rim is the first cut's own
   * boundary — the parabola ENDS on `z = 5`, so the two surviving faces meet
   * the top rim as well as the new one. That is the case the unwelded
   * composition fails on, and the case whose caps must still come out as two
   * cycles rather than six.
   */
  it("⚠⚠⚠ subtracting z < 3 leaves the OTHER frustum, and the two sum to the whole", () => {
    const belowOnly = subtractHalfSpace(3, true, 1e-3);
    let up = 0;
    let last = 0;
    const seen: string[] = [];
    for (const tess of [2e-2, 4e-3, 1e-3]) {
      const aboveOnly = subtractHalfSpace(3, false, tess);
      expect(belowOnly.side.kept).toBe("negativeNormal");
      expect(aboveOnly.side.kept).toBe("positiveNormal");
      expect(aboveOnly.side.solid).toBe(belowOnly.side.discarded);

      expect(aboveOnly.boundary.cycles, `τ=${tess}`).toHaveLength(2);
      expect(aboveOnly.boundary.disagreeing).toBe(0);
      expect(aboveOnly.boundary.nonManifold).toBe(0);
      // ⚠ Three faces here, not two: the first cut's region 0 is cut in two by
      // the level, because the parabola dips below it on one side of the patch.
      expect(aboveOnly.regions.length, `τ=${tess}`).toBe(3);
      expect(aboveOnly.regions.reduce((s, a) => s + areaOf(a), 0)).toBeCloseTo(2, 9);

      expect(aboveOnly.shell.ok ? "" : (aboveOnly.shell as { refusal: { key: string } }).refusal.key).toBe("");
      if (!aboveOnly.shell.ok) return;
      expect(aboveOnly.shell.value.euler, `τ=${tess}`).toBe(2);
      expect(aboveOnly.shell.value.genus, `τ=${tess}`).toBe(0);

      // ⚠⚠ As above: a ratio improving across three tolerances says nothing
      // about the geometry unless each mesh met the tolerance it was asked for.
      expect(aboveOnly.coarse, aboveOnly.coarse.join(" | ")).toHaveLength(0);
      // ⚠ Vacuity: three faces here, and all three verdicts were read.
      expect(aboveOnly.met, `τ=${tess}`).toBe(3);

      up = shellVolume(aboveOnly.shell.value);
      const ratio = up / FRUSTUM(3, 5);
      expect(up, `τ=${tess} over-measures`).toBeLessThan(FRUSTUM(3, 5));
      expect(ratio, `τ=${tess} must improve on ${last}`).toBeGreaterThan(last);
      last = ratio;
      seen.push(`τ=${tess} vol=${up.toFixed(6)} ratio=${ratio.toFixed(8)}`);
    }
    // ⚠ Vacuity: three tolerances measured, not a loop that skipped them all.
    expect(seen, seen.join(" | ")).toHaveLength(3);
    // ⚠ 0.99733 → 0.99933 → 0.99981, and it must arrive as well as improve.
    // ⚠⚠ Re-pinned from 0.9999 on 2026-09-24 for the reason the test above
    // gives: 0.99817 → 0.99963 → 0.99990 on 42,914 / 49,684 / 68,496 triangles
    // found at 0.70τ by the exact check, now 42,706 / 48,296 / 62,514 found at
    // 0.984τ, 0.999τ and 0.9995τ. The tolerance floor is 0.99931 at 1e-3.
    expect(last).toBeGreaterThan(0.9998);

    if (!belowOnly.shell.ok) return;
    const down = shellVolume(belowOnly.shell.value);
    /**
     * ⚠⚠ **An invariant neither piece can satisfy alone.** Two half-spaces that
     * partition the solid must partition its volume, so the two measured
     * volumes sum to just under the uncut frustum — and a piece built from the
     * wrong side would appear in both sums.
     */
    expect(up + down).toBeLessThan(FRUSTUM(1, 5));
    expect((up + down) / FRUSTUM(1, 5)).toBeGreaterThan(0.999);
  }, 180_000);

  /**
   * ⚠⚠ **The control: a cut that never meets the existing trim.**
   *
   * The first cut's parabola reaches down to `z = 2` and no further, so a level
   * at `z = 1.5` divides only one of the two faces and the other contributes
   * nothing. Kept because without it the test above cannot claim that crossing
   * the existing trim is what it is measuring.
   */
  it("⚠⚠ a level BELOW the existing trim divides one face and empties the other", () => {
    const r = subtractHalfSpace(1.5, true, 4e-3);
    expect(r.regions).toHaveLength(1);
    expect(r.regions.reduce((s, a) => s + areaOf(a), 0)).toBeCloseTo(vOf(1.5) * 4, 9);
    expect(r.boundary.cycles).toHaveLength(2);
    expect(r.shell.ok ? "" : (r.shell as { refusal: { key: string } }).refusal.key).toBe("");
    if (!r.shell.ok) return;
    expect(r.shell.value.euler).toBe(2);
    expect(r.shell.value.genus).toBe(0);
    const volume = shellVolume(r.shell.value);
    expect(volume).toBeLessThan(FRUSTUM(1, 1.5));
    // ⚠⚠ 0.99863, re-pinned from 0.999 on 2026-09-24 with the frusta above: it
    // was 0.99902 on 38,620 triangles found at 0.650τ by the exact check, and
    // is 38,466 found at 0.972τ. The tolerance floor here is 0.99106.
    expect(volume / FRUSTUM(1, 1.5)).toBeGreaterThan(0.9985);
  }, 180_000);
});

/**
 * ⚠⚠⚠ **The composition failure, and the frame that closes it.**
 *
 * ## What this block pinned before 2026-09-19, kept verbatim because the
 * ## defect is still one omitted argument away
 *
 * > `areaBoolean` computes near the origin and moves the result back, and its
 * > origin is `boundsOf` of **the pair** it was handed. Two calls with
 * > different pairs get different origins; `(p − o) + o` is not `p`; and a
 * > vertex two faces must agree on comes back one ulp apart.
 * >
 * > ⚠ `boundsOf`'s own comment names this hazard and is one call short of
 * > covering it: *"the BOX corner rather than a centroid: it is exact, needs no
 * > division, and two operands sharing it get identical shifts. A centroid
 * > would differ in the last bits between the two calls that must agree."*
 *
 * ## What changed
 *
 * `areaBoolean` now takes an optional fifth argument, `frame`, defaulting to
 * `areaFrameOf([a, b])` — the corner it always used. Pass `areaFrameOf` over
 * **every** area in a composition and all its booleans compute in one frame, so
 * `(p − o) + o` may still miss `p` but misses it the same way in every call and
 * the shared vertices stay one vertex.
 *
 * ⚠⚠ **The first two tests below are unchanged and still pass**, because the
 * old spelling is still the old spelling: omit the frame and the origins still
 * differ by the parabola's own minimum, 11 vertices still move, and the shell
 * is still refused. That is the history, kept executable rather than described
 * — a defect that is only *avoidable* is not a defect that is gone, and the
 * third test is what distinguishes the two.
 *
 * ⚠ `divideTrim`'s one-pair spelling remains the right thing for a caller
 * dividing ONE trim, and `subtractHalfSpace` above still uses it. The frame is
 * what a caller needs when the faces do not partition anything — three trimmed
 * faces on one patch, or faces from a STEP file that no single cut produced —
 * which is the limit the half-space cut named and could not close.
 */
describe("⚠⚠⚠ two area booleans over a shared boundary: two pairs, and one frame", () => {
  it("⚠⚠⚠ the origin differs by the parabola's own minimum, and 11 vertices move", () => {
    const first = firstCut();
    const level = levelCut(3);
    const keepAbove: Area = { outer: level.loops.loops[1], holes: [] };
    const pairs = [0, 1].map((i) => boundsOf([{ outer: first.loops.loops[i], holes: [] }, keepAbove]));
    expect(pairs[0]).not.toBe(null);
    expect(pairs[1]).not.toBe(null);
    if (pairs[0] === null || pairs[1] === null) return;
    // ⚠ The first pair reaches the domain corner; the second does not, because
    // the region above the parabola never touches v = 0.
    expect(pairs[0]).toEqual({ x: 0, y: 0 });
    expect(pairs[1].x).toBe(0);
    expect(pairs[1].y).toBeGreaterThan(0.25);
    expect(pairs[1].y).toBeLessThan(0.2501);

    /**
     * ⚠⚠ The damage, in the arithmetic itself rather than through the boolean:
     * how many of the first cut's own vertices fail to survive the round trip.
     */
    const pts = first.loops.loops[0].edges.map(edgeStart);
    const moved = (o: { x: number; y: number }) =>
      pts.filter((p) => p.x - o.x + o.x !== p.x || p.y - o.y + o.y !== p.y).length;
    expect(moved(pairs[0]), "a zero shift moves nothing").toBe(0);
    expect(moved(pairs[1]), "the other pair's shift moves 11 of 110").toBe(11);
    // ⚠ Vacuity: the polyline must be the big one, not three points that also
    // happen to survive.
    expect(pts.length).toBeGreaterThan(100);

    /**
     * ⚠⚠ **And the frame over all three areas moves none of them**, because
     * the corner of everything is the corner the first pair already had. That
     * is not luck — a box corner over a superset is componentwise the LOWEST,
     * and here the domain rectangle's own corner is in the set.
     */
    const all = areaFrameOf([
      { outer: first.loops.loops[0], holes: [] },
      { outer: first.loops.loops[1], holes: [] },
      keepAbove,
    ]);
    expect(all).toEqual({ x: 0, y: 0 });
    expect(moved(all), "one frame over the whole composition moves nothing").toBe(0);
  });

  /**
   * ⚠⚠⚠ **And the shell that follows, which is what a caller actually sees.**
   *
   * This is the spelling B-rep boolean scoping expected to fail, and
   * it does — not because `trimLoopsFromCurve` has no notion of an existing
   * trim, but because the composition is spread over two operand pairs. Written
   * out by hand rather than through `divideTrim`, because `divideTrim` exists
   * precisely to make it unspellable.
   */
  it("⚠⚠⚠ composed from TWO pairs the same solid does not close: 6 cycles, not 2", () => {
    const first = firstCut();
    const level = levelCut(3);
    const keepAbove: Area = { outer: level.loops.loops[1], holes: [] };
    const regions: Area[] = [];
    for (const i of [0, 1] as const) {
      const r = areaBoolean({ outer: first.loops.loops[i], holes: [] }, keepAbove, "intersect", t());
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      regions.push(...r.value);
    }
    // ⚠ The parameter area is still exactly right — the loss is not area, it is
    // IDENTITY, and no area-shaped check can see it. That is the same blindness
    // `closedShell.test.ts` demonstrates for a reversed triangle.
    expect(regions.reduce((s, a) => s + areaOf(a), 0)).toBeCloseTo(2, 9);

    // ⚠ This one is a PINNED FAILURE about vertex identity, not a convergence,
    // so it takes the meshes as they come — but the verdict is still checked,
    // because a coarse mesh would change the cycle lengths asserted below.
    const meshed = meshOf(regions, 4e-3);
    expect(meshed.coarse, meshed.coarse.join(" | ")).toHaveLength(0);
    expect(meshed.met, "both faces' verdicts read").toBe(regions.length);
    const { vertices, faces } = merge(meshed.meshes);
    const b = boundaryOf(faces);
    expect(b.disagreeing).toBe(0);
    expect(b.nonManifold).toBe(0);
    // ⚠⚠ Six, and four of them are cracks of 2 to 9 vertices along the shared
    // parabola. The two real rims are the 204 at z = 3 and the 131 at z ≈ 5.
    expect(b.cycles.length).toBe(6);
    const tiny = b.cycles.filter((c) => c.length < 20);
    expect(tiny.length).toBe(4);
    for (const c of tiny) {
      const zs = c.map((i) => vertices[i].z);
      expect(Math.min(...zs), "a crack sits where the parabola is").toBeGreaterThan(3.9);
    }
    /**
     * ⚠⚠ And the gap is a ulp, not a tolerance: the unwelded twins are
     * 8.9e-16 to 1.3e-15 apart in model space, on a part five units across.
     * ⚠ Merging those by proximity is exactly the judgement `shell.ts` declines
     * to make, and it would be the wrong fix — the vertices are not near each
     * other, they are the SAME vertex, translated and translated back.
     */
    const onCrack = new Set(tiny.flat());
    let worst = 0;
    for (const a of onCrack) {
      let near = Number.POSITIVE_INFINITY;
      for (const bIdx of onCrack) {
        if (a === bIdx) continue;
        const p = vertices[a];
        const q = vertices[bIdx];
        near = Math.min(near, Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z));
      }
      if (near < 1e-6) worst = Math.max(worst, near);
    }
    expect(worst).toBeGreaterThan(0);
    expect(worst).toBeLessThan(1e-14);

    const s = shell(vertices, [...faces.map((f) => ({ loop: [...f.loop] })), ...capFaces(b.cycles)]);
    expect(s.ok).toBe(false);
    if (s.ok) return;
    // ⚠ A crack of two vertices caps as a two-corner face, which is not a face.
    expect(s.refusal.key).toBe("geometry.refuse.shellFaceDegenerate");
  }, 180_000);

  /**
   * ⚠⚠⚠ **The same two pairs, one frame, and it closes.**
   *
   * Character for character the test above, with `areaFrameOf` over the three
   * areas passed to both calls. Nothing else changes: the same two operand
   * pairs, the same argument order, the same two separate `areaBoolean` calls
   * that `divideTrim` exists to make unspellable. **The composition that had no
   * spelling now has one.**
   *
   * ⚠ Deliberately NOT routed through `divideTrim`. That function's guarantee
   * is about its own two results and it is untouched by this; what is being
   * measured here is the spelling a caller reaches for and gets wrong, which is
   * why it is written out by hand in both tests.
   *
   * ⚠⚠ It closes to the SAME standard as `subtractHalfSpace` above — two
   * boundary cycles, χ = 2, genus 0, the upper frustum's volume approached from
   * below — rather than merely to "fewer cracks". A composition that healed
   * three of four cracks would pass a cycle-count-only test and still be broken.
   *
   * **Measured side by side at τ = 4e-3, the two tests differing by one
   * argument:**
   *
   * | | two pairs | two pairs, one frame |
   * |---|---|---|
   * | merged vertices | 25,009 | **24,999** |
   * | triangles | 49,666 | 49,666 |
   * | open edges | 362 | **332** |
   * | boundary cycles | 131 / 204 / 5 / 7 / 9 / 2 | **204 / 128** |
   * | `shell()` | `shellFaceDegenerate` | χ = 2, genus 0 |
   * | volume | — | 102.587088 of 102.625360, **0.99962707** |
   *
   * ⚠ The ten vertices are the story: **exactly the 20 unwelded twins, welded**,
   * because they stopped being twenty doubles and went back to being ten. The
   * triangle count does not move, which says nothing was dropped or added — the
   * same mesh, differently identified.
   */
  it("⚠⚠⚠ composed from two pairs with ONE frame it closes: 2 cycles, χ = 2, genus 0", () => {
    const first = firstCut();
    const level = levelCut(3);
    const keepAbove: Area = { outer: level.loops.loops[1], holes: [] };
    const faceOf = (i: 0 | 1): Area => ({ outer: first.loops.loops[i], holes: [] });
    /**
     * ⚠ Over EVERY area in the composition, not over the pair. That is the
     * whole difference between this test and the one above, and it is one
     * argument.
     */
    const frame = areaFrameOf([faceOf(0), faceOf(1), keepAbove]);

    const regions: Area[] = [];
    for (const i of [0, 1] as const) {
      const r = areaBoolean(faceOf(i), keepAbove, "intersect", t(), frame);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      regions.push(...r.value);
    }
    // ⚠ The parameter area was ALREADY exactly right when this was broken — the
    // loss was identity, not area. It is asserted again only so that a frame
    // that somehow dropped a sliver could not pass as a fix.
    expect(regions.reduce((s, a) => s + areaOf(a), 0)).toBeCloseTo(2, 9);
    // ⚠ Vacuity: three faces, as `subtractHalfSpace(3, false, …)` produces —
    // the first cut's region 0 is itself cut in two by the level.
    expect(regions).toHaveLength(3);

    /**
     * ⚠⚠ `.meshes`, and `met` asserted beside it. `meshOf` began returning
     * whether each face MET its tolerance while this test was being written in
     * another worktree, and the two landed together. Asserting the count is not
     * bookkeeping here: this test measures whether a shared frame removes
     * cracks, and a budget-limited mesh would change the vertex count for a
     * reason that has nothing to do with frames.
     */
    const meshed = meshOf(regions, 4e-3);
    expect(meshed.coarse, `a face fell short: ${meshed.coarse.join("; ")}`).toEqual([]);
    expect(meshed.met, "all three faces must have met the tolerance").toBe(3);
    const { vertices, faces } = merge(meshed.meshes);
    const b = boundaryOf(faces);
    expect(b.disagreeing).toBe(0);
    expect(b.nonManifold).toBe(0);
    // ⚠⚠ Two, not six: the four cracks along the shared parabola are gone,
    // leaving the two real rims.
    expect(b.cycles).toHaveLength(2);
    expect(b.cycles.filter((c) => c.length < 20)).toHaveLength(0);
    /**
     * ⚠ Every open edge is on one of those two rims, which is a stronger
     * statement than counting them: a crack that closed into a cycle of 20 or
     * more would slip past the filter above and would not slip past this.
     * ⚠ Deliberately NOT an absolute count — the rim sizes are a property of
     * `traceCrossing` and `trimmedMesh`, which are not what this test is about.
     */
    expect(b.openEdges).toBe(b.cycles.reduce((s, c) => s + c.length, 0));
    expect(b.openEdges).toBeGreaterThan(100);

    /**
     * ⚠⚠ **And the twins are gone rather than merged.** The test above measures
     * unwelded pairs 8.9e-16 to 1.3e-15 apart; `merge` welds by EXACT position
     * and nothing here relaxed that, so a zero count means the two calls
     * produced one double and not two near ones.
     */
    let nearTwins = 0;
    for (let i = 0; i < vertices.length; i++) {
      for (let j = i + 1; j < vertices.length; j++) {
        const p = vertices[i];
        const q = vertices[j];
        if (Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) < 1e-12) nearTwins++;
      }
    }
    expect(nearTwins).toBe(0);
    // ⚠ Vacuity: a mesh of no vertices also has no twins.
    expect(vertices.length).toBeGreaterThan(1000);

    const s = shell(vertices, [...faces.map((f) => ({ loop: [...f.loop] })), ...capFaces(b.cycles)]);
    expect(s.ok ? "" : (s as { refusal: { key: string } }).refusal.key).toBe("");
    if (!s.ok) return;
    expect(s.value.euler).toBe(2);
    expect(s.value.genus).toBe(0);
    /**
     * ⚠⚠ **A SIGNED volume on the closed form**, which is the invariant no
     * count can stand in for. The mesh is inscribed, so the ratio may only
     * approach 1 from below — a piece built from the wrong side would push it
     * over, and a piece missing would pull it far under.
     */
    const volume = shellVolume(s.value);
    expect(volume).toBeGreaterThan(0);
    expect(volume).toBeLessThan(FRUSTUM(3, 5));
    expect(volume / FRUSTUM(3, 5)).toBeGreaterThan(0.999);
  }, 180_000);
});
