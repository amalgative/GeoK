import { describe, expect, it } from "vitest";

import { v2, v3, type Vec2, type Vec3 } from "../../src/core/vec";
import type { Edge, Loop } from "../../src/area/area";
import {
  nurbsSurface,
  seamsOf,
  surfaceDomain,
  surfacePointAt,
  type NurbsSurface,
} from "../../src/nurbs/surface";
import { trimmedSurface } from "../../src/nurbs/trimmed";
import {
  outerEdgeSamples,
  reversedSamples,
  trimmedMesh,
  type EdgeSamples,
} from "../../src/nurbs/trimmedMesh";
import type { Mesh } from "../../src/mesh/mesh";
import { RING, RING_W, RING_KNOTS, W, sphere, tol } from "./quadrics";

/**
 * ⚠⚠⚠ **Two faces meeting at a patch join, welded EXACTLY rather than within a
 * tolerance.**
 *
 * The target is bit-exactness, and that is a measured claim rather than an
 * aspiration: two cone patches evaluated at the same `u` agree to 0.000e+0, and
 * the shared rim sampled independently from each side with identical walk
 * endpoints agrees on all 257 samples. So when a weld fails it is not
 * arithmetic drift — it is the two sides disagreeing about WHERE to sample.
 */
const t = () => tol(1e-11, 1e-3);

const conePatch = (z0: number, z1: number) => {
  const r = nurbsSurface(
    {
      degreeU: 2,
      degreeV: 1,
      controls: RING.map(([cx, cy]) => [v3(cx * z0, cy * z0, z0), v3(cx * z1, cy * z1, z1)]),
      weights: RING.map((_, i) => [RING_W[i], RING_W[i]]),
      knotsU: RING_KNOTS,
      knotsV: [0, 0, 1, 1],
    },
    t(),
  );
  if (!r.ok) throw new Error("cone patch");
  return r.value;
};

/** A rectangle in `(u, v)`, wound so edge 0 is the `vLo` side and edge 2 the `vHi` side. */
const rect = (u0: number, u1: number, vLo: number, vHi: number): Loop => ({
  edges: [
    { kind: "line", from: v2(u0, vLo), to: v2(u1, vLo) },
    { kind: "line", from: v2(u1, vLo), to: v2(u1, vHi) },
    { kind: "line", from: v2(u1, vHi), to: v2(u0, vHi) },
    { kind: "line", from: v2(u0, vHi), to: v2(u0, vLo) },
  ],
});

/** The next representable double above `x` — how far apart two Newton solves land. */
const ulps = (x: number, n: number): number => {
  const b = new DataView(new ArrayBuffer(8));
  b.setFloat64(0, x);
  let lo = b.getUint32(4);
  let hi = b.getUint32(0);
  for (let i = 0; i < n; i++) {
    if (lo === 0xffffffff) {
      hi += 1;
      lo = 0;
    } else lo += 1;
  }
  b.setUint32(0, hi);
  b.setUint32(4, lo);
  return b.getFloat64(0);
};

const key = (p: { x: number; y: number; z: number }) => `${p.x},${p.y},${p.z}`;
const sharedVertices = (a: Mesh, b: Mesh): number => {
  const sb = new Set(b.positions.map(key));
  let n = 0;
  for (const k of new Set(a.positions.map(key))) if (sb.has(k)) n++;
  return n;
};

