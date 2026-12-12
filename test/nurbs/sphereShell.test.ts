import { describe, expect, it } from "vitest";

import { cross, dot, sub, v2, v3, type Vec3 } from "../../src/core/vec";
import { crossingNear } from "../../src/nurbs/intersect3";
import type { Mesh } from "../../src/mesh/mesh";
import { shell, shellArea, shellVolume, type ShellFace } from "../../src/nurbs/shell";
import {
  degenerateBounds,
  nurbsSurface,
  seamsOf,
  surfaceDomain,
  surfaceJetAt,
  surfacePointAt,
} from "../../src/nurbs/surface";
import { traceCrossing } from "../../src/nurbs/traceCrossing";
import { trimLoopsFromCurve } from "../../src/nurbs/trimLoops";
import { trimmedMesh } from "../../src/nurbs/trimmedMesh";
import { trimmedSurface } from "../../src/nurbs/trimmed";
import { cone45, cylinderZ, plane, planeZ, sphere, tol } from "./quadrics";

/**
 * ⚠⚠⚠ **A CLOSED shell from a SPHERE — `euler = 2`, `genus = 0`, and no cap.**
 *
 * `closedShell.test.ts` reached the same numbers on a cut cone by capping its
 * two rims with planar faces, and recorded beside them that the obvious closed
 * surface — a sphere — was unreachable. The blocker it pinned was measured
 * rather than asserted: a plane through the polar axis cuts a section that
 * SHOULD end on the `v` bounds of the domain, and instead stopped short of both
 * by an amount that shrank with the tessellation tolerance and never arrived.
 *
 * | τ | shortfall in `v` |
 * |---|---|
 * | 1e-2 | 2.35e-2 |
 * | 1e-3 | 7.71e-3 |
 * | 1e-4 | 3.71e-3 |
 * | 1e-5 | 7.92e-4 |
 *
 * `trimLoopsFromCurve` then refused `parameterOutsideDomain`, because `sideOf`
 * requires an end to be ON a domain bound by EXACT equality — deliberately,
 * since the alternative is a proximity judgement in parameter space, where `u`
 * is radians and `v` is millimetres. **So a closed surface's domain could never
 * be divided, and closed shells were reachable only by capping open ones.**
 *
 * ⚠⚠⚠ **The route taken was (a): derive the degenerate locus exactly and
 * terminate there structurally.** `degenerateBounds` reads a collapsed iso-line
 * off the CONTROL NET — a row of the net in which every point is the same point
 * — and `traceCrossing` ends a march heading into one AT it, carrying the domain
 * bound itself. Route (b), snapping to the bound when within tolerance, was
 * forbidden and is not what happens here: nothing in the decision compares a
 * parameter-space distance to anything, and the shortfall is now **exactly
 * zero** rather than small.
 *
 * ⚠ No caps. The two regions of a cut sphere are already a closed surface
 * between them, which is the point: the cone needed capping because a cut cone
 * patch is a tube, and a sphere is not.
 */

/** The same tolerance shape `cutCone.ts` uses, so the two fixtures are comparable. */
const t = (e = 1e-3) => tol(1e-11, e);

/** The unit sphere fixture's exact volume and area, for `r = 5`. */
const BALL = (4 / 3) * Math.PI * 125;
const SKIN = 4 * Math.PI * 25;

interface Region {
  readonly mesh: Mesh;
  /** Which of the two trim loops this mesh came from. */
  readonly which: number;
}

/**
 * Cut the sphere with the plane `y = 0` and mesh both halves, independently.
 *
 * ⚠ The plane contains the polar axis, so the section is the great circle
 * through BOTH poles — the one cut whose ends land on the `v` bounds of the
 * domain rather than on a seam or inside the patch.
 *
 * ⚠⚠ Memoised by tolerance for `cutCone.ts`'s reason: three tests here ask for
 * `4e-2` and the sweep asks for it again. Measured alone on this machine: 1.3 s
 * at `τ = 4e-2`, 2.9 s at `8e-3`, 8.7 s at `2e-3`.
 */
const cache = new Map<number, readonly Region[]>();

const cutAndMesh = (tess: number): readonly Region[] => {
  const hit = cache.get(tess);
  if (hit) return hit;
  const tt = t(tess);
  const sph = sphere(5, 0, tt);
  const cut = plane([0, 0, 0], [1, 0, 0], [0, 0, 1], 12, tt);
  const seed = crossingNear(sph, cut, { u1: 2, v1: 1, u2: 0.5, v2: 0.5 }, tt);
  if (!seed.ok) throw new Error(`seed: ${seed.refusal.key}`);
  const curve = traceCrossing(sph, cut, seed.value, tt, 400_000);
  if (!curve.ok) throw new Error(`trace: ${curve.refusal.key}`);
  /**
   * ⚠⚠ **The curve is handed over UNCHANGED.** No point is appended here and
   * none is moved; the ends arrive on the domain bounds because the tracer put
   * them there. A fixture that patched the ends up would be testing the fixture.
   */
  const loops = trimLoopsFromCurve(sph, curve.value.points.map((p) => v2(p.u1, p.v1)), tt);
  if (!loops.ok) throw new Error(`trimLoops: ${loops.refusal.key}`);
  const regions = loops.value.loops.map((loop, which) => {
    const trim = trimmedSurface(sph, { outer: loop, holes: [] }, tt);
    if (!trim.ok) throw new Error(`trim ${which}: ${trim.refusal.key}`);
    const m = trimmedMesh(trim.value, tt);
    if (!m.ok) throw new Error(`mesh ${which}: ${m.refusal.key}`);
    /**
     * ⚠⚠⚠ **The mesh must have MET its tolerance.** `trimmedMesh` returns a
     * `TrimmedFaceMesh` rather than a bare `Mesh` as of 2026-09-19, precisely
     * so a sweep like this one can ask. Every claim below is a convergence
     * (area and volume improving as τ tightens), and a mesh that stopped on
     * `DEFAULT_TRIANGLE_BUDGET` makes them claims about the budget instead: a
     * half-space cut once measured a ball whose ratio went **0.99913766 → 0.99912817** as τ
     * tightened, the wrong way, from exactly that.
     */
    if (!m.value.met) {
      throw new Error(
        `mesh ${which}: COARSE at τ=${tess}, ${m.value.worstDeviation} > ${m.value.asked} ` +
          `(${(m.value.worstDeviation / m.value.asked).toFixed(2)}x), stopped on ${m.value.stoppedBecause}`,
      );
    }
    return { mesh: m.value.mesh, which };
  });
  cache.set(tess, regions);
  return regions;
};

