import { filletImportedEdge } from "../src/fillet/imported";
import { readFileSync } from "node:fs";

import { importStep } from "../src/step/import";
import { RefusalError, type Refusal, type RefusalKey } from "../src/core/refusal";
import { tolerance, type Tolerance } from "../src/core/tolerance";
import { v2, v3, type Vec3 } from "../src/core/vec";
import { edgeFromBulge } from "../src/area/bulge";
import { nurbsCurve, type NurbsCurveInput } from "../src/nurbs/curve";
import { nurbsSurface, revolveSurface, ruledSurface, unitNormalAt } from "../src/nurbs/surface";
import { trimmedSurface } from "../src/nurbs/trimmed";
import { crossingNear, type SurfaceCrossing } from "../src/nurbs/intersect3";
import { traceCrossing } from "../src/nurbs/traceCrossing";
import { trimLoopsFromCurve } from "../src/nurbs/trimLoops";
import { cutTransversality, solidSideAtParameter, solidSideFromCut } from "../src/nurbs/solidSide";
// ⚠ The double cone comes from the shared fixture rather than a second copy —
// `quadrics.ts`'s own header: two would drift, and this file's case is a claim
// about THAT cone's parameterisation reversing across its apex.
import { cone45 } from "./nurbs/quadrics";
import { shell } from "../src/nurbs/shell";
import { sewShell } from "../src/mesh/sew";
import { branchPointNear } from "../src/nurbs/branchPoint";
import { pairEnds } from "../src/nurbs/pairEnds";
import { meshBoolean } from "../src/mesh/csg";
import { sliceAt, trimByPlane } from "../src/mesh/section";
import { pointAt } from "../src/nurbs/evaluate";
import { arcLength } from "../src/nurbs/length";
import { tessellateStepCurve } from "../src/step/geometry";
import { domainOf } from "../src/nurbs/curve";
import { draftCurve, draftSpan } from "../src/adapters/draft";
import {
  filletBoxEdges,
  filletConeEdges,
  filletExtrusionEdges,
  type BoxEdgeId,
} from "../src/fillet/edge";
import { filletSolid } from "../src/fillet/fillet";
import { filletMesh } from "../src/fillet/mesh";
import { filletDraftSolid } from "../src/adapters/draftSolid";
import { areaBoolean } from "../src/area/boolean";
import { STEP_REACH } from "./step/refusals";
import { silhouette } from "../src/mesh/silhouette";

/**
 * One reachable call site per refusal.
 *
 * ⚠ **Extracted from the test that asserts it**, because a second consumer
 * appeared: `i18n.test.ts` checks that every message's `{placeholder}` names a
 * parameter the refusal ACTUALLY emits, and the only honest way to know what a
 * refusal emits is to make it happen. A catalogue checked against a hand-copied
 * list of parameters is a catalogue checked against a guess.
 */

function tol(modelling = 1e-9, tessellation = 1e-6): Tolerance {
  const t = tolerance(modelling, tessellation);
  if (!t.ok) throw new Error("unreachable");
  return t.value;
}

/**
 * ⚠ NIST's part is the only fixture that reaches several of the imported-edge
 * refusals, and importing it twice pushed the catalogue sweep past its 30 s
 * timeout. Imported once, lazily, and shared — the cases are read-only.
 */
/**
 * The first refusal a fixture's edges produce for `key`, at a stated tolerance.
 *
 * ⚠⚠ **`i.step` and `n.step` carry THREE edges each**, and the case that stood
 * here scanned NIST's 310. `filletImportedEdge` is `O(E²)` per call — it rebuilds
 * its face map and re-scans the edge list looking for a rim's partner — so a
 * 310-edge sweep pushed the catalogue past its 30 s timeout under full-suite
 * contention. It passed in isolation and failed in the suite, twice, which is
 * what said "slow" rather than "wrong".
 *
 * ⚠ The tolerance is stated per case rather than defaulted: a fixture that
 * produces a refusal under one tolerance need not under another, and at the
 * catalogue's default `1e-6` tessellation most of NIST's faces refuse to mesh —
 * which changes which edges are even reachable.
 */
const fromFixture = (name: string, key: string, t: Tolerance): Refusal => {
  const r = importStep(readFileSync(new URL(`./step/fixtures/${name}`, import.meta.url), "utf8"), t);
  if (!r.ok) throw new Error(`${name} must import`);
  for (const solid of r.value.solids) {
    for (const e of solid.edges) {
      const got = filletImportedEdge(solid, e.id, 0.4, t);
      if (!got.ok && got.refusal.key === key) return got.refusal;
    }
  }
  throw new Error(`no edge of ${name} produces ${key}`);
};

/** Build, expecting a refusal — the shape most of these take. */
function badCurve(input: NurbsCurveInput): Refusal {
  const built = nurbsCurve(input, tol());
  if (built.ok) throw new Error("expected a refusal, got a curve");
  return built.refusal;
}

const ok3 = [v3(0, 0, 0), v3(1, 1, 0), v3(2, 0, 0), v3(3, 1, 0)];

/** A radius-5 sphere and a horizontal plane, for the two crossing refusals. */
function unitSphere() {
  const w = Math.SQRT1_2;
  const ring = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]];
  const mer = [[0, -5], [5, -5], [5, 0], [5, 5], [0, 5]];
  const mw = [1, w, 1, w, 1];
  const s = nurbsSurface(
    {
      degreeU: 2,
      degreeV: 2,
      controls: ring.map(([cx, cy]) => mer.map(([rho, z]) => v3(cx * rho, cy * rho, z))),
      weights: ring.map((_, i) => mw.map((m) => (i % 2 === 1 ? w : 1) * m)),
      knotsU: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4],
      knotsV: [0, 0, 0, 1, 1, 2, 2, 2],
    },
    tol(),
  );
  if (!s.ok) throw new Error(s.refusal.key);
  return s.value;
}

/** A radius-3 cylinder and the plane x = 3 that touches it along a line. */
function tangentCylinder() {
  const w = Math.SQRT1_2;
  const ring = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]];
  const cyl = nurbsSurface(
    {
      degreeU: 2,
      degreeV: 1,
      controls: ring.map(([cx, cy]) => [v3(cx * 3, cy * 3, -6), v3(cx * 3, cy * 3, 6)]),
      weights: ring.map((_, i) => [i % 2 === 1 ? w : 1, i % 2 === 1 ? w : 1]),
      knotsU: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4],
      knotsV: [0, 0, 1, 1],
    },
    tol(),
  );
  const pl = nurbsSurface(
    {
      degreeU: 1,
      degreeV: 1,
      controls: [
        [v3(3, -6, -6), v3(3, -6, 6)],
        [v3(3, 6, -6), v3(3, 6, 6)],
      ],
      knotsU: [0, 0, 1, 1],
      knotsV: [0, 0, 1, 1],
    },
    tol(),
  );
  if (!cyl.ok) throw new Error(cyl.refusal.key);
  if (!pl.ok) throw new Error(pl.refusal.key);
  return { cylinder: cyl.value, plane: pl.value };
}

/** Two cylinders crossing at right angles — the Steinmetz branch points. */
function steinmetz() {
  const w = Math.SQRT1_2;
  const ring = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]];
  const knots = [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4];
  const mk = (axis: "z" | "y") =>
    nurbsSurface(
      {
        degreeU: 2,
        degreeV: 1,
        controls: ring.map(([p, q]) =>
          axis === "z"
            ? [v3(p * 3, q * 3, -6), v3(p * 3, q * 3, 6)]
            : [v3(p * 3, -6, q * 3), v3(p * 3, 6, q * 3)],
        ),
        weights: ring.map((_, i) => [i % 2 === 1 ? w : 1, i % 2 === 1 ? w : 1]),
        knotsU: knots,
        knotsV: [0, 0, 1, 1],
      },
      tol(1e-12, 1e-4),
    );
  const a = mk("z");
  const b = mk("y");
  if (!a.ok || !b.ok) throw new Error("steinmetz fixture");
  return { a: a.value, b: b.value, tol: tol(1e-12, 1e-4) };
}