describe("⚠⚠⚠ two faces at a patch join", () => {
  const lower = conePatch(1, 5);
  const upper = conePatch(5, 9);
  const dl = surfaceDomain(lower);
  const du = surfaceDomain(upper);

  /**
   * ⚠⚠ The two faces' shared edge runs between points a solve found on each
   * patch SEPARATELY. `adjoiningEdges` is exact to 3.56e-15, which on these
   * magnitudes is a few ulps and not zero — so the upper face's rectangle is
   * built a few ulps across from the lower face's, which is the real situation
   * and not a contrived one. ⚠ Building both from the same literals would make
   * every test below pass with the weld deleted.
   */
  const U0 = dl.u[0] + 0.4 * (dl.u[1] - dl.u[0]);
  const U1 = dl.u[0] + 0.9 * (dl.u[1] - dl.u[0]);
  const lowerFace = () => {
    const r = trimmedSurface(lower, { outer: rect(U0, U1, dl.v[0], dl.v[1]), holes: [] }, t());
    if (!r.ok) throw new Error(`lower: ${r.refusal.key}`);
    return r.value;
  };
  const upperFace = () => {
    const r = trimmedSurface(
      upper,
      { outer: rect(ulps(U0, 3), ulps(U1, 3), du.v[0], du.v[1]), holes: [] },
      t(),
    );
    if (!r.ok) throw new Error(`upper: ${r.refusal.key}`);
    return r.value;
  };

  /** The lower face's join is its `vHi` side, edge 2; the upper face's is its `vLo` side, edge 0. */
  const JOIN_LOWER = 2;
  const JOIN_UPPER = 0;

  /**
   * ⚠ The weld is about which VERTICES the two faces share, so a coarse mesh
   * would still answer the question — but a mesh that stopped early has fewer
   * samples along the join, and "every join sample appears in both" is a count.
   * `met` is therefore required here rather than reported: see `mesh` below.
   */
  const met = (m: ReturnType<typeof trimmedMesh>): Mesh => {
    if (!m.ok) throw new Error(m.refusal.key);
    if (!m.value.met) {
      throw new Error(
        `coarse: ${m.value.worstDeviation} > ${m.value.asked}, stopped on ${m.value.stoppedBecause}`,
      );
    }
    return m.value.mesh;
  };

  const meshOf = (f: ReturnType<typeof lowerFace>, shared?: ReadonlyMap<number, EdgeSamples>) =>
    met(trimmedMesh(f, t(), shared));

  const joinSamples = (): EdgeSamples => {
    const s = outerEdgeSamples(lowerFace(), t());
    if (!s.ok) throw new Error(s.refusal.key);
    return s.value[JOIN_LOWER];
  };

  it("⚠⚠ the control: without the weld the two faces share almost nothing", () => {
    const shared = sharedVertices(meshOf(lowerFace()), meshOf(upperFace()));
    const n = joinSamples().at.length;
    expect(n, "the join edge is sampled at all").toBeGreaterThan(20);
    /**
     * ⚠⚠ This is the defect, stated as a number. The two faces meet along a
     * whole edge and agree on a handful of its points — because their walks
     * start a few ulps apart, not because the surfaces disagree.
     */
    expect(shared, `${shared} of ${n} join samples already agree`).toBeLessThan(n / 2);
  });

  it("⚠⚠⚠ with the weld every vertex on the shared edge is bit-exact", () => {
    const samples = joinSamples();
    const welded = meshOf(upperFace(), new Map([[JOIN_UPPER, reversedSamples(samples)]]));
    const lower = meshOf(lowerFace());
    const shared = sharedVertices(lower, welded);
    /**
     * ⚠ `toBe`, not a tolerance. Every sample the lower face took along the join
     * appears in the upper face's mesh as the SAME double, so the count is the
     * sample count exactly. A near-miss here is a failure, because a near-miss
     * is precisely the crack this exists to close.
     */
    expect(shared, "every join sample must appear in both meshes").toBe(samples.at.length);
  });

  it("⚠ the welded face is still a face: its own edges are unaffected", () => {
    const plain = meshOf(upperFace());
    const welded = meshOf(upperFace(), new Map([[JOIN_UPPER, reversedSamples(joinSamples())]]));
    /**
     * ⚠ The weld replaces one edge's points, so the two meshes must differ —
     * asserting they are equal would pass with the weld deleted. What must hold
     * is that the face is still built: same kind of object, comparable size.
     */
    expect(welded.positions.length).toBeGreaterThan(plain.positions.length / 2);
    expect(welded.triangles.length).toBeGreaterThan(0);
  });

  /**
   * ⚠⚠ The same weld with the shared edge LAST in the loop, which is a different
   * code path: the vertex closing the last edge is ring vertex 0, emitted before
   * the override for it existed, so it can only be fixed by wrapping. ⚠ Added
   * because a mutation that deleted the wrap survived every test above — the
   * join happened to be edge 0 in all of them, and a branch no fixture reaches
   * is a branch no test is watching.
   */
  it("⚠⚠⚠ the wrap: a welded LAST edge closes onto vertex 0", () => {
    /** The same rectangle, rotated so its `vLo` side — the join — is edge 3. */
    const rotated = (u0: number, u1: number, vLo: number, vHi: number): Loop => {
      const e = rect(u0, u1, vLo, vHi).edges;
      return { edges: [e[1], e[2], e[3], e[0]] };
    };
    const r = trimmedSurface(
      upper,
      { outer: rotated(ulps(U0, 3), ulps(U1, 3), du.v[0], du.v[1]), holes: [] },
      t(),
    );
    if (!r.ok) throw new Error(r.refusal.key);
    const samples = joinSamples();
    const shared = sharedVertices(
      meshOf(lowerFace()),
      met(trimmedMesh(r.value, t(), new Map([[3, reversedSamples(samples)]]))),
    );
    expect(shared, "every join sample must appear, including the wrapped corner").toBe(
      samples.at.length,
    );
  });

  it("⚠ reversing twice is the identity, exactly", () => {
    const s = joinSamples();
    const back = reversedSamples(reversedSamples(s));
    // ⚠ Exact: the sampler bisects, so every fraction is dyadic and `1 - f` is
    // representable. If the sampler ever cuts elsewhere, this fails first.
    expect([...back.frac]).toEqual([...s.frac]);
    expect(back.at.map(key)).toEqual(s.at.map(key));
  });
});