interface Merged {
  readonly vertices: readonly Vec3[];
  readonly faces: readonly { readonly loop: readonly number[]; readonly which: number }[];
  /** Triangles whose three corners merged to fewer than three vertices. */
  readonly collapsed: number;
}

/**
 * Merge the regions into one vertex array by EXACT position.
 *
 * ⚠ No tolerance, exactly as `cutCone.ts` does it and for the same reason:
 * `shell.ts` refuses to merge by proximity on a caller's behalf, so the caller
 * has to know why its vertices coincide. Here they coincide because both regions
 * evaluate the SAME surface at the same parameters — the shared section is the
 * one traced curve, and the poles are a place where `surfacePointAt` returns one
 * point for every `u`, bit for bit.
 *
 * ⚠⚠ **Collapsed triangles are DROPPED, and that is a caller-side judgement
 * rather than a hidden repair.** A pole is one point carrying a whole edge of
 * the parameter domain, so a triangle with two corners on that edge has two
 * corners at one position and no area at all. It contributes nothing to area or
 * volume and it would put a self-loop in the edge parity, so it is removed here
 * — where the caller can see the count — rather than inside the mesher.
 */
const merge = (regions: readonly Region[]): Merged => {
  const vertices: Vec3[] = [];
  const seen = new Map<string, number>();
  const faces: { loop: number[]; which: number }[] = [];
  let collapsed = 0;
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
  for (const r of regions) {
    for (const [i, j, k] of r.mesh.triangles) {
      const loop = [at(r.mesh.positions[i]), at(r.mesh.positions[j]), at(r.mesh.positions[k])];
      if (loop[0] === loop[1] || loop[1] === loop[2] || loop[2] === loop[0]) {
        collapsed++;
        continue;
      }
      faces.push({ loop, which: r.which });
    }
  }
  return { vertices, faces, collapsed };
};

interface Directed {
  forward: number;
  backward: number;
}

/**
 * Every undirected edge with its two DIRECTIONS counted separately.
 *
 * ⚠⚠ Copied in shape from `closedShell.test.ts` and for its reason: an unsigned
 * use count cannot see a reversed triangle, and a winding defect shipped past
 * twelve unit tests and a mutation sweep on exactly that blindness.
 */
function directedParity(faces: readonly { readonly loop: readonly number[] }[]): Map<string, Directed> {
  const par = new Map<string, Directed>();
  for (const f of faces) {
    for (let i = 0; i < f.loop.length; i++) {
      const a = f.loop[i];
      const b = f.loop[(i + 1) % f.loop.length];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const e = par.get(key) ?? { forward: 0, backward: 0 };
      if (a < b) e.forward++;
      else e.backward++;
      par.set(key, e);
    }
  }
  return par;
}

interface Parity {
  readonly open: number;
  readonly disagreeing: number;
  readonly nonManifold: number;
  readonly interior: number;
}

const parityOf = (faces: readonly { readonly loop: readonly number[] }[]): Parity => {
  let open = 0;
  let disagreeing = 0;
  let nonManifold = 0;
  let interior = 0;
  for (const e of directedParity(faces).values()) {
    const uses = e.forward + e.backward;
    if (uses > 2) nonManifold++;
    else if (uses === 2 && e.forward === 1 && e.backward === 1) interior++;
    else if (uses === 2) disagreeing++;
    else open++;
  }
  return { open, disagreeing, nonManifold, interior };
};

/** The fan `shellVolume` uses, UNSIGNED — the orientation-blind measure. */
function fanArea(vertices: readonly Vec3[], faces: readonly { readonly loop: readonly number[] }[]): number {
  let total = 0;
  for (const f of faces) {
    const a = vertices[f.loop[0]];
    for (let i = 1; i + 1 < f.loop.length; i++) {
      const n = cross(sub(vertices[f.loop[i]], a), sub(vertices[f.loop[i + 1]], a));
      total += Math.hypot(n.x, n.y, n.z) / 2;
    }
  }
  return total;
}

/** The same fan, SIGNED. */
function fanVolume(vertices: readonly Vec3[], faces: readonly { readonly loop: readonly number[] }[]): number {
  let total = 0;
  for (const f of faces) {
    const a = vertices[f.loop[0]];
    for (let i = 1; i + 1 < f.loop.length; i++) {
      total += dot(a, cross(vertices[f.loop[i]], vertices[f.loop[i + 1]])) / 6;
    }
  }
  return total;
}

const bare = (m: Merged): ShellFace[] => m.faces.map((f) => ({ loop: [...f.loop] }));

