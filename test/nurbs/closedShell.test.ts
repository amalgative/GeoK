import { describe, expect, it } from "vitest";

import { cross, dot, sub, v2, type Vec3 } from "../../src/core/vec";
import { crossingNear } from "../../src/nurbs/intersect3";
import { shell, shellArea, shellVolume, type ShellFace } from "../../src/nurbs/shell";
import { seamsOf, surfaceDomain, surfaceJetAt } from "../../src/nurbs/surface";
import { traceCrossing } from "../../src/nurbs/traceCrossing";
import { trimLoopsFromCurve } from "../../src/nurbs/trimLoops";
import { cutAndMesh, merge, type MergedFaces } from "./cutCone";
import { cylinderZ, plane, planeZ, sphere, tol } from "./quadrics";

/**
 * ⚠⚠⚠ **A CLOSED shell, from trimmed NURBS faces — `euler = 2`, `genus = 0`.**
 *
 * `shellAssembly.test.ts` proved the two regions of a cut cone patch mesh
 * crack-free and then recorded the right answer for the wrong-shaped object: a
 * cut cone patch is a TUBE, so `shell()` refuses it as open, and every
 * topological invariant `shell.ts` computes stayed unmeasured because the
 * function returned before computing any of them.
 *
 * This file closes it. The tube's two rims are planar circles, so each is capped
 * with **one planar face whose boundary is the rim polyline itself** — not a
 * fan about a new centre vertex, and not a re-meshed disc. The distinction is
 * the whole reason this works without a tolerance: a cap built from any new
 * geometry would have to be merged with the rim by proximity, and `shell.ts`
 * refuses to make that judgement on the caller's behalf. Reusing the rim's own
 * vertex INDICES makes the sharing exact by construction, which is precisely the
 * "merging is left to a caller who knows what its geometry means" that
 * `shell.ts` asks for.
 *
 * ## ⚠⚠ Route (a), the sphere, was measured and NOT taken — and then WAS
 *
 * The obvious closed surface is a sphere, and it was unreachable through this
 * pipeline for a reason that was not the poles' degeneracy directly. It was
 * recorded below as a test rather than as prose, because a blocker nobody
 * re-measures is a blocker that has already stopped being true once in this
 * directory — `trimRunsAlongSeam` was removed on the strength of a re-measure.
 *
 * ⚠⚠⚠ **And the pin fired, on 2026-09-18.** `traceCrossing` now terminates a
 * march ON a collapsed iso-line, derived exactly from the control net, so the
 * shortfall that shrank and never arrived is exactly zero and the sphere divides
 * and closes: `test/nurbs/sphereShell.test.ts`, `euler = 2`, `genus = 0`, volume
 * converging on `4πr³/3` from below with no caps at all.
 *
 * ⚠⚠⚠ **And the OTHER half of the pin fired on 2026-09-19, which this file had
 * written off as a different problem.** It said an off-axis plane cuts a CLOSED
 * curve, *"which is a hole rather than a cut … nothing about poles touches
 * it"*. The observation was right and the inference was wrong: a circle of
 * latitude divides a sphere, and it looked like a hole only because the seam
 * closure deleted the end that reached the boundary. Retired below, with the
 * areas that retire it.
 *
 * ⚠ What this file measures is unchanged by that. Capping remains the route for
 * an open surface, which a cut cone patch is; the sphere is the route for a
 * closed one.
 */

/** ⚠ Both rims are `v`-bounds of the patch, and both are flat to 1.8e-15. */
const RIM_PLANARITY = 1e-12;

interface Directed {
  forward: number;
  backward: number;
}

/**
 * Every undirected edge of a triangle soup, with the two DIRECTIONS counted
 * separately.
 *
 * ⚠⚠⚠ **Separately, because an unsigned count cannot see a reversed triangle.**
 * `shellAssembly.test.ts` counts uses per undirected edge and would pass
 * unchanged if half this mesh were wound backwards — an edge used twice is an
 * edge used twice. The third test below flips exactly one triangle and shows
 * the area is unmoved while this parity, and `shell()` with it, is not.
 */