/**
 * ⚠⚠⚠ **The same weld, arriving inside ONE face: a region whose outline
 * encloses a seam walks BOTH sides of it, and the two walks disagree.**
 *
 * The block above is two faces meeting at a join, welded by a caller who knows
 * they are neighbours. This one is a face that is its own neighbour, and no
 * caller can be expected to know that: `trimmedMesh` asks `seamsOf` which of
 * its surface's bounds are one locus, finds the outline edges lying on them by
 * `===`, and hands one side's samples to the other.
 *
 * ⚠⚠ **The surface is blameless and that is what makes the weld exact rather
 * than a repair.** `S(uLo, v) === S(uHi, v)` bit for bit — 201 of 201
 * parameters, asserted in `sphereShell.test.ts` — so adopting one side's points
 * for the other MOVES nothing. The disagreement is entirely in which `v` each
 * side asks for: the two seam edges run the same interval in OPPOSITE
 * directions, so one evaluates `hi + (lo − hi)·s` where the other evaluates
 * `lo + (hi − lo)·(1 − s)`, and those are not the same double. Over the band's
 * own interval, **30 of 65** dyadic fractions land on the same parameter.
 * Measured below at the POINTS rather than the parameters: **34 of 65** agree,
 * so 31 are cracks. ⚠ The two counts differ, and neither is wrong — distinct
 * parameters can still evaluate to one point, and the endpoints now agree by
 * construction.
 *
 * ⚠ That is the diagnosis, and `sphereShell.test.ts` measures the CONSEQUENCE
 * — 32 open edges at τ=8e-3 and 70 at 2e-3 on a cut sphere, worse with
 * refinement, `shell()` refusing `shellEdgeNotShared`. These fixtures measure
 * the MECHANISM, and they do it without a tracer: a plain rectangle spanning
 * the whole closed direction encloses the seam just as a traced cut does, and
 * is a fixture rather than a pipeline.
 */