describe("⚠⚠ the degenerate locus, derived from the control net", () => {
  it("⚠⚠⚠ reads a sphere's two poles EXACTLY, as domain bounds and as points", () => {
    const s = sphere(5);
    const d = surfaceDomain(s);
    const found = degenerateBounds(s);
    expect(found).toHaveLength(2);
    expect(found.map((b) => b.along)).toEqual(["v", "v"]);
    // ⚠ The bound values are `surfaceDomain`'s own, so a caller may use `===`
    // on them — which is the whole reason this exists, since `trimLoops.ts`
    // decides which side of the rectangle a curve ends on by exact equality.
    expect(found[0].at).toBe(d.v[0]);
    expect(found[1].at).toBe(d.v[1]);
    expect(found.map((b) => b.point)).toEqual([
      { x: 0, y: 0, z: -5 },
      { x: 0, y: 0, z: 5 },
    ]);

    /**
     * ⚠⚠ **The claim the derivation makes, measured.** "The iso-line collapses"
     * means `S(u, at)` is the same point for every `u`, and it is — bit for bit,
     * not to a tolerance. If this ever stops holding, the exactness the whole
     * route depends on has gone and the `===` above is the next thing to fail.
     */
    for (const b of found) {
      for (const u of [0, 0.5, 1, 1.7, 2, 3, 4]) {
        expect(surfacePointAt(s, u, b.at), `u=${u}`).toEqual(b.point);
      }
    }
    // ⚠ Vacuity for that: an iso-line one step away is NOT constant in `u`, so
    // the equality above is a property of the bound rather than of the sphere.
    expect(surfacePointAt(s, 0, 0.01)).not.toEqual(surfacePointAt(s, 1, 0.01));
  });

  it("⚠⚠ and reports NOTHING where a bound is a rim, a seam, or an interior apex", () => {
    // Two real rims in `v`, and a seam in `u` where the bounds coincide — a
    // seam is two parameters for one locus, a pole is one point for a whole
    // line, and confusing them is what this distinguishes.
    expect(degenerateBounds(cylinderZ(3, -6, 6))).toEqual([]);
    expect(degenerateBounds(planeZ(0))).toEqual([]);
    /**
     * ⚠⚠⚠ **`cone45` has a genuine degeneracy and it is deliberately not
     * reported**, because it sits at `v = 1`, in the MIDDLE of the domain. An
     * interior collapse is a branch point of whatever crosses it and it is not a
     * place a trim loop may end; `trimLoops.ts` needs the rectangle. This is the
     * stated limit, asserted so that widening it later is a visible change.
     */
    expect(degenerateBounds(cone45(9))).toEqual([]);
    const jet = surfaceJetAt(cone45(9), 1, 1);
    expect(Math.hypot(jet.du.x, jet.du.y, jet.du.z), "the apex really is degenerate").toBe(0);
  });

  /**
   * ⚠⚠⚠ **A constant end ROW is not a constant end LINE unless the bound is
   * isolated, and here is the surface where the difference bites.**
   *
   * `degenerateBounds` requires the knot multiplicity at the bound to be
   * `degree + 1` before it reads the row, because only then does that row carry
   * the whole iso-line on its own. On a UNIFORM knot vector the bound sits
   * inside a span where several columns blend, so a constant first column does
   * not make `S(u, vLo)` constant — it makes it *half* of something that varies.
   *
   * ⚠ Every other fixture in this repository is clamped, so nothing else can
   * witness the check. Built here rather than assumed: mutating the
   * multiplicity test away survives the entire nurbs suite without it.
   */
  it("⚠⚠⚠ refuses to call a constant end row a pole when the bound is not isolated", () => {
    const P = v3(0, 0, 0);
    const built = nurbsSurface(
      {
        degreeU: 2,
        degreeV: 2,
        // ⚠ Column 0 is constant; columns 1 and 2 are not. A reader that looked
        // only at the row would call `v = vLo` a pole.
        controls: [0, 1, 2].map((i) => [P, v3(i, 0, 1), v3(i, 0, 2)]),
        // ⚠ UNIFORM, not clamped: `knots[0..degree]` are 0, 1, 2 — three
        // different numbers — so the domain's low bound is an ordinary knot.
        knotsU: [0, 1, 2, 3, 4, 5],
        knotsV: [0, 1, 2, 3, 4, 5],
      },
      tol(),
    );
    expect(built.ok ? "" : built.refusal.key).toBe("");
    if (!built.ok) return;
    const s = built.value;
    const d = surfaceDomain(s);
    expect(d.v[0], "the low bound is an interior knot of a uniform vector").toBe(2);

    /**
     * ⚠⚠ The vacuity that makes this a test rather than a shape: the iso-line
     * at that bound really does VARY with `u`, so calling it a pole would be
     * wrong rather than merely unproven.
     */
    const along = [0, 0.25, 0.5, 0.75, 1].map((f) => surfacePointAt(s, d.u[0] + (d.u[1] - d.u[0]) * f, d.v[0]));
    expect(along[0]).not.toEqual(along[4]);
    // ⚠ Measured 0.5 across the domain, a quarter of the net's own x extent —
    // asserted at 0.4 so the claim is "substantially", not "by an ulp". ⚠ The
    // first draft asked for `> 0.5` against a measured exactly 0.5 and went red;
    // the test was wrong, not the fixture.
    expect(Math.abs(along[4].x - along[0].x)).toBeGreaterThan(0.4);
    // ⚠ And the row it would have read IS constant, so nothing else explains
    // the answer below.
    expect(s.controls.every((row) => row[0].x === P.x && row[0].y === P.y && row[0].z === P.z)).toBe(true);

    expect(degenerateBounds(s)).toEqual([]);
  });
});