function directedParity(faces: readonly { readonly loop: readonly number[] }[]): Map<string, Directed> {
  const par = new Map<string, Directed>();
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
  return par;
}

interface Boundary {
  /** Each cycle as the vertex indices the MESH walks, in the mesh's direction. */
  readonly cycles: readonly (readonly number[])[];
  /** Directed edges used exactly once — the open edges. */
  readonly openEdges: number;
  /** Undirected edges used twice in the SAME direction. Must be zero. */
  readonly disagreeing: number;
  /** Undirected edges used three times or more. Must be zero. */
  readonly nonManifold: number;
  readonly interior: number;
}

/**
 * The open boundary of a merged mesh, chained into cycles.
 *
 * ⚠⚠ **Entirely combinatorial — no position is read.** The rims are found by
 * following the directed open edges, not by testing `z`, so nothing here needs
 * to know where a rim is or how close to it a vertex must be. That matters
 * because the cap built from a cycle must be exactly the cycle's reverse, and a
 * cap assembled from "the vertices near `z = 5`" would be a different set
 * whenever the tolerance that found them changed.
 */
function boundaryOf(faces: readonly { readonly loop: readonly number[] }[]): Boundary {
  const par = directedParity(faces);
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
      // ⚠ `forward` means the single use ran a→b with a < b.
      if (e.forward === 1) next.set(a, b);
      else next.set(b, a);
    }
  }
  /**
   * ⚠ `next` is keyed by the tail, so a vertex with two outgoing open edges
   * silently loses one. That would be a pinched boundary and it is checked by
   * the caller against `openEdges`: the cycles must account for every open edge.
   */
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

/**
 * One planar face per boundary cycle, walking it BACKWARDS.
 *
 * ⚠⚠ Backwards is not a convention, it is the closure condition. The mesh walks
 * each rim edge once in some direction; `shell()` requires the other walk to
 * exist and to run the other way, so the cap's loop is the cycle reversed. A cap
 * that copied the cycle's own order would be accepted by an unsigned parity
 * check and refused by `shell()` as `shellFacesDisagree` — which is the fourth
 * test below.
 */
const capFaces = (cycles: readonly (readonly number[])[]): ShellFace[] =>
  cycles.map((c) => ({ loop: [c[0], ...c.slice(1).reverse()] }));

/** The same fan `shellVolume` uses, but UNSIGNED — the orientation-blind measure. */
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

/** The same fan, SIGNED — three times the enclosed volume's divergence term. */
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

/**
 * The exact volume of the frustum the capped shell approximates.
 *
 * ⚠ `π h (r₀² + r₀r₁ + r₁²) / 3`, with the caps flat at `z = 1` and `z = 5`.
 * The mesh is INSCRIBED — every vertex is on the cone or on a rim, and both
 * caps' polygons are inscribed in their rim circles — so it may only
 * under-measure this. A result above it is a defect, not a rounding.
 */
const FRUSTUM = (Math.PI / 3) * 4 * (1 * 1 + 1 * 5 + 5 * 5);

/** Cut, mesh, merge and cap, at one tessellation tolerance. */
function capped(tess: number): MergedFaces & { readonly boundary: Boundary; readonly faces: ShellFace[] } {
  const { vertices, faces } = merge(cutAndMesh(tess));
  const boundary = boundaryOf(faces);
  return {
    vertices,
    boundary,
    faces: [...faces.map((f) => ({ loop: [...f.loop] })), ...capFaces(boundary.cycles)],
  };
}