describe("⚠⚠⚠ a face that is its OWN neighbour, across a seam", () => {
  const tt = () => tol(1e-11, 1e-3);

  /**
   * ⚠⚠ The `v` at which a `z = 2` plane meets `sphere(5)` — carried over from
   * `sphereShell.test.ts` rather than rounded, because the whole effect lives
   * in the last bits.
   *
   * ⚠⚠⚠ **BOTH ends have to be untidy, and I got this wrong before measuring
   * it.** The rule is not "avoid a dyadic bound" but "avoid a pair of them":
   * over 65 dyadic fractions, `[0.25, 1.25]` agrees **65 of 65** and `[0, 2]`
   * agrees **65 of 65** — a fixture using either would measure nothing at all.
   * Replacing only the far end is not enough: `[0.3, 1.25]` still agrees 35 of
   * 65 and would have looked like a working fixture. The band uses `0.3` and
   * `A`, neither of which is dyadic, and agrees 30 of 65.
   */
  const A = 1.2716767225721626;

  const key3 = (p: Vec3) => `${p.x},${p.y},${p.z}`;
  /** How many of `a`'s distinct points appear in `b`, bit for bit. */
  const agree = (a: readonly Vec3[], b: readonly Vec3[]): number => {
    const sb = new Set(b.map(key3));
    return [...new Set(a.map(key3))].filter((x) => sb.has(x)).length;
  };

  const meshed = (
    s: NurbsSurface,
    outer: Loop,
    shared?: ReadonlyMap<number, EdgeSamples>,
  ): { readonly mesh: Mesh; readonly raw: readonly EdgeSamples[] } => {
    const trim = trimmedSurface(s, { outer, holes: [] }, tt());
    if (!trim.ok) throw new Error(`trim: ${trim.refusal.key}`);
    const raw = outerEdgeSamples(trim.value, tt());
    if (!raw.ok) throw new Error(`samples: ${raw.refusal.key}`);
    const m = trimmedMesh(trim.value, tt(), shared);
    if (!m.ok) throw new Error(`mesh: ${m.refusal.key}`);
    // ⚠ Every claim below is about which points the mesh CONTAINS, so a mesh
    // that stopped early would be measuring a different ring than it looks.
    if (!m.value.met) throw new Error(`mesh fell short: ${m.value.stoppedBecause}`);
    return { mesh: m.value.mesh, raw: raw.value };
  };

  /**
   * The seam locus of a sphere or cylinder about `z`, named by the fixture
   * rather than searched for: `RING[0]` is `(1, 0)`, so both `u` bounds
   * evaluate onto the half-plane `y = 0, x > 0`.
   *
   * ⚠ `y === 0` EXACTLY. A point a hair off the seam is the thing these tests
   * are looking for, so a tolerance here would hide the answer.
   */
  const onSeam = (m: Mesh): readonly Vec3[] => m.positions.filter((p) => p.y === 0 && p.x > 0);

  /** A band around the sphere spanning the whole closed direction, poles excluded. */
  const band = (): { readonly s: NurbsSurface; readonly outer: Loop } => {
    const s = sphere(5, 0, tt());
    const d = surfaceDomain(s);
    return { s, outer: rect(d.u[0], d.u[1], 0.3, A) };
  };

  it("⚠⚠⚠ the two walks of one seam become ONE set of points, exactly", () => {
    const { s, outer } = band();
    // ⚠ Vacuity: the surface HAS a seam and the outline lies on both of its
    // bounds, or everything below is a statement about an ordinary rectangle.
    expect(seamsOf(s)).toEqual([{ along: "u", lo: 0, hi: 4 }]);
    const { mesh, raw } = meshed(s, outer);

    /**
     * ⚠⚠ **The control, measured on the very samples the weld replaces.**
     * `outerEdgeSamples` is the unwelded sampler, so edges 3 (`u = uLo`) and 1
     * (`u = uHi`) here are the two independent walks. They agree on 34 of 65
     * points and differ on 31 — and each of those 31 is a vertex the face would
     * emit twice, a ulp apart, in a place where it needs one.
     */
    expect(raw[3].at, "the lo walk").toHaveLength(65);
    expect(raw[1].at, "the hi walk").toHaveLength(65);
    expect(agree(raw[3].at, raw[1].at), "unwelded, 34 of 65 agree — so 31 do not").toBe(34);

    /**
     * ⚠⚠⚠ **And the meshed face has 65, not 66 and not 96.** Both walks are
     * emitted — 130 vertices — and every one of them is a point the LO walk
     * produced. Adopting rather than averaging is what makes this an equality
     * and not a closeness.
     */
    const seam = onSeam(mesh);
    expect(seam, "both walks are emitted, nothing is dropped").toHaveLength(130);
    expect(new Set(seam.map(key3)).size, "and they are 65 points, each twice").toBe(65);

    /**
     * ⚠⚠ **WHOSE points they are is a CHOICE, recorded here rather than
     * discovered here.** Welding the other way round — `u = uLo` adopting
     * `u = uHi` — is geometrically the same answer and still gives 65 distinct
     * points; measured, by mutating it. What it changes is this line, which
     * then reads 34, the unwelded control's figure. A change that flips the
     * direction should update this assertion; it is not a defect.
     */
    expect(agree(raw[3].at, seam), "every point is the lo walk's own, verbatim").toBe(65);
  }, 120_000);

  /**
   * ⚠⚠⚠ **A surface closed in `v`, because every closed quadric in
   * `quadrics.ts` closes in `u`.**
   *
   * A mutant reading the wrong parameter once survived the whole seam sweep
   * for exactly this reason — *"a fixture that cannot distinguish, arriving as
   * a silent pass rather than as a red test"* —
   * and `halfSpaceCut.test.ts` answered it for `seamsOf` and `seamBetween` with
   * a transposed cylinder. The weld's own axis read was in the same position
   * and had the same gap: a mutant ignoring `along` and reading `u` regardless
   * SURVIVED here until this fixture existed.
   *
   * ⚠ A transposed CYLINDER would not do it. Its seam edges are straight lines
   * in space as well as in parameter, so the sampler takes two points and there
   * is nothing to disagree about — measured: 2 samples an edge, 0 cracks, the
   * weld inert. The seam has to be CURVED for this file to have a subject, so
   * the fixture is a transposed sphere: the same meridian and the same ring,
   * with the ring put in `v`.
   */
  it("⚠⚠⚠ a surface closed in V welds on its V bounds, not its U bounds", () => {
    const r = 5;
    const mer = [[0, -r], [r, -r], [r, 0], [r, r], [0, r]];
    const merW = [1, W, 1, W, 1];
    const built = nurbsSurface(
      {
        degreeU: 2,
        degreeV: 2,
        // ⚠ `controls[i][j]` with `i` along U: the meridian in U, the ring in V
        // — the transpose of `quadrics.ts`'s `sphere`, and no new geometry.
        controls: mer.map(([rho, z]) => RING.map(([cx, cy]) => v3(cx * rho, cy * rho, z))),
        weights: mer.map((_, i) => RING.map((_ring, j) => merW[i] * RING_W[j])),
        knotsU: [0, 0, 0, 1, 1, 2, 2, 2],
        knotsV: RING_KNOTS,
      },
      tt(),
    );
    expect(built.ok ? "" : built.refusal.key).toBe("");
    if (!built.ok) return;
    const s = built.value;
    const d = surfaceDomain(s);
    // ⚠ The axis, named. A `u` answer here would be the transpose of the truth,
    // and the `u` bounds are two real rims rather than one locus.
    expect(seamsOf(s)).toEqual([{ along: "v", lo: 0, hi: 4 }]);

    // ⚠ The band runs the whole of V — the closed direction — over part of U.
    const { mesh, raw } = meshed(s, rect(0.3, A, d.v[0], d.v[1]));
    // ⚠⚠ Edges 0 and 2 are the seam here, where edges 3 and 1 were on the
    // sphere: this fixture exercises a different pair of indices for the same
    // reason it exercises a different axis.
    expect(agree(raw[0].at, raw[2].at), "unwelded, 34 of 65 agree").toBe(34);
    const seam = onSeam(mesh);
    expect(seam, "both walks emitted").toHaveLength(130);
    expect(new Set(seam.map(key3)).size, "65 points, each twice").toBe(65);
    expect(agree(raw[0].at, seam), "every one the vLo walk's own").toBe(65);
  }, 120_000);

  /**
   * ⚠⚠⚠ **NEAR a seam bound is not ON one, and the weld must say so.**
   *
   * `edgeAt` compares with `===` and its comment calls anything else *"a
   * tolerance deciding whether a face touches a seam"*. Nothing measured that
   * until this: a mutant accepting `|a − value| < 1e-9` SURVIVED the whole weld
   * sweep, because no fixture ever put an edge near a bound without putting it
   * on one.
   *
   * ⚠ `u = 1e-12` is 5e-12 away from the seam in MODEL space on a sphere of
   * radius 5 — far larger than the ulp-scale cracks this file is about, and far
   * smaller than any tessellation tolerance. Welding it would adopt points from
   * the wrong meridian and call the result exact.
   */
  it("⚠⚠⚠ an edge NEAR a seam bound is not welded to it", () => {
    const s = sphere(5, 0, tt());
    const d = surfaceDomain(s);
    const { mesh, raw } = meshed(s, rect(1e-12, d.u[1], 0.3, A));
    // ⚠ Vacuity: the far edge really IS on the bound, so the only reason not to
    // weld is the near one — this is not a face that misses the seam entirely.
    expect(seamsOf(s)[0].hi).toBe(d.u[1]);

    /**
     * ⚠⚠ Both walks survive intact: 130 points and 130 DISTINCT ones, where a
     * welded pair gives 130 and 65. Nothing was adopted, so nothing was moved.
     */
    const near = mesh.positions.filter((p) => Math.abs(p.y) < 1e-9 && p.x > 0);
    expect(near, "both walks emitted").toHaveLength(130);
    expect(new Set(near.map(key3)).size, "and NONE of them shared").toBe(130);
    expect(agree(raw[1].at, mesh.positions), "the bound edge keeps its own 65").toBe(65);
    expect(agree(raw[3].at, mesh.positions), "and the near edge keeps its own 65").toBe(65);
  }, 120_000);

  /**
   * ⚠⚠⚠ **An outline touching one bound TWICE is left alone, deliberately.**
   *
   * `edgeAt` returns `null` unless exactly one edge lies on the bound, on the
   * argument that two is *"a face touching the seam twice, which needs a
   * pairing this cannot infer"*. A mutant taking the FIRST match survived until
   * this fixture: every seam face in the repository touched each bound once.
   *
   * ⚠ Taking the first match is not a near miss. The notch's upper `u = 0` edge
   * spans `v ∈ [1.8, 1.5]` and the single `u = 4` edge spans `[0.3, 1.8]`, so
   * pairing them would fold the whole of one side onto a fifth of the other —
   * geometry that is wrong by a radius, from a decision made by array order.
   */
  it("⚠⚠⚠ an outline touching one seam bound TWICE is left unwelded", () => {
    const s = sphere(5, 0, tt());
    const corners: readonly (readonly [number, number])[] = [
      [0, 0.3], [4, 0.3], [4, 1.8], [0, 1.8], [0, 1.5], [2, 1.5], [2, 0.8], [0, 0.8],
    ];
    const outer: Loop = {
      edges: corners.map((c, i) => {
        const n = corners[(i + 1) % corners.length];
        return { kind: "line", from: v2(c[0], c[1]), to: v2(n[0], n[1]) };
      }),
    };
    // ⚠⚠ Vacuity, and it is the whole premise: TWO edges on `u = 0`, ONE on
    // `u = 4`. If the notch ever stops producing that, this test stops being
    // about the thing it is named for.
    const onBound = (value: number) =>
      outer.edges.filter((e) => e.kind === "line" && e.from.x === value && e.to.x === value).length;
    expect(onBound(0), "two edges on the lo bound").toBe(2);
    expect(onBound(4), "one on the hi bound").toBe(1);

    const { mesh, raw } = meshed(s, outer);
    // ⚠ Nothing adopted: every edge's own samples are in the mesh, including
    // the single hi-bound edge that a first-match pairing would have overwritten.
    expect(agree(raw[1].at, mesh.positions), "the u=4 edge keeps all 65 of its own").toBe(
      raw[1].at.length,
    );
    expect(raw[1].at, "and it is the long one, not a stub").toHaveLength(65);
  }, 120_000);

  /**
   * ⚠⚠⚠ **A caller's own entry wins, because it is a weld to a NEIGHBOUR.**
   *
   * `trimmedMesh` cannot see the face across an edge; the caller can. So an
   * entry the caller supplied for a seam edge is left exactly as it arrived
   * rather than replaced by the self-weld — otherwise adding a seam to a
   * surface would silently unpick a join the caller had already made.
   *
   * ⚠⚠ The marker is ONE POINT moved by one ulp, and it has to be: a caller
   * entry that is merely *equal* to what the self-weld would compute cannot
   * tell the two apart. That is how the first version of this coverage failed —
   * `sphereShell.test.ts` passed a hand-made entry identical to the internal
   * one, and a mutant overwriting the caller's map SURVIVED because the two
   * maps held the same numbers.
   */
  it("⚠⚠⚠ the CALLER's entry for a seam edge is not overwritten", () => {
    const { s, outer } = band();
    const trim = trimmedSurface(s, { outer, holes: [] }, tt());
    if (!trim.ok) throw new Error(trim.refusal.key);
    const raw = outerEdgeSamples(trim.value, tt());
    if (!raw.ok) throw new Error(raw.refusal.key);

    // What the self-weld would have produced, with one interior point nudged.
    const mine = reversedSamples(raw.value[3]);
    const moved = v3(mine.at[32].x, mine.at[32].y, ulps(mine.at[32].z, 1));
    expect(key(moved), "the marker must actually differ").not.toBe(key(mine.at[32]));
    const marked: EdgeSamples = {
      frac: mine.frac,
      at: mine.at.map((p, i) => (i === 32 ? moved : p)),
    };

    const withCaller = meshed(s, outer, new Map([[1, marked]]));
    expect(
      withCaller.mesh.positions.some((p) => key3(p) === key3(moved)),
      "the caller's own point is in the mesh",
    ).toBe(true);

    /**
     * ⚠ Vacuity: the marker is not something the face would have produced
     * anyway. Without the caller's entry the self-weld runs and the moved point
     * is nowhere in the mesh.
     */
    const without = meshed(s, outer);
    expect(
      without.mesh.positions.some((p) => key3(p) === key3(moved)),
      "and it is absent when the self-weld runs instead",
    ).toBe(false);
  }, 120_000);
});