describe("⚠⚠⚠ a pole-to-pole cut ENDS on the pole", () => {
  /**
   * ⚠⚠⚠ **The blocker `closedShell.test.ts` pinned, re-measured. It is zero.**
   *
   * The shortfall was 2.35e-2, 7.71e-3, 3.71e-3, 7.92e-4 at these four
   * tolerances — converging on zero and never arriving, which is the shape that
   * makes a proximity fix so tempting and so wrong. It is now exactly 0 at every
   * one of them, because the end is the domain bound rather than a number the
   * refiner reached.
   */
  it("⚠⚠⚠ the shortfall is EXACTLY zero at four tolerances, not merely small", () => {
    const seen: string[] = [];
    for (const tess of [1e-2, 1e-3, 1e-4, 1e-5]) {
      const tt = tol(1e-11, tess);
      const sph = sphere(5, 0, tt);
      const cut = plane([0, 0, 0], [1, 0, 0], [0, 0, 1], 12, tt);
      const seed = crossingNear(sph, cut, { u1: 2, v1: 1, u2: 0.5, v2: 0.5 }, tt);
      expect(seed.ok).toBe(true);
      if (!seed.ok) return;
      const curve = traceCrossing(sph, cut, seed.value, tt, 400_000);
      expect(curve.ok).toBe(true);
      if (!curve.ok) return;
      const pts = curve.value.points;
      const d = surfaceDomain(sph);
      // ⚠ `toBe`, not `toBeCloseTo`. The whole route is that these are the
      // domain's own numbers; a near miss here is the defect returning.
      expect(pts[0].v1, `τ=${tess}`).toBe(d.v[0]);
      expect(pts[pts.length - 1].v1, `τ=${tess}`).toBe(d.v[1]);
      expect(curve.value.stoppedBecause).toEqual({ first: "degenerateBound", last: "degenerateBound" });
      // ⚠ Reach is zero because the end is exact, and `closed` is false because
      // the two ends are two different poles of the same sphere.
      expect(curve.value.reach).toEqual({ first: 0, last: 0 });
      expect(curve.value.closed).toBe(false);
      seen.push(`τ=${tess}: n=${pts.length}`);
    }
    // ⚠ Vacuity: four tolerances measured, not a loop that skipped them all.
    expect(seen, seen.join(" | ")).toHaveLength(4);
  }, 60_000);

  /**
   * ⚠⚠ **And the consequence, which is the thing that was actually blocked.**
   *
   * `trimLoopsFromCurve` used to refuse `parameterOutsideDomain`. It now divides
   * the rectangle, and the two parameter areas must sum to it EXACTLY — the
   * invariant `trimLoops.ts` names as the test it is really written against.
   */
  it("⚠⚠⚠ divides the domain in two, and the parts sum to the whole rectangle", () => {
    const tt = t(1e-3);
    const sph = sphere(5, 0, tt);
    const cut = plane([0, 0, 0], [1, 0, 0], [0, 0, 1], 12, tt);
    const seed = crossingNear(sph, cut, { u1: 2, v1: 1, u2: 0.5, v2: 0.5 }, tt);
    expect(seed.ok).toBe(true);
    if (!seed.ok) return;
    const curve = traceCrossing(sph, cut, seed.value, tt, 400_000);
    expect(curve.ok).toBe(true);
    if (!curve.ok) return;
    const loops = trimLoopsFromCurve(sph, curve.value.points.map((p) => v2(p.u1, p.v1)), tt);
    expect(loops.ok ? "" : loops.refusal.key).toBe("");
    if (!loops.ok) return;
    const d = surfaceDomain(sph);
    const rectangle = (d.u[1] - d.u[0]) * (d.v[1] - d.v[0]);
    expect(loops.value.areas[0] + loops.value.areas[1]).toBe(rectangle);
    // ⚠ And it is a genuine division rather than one region and a sliver: the
    // cut runs down the meridian `u = 2`, so both halves are half the domain.
    expect(loops.value.areas).toEqual([rectangle / 2, rectangle / 2]);
  }, 60_000);
});