describe("⚠⚠⚠ a CLOSED shell from trimmed faces", () => {
  it("⚠⚠⚠ two trimmed faces and two planar caps: euler 2, genus 0", () => {
    const { vertices, boundary, faces } = capped(2e-2);

    /**
     * ⚠⚠ The mesh before capping, measured first — because "it closed" is only
     * news if what was closed was a manifold tube with exactly two rims. A soup
     * with a stray flipped triangle can still be capped into something whose
     * Euler characteristic happens to read 2.
     */
    expect(boundary.nonManifold, "no edge may be used three times").toBe(0);
    expect(boundary.disagreeing, "no two triangles may walk an edge the same way").toBe(0);
    expect(boundary.interior, "the tube must have a large shared interior").toBeGreaterThan(1000);
    expect(boundary.cycles, "a cut cone patch has exactly two rims").toHaveLength(2);
    // ⚠ Vacuity: the cycles must account for EVERY open edge, or a pinched
    // boundary has been silently dropped by the tail-keyed successor map.
    expect(boundary.cycles.reduce((n, c) => n + c.length, 0)).toBe(boundary.openEdges);

    /**
     * ⚠ The two rims are told apart by `z`, which is the only place a position
     * is read at all — and it is a REPORT, not the mechanism. The cap loops were
     * already built from the combinatorial cycles above.
     */
    const rims = boundary.cycles
      .map((c) => ({
        z: vertices[c[0]].z,
        n: c.length,
        flat: Math.max(...c.map((i) => Math.abs(vertices[i].z - vertices[c[0]].z))),
      }))
      .sort((a, b) => a.z - b.z);
    /**
     * ⚠⚠ `z` is NOT exactly 5 on the top rim, and asking for that failed first.
     * `surfacePointAt` at `v = 1` computes `5w/w`, which is `5.000000000000001`
     * for 165 of the 401 parameters sampled and exactly 5 for the other 236.
     * The bottom rim is exact everywhere. So the rim is named by its nominal
     * height and its FLATNESS is the thing measured, which is what the cap
     * actually depends on: `shellVolume` fans a face about its first corner and
     * that is exact only for a planar polygon.
     */
    expect(rims.map((r) => Math.round(r.z))).toEqual([1, 5]);
    expect(rims.map((r) => r.n), "the cut lands on the top rim, so it is sampled twice as finely").toEqual([24, 48]);
    for (const r of rims) {
      expect(Math.abs(r.z - Math.round(r.z))).toBeLessThan(RIM_PLANARITY);
      expect(r.flat, `rim z≈${Math.round(r.z)} is flat to ${r.flat.toExponential(2)}`).toBeLessThan(RIM_PLANARITY);
    }

    const s = shell(vertices, faces);
    expect(s.ok ? "" : s.refusal.key).toBe("");
    if (!s.ok) return;

    /**
     * ⚠⚠⚠ **The numbers this whole tier was for.** `V − E + F = 2`, so
     * `genus = 0` — a ball, not a doughnut and not a sheet.
     */
    expect(s.value.euler).toBe(2);
    expect(s.value.genus).toBe(0);
    // ⚠ Vacuity: `V` is the vertices the FACES reference, and `shell.ts` records
    // a live wrong answer from counting stored ones instead. Nothing here is slack.
    expect(s.value.unreferenced).toBe(0);
    /**
     * ⚠⚠ `euler` must be the ARITHMETIC of the counts it reports beside it, not
     * a number arrived at some other way. **This cannot catch a `euler = 2`
     * written as a constant, and it is not trying to** — the subject here is a
     * genus-0 shell, so the right answer and the constant are the same number.
     * Mutated and measured: `const euler = 2` survives all six tests in this
     * file and is killed by the torus in `shell.test.ts`, which is where a
     * characteristic other than 2 exists to distinguish them.
     */
    const V = vertices.length - s.value.unreferenced;
    expect(s.value.euler).toBe(V - s.value.edgeCount + s.value.faces.length);
    // ⚠ And the shell must be the big one, not two triangles that also give 2.
    expect(s.value.faces.length).toBeGreaterThan(10_000);

    /**
     * ⚠⚠ **The SIGNED check, and it is the one that cannot be faked.** A shell
     * wound inside out passes every count above and returns a negated volume.
     */
    const volume = shellVolume(s.value);
    expect(volume, "a positive volume means the faces wind outward").toBeGreaterThan(0);
    expect(volume, "an inscribed shell may not exceed the frustum").toBeLessThan(FRUSTUM);
    expect(volume / FRUSTUM, `${volume.toFixed(4)} against ${FRUSTUM.toFixed(4)}`).toBeGreaterThan(0.99);
    // ⚠ Lateral area + two caps: π(r₀+r₁)√(h²+(r₁−r₀)²) + π(r₀²+r₁²).
    const exactArea = Math.PI * 6 * Math.hypot(4, 4) + Math.PI * 26;
    expect(shellArea(s.value) / exactArea).toBeGreaterThan(0.99);
    expect(shellArea(s.value)).toBeLessThan(exactArea);
  }, 120_000);

  /**
   * ⚠⚠ Swept, because `euler = 2` at one tolerance is a topological claim that
   * says nothing about the geometry, and a volume at one tolerance says nothing
   * about whether it is converging on anything. Together they do.
   *
   * ⚠ Measured alone on this machine: 2.96 s, 4.40 s, 11.70 s for the three
   * tolerances, and `cutCone.ts` memoises so the first is already paid for by
   * the test above. The 120 s here is ~6× the uncontended 19 s, not a number
   * raised until the red went away.
   */
  it("⚠⚠ the volume converges on the frustum FROM BELOW while euler stays 2", () => {
    const seen: string[] = [];
    let last = 0;
    for (const tess of [2e-2, 4e-3, 1e-3]) {
      const { vertices, faces, boundary } = capped(tess);
      const s = shell(vertices, faces);
      expect(s.ok ? "" : s.refusal.key).toBe("");
      if (!s.ok) return;
      const ratio = shellVolume(s.value) / FRUSTUM;
      seen.push(`τ=${tess}: rim=${boundary.openEdges} euler=${s.value.euler} vol/exact=${ratio.toFixed(6)}`);
      expect(s.value.euler, `τ=${tess}`).toBe(2);
      expect(s.value.genus, `τ=${tess}`).toBe(0);
      /**
       * ⚠⚠ **Strictly below one, and strictly increasing.** An inscribed mesh
       * of a convex solid can only under-measure its volume, so a ratio above
       * one is a defect rather than a rounding — the same one-sided argument
       * `trimmedMesh.ts` uses on area, where it was the tell for a 2.2% error.
       */
      expect(ratio, `τ=${tess} over-measures the frustum`).toBeLessThan(1);
      expect(ratio, `τ=${tess} must improve on ${last}`).toBeGreaterThan(last);
      last = ratio;
    }
    // ⚠ Vacuity: three tolerances measured, not a loop that skipped them all.
    expect(seen, seen.join(" | ")).toHaveLength(3);
    // ⚠ And it must get CLOSE, not merely improve: 0.99759 → 0.99952 → 0.99988.
    expect(last).toBeGreaterThan(0.9995);
  }, 120_000);

  /**
   * ⚠⚠⚠ **One reversed triangle, and the area does not move at all.**
   *
   * Every area measure in this tier is `|u × v| / 2`, which is blind to
   * orientation — a mesh with half its triangles wound backwards has exactly the
   * area of the mesh it came from, and `delaunayFlips` shipped in that state on
   * 2026-09-18 past twelve unit tests and a mutation sweep. The signed volume
   * caught it, and so does `shell()`.
   */
  it("⚠⚠⚠ a single reversed triangle: identical area, and shell() refuses", () => {
    const { vertices, faces } = capped(2e-2);
    const flipped = faces.map((f, i) =>
      i === 0 ? { loop: [f.loop[0], f.loop[2], f.loop[1]] } : { loop: [...f.loop] },
    );

    // ⚠ The instrument that cannot see it, run first so the claim is measured
    // rather than asserted: bit-for-bit the same number.
    expect(fanArea(vertices, flipped)).toBe(fanArea(vertices, faces));
    // ⚠ And the instrument that can. One triangle of ~30,800 moves the volume.
    expect(fanVolume(vertices, flipped)).not.toBe(fanVolume(vertices, faces));

    const s = shell(vertices, flipped);
    expect(s.ok).toBe(false);
    if (s.ok) return;
    expect(s.refusal.key).toBe("geometry.refuse.shellFacesDisagree");

    /**
     * ⚠⚠ And the mutation pointed the other way: a cap that walks its rim in the
     * MESH's direction rather than the reverse is the same defect at the seam
     * the caps exist to close, and it must be caught too. Built by hand here
     * rather than by flipping `capFaces`, so a `capFaces` that silently stopped
     * reversing would still be caught by the first test's `euler`.
     */
    const bare = merge(cutAndMesh(2e-2));
    const boundary = boundaryOf(bare.faces);
    const wrongWay = [
      ...bare.faces.map((f) => ({ loop: [...f.loop] })),
      ...boundary.cycles.map((c) => ({ loop: [...c] })),
    ];
    const w = shell(vertices, wrongWay);
    expect(w.ok).toBe(false);
    if (w.ok) return;
    expect(w.refusal.key).toBe("geometry.refuse.shellFacesDisagree");
  }, 120_000);

  it("⚠⚠ one cap is not enough — the other rim is still named as open", () => {
    const { vertices, faces } = merge(cutAndMesh(2e-2));
    const boundary = boundaryOf(faces);
    for (let only = 0; only < 2; only++) {
      const half = [
        ...faces.map((f) => ({ loop: [...f.loop] })),
        ...capFaces([boundary.cycles[only]]),
      ];
      const s = shell(vertices, half);
      expect(s.ok, `capping rim ${only} alone must not close the shell`).toBe(false);
      if (s.ok) return;
      expect(s.refusal.key).toBe("geometry.refuse.shellEdgeNotShared");
      /**
       * ⚠ Named on the OTHER rim, which is the assertion that says the cap that
       * was applied worked. Without this, a cap that closed nothing would give
       * the same refusal key and pass.
       */
      const named = Number(s.refusal.params?.from ?? NaN);
      expect(boundary.cycles[only].includes(named), `edge ${named} is on the capped rim`).toBe(false);
      expect(boundary.cycles[1 - only].includes(named), `edge ${named} is on the open rim`).toBe(true);
    }
  }, 120_000);
});