/**
 * ⚠⚠⚠ **Every edge's LAST sample is the edge's own `to`, and it was not.**
 *
 * `edgePointAt` interpolates `from + (to − from) × s`, and at `s = 1` that is
 * two roundings rather than an identity: it misses `to` for **6,976 of
 * 200,000** random pairs drawn from `[0, 3)`. ⚠ A rate, and rates depend on
 * their distribution — the subtraction is exact whenever the two ends lie
 * within a factor of two of each other, so this is a statement about that
 * sample and not a constant of the function. The walk arriving at the same corner from the other side starts
 * there EXACTLY — `from + (to − from) × 0` is exact for every input — so the
 * two walks ask the surface for two different parameters and the face gets two
 * vertices where it needs one.
 *
 * ⚠⚠ This is the same failure as the seam above and it is NOT fixed by the
 * same cure, which is why it outlived it: the weld carries POSITIONS across,
 * and the drift is in the parameter those positions were taken at. Measured on
 * the band fixture, self-weld and all: **66 distinct points on a seam that has
 * 65**, one corner over, at every tolerance.
 *
 * ⚠ The whole of `trimmedMesh` depends on a walk ending where the next one
 * starts — the last-dropped rule, the carried corner, the wrap onto vertex 0,
 * and `outerEdgeSamples`' promise that a neighbour may adopt these points
 * verbatim. Each of those is a claim that `at(1)` is the edge's stated end.
 */