describe("⚠⚠⚠ a CLOSED shell from a cut sphere", () => {
  it("⚠⚠⚠ two trimmed halves, no caps: euler 2, genus 0, volume from below", () => {
    const merged = merge(cutAndMesh(4e-2));
    const faces = bare(merged);

    /**
     * ⚠⚠ The mesh measured BEFORE `shell()` sees it, because "it closed" is only
     * news if what closed was a manifold surface with no open edge at all. The
     * sphere needs no caps, so a single missing triangle would show here.
     */
    const parity = parityOf(faces);
    expect(parity.nonManifold, "no edge may be used three times").toBe(0);
    expect(parity.disagreeing, "no two triangles may walk an edge the same way").toBe(0);
    expect(parity.open, "a cut sphere has no rim — both halves close on each other").toBe(0);
    expect(parity.interior, "and it must be a large surface, not four triangles").toBeGreaterThan(10_000);

    /**
     * ⚠⚠⚠ **The two halves share the poles as ONE VERTEX EACH, by construction.**
     *
     * This is the payoff of terminating structurally rather than snapping. Both
     * regions' trim loops run along `v = 0` and `v = 2`, both evaluate the same
     * surface there, and `surfacePointAt` returns the identical point for every
     * `u` — so the merge by EXACT position finds them already equal. A snapped
     * end would have produced two poles a tolerance apart and a cracked shell.
     */
    for (const z of [-5, 5]) {
      const poles = merged.vertices.filter((p) => p.x === 0 && p.y === 0 && p.z === z);
      expect(poles, `exactly one vertex at (0,0,${z})`).toHaveLength(1);
      const index = merged.vertices.findIndex((p) => p.x === 0 && p.y === 0 && p.z === z);
      const touching = merged.faces.filter((f) => f.loop.includes(index));
      expect(touching.length, `the pole at z=${z} carries a fan`).toBeGreaterThan(4);
      // ⚠ And the fan is fed from BOTH regions, which is what "shared" means.
      expect(new Set(touching.map((f) => f.which)).size).toBe(2);
    }

    /**
     * ⚠⚠ Collapsed triangles: exactly four, and the number is asserted rather
     * than tolerated. Each region's trim loop runs along each pole's collapsed
     * edge, and the mesher samples that edge at its two ends only — the sagitta
     * along it is zero, because it is one point — so each region contributes one
     * zero-area triangle per pole. Two poles × two regions = 4. A larger number
     * would mean the pole edge is being sampled as though it had extent.
     */
    expect(merged.collapsed).toBe(4);

    const s = shell(merged.vertices, faces);
    expect(s.ok ? "" : s.refusal.key).toBe("");
    if (!s.ok) return;

    expect(s.value.euler).toBe(2);
    expect(s.value.genus).toBe(0);
    expect(s.value.unreferenced).toBe(0);
    // ⚠ `euler` must be the ARITHMETIC of the counts reported beside it.
    const V = merged.vertices.length - s.value.unreferenced;
    expect(s.value.euler).toBe(V - s.value.edgeCount + s.value.faces.length);
    expect(s.value.faces.length).toBeGreaterThan(10_000);

    /**
     * ⚠⚠⚠ **The SIGNED check.** A shell wound inside out passes every count
     * above and returns a negated volume; an inscribed mesh of a convex solid
     * can only UNDER-measure, so a ratio above one is a defect rather than a
     * rounding.
     */
    const volume = shellVolume(s.value);
    expect(volume, "a positive volume means the faces wind outward").toBeGreaterThan(0);
    expect(volume, "an inscribed shell may not exceed the ball").toBeLessThan(BALL);
    /**
     * ⚠⚠ 0.98995, re-pinned from 0.99 on 2026-09-24 when B-spline triangles
     * began to be measured to the NEAREST surface point. It was 0.99194 on
     * 19,282 triangles whose two faces were REPORTED at 0.9994τ and found at
     * 0.960τ and 0.964τ by an exact check (`|5 − |p||` at 45 points of every
     * triangle): the rational sphere's interpolated parameter slips along the
     * surface, and the old figure read that as distance. Now 18,198 triangles,
     * reported 1.0τ and found at 0.9991τ and 0.9990τ, never above the report.
     * ⚠ The floor tolerance alone guarantees, `1 − τ·SKIN/BALL`, is 0.976.
     */
    expect(volume / BALL, `${volume.toFixed(4)} against ${BALL.toFixed(4)}`).toBeGreaterThan(0.9895);
    expect(shellArea(s.value)).toBeLessThan(SKIN);
    expect(shellArea(s.value) / SKIN).toBeGreaterThan(0.99);
  }, 120_000);

  /**
   * ⚠⚠ Swept, because `euler = 2` at one tolerance says nothing about the
   * geometry and a volume at one tolerance says nothing about convergence.
   *
   * ⚠ Measured alone on this machine: 1.3 s, 2.9 s, 8.7 s, and the first is
   * already paid for by the test above.
   */
  it("⚠⚠ the volume converges on the ball FROM BELOW while euler stays 2", () => {
    const seen: string[] = [];
    let last = 0;
    for (const tess of [4e-2, 8e-3, 2e-3]) {
      const merged = merge(cutAndMesh(tess));
      const faces = bare(merged);
      expect(parityOf(faces).open, `τ=${tess} must close without caps`).toBe(0);
      const s = shell(merged.vertices, faces);
      expect(s.ok ? "" : s.refusal.key).toBe("");
      if (!s.ok) return;
      const ratio = shellVolume(s.value) / BALL;
      seen.push(`τ=${tess}: euler=${s.value.euler} vol/exact=${ratio.toFixed(6)}`);
      expect(s.value.euler, `τ=${tess}`).toBe(2);
      expect(s.value.genus, `τ=${tess}`).toBe(0);
      expect(ratio, `τ=${tess} over-measures the ball`).toBeLessThan(1);
      expect(ratio, `τ=${tess} must improve on ${last}`).toBeGreaterThan(last);
      last = ratio;
    }
    // ⚠ Vacuity: three tolerances measured, not a loop that skipped them all.
    expect(seen, seen.join(" | ")).toHaveLength(3);
    // ⚠ And it must get CLOSE, not merely improve: 0.991925 → 0.998283 → 0.999589.
    expect(last).toBeGreaterThan(0.9995);
  }, 120_000);

  /**
   * ⚠⚠⚠ **One reversed triangle: the area does not move, and `shell()` refuses.**
   *
   * Every area measure in this tier is `|u × v| / 2`, which is blind to
   * orientation. The signed volume is not, and neither is `shell()`. Repeated
   * here on the sphere rather than inherited from the cone, because a shell with
   * no caps closes by a different mechanism and the invariant has to hold for
   * this one too.
   */
  it("⚠⚠⚠ a single reversed triangle: identical area, and shell() refuses", () => {
    const merged = merge(cutAndMesh(4e-2));
    const faces = bare(merged);
    const flipped = faces.map((f, i) =>
      i === 0 ? { loop: [f.loop[0], f.loop[2], f.loop[1]] } : { loop: [...f.loop] },
    );
    // ⚠ The instrument that cannot see it, run first so the claim is measured.
    expect(fanArea(merged.vertices, flipped)).toBe(fanArea(merged.vertices, faces));
    // ⚠ And the one that can.
    expect(fanVolume(merged.vertices, flipped)).not.toBe(fanVolume(merged.vertices, faces));

    const s = shell(merged.vertices, flipped);
    expect(s.ok).toBe(false);
    if (s.ok) return;
    expect(s.refusal.key).toBe("geometry.refuse.shellFacesDisagree");
  }, 120_000);

  /**
   * ⚠⚠ **One half alone is a hemisphere, and it is OPEN.** Without this, a
   * `euler = 2` above could be a single half that happened to close on itself,
   * and the claim "the two halves meet" would be untested.
   */
  it("⚠⚠ either half on its own is open along the whole section", () => {
    const regions = cutAndMesh(4e-2);
    for (const r of regions) {
      const merged = merge([r]);
      const parity = parityOf(bare(merged));
      expect(parity.open, `half ${r.which} must have a rim`).toBeGreaterThan(50);
      const s = shell(merged.vertices, bare(merged));
      expect(s.ok).toBe(false);
      if (s.ok) return;
      expect(s.refusal.key).toBe("geometry.refuse.shellEdgeNotShared");
    }
  }, 120_000);
});