/**
 * ⚠⚠⚠ **Route (a), the sphere: pinned, and the pin FIRED.**
 *
 * A sphere is the natural closed shell. It did not reach `shell()`, and the
 * reason was upstream of the poles' degeneracy rather than being it:
 * `trimLoopsFromCurve` divides a patch with a curve whose two ends lie ON the
 * domain rectangle, by EXACT equality — a deliberate choice it defends at
 * length, since a `(u,v)` tolerance is not the caller's modelling tolerance.
 * Neither plane cut of a sphere produced such a curve.
 *
 * ⚠⚠⚠ **One of the two cases was the whole blocker and it is gone.** The
 * pole-to-pole cut stopped short of both `v` bounds by 2.35e-2 → 7.92e-4 as the
 * tessellation tolerance tightened — converging on zero and never arriving,
 * which is exactly the shape that makes a proximity fix tempting. It now ends ON
 * the bound, derived from the control net rather than approached: see
 * `sphereShell.test.ts`, which measures the shortfall as `toBe(0)` and carries
 * the closed shell that follows from it.
 *
 * ⚠⚠⚠ **AND SO IS THE OTHER CASE, 2026-09-19. The claim that used to stand
 * here was WRONG, and it was wrong in its inference rather than in its
 * observation.** It read:
 *
 * > *"A plane cut off the axis is a CLOSED curve, which is a hole rather than a
 * > cut. That is a different problem with a different answer, and nothing about
 * > poles touches it."*
 *
 * The first clause is true — a circle of latitude does close in space, and
 * `traceCrossing` still says so. **The conclusion does not follow.** A circle of
 * latitude DIVIDES a sphere into two discs: in the parameter rectangle it is a
 * line from `u = uLo` to `u = uHi`, which is exactly what `trimLoopsFromCurve`
 * divides a domain with. A curve that is genuinely a hole touches NO domain
 * bound — a drilled hole in a plane does, and this does not.
 *
 * ⚠⚠ It arrived refused only because `points.slice(0, -1)` deleted the end that
 * said so: at a seam the two ends are one point in SPACE and two points in the
 * DOMAIN, so the deletion that is right for a loop in a patch's interior is
 * wrong here. `traceCrossing` now reports that case as `acrossSeam` and keeps
 * both ends; see `src/nurbs/surface.ts`'s `seamsOf`.
 *
 * ⚠ **The measurement that retired it is below rather than in prose**, and the
 * sphere shell an arbitrary plane now builds is in `sphereShell.test.ts` — kept
 * there beside the pole-to-pole one, so there is one producer of those numbers
 * and not two.
 */