/** A unit box wound outward, for the mesh-boolean refusal. */
function unitBox() {
  return {
    vertices: [
      v3(0, 0, 0), v3(1, 0, 0), v3(1, 1, 0), v3(0, 1, 0),
      v3(0, 0, 1), v3(1, 0, 1), v3(1, 1, 1), v3(0, 1, 1),
    ],
    triangles: [
      [0, 3, 2], [0, 2, 1], [4, 5, 6], [4, 6, 7],
      [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5],
      [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7],
    ] as [number, number, number][],
  };
}

function flatPlaneAt(h: number) {
  const s = nurbsSurface(
    {
      degreeU: 1,
      degreeV: 1,
      controls: [
        [v3(-8, -8, h), v3(-8, 8, h)],
        [v3(8, -8, h), v3(8, 8, h)],
      ],
      knotsU: [0, 0, 1, 1],
      knotsV: [0, 0, 1, 1],
    },
    tol(),
  );
  if (!s.ok) throw new Error(s.refusal.key);
  return s.value;
}

/** The nine-point rational circle, for the cases that need a curve with weights. */
const r2 = Math.SQRT1_2;
const circle: NurbsCurveInput = {
  degree: 2,
  controls: [
    v3(1, 0, 0), v3(1, 1, 0), v3(0, 1, 0), v3(-1, 1, 0), v3(-1, 0, 0),
    v3(-1, -1, 0), v3(0, -1, 0), v3(1, -1, 0), v3(1, 0, 0),
  ],
  knots: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
  weights: [1, r2, 1, r2, 1, r2, 1, r2, 1],
};

/** The plain cubic Bézier several cases below start from. */
const cubic: NurbsCurveInput = {
  degree: 3,
  controls: [v3(0, 0, 0), v3(1, 4, 0), v3(5, 4, 0), v3(6, 0, 0)],
  knots: [0, 0, 0, 0, 1, 1, 1, 1],
};

function caught(fn: () => unknown): Refusal {
  try {
    fn();
  } catch (e) {
    if (e instanceof RefusalError) return e.refusal;
    throw e;
  }
  throw new Error("expected a RefusalError");
}

/** A flat patch spanned by `a` and `b` about `o`, half-width `half`. */
function flat(o: Vec3, a: Vec3, b: Vec3, half: number, t: Tolerance) {
  const at = (s: number, u: number) =>
    v3(o.x + (s * a.x + u * b.x) * half, o.y + (s * a.y + u * b.y) * half, o.z + (s * a.z + u * b.z) * half);
  const p = nurbsSurface(
    {
      degreeU: 1,
      degreeV: 1,
      controls: [[at(-1, -1), at(-1, 1)], [at(1, -1), at(1, 1)]],
      knotsU: [0, 0, 1, 1],
      knotsV: [0, 0, 1, 1],
    },
    t,
  );
  if (!p.ok) throw new Error(p.refusal.key);
  return p.value;
}

/**
 * A square patch in `z = 0` cut by the plane `x = 0` — the cheapest complete
 * cut there is, for the two `solidSide` refusals that need a well-formed one.
 *
 * ⚠ The loop polyline is built from the crossings' OWN refined parameters plus
 * the two domain-boundary ends. `crossingNear` moves a seed — seeding `v = 0`
 * lands at `v = 0.25` here — and a polyline built from the seeds instead would
 * share no segment with the curve, which is a different refusal entirely.
 */
function squareCutByPlane() {
  const t = tol(1e-11, 1e-6);
  const patch = flat(v3(0, 0, 0), v3(1, 0, 0), v3(0, 1, 0), 10, t);
  const cutter = flat(v3(0, 0, 0), v3(0, 1, 0), v3(0, 0, 1), 10, t);
  const curve: SurfaceCrossing[] = [];
  for (const v1 of [0.25, 0.5, 0.75]) {
    const c = crossingNear(patch, cutter, { u1: 0.5, v1, u2: 0.5, v2: 0.5 }, t);
    if (!c.ok) throw new Error(`square crossing: ${c.refusal.key}`);
    curve.push(c.value);
  }
  const loops = trimLoopsFromCurve(
    patch,
    [v2(0.5, 0), ...curve.map((c) => v2(c.u1, c.v1)), v2(0.5, 1)],
    t,
  );
  if (!loops.ok) throw new Error(`square loops: ${loops.refusal.key}`);
  return { patch, cutter, curve, loops: loops.value, t };
}

/**
 * The T6 cases live in `test/step/refusals.ts` and are merged in below.
 *
 * Split by subject rather than by size: reaching a STEP refusal needs a
 * malformed or mutated file, and keeping those beside the rest of the STEP
 * tests is what makes them readable. The completeness check at the bottom sees
 * the union, so a key added anywhere still has to be reached somewhere.
 */