/**
 * ⚠⚠⚠ **A CLOSED shell from a sphere cut by an ARBITRARY plane.**
 *
 * `closedShell.test.ts` recorded that route (a) had two blockers and that only
 * one of them was a pole. The other read: *"a plane cut off the axis is a
 * CLOSED curve, which is a hole rather than a cut."* It is retired, in that
 * file, with the parameter areas that retire it: a circle of latitude divides
 * the sphere's `4 × 2` domain into parts summing to exactly 8.
 *
 * ⚠⚠ The cut arrives usable because `traceCrossing` stopped deleting one of its
 * two ends. It arrives MESHABLE because a second
 * thing was fixed afterwards, and it is worth stating because it is not where
 * anyone would look:
 *
 * ⚠⚠⚠ **A region that encloses a seam walks BOTH sides of it, and the two walks
 * disagreed in their last bits.** The cap above `z = 2` is bounded by the cut,
 * by `u = uLo` from the cut up to the pole, and by `u = uHi` back down — the
 * same `v` interval, traversed in OPPOSITE directions. `trimmedMesh`'s
 * `edgePointAt` interpolates `from + (to − from) × s`, and for `a → 0` against
 * `0 → a` at the mirrored fraction that is `a − a·s` against `a·(1 − s)`, which
 * are **not the same double**: measured over 65 dyadic fractions, 43 agree and
 * **22 differ by one ulp**. The surface itself is blameless — `S(uLo, v)` and
 * `S(uHi, v)` are bit-identical at **201 of 201** parameters — so the crack was
 * entirely in which `v` each side asked for.
 *
 * ⚠ Unwelded, that was **32 open edges at τ = 8e-3 and 70 at τ = 2e-3** (worse
 * with refinement, because there are more samples to disagree about) and
 * `shell()` refusing `shellEdgeNotShared`. It was `trimmedMesh.ts`'s own *"two
 * numbers poison every vertex on the edge"*, arriving inside ONE face.
 *
 * ⚠⚠ **`trimmedMesh` now welds a face to its own seam**, asking `seamsOf` which
 * of its bounds are one locus and handing one side's samples to the other —
 * the machinery `outerEdgeSamples` and `reversedSamples` were built for between
 * two DIFFERENT faces. **This file therefore does nothing about it**, and that
 * is the point: a caller cannot be expected to know that its own outline
 * touches a seam twice, so the cut below is handed over exactly as the
 * pole-to-pole cut is. The mechanism has its own fixtures in `weld.test.ts`;
 * what is measured here is the CONSEQUENCE, a closed shell.
 */