describe("⚠⚠⚠ route (a): the sphere reaches shell(), from ANY plane", () => {
  const t = (e = 1e-3) => tol(1e-11, e);

  /**
   * ⚠⚠⚠ **The retraction, measured.** Every assertion here was the opposite
   * assertion a day ago, and the areas are the proof rather than an
   * illustration: the sphere's domain is `4 × 2 = 8`, and the two regions of a
   * latitude cut sum to exactly that at three heights — splitting
   * `4.000000 / 4.000000` at the equator, which is the one case with an
   * arithmetic answer rather than a measured one. **A hole would divide
   * nothing.**
   */
  it("⚠⚠⚠ a plane cut off the axis DIVIDES the domain — it was never a hole", () => {
    const sph = sphere(5, 0, t());
    // ⚠ Vacuity: the sphere HAS a seam, so what follows is a decision taken and
    // not an absence. `seamsOf` returning nothing would pass for the wrong
    // reason at every line below.
    expect(seamsOf(sph)).toEqual([{ along: "u", lo: 0, hi: 4 }]);
    const d = surfaceDomain(sph);
    const rectangle = (d.u[1] - d.u[0]) * (d.v[1] - d.v[0]);
    const seen: string[] = [];
    for (const [h, v1] of [
      [2, 1.2716767225721626],
      [0, 1],
      [-3, 0.6],
    ] as const) {
      const cut = planeZ(h, t());
      const seed = crossingNear(sph, cut, { u1: 0.2, v1, u2: 0.5, v2: 0.5 }, t());
      expect(seed.ok, `z=${h}`).toBe(true);
      if (!seed.ok) return;
      const curve = traceCrossing(sph, cut, seed.value, t(), 400_000);
      expect(curve.ok, `z=${h}`).toBe(true);
      if (!curve.ok) return;
      // ⚠ The trace is fine and always was — a complete circle of latitude —
      // and it still reports closed, because in MODEL space it is.
      expect(curve.value.closed, `z=${h}`).toBe(true);
      expect(curve.value.points.length, `z=${h}`).toBeGreaterThan(100);
      /**
       * ⚠⚠ **And now it also says WHERE it closed.** `acrossSeam` is the fact
       * the old claim was missing: the two ends are the two sides of one seam,
       * so the curve is closed in space and a division in the domain.
       */
      expect(curve.value.acrossSeam, `z=${h}`).toEqual({ s1: { along: "u", lo: 0, hi: 4 }, s2: null });

      const uv = curve.value.points.map((p) => v2(p.u1, p.v1));
      // ⚠ Both ends ON the bound, by `===` — the deleted one is back, and it is
      // the domain's own number rather than one a refiner reached.
      expect(uv[0].x, `z=${h}`).toBe(d.u[1]);
      expect(uv[uv.length - 1].x, `z=${h}`).toBe(d.u[0]);

      const loops = trimLoopsFromCurve(sph, uv, t());
      expect(loops.ok ? "" : loops.refusal.key, `z=${h}`).toBe("");
      if (!loops.ok) return;
      expect(loops.value.areas[0] + loops.value.areas[1], `z=${h}`).toBeCloseTo(rectangle, 9);
      // ⚠ And both halves are real: a "division" giving everything to one side
      // would satisfy the sum above and mean nothing.
      expect(Math.min(...loops.value.areas), `z=${h}`).toBeGreaterThan(2);
      seen.push(`z=${h}: ${loops.value.areas.map((a) => a.toFixed(6)).join(" / ")}`);
    }
    // ⚠ Vacuity: three heights measured, not a loop that skipped them all.
    expect(seen, seen.join(" | ")).toHaveLength(3);
    expect(seen[1]).toBe("z=0: 4.000000 / 4.000000");
  }, 60_000);

  /**
   * ⚠⚠ **The curve that IS a hole, kept so the retraction above is a
   * distinction and not a blanket.** A cylinder drilled through a plane closes
   * in the plane's INTERIOR — the plane has no seam and the curve touches no
   * domain bound — and `trimLoopsFromCurve` still refuses it, by the same key
   * the latitude cut used to be refused by.
   */
  it("⚠⚠ a drilled hole is still a hole, and still refused", () => {
    const pl = plane([0, 0, 0], [1, 0, 0], [0, 1, 0], 12, t());
    const drill = cylinderZ(2, -5, 5, t());
    const seed = crossingNear(pl, drill, { u1: 0.6, v1: 0.5, u2: 0.2, v2: 0.5 }, t());
    expect(seed.ok).toBe(true);
    if (!seed.ok) return;
    const hole = traceCrossing(pl, drill, seed.value, t(), 400_000);
    expect(hole.ok).toBe(true);
    if (!hole.ok) return;
    expect(hole.value.closed, "a drilled hole closes").toBe(true);
    // ⚠ The difference, named: no seam, so nothing straddles one.
    expect(seamsOf(pl)).toEqual([]);
    /**
     * ⚠⚠⚠ **And the CYLINDER's half of the same curve is not a hole at all.**
     * One circle: interior to the plane's domain, and a cut right across the
     * cylinder's seam. `acrossSeam` names the surface for that reason, rather
     * than reporting one answer for a curve that has two.
     */
    expect(hole.value.acrossSeam.s1).toBe(null);
    expect(hole.value.acrossSeam.s2).toEqual({ along: "u", lo: 0, hi: 4 });
    const loops = trimLoopsFromCurve(pl, hole.value.points.map((p) => v2(p.u1, p.v1)), t());
    expect(loops.ok).toBe(false);
    if (loops.ok) return;
    expect(loops.refusal.key).toBe("geometry.refuse.parameterOutsideDomain");

    /**
     * ⚠⚠⚠ **And the SAME curve divides the cylinder, which is the other half
     * of the sentence and the reason `acrossSeam` names a surface.**
     *
     * On the cylinder the circle runs from `u = uLo` to `u = uHi` and cuts the
     * tube in two. Its parameters here are `(u2, v2)` — the second surface's —
     * and they are on the bounds by `===` only because the guard asked the
     * SECOND surface about its seam. A guard that asked only the first would
     * have deleted this end and refused this division, and nothing else in the
     * suite would have noticed.
     */
    const dd = surfaceDomain(drill);
    const onDrill = hole.value.points.map((p) => v2(p.u2, p.v2));
    // ⚠ Both ends bit-true on the two OPPOSITE bounds. ⚠⚠ The order is the
    // march's and not a property of the geometry — the sphere's cuts come back
    // hi-then-lo and this one lo-then-hi — so it is asserted as measured, with
    // the pair checked rather than a direction assumed.
    expect([onDrill[0].x, onDrill[onDrill.length - 1].x]).toEqual([dd.u[0], dd.u[1]]);
    const tube = trimLoopsFromCurve(drill, onDrill, t());
    expect(tube.ok ? "" : tube.refusal.key).toBe("");
    if (!tube.ok) return;
    const rect = (dd.u[1] - dd.u[0]) * (dd.v[1] - dd.v[0]);
    expect(tube.value.areas[0] + tube.value.areas[1]).toBeCloseTo(rect, 9);
    // ⚠ Both halves real: the plane sits at `z = 0` between `z = ±5`, so the
    // circle halves the tube and neither part is a sliver.
    expect(Math.min(...tube.value.areas)).toBeGreaterThan(rect / 4);
  });

  /**
   * ⚠⚠⚠ **The pole-to-pole cut USED to stop short of the domain boundary. It
   * does not any more, and this is what is left of the pin.**
   *
   * `|∂u|` is exactly `0` at a pole and grows linearly away from it, so the
   * marcher's step in `u` diverged as it approached and it stopped at the last
   * parameter it could take. Measured then: the shortfall in `v` halved and
   * halved again as the tessellation tolerance tightened — 2.35e-2 → 7.71e-3 →
   * 3.71e-3 → 7.92e-4 — while `sideOf` needs `v === 0` exactly. **That, not the
   * meshing of the poles, is why route (b) was taken: the cut never divided the
   * domain at all.**
   *
   * ⚠⚠ The cause is unchanged and is still asserted below, because it is a fact
   * about the surface rather than about the marcher. What changed is that the
   * marcher now reads that fact off the control net before it sets out —
   * `degenerateBounds` — and ends ON the locus instead of short of it. The
   * shortfall sweep and the closed shell that follows from it live in
   * `sphereShell.test.ts`; kept THERE rather than restated here, so there is one
   * producer of the number and not two.
   */
  it("⚠⚠⚠ the cause is still exactly what it was: |∂u| vanishes at the pole", () => {
    const sph = sphere(5, 0, t());
    /**
     * ⚠ The `u` derivative vanishes at the pole, so there is no direction for a
     * marcher's step to be taken in — the degeneracy is real and terminating on
     * it did not make it go away.
     */
    const atPole = surfaceJetAt(sph, 2, 0);
    expect(Math.hypot(atPole.du.x, atPole.du.y, atPole.du.z)).toBe(0);
    // ⚠ Vacuity for that: the OTHER derivative is healthy, so the surface is
    // not simply degenerate everywhere at that parameter.
    expect(Math.hypot(atPole.dv.x, atPole.dv.y, atPole.dv.z)).toBeGreaterThan(1);

    /**
     * ⚠⚠ And the consequence that used to follow no longer does. Asserted here
     * rather than merely deleted, so that a regression to stopping short fails
     * the file that recorded the blocker as well as the file that removed it.
     */
    const tt = tol(1e-11, 1e-3);
    const cut = plane([0, 0, 0], [1, 0, 0], [0, 0, 1], 12, tt);
    const seed = crossingNear(sphere(5, 0, tt), cut, { u1: 2, v1: 1, u2: 0.5, v2: 0.5 }, tt);
    expect(seed.ok).toBe(true);
    if (!seed.ok) return;
    const curve = traceCrossing(sphere(5, 0, tt), cut, seed.value, tt, 400_000);
    expect(curve.ok).toBe(true);
    if (!curve.ok) return;
    const pts = curve.value.points;
    expect(pts[0].v1).toBe(0);
    expect(pts[pts.length - 1].v1).toBe(2);
    const loops = trimLoopsFromCurve(sphere(5, 0, tt), pts.map((p) => v2(p.u1, p.v1)), tt);
    expect(loops.ok ? "" : loops.refusal.key).toBe("");
  }, 60_000);
});