export const REACH: Record<RefusalKey, () => Refusal> = {
  ...(STEP_REACH as Record<RefusalKey, () => Refusal>),

  // ── 2D area booleans (T7) ─────────────────────────────────────────────────
  /**
   * ⚠⚠ `areaBooleanNotBuilt` used to live here and is now DELETED, not kept.
   * The guard this file serves — every declared refusal is reachable — is what
   * caught it: T7 shipped, nothing could emit the key any more, and a refusal
   * nobody can trigger is dead documentation that still reads as a promise. I
   * had written a comment saying it should stay "for the vocabulary"; the
   * guard disagreed and the guard was right.
   */
  "geometry.refuse.areaBooleanOpenResult": () => {
    /**
     * ⚠⚠ This case USED to be a bow-tie, and the bow-tie no longer reaches
     * here — `areaLoopSelfIntersects` now refuses a self-crossing boundary
     * before any measurement happens, which is the whole point of that check.
     *
     * ⚠ The right response was NOT to delete this key. A sweep of two
     * overlapping squares across twelve sizes, eleven offsets and three
     * tolerances still reaches it 28 times with no self-intersection anywhere:
     * the boundary pieces genuinely fail to chain when the features are small
     * relative to the tolerance but not small enough for
     * `areaFeatureBelowTolerance` to catch them first. So the key is alive and
     * this is the simplest surviving trigger — two squares of side 1e-7
     * overlapping by a tenth, at a modelling tolerance of 1e-9 (s/tol = 100).
     *
     * The contrast with `areaBooleanNotBuilt` is the point: that one was
     * deleted because the sweep found NOTHING that emitted it. The guard
     * decides which, not the comment.
     */
    const side = 1e-7;
    const at = (x: number, y: number) => ({
      outer: {
        edges: [
          { kind: "line" as const, from: v2(x, y), to: v2(x + side, y) },
          { kind: "line" as const, from: v2(x + side, y), to: v2(x + side, y + side) },
          { kind: "line" as const, from: v2(x + side, y + side), to: v2(x, y + side) },
          { kind: "line" as const, from: v2(x, y + side), to: v2(x, y) },
        ],
      },
      holes: [],
    });
    const r = areaBoolean(at(0, 0), at(side * 0.9, side * 0.9), "union", tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.filletMeshTooLarge": () => {
    /**
     * ⚠⚠ A filleted cylinder at τ=1e-5. Before the cap it produced 4,878,080
     * triangles in 35 seconds, and one step finer node died with
     * `FATAL ERROR: Ineffective mark-compacts near heap limit`. A process that
     * dies is the one failure a caller cannot handle, log or explain — there is
     * no refusal after an OOM.
     */
    const fine = tolerance(1e-12, 1e-5);
    if (!fine.ok) throw new Error("tolerance");
    const r = filletMesh({ kind: "cylinder", radius: 10, height: 20 }, 2, fine.value);
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.areaCoordinateNotFinite": () => {
    /**
     * ⚠ Triggered through an AREA rather than a fillet profile, and the reason
     * is a rule this file enforces: the fillet route no longer reaches this key
     * — `filletSolidNotFinite` catches it above the switch, for all five solid
     * kinds instead of the one. A trigger that goes through a path which now
     * refuses earlier tests nothing.
     */
    const bad = {
      outer: {
        edges: [
          { kind: "line" as const, from: v2(0, 0), to: v2(Number.NaN, 0) },
          { kind: "line" as const, from: v2(Number.NaN, 0), to: v2(1, 1) },
          { kind: "line" as const, from: v2(1, 1), to: v2(0, 0) },
        ],
      },
      holes: [],
    };
    const good = {
      outer: {
        edges: [
          { kind: "line" as const, from: v2(0, 0), to: v2(1, 0) },
          { kind: "line" as const, from: v2(1, 0), to: v2(1, 1) },
          { kind: "line" as const, from: v2(1, 1), to: v2(0, 1) },
          { kind: "line" as const, from: v2(0, 1), to: v2(0, 0) },
        ],
      },
      holes: [],
    };
    const r = areaBoolean(bad, good, "union", tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.areaFrameNotFinite": () => {
    /**
     * ⚠ **Both operands are valid**, which is the whole point: this key exists
     * to name the caller's own fifth argument rather than the drawing, and a
     * trigger whose outlines were also malformed would not prove the frame was
     * what refused. The square below is the one `areaCoordinateNotFinite` uses
     * as its good operand.
     */
    const square = (dx: number) => ({
      outer: {
        edges: [
          { kind: "line" as const, from: v2(dx, 0), to: v2(dx + 1, 0) },
          { kind: "line" as const, from: v2(dx + 1, 0), to: v2(dx + 1, 1) },
          { kind: "line" as const, from: v2(dx + 1, 1), to: v2(dx, 1) },
          { kind: "line" as const, from: v2(dx, 1), to: v2(dx, 0) },
        ],
      },
      holes: [],
    });
    const r = areaBoolean(square(0), square(0.5), "union", tol(), v2(Number.NaN, 0));
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.revolveProfileCrossesAxis": () => {
    /** ⚠ A profile from x = −1 to x = 3: it revolves through itself. */
    const c = nurbsCurve(
      { degree: 1, knots: [0, 0, 1, 1], controls: [v3(-1, 0, 0), v3(3, 0, 5)] },
      tol(),
    );
    if (!c.ok) throw new Error(c.refusal.key);
    const r = revolveSurface(c.value, tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.trimOutsideDomain": () => {
    /**
     * ⚠ A trim circle of radius 0.9 about (0.5, 0.5) on a surface whose domain
     * is the unit square: it reaches to −0.4. Refused rather than clamped —
     * every point of it would still evaluate to something, so nothing
     * downstream would fail; it would simply be measuring a surface that does
     * not exist there.
     */
    const plane = nurbsSurface(
      {
        degreeU: 1,
        degreeV: 1,
        controls: [
          [v3(0, 0, 0), v3(0, 10, 0)],
          [v3(10, 0, 0), v3(10, 10, 0)],
        ],
        knotsU: [0, 0, 1, 1],
        knotsV: [0, 0, 1, 1],
      },
      tol(),
    );
    if (!plane.ok) throw new Error(plane.refusal.key);
    const outer = {
      edges: [
        edgeFromBulge(v2(-0.4, 0.5), v2(1.4, 0.5), 1 as never, 1e-9),
        edgeFromBulge(v2(1.4, 0.5), v2(-0.4, 0.5), 1 as never, 1e-9),
      ],
    };
    const r = trimmedSurface(plane.value, { outer, holes: [] }, tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.crossingStepUnbounded": () => {
    /**
     * ⚠ A plane a whole millimetre clear of the sphere — the two surfaces never
     * meet, so there is nothing for the search to land on. This refusal used to
     * be called `surfacesTangent` and this very case was what disproved the
     * name: the gap it reports here is 3.97, which is not a tangency by any
     * reading. Tangency converges instead; see `nurbs/intersect3.test.ts`.
     */
    const r = crossingNear(unitSphere(), flatPlaneAt(6), { u1: 1, v1: 1, u2: 0.5, v2: 0.5 }, tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.crossingTraceStalled": () => {
    /**
     * ⚠ A plane resting on a sphere's pole. `crossingNear` FINDS this contact —
     * the point is real — but no curve leaves it, because the two normals align
     * and the direction an intersection curve would run in is not defined.
     *
     * ⚠⚠ The refusal is raised on the traced EXTENT, not on the angle between
     * the normals: the contact point converges to a hair off the exact pole, so
     * `sin θ` measures 1.4e-5 rather than zero and any angular threshold loose
     * enough to catch it would reject real shallow crossings. What is checked
     * instead is whether a curve of any extent came out. It did not — 2 points
     * spanning 7.3e-5 — and that used to be returned as a closed curve.
     */
    const s = crossingNear(unitSphere(), flatPlaneAt(5), { u1: 1, v1: 1, u2: 0.5, v2: 0.5 }, tol());
    if (!s.ok) throw new Error("expected the contact point to be found");
    const r = traceCrossing(unitSphere(), flatPlaneAt(5), s.value, tol(1e-9, 1e-4));
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.sectionPlaneDegenerate": () => {
    /** ⚠ A normal of zero length: no direction, so no side to keep. */
    const r = sliceAt(unitBox(), { normal: v3(0, 0, 0), offset: 0 }, tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.sectionDidNotClose": () => {
    /**
     * ⚠ An OPEN body — a box with one side removed — sliced through the gap.
     * `sliceAt` does not require a closed input, and the section of an open
     * surface is an open chain, which is exactly what this refuses.
     *
     * ⚠⚠ The earlier trigger was a sphere cut at its equator, recorded as a
     * limitation. It was not one: the segments were wrong in BOTH directions
     * (32 zero-length, every real edge found twice) and slicing one way got
     * away with it. Fixed, so that case no longer refuses — and this key needed
     * a genuinely open body instead.
     */
    const box = unitBox();
    // ⚠ The BOTTOM face, which the cutting plane actually crosses. Removing a
    // side face parallel to the cut leaves the section closed — the hole has to
    // be somewhere the section runs, or the chain never notices it.
    const open = { vertices: box.vertices, triangles: box.triangles.filter((_, i) => i > 1) };
    const r = sliceAt(open, { normal: v3(0, 1, 0), offset: 0.5 }, tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.trimRemovedEverything": () => {
    const r = trimByPlane(unitBox(), { normal: v3(0, 0, 1), offset: -99 });
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.meshNotClosed": () => {
    /** ⚠ A cube missing two of its twelve triangles: four edges are used once,
     *  so the body has no inside and a boolean has nothing to work with. */
    const r = meshBoolean(unitBox(), { vertices: unitBox().vertices, triangles: unitBox().triangles.slice(0, 10) }, "subtract", tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.pairingHasNoCurves": () => {
    /** ⚠ No curves to join. Refused rather than answered with no vertices,
     *  because no vertices is a legitimate answer when curves share none. */
    const r = pairEnds(unitSphere(), flatPlaneAt(2), [], tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.branchPointNotFound": () => {
    /**
     * ⚠ A single Newton step, from a guess that needs three. The branch point
     * exists — this is the budget running out, not the geometry failing.
     */
    const c = steinmetz();
    const s = crossingNear(c.a, c.b, { u1: 0.4, v1: 0.5, u2: 0.5, v2: 0.5 }, c.tol);
    if (!s.ok) throw new Error("expected a start");
    const r = branchPointNear(c.a, c.b, s.value, c.tol, 1);
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.branchPointDegenerate": () => {
    /**
     * ⚠ A guess on a sphere's POLE, where the surface has no normal at all —
     * `S_u` vanishes identically there. That is a different situation from two
     * surfaces being tangent, and is not one this solver can work from.
     */
    const s = crossingNear(
      unitSphere(),
      flatPlaneAt(5),
      { u1: 1, v1: 2, u2: 0.5, v2: 0.5 },
      tol(),
    );
    if (!s.ok) throw new Error("expected the contact point to be found");
    const r = branchPointNear(unitSphere(), flatPlaneAt(5), s.value, tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.shellHasNoFaces": () => {
    const r = shell([v3(0, 0, 0)], []);
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.shellFaceDegenerate": () => {
    /** ⚠ Two corners is not a face: it has no area and no side to face. */
    const r = shell([v3(0, 0, 0), v3(1, 0, 0), v3(0, 1, 0)], [{ loop: [0, 1] }]);
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.shellVertexOutOfRange": () => {
    const r = shell([v3(0, 0, 0), v3(1, 0, 0)], [{ loop: [0, 1, 7] }]);
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.shellEdgeNotShared": () => {
    /** ⚠ A single triangle: every one of its three edges is used once, so it
     *  is a sheet rather than the boundary of anything. */
    const r = shell([v3(0, 0, 0), v3(1, 0, 0), v3(0, 1, 0)], [{ loop: [0, 1, 2] }]);
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.shellFacesDisagree": () => {
    /**
     * ⚠⚠ A tetrahedron with ONE face reversed. Every edge is still used exactly
     * twice — the count check passes untouched — but three of them are now
     * walked the same way twice, so two faces disagree about which side is out.
     */
    const vs = [v3(1, 1, 1), v3(1, -1, -1), v3(-1, 1, -1), v3(-1, -1, 1)];
    const loops = [[0, 1, 2], [0, 3, 1], [0, 2, 3], [1, 3, 2]];
    const r = shell(vs, loops.map((loop, i) => ({ loop: i === 2 ? [...loop].reverse() : loop })));
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.crossingTraceTruncated": () => {
    /**
     * ⚠ The same circle at a tessellation tolerance fine enough that the march
     * cannot finish it inside its point budget. Before this refusal existed it
     * came back as half a circle — 2,520 points, length deficit 15.0 against a
     * circumference of 28.8 — flagged as an ordinary open curve.
     */
    const fine = tolerance(1e-9, 1e-6);
    if (!fine.ok) throw new Error("tolerance");
    const s = crossingNear(
      unitSphere(),
      flatPlaneAt(2),
      { u1: 0.4, v1: 1.0, u2: 0.5, v2: 0.5 },
      fine.value,
    );
    if (!s.ok) throw new Error("expected a start");
    const r = traceCrossing(unitSphere(), flatPlaneAt(2), s.value, fine.value);
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.crossingHasNoDirection": () => {
    /**
     * ⚠ A cylinder touching a plane along a whole LINE — an exact tangency, so
     * the two normals align to the digit and the cross product that would give
     * the curve's direction vanishes. Caught before a single step is taken.
     *
     * ⚠⚠ Its sibling `crossingTraceStalled` is the ALMOST-tangent case, where
     * `sin θ` measures 1.4e-5 and this test passes. Two clauses, two fixtures —
     * one angular threshold loose enough to catch both would reject genuine
     * shallow crossings.
     */
    const c = tangentCylinder();
    const s = crossingNear(c.cylinder, c.plane, { u1: 0, v1: 0.5, u2: 0.5, v2: 0.5 }, tol());
    if (!s.ok) throw new Error("expected the contact point to be found");
    const r = traceCrossing(c.cylinder, c.plane, s.value, tol(1e-9, 1e-4));
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.crossingNotPlaceable": () => {
    /**
     * ⚠⚠ The SAME cylinder-and-plane tangency `crossingHasNoDirection` uses,
     * seeded 0.02 away from the contact line instead of on it — and that one
     * change is the whole case. On the line `sin θ` collapses to 1.0e-16 and the
     * direction test catches it before a step is taken. A hair off it, `sin θ`
     * is 1.8e-6 — nine orders above that floor — the march sets off, and it
     * traces the full length of the contact.
     *
     * ⚠ What it cannot do is say where. `band = tol.modelling / sin θ` is about
     * 5e-6 here, so any point within 5e-6 across the line would have been
     * accepted too, against a tessellation tolerance of 1e-4. The refusal is
     * that comparison; both numbers in it are the caller's own.
     */
    const c = tangentCylinder();
    const s = crossingNear(c.cylinder, c.plane, { u1: 0.02, v1: 0.5, u2: 0.5, v2: 0.5 }, tol());
    if (!s.ok) throw new Error("expected the contact point to be found");
    const r = traceCrossing(c.cylinder, c.plane, s.value, tol(1e-9, 1e-6));
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.crossingSurfaceHasNoNormal": () => {
    /**
     * ⚠⚠ A plane through a cone's APEX. `x² + y² = z²` cut by `x = 0` is
     * `z = ±y` — four rays meeting at one point — and the obvious seeding finds
     * that point: every guess spread over the patch converges into the apex.
     *
     * ⚠ The cone's `S_u` vanishes identically along the collapsed row at the
     * apex, so surface 1 has no normal there. That is a fact about ONE surface,
     * which is why it no longer arrives wearing `crossingHasNoDirection` — the
     * key that also covers two coincident faces and a surface against itself,
     * neither of which is a cut through a vertex.
     */
    const cone = cone45(5, tol());
    const cutter = nurbsSurface(
      {
        degreeU: 1,
        degreeV: 1,
        controls: [
          [v3(0, -8, -8), v3(0, -8, 8)],
          [v3(0, 8, -8), v3(0, 8, 8)],
        ],
        knotsU: [0, 0, 1, 1],
        knotsV: [0, 0, 1, 1],
      },
      tol(),
    );
    if (!cutter.ok) throw new Error(cutter.refusal.key);
    const s = crossingNear(cone, cutter.value, { u1: 0.3, v1: 0.9, u2: 0.5, v2: 0.5 }, tol());
    if (!s.ok) throw new Error(`expected the apex to be found: ${s.refusal.key}`);
    const r = traceCrossing(cone, cutter.value, s.value, tol(1e-9, 1e-4));
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.crossingDidNotConverge": () => {
    /**
     * ⚠ A single Newton step, from a guess that needs more than one. The
     * surfaces DO cross here — this is the budget running out, not the geometry
     * failing, which is why it is a different refusal from the one above.
     */
    const r = crossingNear(
      unitSphere(),
      flatPlaneAt(4.5),
      { u1: 0.2, v1: 0.05, u2: 0.5, v2: 0.5 },
      tol(),
      1,
    );
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.loftSectionsIncompatible": () => {
    /**
     * ⚠ A degree-2 section and a degree-1 one. Refused rather than reconciled:
     * degree elevation changes the curve, and a caller who did not ask for that
     * gets back a surface whose parametrisation is not the one it handed in.
     */
    const a = nurbsCurve(
      { degree: 2, knots: [0, 0, 0, 1, 1, 1], controls: [v3(0, 0, 0), v3(1, 1, 0), v3(2, 0, 0)] },
      tol(),
    );
    const b = nurbsCurve(
      { degree: 1, knots: [0, 0, 1, 1], controls: [v3(0, 0, 5), v3(2, 0, 5)] },
      tol(),
    );
    if (!a.ok || !b.ok) throw new Error("sections");
    const r = ruledSurface(a.value, b.value, tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.surfaceHasNoExtent": () => {
    /**
     * ⚠ Four identical control points. Before this key existed the surface
     * BUILT, and tessellating it gave eight zero-area triangles reporting
     * `withinTolerance: true` — every statement true and the caller left with
     * nothing that renders.
     */
    const r = nurbsSurface(
      {
        degreeU: 1,
        degreeV: 1,
        controls: [
          [v3(1, 1, 1), v3(1, 1, 1)],
          [v3(1, 1, 1), v3(1, 1, 1)],
        ],
        knotsU: [0, 0, 1, 1],
        knotsV: [0, 0, 1, 1],
      },
      tol(),
    );
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.surfaceNormalUndefined": () => {
    /**
     * ⚠⚠ A POLE of a rational sphere, where a whole edge of the control net
     * collapses to one point. `surfaceNormalAt` returns exactly `(0, 0, 0)`
     * there — measured, not argued — and a caller asking for a direction gets
     * a `Vec3` with nothing to say the vector has none.
     */
    const R = 5;
    const w = Math.SQRT1_2;
    const circle: [number, number][] = [
      [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0],
    ];
    const meridian: [number, number][] = [[0, -R], [R, -R], [R, 0], [R, R], [0, R]];
    const mw = [1, w, 1, w, 1];
    const built = nurbsSurface(
      {
        degreeU: 2,
        degreeV: 2,
        controls: circle.map(([cx, cy]) => meridian.map(([rho, z]) => v3(cx * rho, cy * rho, z))),
        weights: circle.map((_, i) => meridian.map((_, j) => (i % 2 === 1 ? w : 1) * mw[j])),
        knotsU: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4],
        knotsV: [0, 0, 0, 1, 1, 2, 2, 2],
      },
      tol(),
    );
    if (!built.ok) throw new Error(built.refusal.key);
    // v = 0 is the south pole.
    const r = unitNormalAt(built.value, 1.5, 0, tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.filletSolidNotFinite": () => {
    /**
     * ⚠⚠ A cylinder whose radius is NaN. Before this key existed it returned
     * `ok: true` with a volume of NaN and an area of NaN — a successful result
     * carrying a number nobody can use, which is the worst category this
     * project names. Found by asking why `filletExtrusion` checked finiteness
     * and its four siblings did not.
     */
    const r = filletSolid({ kind: "cylinder", radius: Number.NaN, height: 20 }, 1, tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.profileSelfIntersects": () => {
    /**
     * ⚠ A bow-tie extrusion profile. Before this key existed it refused
     * `filletRadiusTooLarge` at every radius from 1 down to 1e-6 on a 10x10
     * profile — a refusal that is false, and that sends a drafter to make the
     * radius smaller forever.
     */
    const r = filletSolid(
      { kind: "extrusion", loop: [v2(0, 0), v2(10, 10), v2(10, 0), v2(0, 10)], height: 5 },
      0.5,
      tol(),
    );
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.areaLoopSelfIntersects": () => {
    /**
     * The bow-tie that used to trigger `areaBooleanOpenResult`, which is where
     * it always belonged: closed by adjacency — every edge starts where the
     * last ended — but crossing itself at (5, 5), so it encloses 25 under the
     * even-odd rule a hatch is filled with and 0 under the signed rule this
     * kernel measures with.
     */
    const bowtie = {
      outer: {
        edges: [
          { kind: "line" as const, from: v2(0, 0), to: v2(10, 10) },
          { kind: "line" as const, from: v2(10, 10), to: v2(10, 0) },
          { kind: "line" as const, from: v2(10, 0), to: v2(0, 10) },
          { kind: "line" as const, from: v2(0, 10), to: v2(0, 0) },
        ],
      },
      holes: [],
    };
    const inner = {
      outer: {
        edges: [
          { kind: "line" as const, from: v2(3, 3), to: v2(7, 3) },
          { kind: "line" as const, from: v2(7, 3), to: v2(7, 7) },
          { kind: "line" as const, from: v2(7, 7), to: v2(3, 7) },
          { kind: "line" as const, from: v2(3, 7), to: v2(3, 3) },
        ],
      },
      holes: [],
    };
    const r = areaBoolean(bowtie, inner, "union", tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.areaFeatureBelowTolerance": () => {
    /**
     * ⚠ A square whose side is TEN times the modelling tolerance. Measured,
     * before this refusal existed: it returned six areas totalling 0.000 with
     * ok: true. The band from 2x to 10x was silently wrong; 1x already failed
     * to close, and 50x is the first ratio reliably right.
     */
    const t = tol(1e-9, 1e-3);
    const s = 1e-8;
    const sq = (x: number, y: number) => ({
      outer: { edges: [
        { kind: "line" as const, from: v2(x, y), to: v2(x + s, y) },
        { kind: "line" as const, from: v2(x + s, y), to: v2(x + s, y + s) },
        { kind: "line" as const, from: v2(x + s, y + s), to: v2(x, y + s) },
        { kind: "line" as const, from: v2(x, y + s), to: v2(x, y) },
      ] },
      holes: [],
    });
    const r = areaBoolean(sq(0, 0), sq(s / 2, s / 2), "union", t);
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.areaLoopTooLargeToMeasure": () => {
    /**
     * ⚠ A square 1e160 across. Every coordinate is finite — `nonFiniteEdge`
     * returns null — but the shoelace squares them, so the area comes out
     * Infinity and the self-intersection test reports three crossings a square
     * does not have. Before this key the refusal was `areaLoopSelfIntersects`,
     * naming a cause the geometry does not have.
     */
    const sq = (s: number, ox = 0) => ({
      edges: [
        edgeFromBulge(v2(ox, 0), v2(ox + s, 0), 0 as never, 1e-9),
        edgeFromBulge(v2(ox + s, 0), v2(ox + s, s), 0 as never, 1e-9),
        edgeFromBulge(v2(ox + s, s), v2(ox, s), 0 as never, 1e-9),
        edgeFromBulge(v2(ox, s), v2(ox, 0), 0 as never, 1e-9),
      ],
    });
    const r = areaBoolean(
      { outer: sq(1e160), holes: [] },
      { outer: sq(1e160, 5e159), holes: [] },
      "union",
      tol(),
    );
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.sewBudgetNotUsable": () => {
    const r = sewShell({ positions: [], triangles: [] }, Number.NaN);
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.sewChainWiderThanBudget": () => {
    /**
     * Three points in a row, each 1 apart. A budget of 1 joins the first to
     * the second and the second to the third, and the group it makes is 2
     * wide — which is the whole hazard, in three vertices.
     */
    const r = sewShell(
      {
        positions: [v3(0, 0, 0), v3(1, 0, 0), v3(2, 0, 0)],
        triangles: [[0, 1, 2] as const],
      },
      1,
    );
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.sewCollapsesTriangle": () => {
    // One triangle with a 0.1-long side, sewn with a budget of 0.5.
    const r = sewShell(
      {
        positions: [v3(0, 0, 0), v3(0.1, 0, 0), v3(0, 10, 0)],
        triangles: [[0, 1, 2] as const],
      },
      0.5,
    );
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.areaLoopNotClosed": () => {
    const open = {
      outer: { edges: [{ kind: "line" as const, from: v2(0, 0), to: v2(1, 0) }] },
      holes: [],
    };
    const r = areaBoolean(open, open, "union", tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },

  // ── Fillets on parametric primitives ──────────────────────────────────────
  "geometry.refuse.filletRadiusNotPositive": () => {
    const r = filletSolid({ kind: "box", length: 10, width: 10, height: 10 }, 0, tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.filletRadiusTooLarge": () => {
    // ⚠ r = H/2 exactly. Not "too big by a lot" — the boundary itself, which is
    // where an off-by-one comparison would let through.
    const r = filletSolid({ kind: "box", length: 40, width: 30, height: 20 }, 10, tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.filletSolidIsMesh": () => {
    // The body that matters most: once two solids are booleaned, the result is a mesh.
    const r = filletDraftSolid({ kind: "boolean" }, 2, tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.filletSolidUnknownKind": () => {
    // A kind Draft does not have and this adapter has never seen.
    const r = filletDraftSolid({ kind: "metaball" }, 2, tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.filletSolidNotPrimitive": () => {
    /**
     * ⚠⚠ **A `pyramid` — and this fixture has now been rewritten TWICE by the
     * same force, which is the argument for having it.**
     *
     * It named a `sphere` until spheres moved to `filletSolidHasNoEdge`, a
     * `wedge` until wedges became filletable as the extrusion they are, and a
     * `pyramid` until that was built too. Every time the key stayed reachable
     * and every time this test is what said so —
     * ⚠ the list `KNOWN_UNFILLETABLE` shortens as bodies get built, and a
     * refusal whose only example has been built is a refusal nobody can reach.
     *
     * ⚠⚠ **`sweep` and `loft` are all that remain, and they are the last two.**
     * When either is built this comment needs the other; when both are, the key
     * cannot be repaired by choosing another kind and should be **DELETED**
     * rather than kept alive by a fixture invented for it.
     */
    const r = filletDraftSolid({ kind: "sweep" }, 2, tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.filletEdgeNotSelected": () => {
    const r = filletBoxEdges({ kind: "box", length: 10, width: 10, height: 10 }, [], 2, tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.filletEdgeNotFound": () => {
    const r = filletBoxEdges(
      { kind: "box", length: 10, width: 10, height: 10 },
      ["+x+q" as BoxEdgeId], 2, tol(),
    );
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.filletEdgeNotStraight": () =>
    fromFixture("i.step", "geometry.refuse.filletEdgeNotStraight", tol(1e-7, 0.05)),
  "geometry.refuse.filletFaceNotPlanar": () => {
    /**
     * ⚠⚠ Constructed, because the curved-edge check fires first on every
     * fixture: a straight edge beside a cylinder is a SEAM, and a seam's two
     * faces are the same cylinder. This is a plane meeting a cylinder along a
     * straight edge — a real configuration, and one the corpus does not hold.
     */
    const frame = {
      origin: { x: 0, y: 0, z: 0 },
      x: { x: 1, y: 0, z: 0 },
      y: { x: 0, y: 1, z: 0 },
      z: { x: 0, y: 0, z: 1 },
    };
    const solid = {
      id: 1, closed: true, name: "", mesh: { positions: [], triangles: [] },
      facesMeshed: 2, facesBoundaryLimited: 0, facesRefused: [], worstDeviation: 0,
      rings: 2, vertices: 2,
      faces: [
        { id: 10, surface: { kind: "plane" as const, id: 0, placement: frame } },
        { id: 11, surface: { kind: "cylinder" as const, id: 1, placement: frame, radius: 3 } },
      ],
      edges: [{
        id: 5,
        curve: { kind: "line" as const, id: 6, origin: { x: 0, y: 0, z: 0 }, direction: { x: 1, y: 0, z: 0 } },
        faces: [10, 11] as readonly [number, number],
        ends: [1, 2] as readonly [number, number],
        from: { x: 0, y: 0, z: 0 }, to: { x: 5, y: 0, z: 0 },
      }],
      edgesRefused: [],
    };
    const r = filletImportedEdge(solid as never, 5, 1, tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.filletFaceNotRetained": () => {
    /**
     * ⚠⚠ An edge naming a face the reader could not read. Constructed rather
     * than found, because every fixture in the corpus reads every face — and a
     * refusal that only fires on a file nobody has is still a refusal a drafter
     * can reach with a file nobody has yet.
     */
    const solid = {
      id: 1, closed: true, name: "", mesh: { positions: [], triangles: [] },
      facesMeshed: 1, facesBoundaryLimited: 0, facesRefused: [], worstDeviation: 0,
      rings: 1, vertices: 2, faces: [{ id: 10, surface: {
        kind: "plane",
        id: 0,
        placement: {
          origin: { x: 0, y: 0, z: 0 },
          x: { x: 1, y: 0, z: 0 },
          y: { x: 0, y: 1, z: 0 },
          z: { x: 0, y: 0, z: 1 },
        },
      } }],
      edges: [{
        id: 5,
        curve: { kind: "line" as const, id: 6, origin: { x: 0, y: 0, z: 0 }, direction: { x: 1, y: 0, z: 0 } },
        faces: [10, 11] as readonly [number, number],
        ends: [1, 2] as readonly [number, number],
        from: { x: 0, y: 0, z: 0 }, to: { x: 5, y: 0, z: 0 },
      }],
      edgesRefused: [],
    };
    const r = filletImportedEdge(solid as never, 5, 1, tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.filletEndNotSquare": () => {
    // ⚠ Constructed: a box's edges all terminate square, so no fixture witnesses
    // this. A vertical edge capped by a plane tilted 30 degrees off square.
    const frame = (z: { x: number; y: number; z: number }) => ({
      origin: { x: 0, y: 0, z: 0 },
      x: { x: 1, y: 0, z: 0 },
      y: { x: 0, y: 1, z: 0 },
      z,
    });
    const plane = (id: number, z: { x: number; y: number; z: number }) =>
      ({ id, surface: { kind: "plane" as const, id, placement: frame(z) } });
    const edge = (id: number, from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }, faces: [number, number], ends: [number, number]) => ({
      id,
      curve: { kind: "line" as const, id: id + 100, origin: from, direction: { x: 0, y: 0, z: 1 } },
      faces: faces as readonly [number, number],
      ends: ends as readonly [number, number],
      from,
      to,
    });
    const solid = {
      id: 1, closed: true, name: "", mesh: { positions: [], triangles: [] },
      facesMeshed: 3, facesBoundaryLimited: 0, facesRefused: [], worstDeviation: 0,
      rings: 3, vertices: 2,
      faces: [
        plane(10, { x: 1, y: 0, z: 0 }),
        plane(11, { x: 0, y: 1, z: 0 }),
        plane(12, { x: 0, y: Math.sin(Math.PI / 6), z: Math.cos(Math.PI / 6) }),
      ],
      edges: [
        edge(5, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 10 }, [10, 11], [1, 2]),
        edge(6, { x: 0, y: 0, z: 10 }, { x: 4, y: 0, z: 10 }, [10, 12], [2, 3]),
      ],
      edgesRefused: [],
    };
    const r = filletImportedEdge(solid as never, 5, 1, tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.filletEdgeTangent": () =>
    fromFixture("n.step", "geometry.refuse.filletEdgeTangent", tol(1e-7, 0.05)),
  "geometry.refuse.filletSelectionInteracts": () => {
    // ⚠ A rim and an upright edge of the same extrusion. They always meet —
    // every vertical edge ends on both rims — so no radius makes this legal.
    const r = filletExtrusionEdges(
      {
        kind: "extrusion",
        loop: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }],
        height: 6,
      },
      ["+z", "v0"],
      1,
      tol(),
    );
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.filletConcaveEdgeUnsupported": () => {
    const r = filletExtrusionEdges(
      {
        kind: "extrusion",
        loop: [
          { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 },
          { x: 5, y: 10 }, { x: 5, y: 4 }, { x: 0, y: 4 },
        ],
        height: 5,
      },
      ["v4"], 1, tol(),
    );
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.stepEdgeNotManifold": () => {
    // ⚠ h.step's second body is an OPEN SHELL: one face whose four edges are
    // each used once. A boundary, and a rolling ball has no dihedral there.
    const text = readFileSync(new URL("./step/fixtures/h.step", import.meta.url), "utf8");
    const t = tolerance(1e-7, 0.05);
    if (!t.ok) throw new Error("tolerance");
    const r = importStep(text, t.value);
    if (!r.ok) throw new Error("h.step must import");
    const open = r.value.solids.find((s) => !s.closed);
    const first = open?.edgesRefused[0];
    if (!first) throw new Error("expected a refused boundary edge");
    return first.refusal;
  },
  "geometry.refuse.filletApexIsNotAnEdge": () => {
    const r = filletConeEdges(
      { kind: "cone", radius: 10, topRadius: 0, height: 15 }, ["+z"], 2, tol(),
    );
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.filletWouldSelfIntersect": () => {
    const r = filletBoxEdges(
      { kind: "box", length: 20, width: 5, height: 9 },
      ["+x+y", "+x-y"], 3, tol(),
    );
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.filletSolidHasNoEdge": () => {
    const r = filletDraftSolid({ kind: "sphere" }, 2, tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.filletSolidDegenerate": () => {
    const r = filletSolid({ kind: "box", length: 10, width: 0, height: 10 }, 1, tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.toleranceNotPositive": () => {
    const t = tolerance(0, 1e-6);
    if (t.ok) throw new Error("expected a refusal");
    return t.refusal;
  },
  "geometry.refuse.toleranceNotFinite": () => {
    const t = tolerance(Number.NaN, 1e-6);
    if (t.ok) throw new Error("expected a refusal");
    return t.refusal;
  },

  "geometry.refuse.degreeNotAnInteger": () =>
    badCurve({ degree: 2.5, controls: ok3, knots: [0, 0, 0, 1, 2, 2, 2] }),
  "geometry.refuse.degreeBelowOne": () =>
    badCurve({ degree: 0, controls: ok3, knots: [0, 0, 1, 2, 3] }),
  "geometry.refuse.tooFewControlPoints": () =>
    badCurve({ degree: 4, controls: ok3, knots: [0, 0, 0, 0, 0, 1, 1, 1, 1, 1] }),
  "geometry.refuse.knotCountMismatch": () =>
    badCurve({ degree: 3, controls: ok3, knots: [0, 0, 0, 1, 1, 1, 1] }),
  "geometry.refuse.knotNotFinite": () =>
    badCurve({ degree: 1, controls: [v3(0, 0, 0), v3(1, 0, 0)], knots: [0, 0, Number.NaN, 1] }),
  "geometry.refuse.knotsNotNonDecreasing": () =>
    badCurve({
      degree: 1,
      controls: [v3(0, 0, 0), v3(1, 0, 0), v3(2, 0, 0)],
      knots: [0, 0, 1, 0.5, 1],
    }),
  "geometry.refuse.coordinateNotFinite": () =>
    badCurve({
      degree: 1,
      controls: [v3(0, 0, 0), v3(Number.POSITIVE_INFINITY, 0, 0)],
      knots: [0, 0, 1, 1],
    }),
  "geometry.refuse.weightCountMismatch": () =>
    badCurve({ ...cubic, weights: [1, 1, 1] }),
  "geometry.refuse.weightNotPositive": () =>
    badCurve({ ...cubic, weights: [1, 1, 0, 1] }),
  "geometry.refuse.emptyDomain": () =>
    // Degenerate but well-formed: the knots are non-decreasing and correctly
    // counted, and the curve is defined over nothing at all.
    badCurve({ degree: 1, controls: [v3(0, 0, 0), v3(1, 0, 0)], knots: [0, 0, 0, 0] }),
  "geometry.refuse.collapsedStartSpan": () =>
    badCurve({ degree: 2, controls: ok3, knots: [0, 0, 0, 0, 1, 1, 1] }),
  "geometry.refuse.collapsedEndSpan": () =>
    badCurve({ degree: 2, controls: ok3, knots: [0, 0, 0, 1, 1, 1, 1] }),

  "geometry.refuse.parameterOutsideDomain": () => {
    const c = nurbsCurve(cubic, tol());
    if (!c.ok) throw new Error("unreachable");
    const p = pointAt(c.value, 2);
    if (p.ok) throw new Error("expected a refusal");
    return p.refusal;
  },
  "geometry.refuse.distanceOutsideCurve": () => {
    const t = tol();
    const c = nurbsCurve(cubic, t);
    if (!c.ok) throw new Error("unreachable");
    const table = arcLength(c.value, t);
    if (!table.ok) throw new Error("unreachable");
    const p = table.value.paramAt(table.value.total * 2);
    if (p.ok) throw new Error("expected a refusal");
    return p.refusal;
  },

  // ⚠ The three below are the CONVERGENCE refusals, and reaching them takes a
  // tolerance no drawing would ask for — which is the honest description of
  // them. They exist so that an iteration terminates with a reason instead of
  // with its last iterate, and a tolerance of 1e-300 is simply the
  // cheapest way to prove the reason arrives.
  "geometry.refuse.lengthDidNotConverge": () => {
    const t = tol(1e-300, 1e-6);
    const c = nurbsCurve({ ...cubic, weights: [1e-4, 1, 1e4, 1] }, t);
    if (!c.ok) throw new Error("unreachable");
    const table = arcLength(c.value, t);
    if (table.ok) throw new Error("expected a refusal");
    return table.refusal;
  },
  "geometry.refuse.parameterSearchDidNotConverge": () => {
    // ⚠ A NARROW band, and finding it is the interesting part. Below about
    // 3e-16 the quadrature stops converging first and this refusal is masked by
    // `lengthDidNotConverge`; above it, every target is hit. At 3e-16 on the
    // circle the integral still converges and the inversion cannot land on
    // roughly one target in eight — which is the honest shape of this refusal:
    // it is what a caller gets for asking the inversion for more digits than
    // the integral it inverts actually has.
    const t = tol(3e-16, 1e-6);
    const c = nurbsCurve(circle, t);
    if (!c.ok) throw new Error("unreachable");
    const table = arcLength(c.value, t);
    if (!table.ok) throw new Error(`length refused first: ${table.refusal.key}`);
    for (let i = 1; i < 40; i++) {
      const p = table.value.paramAt((table.value.total * i) / 40);
      if (!p.ok) return p.refusal;
    }
    throw new Error("expected a refusal");
  },
  "geometry.refuse.tessellationDidNotConverge": () => {
    /**
     * ⚠⚠ This used to call `tessellate`, which REFUSED on non-convergence.
     * It no longer does — it reports the doubt with a flag, because a refusal
     * asserts the answer is unusable where the flag says only that it was not
     * verified, and the weaker claim is the true one.
     *
     * The refusal did not disappear: it moved to the caller that genuinely
     * needs the guarantee. A STEP edge that will not converge must become a
     * REFUSED FACE, counted and named in T6's degradation report, or T6 stops
     * saying what it lost. So this reaches it where it now lives.
     */
    const t = tol(1e-9, 1e-300);
    const c = nurbsCurve(cubic, t);
    if (!c.ok) throw new Error("unreachable");
    const [lo, hi] = domainOf(c.value);
    const result = tessellateStepCurve({ kind: "bspline", id: 1, curve: c.value }, lo, hi, t);
    if (result.ok) throw new Error("expected a refusal");
    return result.refusal;
  },

  "geometry.refuse.silhouetteDirectionDegenerate": () => {
    const cube = {
      vertices: [v3(0, 0, 0), v3(1, 0, 0), v3(1, 1, 0), v3(0, 1, 0), v3(0, 0, 1), v3(1, 0, 1), v3(1, 1, 1), v3(0, 1, 1)],
      triangles: [
        [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4],
        [2, 3, 7], [2, 7, 6], [1, 2, 6], [1, 6, 5], [0, 4, 7], [0, 7, 3],
      ] as [number, number, number][],
    };
    const r = silhouette(cube, v3(0, 0, 0), tol());
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  "geometry.refuse.silhouetteDidNotConverge": () => {
    // ⚠ A torus seen near edge-on genuinely covers part of its own outline, so
    // the answer is the sweep's rather than the shoelace sum's — an explicitly
    // approximate number. Asked to hold that quadrature to a TESSELLATION
    // tolerance of 1e-13, it cannot, and says so rather than returning its last
    // iterate. At 1e-4 the same call returns 106.068 against a raster's 106.070.
    const nu = 48;
    const nv = 24;
    const vertices = [];
    for (let i = 0; i < nu; i++) {
      for (let j = 0; j < nv; j++) {
        const a = (2 * Math.PI * i) / nu;
        const b = (2 * Math.PI * j) / nv;
        vertices.push(v3((6 + 2 * Math.cos(b)) * Math.cos(a), (6 + 2 * Math.cos(b)) * Math.sin(a), 2 * Math.sin(b)));
      }
    }
    const at = (i: number, j: number): number => ((i % nu) + nu) % nu * nv + (((j % nv) + nv) % nv);
    const triangles: [number, number, number][] = [];
    for (let i = 0; i < nu; i++) {
      for (let j = 0; j < nv; j++) {
        triangles.push([at(i, j), at(i + 1, j), at(i + 1, j + 1)]);
        triangles.push([at(i, j), at(i + 1, j + 1), at(i, j + 1)]);
      }
    }
    const r = silhouette({ vertices, triangles }, v3(0, Math.sin(1.2), Math.cos(1.2)), tol(1e-9, 1e-13));
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },

  /**
   * ⚠⚠ **A cylinder and a plane TANGENT along a ruling.** They meet, and the
   * meeting is not a cut: `n₁ × n₂` has no direction left in it, so neither
   * piece of the "cut" has a side. Measured `sin θ = 1.26e-16` against a floor
   * of `EPSILON * 8 = 1.78e-15`, while every real cut in this repository is at
   * 0.8 or above.
   */
  "geometry.refuse.cutSideTangent": () => {
    const t = tol();
    // ⚠ The SAME fixture `crossingHasNoDirection` uses, and that is the point:
    // the tracer refuses this configuration when it tries to march it, and this
    // key is the same fact asked of crossings a caller already holds.
    const c = tangentCylinder();
    const curve: SurfaceCrossing[] = [];
    for (const v of [0.4, 0.6]) {
      const x = crossingNear(c.cylinder, c.plane, { u1: 0, v1: v, u2: 0.5, v2: v }, t);
      if (!x.ok) throw new Error(`grazing crossing: ${x.refusal.key}`);
      curve.push(x.value);
    }
    const r = cutTransversality(c.cylinder, c.plane, curve, t);
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  /**
   * ⚠⚠ **A DOUBLE CONE cut by a plane through its axis.** `cone45` is both
   * nappes and its control points are negated below the apex, so walking `v`
   * past the apex reverses the surface — and the region on one side of the
   * isoline `u = 2` sits at `y > 0` above the apex and `y < 0` below it. It is
   * genuinely on both sides of the cutter, at `sin θ = 1` throughout, so this
   * is not a tangency under another name.
   *
   * ⚠ The apex itself is skipped: the normal is undefined there and that is a
   * different refusal.
   */
  "geometry.refuse.cutRegionStraddles": () => {
    const t = tol();
    const patch = cone45(6, t);
    const axial = flat(v3(0, 0, 0), v3(1, 0, 0), v3(0, 0, 1), 12, t);
    const curve: SurfaceCrossing[] = [];
    for (const v1 of [0, 0.25, 0.5, 0.75, 1.5, 1.75, 2]) {
      const c = crossingNear(patch, axial, { u1: 2, v1, u2: 0.5, v2: 0.5 }, t);
      if (!c.ok) throw new Error(`axial crossing: ${c.refusal.key}`);
      curve.push(c.value);
    }
    const param = curve.map((c) => v2(c.u1, c.v1));
    const loops = trimLoopsFromCurve(patch, [v2(2, 0), ...param, v2(2, 2)], t);
    if (!loops.ok) throw new Error(`loops: ${loops.refusal.key}`);
    const r = solidSideFromCut(patch, axial, loops.value, curve, { op: "unite", sense: "outward" }, t);
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  /**
   * ⚠ Loops from a DIFFERENT cut of the same patch. Neither walks this cut, so
   * neither can be said to be on a side of it — and choosing by area, or by
   * order, would be the guess the whole file exists to avoid.
   */
  "geometry.refuse.cutRegionsNotOpposed": () => {
    const cut = squareCutByPlane();
    const other = trimLoopsFromCurve(cut.patch, [v2(0, 0.25), v2(1, 0.25)], cut.t);
    if (!other.ok) throw new Error(`loops: ${other.refusal.key}`);
    const r = solidSideFromCut(cut.patch, cut.cutter, other.value, cut.curve, { op: "unite", sense: "outward" }, cut.t);
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },
  /** ⚠ A retained-point pick exactly ON the cut, which belongs to both pieces. */
  "geometry.refuse.cutPickOnBoundary": () => {
    const cut = squareCutByPlane();
    const on = cut.curve[1];
    const r = solidSideAtParameter(cut.loops, v2(on.u1, on.v1), cut.t);
    if (r.ok) throw new Error("expected a refusal");
    return r.refusal;
  },

  "geometry.refuse.notPlanarXY": () => {
    const t = tol();
    const c = nurbsCurve({ ...cubic, controls: [...cubic.controls.slice(0, 3), v3(6, 0, 1)] }, t);
    if (!c.ok) throw new Error("unreachable");
    const adapted = draftCurve(c.value, t);
    if (adapted.ok) throw new Error("expected a refusal");
    return adapted.refusal;
  },
  "geometry.refuse.tangentUndefined": () => {
    const t = tol();
    // Three coincident leading control points: at u = 0 the first derivative
    // vanishes (P1 − P0 = 0) and so does the second (P2 − 2P1 + P0 = 0), so the
    // direction of travel is not determined by either.
    const a = v3(0, 0, 0);
    const c = nurbsCurve(
      {
        degree: 3,
        controls: [a, a, a, v3(4, 3, 0), v3(8, 0, 0)],
        knots: [0, 0, 0, 0, 1, 2, 2, 2, 2],
      },
      t,
    );
    if (!c.ok) throw new Error("unreachable");
    const span = draftSpan(c.value, t);
    if (!span.ok) throw new Error(`span refused: ${span.refusal.key}`);
    return caught(() => span.value.at(0));
  },
};