describe("⚠⚠⚠ an edge's endpoints, exactly", () => {
  /**
   * ⚠⚠ The arithmetic alone, on the pair the mesher actually cracked on — a
   * seam edge of a sphere cut at `z = 2`, walked from the cut down to `v = 0.3`.
   * Deterministic and named rather than sampled, so this pins the defect rather
   * than its frequency.
   */
  it("⚠⚠⚠ `from + (to − from) × 1` is NOT `to`, and that is the defect", () => {
    const from = 1.2716767225721626;
    const to = 0.3;
    expect(from + (to - from) * 1, "one ulp past its own stated end").toBe(0.30000000000000004);
    expect(from + (to - from) * 1).not.toBe(to);
    // ⚠ And the near end needs no repair: multiplying by zero is exact.
    expect(to + (from - to) * 0, "the s = 0 end is already exact").toBe(to);
  });

  /**
   * ⚠⚠⚠ The behavioural half, over a loop of LINES and an ARC — both branches
   * of `edgePointAt`, because both interpolate and only the line branch had a
   * fixture.
   *
   * ⚠ Measured through `outerEdgeSamples`, which is the sampler's own output
   * and the thing a neighbouring face adopts. The claim is per EDGE and not
   * per loop: each edge's first sample is the point at its `from` and its last
   * is the point at its `to`, evaluated from the edge's declared ends rather
   * than from the walk that produced them.
   */
  it("⚠⚠⚠ every edge's first and last sample sit on its declared ends", () => {
    const s = sphere(5, 0, tol(1e-11, 1e-3));
    /**
     * A pie slice inside the domain: one arc and two lines. ⚠ The arc's angles
     * are chosen so the interpolation MISSES — `a + (b − a) × 1 !== b` — which
     * 2π-spanning angles never do, so a full-circle fixture would have measured
     * nothing here.
     */
    const C = v2(2, 1);
    const R = 0.5;
    const a = 0.3396773868878864;
    const b = 2.8294244435311913;
    expect(a + (b - a) * 1, "the fixture's whole point").not.toBe(b);
    const onArc = (angle: number) => v2(C.x + R * Math.cos(angle), C.y + R * Math.sin(angle));
    const outer: Loop = {
      edges: [
        { kind: "arc", centre: C, radius: R, from: a, to: b },
        { kind: "line", from: onArc(b), to: C },
        { kind: "line", from: C, to: onArc(a) },
      ],
    };
    const trim = trimmedSurface(s, { outer, holes: [] }, tol(1e-11, 1e-3));
    expect(trim.ok ? "" : trim.refusal.key).toBe("");
    if (!trim.ok) return;
    const raw = outerEdgeSamples(trim.value, tol(1e-11, 1e-3));
    expect(raw.ok ? "" : raw.refusal.key).toBe("");
    if (!raw.ok) return;

    /** Where each edge says it begins and ends, in parameter space. */
    const ends = (e: Edge): readonly [Vec2, Vec2] =>
      e.kind === "line" ? [e.from, e.to] : [onArc(e.from), onArc(e.to)];
    let checked = 0;
    for (let i = 0; i < outer.edges.length; i++) {
      const [p0, p1] = ends(outer.edges[i]);
      const at = raw.value[i].at;
      expect(key(at[0]), `edge ${i} starts at its own from`).toBe(
        key(surfacePointAt(trim.value.surface, p0.x, p0.y)),
      );
      expect(key(at[at.length - 1]), `edge ${i} ends at its own to`).toBe(
        key(surfacePointAt(trim.value.surface, p1.x, p1.y)),
      );
      checked++;
    }
    // ⚠ Vacuity: three edges measured, one of them the arc.
    expect(checked).toBe(3);
    expect(outer.edges.filter((e) => e.kind === "arc"), "and the arc branch is among them").toHaveLength(1);
  }, 120_000);
});