describe("⚠⚠⚠ a CLOSED shell from a sphere cut by an ARBITRARY plane", () => {
  /**
   * Cut the sphere with any plane and mesh both regions.
   *
   * ⚠⚠ **Nothing here welds anything, deliberately.** An earlier version took a
   * `weld` flag and paired each region's two seam edges by hand, because
   * `trimmedMesh` did not yet do it. It does, so the argument is gone: a
   * caller that kept doing the weld itself would be exercising its own
   * arithmetic rather than the mesher's, and would go on passing if the
   * mesher's stopped working.
   */
  const cutAndMeshPlane = (
    cutter: ReturnType<typeof planeZ>,
    seed: { u1: number; v1: number; u2: number; v2: number },
    tess: number,
  ): { readonly regions: readonly Region[]; readonly areas: readonly [number, number] } => {
    const tt = t(tess);
    const sph = sphere(5, 0, tt);
    const start = crossingNear(sph, cutter, seed, tt);
    if (!start.ok) throw new Error(`seed: ${start.refusal.key}`);
    const curve = traceCrossing(sph, cutter, start.value, tt, 400_000);
    if (!curve.ok) throw new Error(`trace: ${curve.refusal.key}`);
    /**
     * ⚠⚠ **Handed over UNCHANGED, exactly as the pole-to-pole cut is.** Nothing
     * is appended and nothing is moved: the ends are on the seam's two bounds
     * because the tracer declined to delete one of them.
     */
    const loops = trimLoopsFromCurve(sph, curve.value.points.map((p) => v2(p.u1, p.v1)), tt);
    if (!loops.ok) throw new Error(`trimLoops: ${loops.refusal.key}`);
    const regions = loops.value.loops.map((loop, which) => {
      const trim = trimmedSurface(sph, { outer: loop, holes: [] }, tt);
      if (!trim.ok) throw new Error(`trim ${which}: ${trim.refusal.key}`);
      const m = trimmedMesh(trim.value, tt);
      if (!m.ok) throw new Error(`mesh ${which}: ${m.refusal.key}`);
      /**
       * ⚠⚠ `trimmedMesh` began reporting whether it MET the tolerance while
       * this file was being written in another worktree, and the two landed
       * together. Throwing rather than unwrapping quietly, because every claim
       * below is a convergence claim: a budget-limited mesh would make the
       * volume ratio stop improving for a reason that has nothing to do with
       * seams, which is exactly the trap that motivated the union.
       */
      if (!m.value.met) {
        throw new Error(
          `mesh ${which}: fell short — ${m.value.stoppedBecause}, ` +
            `worst ${m.value.worstDeviation} against ${m.value.asked}`,
        );
      }
      return { mesh: m.value.mesh, which };
    });
    return { regions, areas: [loops.value.areas[0], loops.value.areas[1]] };
  };

  /** The plane `z = 1 + x/2` — neither through the axis nor a level. */
  const TILTED = () => plane([0, 0, 1], [2, 0, 1], [0, 1, 0], 24, t());

  /**
   * ⚠⚠⚠ **The done-when: a sphere cut OFF its polar axis reaches `shell()`.**
   *
   * Two cuts, because one would not distinguish a level from an arbitrary
   * plane: a circle of latitude at `z = 2`, and a TILTED plane whose section is
   * a circle in no coordinate plane at all. Both divide the domain into parts
   * summing to the rectangle, and both close with no cap of any kind — the two
   * regions of a cut sphere are already a closed surface between them.
   */
  it("⚠⚠⚠ a latitude cut and a TILTED cut both close: euler 2, genus 0, no caps", () => {
    const seen: string[] = [];
    const cases = [
      ["latitude z=2", planeZ(2, t()), { u1: 0.2, v1: 1.2716767225721626, u2: 0.5, v2: 0.5 }],
      ["tilted z=1+x/2", TILTED(), { u1: 0.2, v1: 1.1, u2: 0.5, v2: 0.5 }],
    ] as const;
    for (const [name, cutter, seed] of cases) {
      const cut = cutAndMeshPlane(cutter, seed, 8e-3);
      // ⚠ The EXACT invariant first: the domain is divided, not merely trimmed.
      expect(cut.areas[0] + cut.areas[1], name).toBeCloseTo(8, 9);
      expect(Math.min(...cut.areas), `${name}: both halves must be real`).toBeGreaterThan(1);

      const merged = merge(cut.regions);
      const faces = bare(merged);
      const parity = parityOf(faces);
      expect(parity.nonManifold, `${name}: no edge used three times`).toBe(0);
      expect(parity.disagreeing, `${name}: no two triangles walk an edge the same way`).toBe(0);
      expect(parity.open, `${name}: a cut sphere has no rim`).toBe(0);
      expect(parity.interior, `${name}: and it must be a real surface`).toBeGreaterThan(10_000);

      /**
       * ⚠⚠ **Each region carries exactly ONE pole, which is the asymmetry a
       * latitude cut has and the pole-to-pole cut does not.** The cut sphere's
       * two halves each close over one pole, so there is one collapsed triangle
       * per region rather than the axial cut's two.
       */
      expect(merged.collapsed, `${name}`).toBe(2);
      for (const z of [-5, 5]) {
        const poles = merged.vertices.filter((p) => p.x === 0 && p.y === 0 && p.z === z);
        expect(poles, `${name}: exactly one vertex at (0,0,${z})`).toHaveLength(1);
      }

      const s = shell(merged.vertices, faces);
      expect(s.ok ? "" : s.refusal.key, name).toBe("");
      if (!s.ok) return;
      expect(s.value.euler, name).toBe(2);
      expect(s.value.genus, name).toBe(0);
      expect(s.value.unreferenced, name).toBe(0);
      // ⚠ `euler` must be the ARITHMETIC of the counts reported beside it.
      const V = merged.vertices.length - s.value.unreferenced;
      expect(s.value.euler, name).toBe(V - s.value.edgeCount + s.value.faces.length);

      /**
       * ⚠⚠⚠ **The SIGNED check, and the only one-sided claim available here.**
       * A shell wound inside out passes every count above and returns a negated
       * volume. Every vertex is ON the sphere — measured 2.7e-15 at worst — so
       * the enclosed volume may only UNDER-measure the ball, and a ratio above
       * one is a defect rather than a rounding.
       *
       * ⚠ **AREA is deliberately NOT asserted one-sided here, unlike the
       * pole-to-pole test.** An inscribed triangulation may exceed the smooth
       * area when it is anisotropic enough — the Schwarz lantern — and these
       * regions are, near the pole they each wrap right around. Measured
       * 313.979789 for the latitude cut and **314.429825** for `z = −3`,
       * against 314.159265. Asserting `< SKIN` here would have been a claim
       * this fixture cannot support.
       */
      const volume = shellVolume(s.value);
      expect(volume, `${name}: a positive volume means the faces wind outward`).toBeGreaterThan(0);
      expect(volume, `${name}: an inscribed shell may not exceed the ball`).toBeLessThan(BALL);
      expect(volume / BALL, `${name}: ${volume.toFixed(4)} against ${BALL.toFixed(4)}`).toBeGreaterThan(0.99);
      seen.push(`${name}: euler=${s.value.euler} vol/exact=${(volume / BALL).toFixed(8)}`);
    }
    // ⚠ Vacuity: two cuts measured, not a loop that skipped them both.
    expect(seen, seen.join(" | ")).toHaveLength(2);
  }, 180_000);

  /**
   * ⚠⚠ **And it converges, because `euler = 2` at one tolerance says nothing.**
   */
  it("⚠⚠ the volume converges on the ball FROM BELOW while euler stays 2", () => {
    const seen: string[] = [];
    let last = 0;
    for (const tess of [8e-3, 2e-3]) {
      const cut = cutAndMeshPlane(
        planeZ(2, t(tess)),
        { u1: 0.2, v1: 1.2716767225721626, u2: 0.5, v2: 0.5 },
        tess,
      );
      const merged = merge(cut.regions);
      const faces = bare(merged);
      expect(parityOf(faces).open, `τ=${tess} must close without caps`).toBe(0);
      const s = shell(merged.vertices, faces);
      expect(s.ok ? "" : s.refusal.key).toBe("");
      if (!s.ok) return;
      const ratio = shellVolume(s.value) / BALL;
      seen.push(`τ=${tess}: euler=${s.value.euler} vol/exact=${ratio.toFixed(6)}`);
      expect(s.value.euler, `τ=${tess}`).toBe(2);
      expect(s.value.genus, `τ=${tess}`).toBe(0);
      expect(ratio, `τ=${tess} over-measures the ball`).toBeLessThan(1);
      expect(ratio, `τ=${tess} must improve on ${last}`).toBeGreaterThan(last);
      last = ratio;
    }
    // ⚠ Vacuity: two tolerances measured, not a loop that skipped them both.
    expect(seen, seen.join(" | ")).toHaveLength(2);
    // ⚠ And it must get CLOSE, not merely improve: 0.998336 → 0.999592.
    expect(last).toBeGreaterThan(0.9995);
  }, 180_000);

  /**
   * ⚠⚠⚠ **This test used to pin the CRACK. It now pins its absence, and the
   * history is the point.**
   *
   * It was written as *"WITHOUT the seam weld the same cut cracks, and refining
   * makes it worse"* — and it was right: a face enclosing a seam walks both
   * sides, and `edgePointAt` computes `a − a·s` on one against `a·(1 − s)` at
   * the mirrored fraction on the other, so **22 of 65 dyadic fractions differed
   * by one ulp**. That gave **32 open edges at τ=8e-3 and 70 at 2e-3 — worse
   * with refinement**, because a finer walk has more fractions to disagree
   * about. The caller in this file welded the two edges by hand and the pin
   * recorded what happened when it did not.
   *
   * ⚠⚠ `trimmedMesh` now does it itself, so the "without" case no longer
   * exists to be measured from outside — a caller cannot decline a weld it does
   * not know about. **The pin went red the hour the defect was fixed, which is
   * a pin doing its job**, and re-pointing it rather than deleting it keeps the
   * measurement that justified the fix attached to the thing it fixed.
   *
   * ⚠⚠⚠ And the flag it used to take is gone too, which is the second half of
   * the same move: while this file still welded by hand, `weld: true` fed
   * `trimmedMesh` a caller entry IDENTICAL to the one it computes for itself,
   * so a mutant overwriting the caller's map passed — a fixture that could not
   * distinguish. The precedence it was standing in for is measured properly in
   * `weld.test.ts`, with an entry that differs by one ulp.
   *
   * ⚠ What is asserted now is the property, not the absence: the face welds to
   * itself across the seam, and the two regions of a plane cut cover the whole
   * closed sphere, so the count is **zero** at both tolerances rather than
   * merely not growing. The assertion below says why that distinction cost a
   * green run.
   */
  it("⚠⚠⚠ a face enclosing a seam welds to ITSELF, and refining does not crack it", () => {
    const counts: number[] = [];
    for (const tess of [8e-3, 2e-3]) {
      const cut = cutAndMeshPlane(
        planeZ(2, t(tess)),
        { u1: 0.2, v1: 1.2716767225721626, u2: 0.5, v2: 0.5 },
        tess,
      );
      // ⚠ The division itself was never affected — this was a MESHING crack,
      // and the parameter areas are the vacuity guard saying so.
      expect(cut.areas[0] + cut.areas[1], `τ=${tess}`).toBeCloseTo(8, 9);
      const merged = merge(cut.regions);
      const faces = bare(merged);
      const parity = parityOf(faces);
      expect(parity.disagreeing, `τ=${tess}`).toBe(0);
      expect(parity.nonManifold, `τ=${tess}`).toBe(0);
      counts.push(parity.open);
    }
    // ⚠ Vacuity: two tolerances measured, or the comparison below is empty.
    expect(counts, counts.join(" | ")).toHaveLength(2);
    /**
     * ⚠⚠⚠ **EXACTLY ZERO, and the first version of this assertion was vacuous.**
     *
     * The two regions of a plane cut together cover the whole closed sphere, so
     * there is no real boundary anywhere — every open edge is a crack. Measured:
     * **0 and 0** with the weld, **32 and 70** without it.
     *
     * ⚠ This was first written as "the count must not grow with refinement",
     * `counts[1] <= counts[0] * 3`. That is satisfied by 32 → 70, which is the
     * defect — so disabling the weld entirely left the test green. Caught by
     * mutating the weld away and getting a pass. **A property stated loosely
     * enough to be safe is often loose enough to admit the thing it guards
     * against**, and the cure was to measure what the fixed code actually does
     * rather than to reason about what it should roughly do.
     */
    expect(counts[0], `τ=8e-3 open edges (32 before the weld)`).toBe(0);
    expect(counts[1], `τ=2e-3 open edges (70 before the weld)`).toBe(0);
  }, 180_000);

  /**
   * ⚠⚠⚠ **The surface is not at fault, and that is what makes the weld exact
   * rather than a repair.** If `S(uLo, v)` and `S(uHi, v)` merely agreed within
   * a tolerance, adopting one side's points for the other would MOVE them. They
   * agree bit for bit, at every parameter tried.
   */
  it("⚠⚠⚠ S(uLo, v) === S(uHi, v) at 201 parameters, bit for bit", () => {
    const sph = sphere(5, 0, t());
    // ⚠ Vacuity: the sphere HAS a seam, so the equality below is a property of
    // that seam and not of any two numbers.
    expect(seamsOf(sph)).toEqual([{ along: "u", lo: 0, hi: 4 }]);
    const d = surfaceDomain(sph);
    let exact = 0;
    for (let i = 0; i <= 200; i++) {
      const v = d.v[0] + ((d.v[1] - d.v[0]) * i) / 200;
      const a = surfacePointAt(sph, d.u[0], v);
      const b = surfacePointAt(sph, d.u[1], v);
      if (a.x === b.x && a.y === b.y && a.z === b.z) exact++;
    }
    expect(exact, "every parameter, not most of them").toBe(201);

    /**
     * ⚠⚠ And the arithmetic that cracks anyway, isolated from all geometry:
     * the two walks of one `v` interval in opposite directions. `a − a·s`
     * against `a·(1 − s)` over 65 dyadic fractions.
     */
    const a = 1.2716767225721626;
    let same = 0;
    for (let k = 0; k <= 64; k++) {
      const frac = k / 64;
      if (a + (0 - a) * frac === 0 + (a - 0) * (1 - frac)) same++;
    }
    expect(same, "43 of 65 agree, so 22 do not — and each one is a crack").toBe(43);
  });
});
