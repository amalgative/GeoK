import { describe, expect, it } from "vitest";

import { cross, dot, length, v2, type Vec3 } from "../../src/core/vec";
import { loopArea, type Edge, type Loop } from "../../src/area/area";
import { crossingNear, type SurfaceCrossing } from "../../src/nurbs/intersect3";
import { surfaceJetAt, surfacePointAt, unitNormalAt } from "../../src/nurbs/surface";
import { traceCrossing } from "../../src/nurbs/traceCrossing";
import { trimLoopsFromCurve, type TrimLoops } from "../../src/nurbs/trimLoops";
import { trimmedSurface } from "../../src/nurbs/trimmed";
import { trimmedMesh } from "../../src/nurbs/trimmedMesh";
import {
  cutTransversality,
  keptSideFor,
  solidSideAtParameter,
  solidSideFromCut,
  type CutIntent,
} from "../../src/nurbs/solidSide";
import { conePatch } from "./cutCone";
import { cone45, cylinderZ, plane, tol } from "./quadrics";

/**
 * ⚠⚠⚠ **Which of the two regions a cut produces is SOLID.**
 *
 * `trimLoopsFromCurve` hands back both and says the choice is the caller's.
 * That is right about the INTENT and it left the geometry unclaimed: once a
 * caller has said which boolean it is performing, which region lies on which
 * side of the cutting surface is an exact, closed-form, SIGNED question.
 * `src/nurbs/solidSide.ts` answers it and this file is what it is checked
 * against.
 *
 * ## ⚠⚠ The oracle is the cutting plane's OWN equation, not this package
 *
 * The cut cone below is cut by the plane through `(0,0,4)` spanned by `(1,0,1)`
 * and `(0,1,0)`, whose normal is `(1,0,1) × (0,1,0) = (−1, 0, 1)` — so
 * `f(p) = −p.x + p.z − 4` is positive on exactly the side the kernel calls
 * `positiveNormal`. `f` is written here from the plane's defining vectors and
 * evaluated at the MESHED vertices of each region, so nothing in the check
 * passes through `solidSide.ts`, `surfaceNormalAt`, or the tracer.
 *
 * ⚠ **And it is signed, deliberately.** Every area measure in this repository
 * is `|u × v| / 2` and a winding bug shipped past twelve of them; a region
 * selector is exactly the kind of code whose failure is a sign. The assertions
 * below are on `min f` and `max f` of each region separately — an inverted
 * answer swaps them and there is nothing symmetric left to hide in.
 *
 * ⚠⚠ **The margins are asserted, not just the signs.** Region 0 reaches
 * `f = −4` and region 1 reaches `f = +6`. If both regions merely hugged the
 * plane, `min f ≥ 0` would pass for a selector that picked at random — so each
 * region is also required to REACH its far side. That is the difference between
 * a fixture and a fixture that can distinguish.
 */

/**
 * ⚠ The cone and the plane come from the shared fixtures — `cutCone.ts` and
 * `quadrics.ts` — because a second cone built slightly differently here would
 * be a different fixture wearing the first one's name. What is repeated is the
 * plumbing (trace, loops, mesh), because `cutAndMesh` exposes neither the
 * traced curve nor the loops and this file needs both.
 */
const t = (e = 1e-3) => tol(1e-11, e);

interface Cut {
  readonly patch: ReturnType<typeof conePatch>;
  readonly cutter: ReturnType<typeof plane>;
  readonly curve: readonly SurfaceCrossing[];
  readonly loops: TrimLoops;
}

let memo: Cut | null = null;
const theCut = (): Cut => {
  if (memo !== null) return memo;
  const patch = conePatch(1, 5);
  const cutter = plane([0, 0, 4], [1, 0, 1], [0, 1, 0], 12, t());
  let seed: SurfaceCrossing | null = null;
  for (const u1 of [0.2, 1.2, 2.2, 3.2]) {
    const s = crossingNear(patch, cutter, { u1, v1: 0.5, u2: 0.5, v2: 0.5 }, t());
    if (s.ok) {
      seed = s.value;
      break;
    }
  }
  if (seed === null) throw new Error("no seed");
  const traced = traceCrossing(patch, cutter, seed, t(), 400_000);
  if (!traced.ok) throw new Error(traced.refusal.key);
  const loops = trimLoopsFromCurve(patch, traced.value.points.map((p) => v2(p.u1, p.v1)), t());
  if (!loops.ok) throw new Error(loops.refusal.key);
  memo = { patch, cutter, curve: traced.value.points, loops: loops.value };
  return memo;
};

/** The cutting plane's own signed equation — written from its two spans. */
const f = (p: Vec3): number => -p.x + p.z - 4;

/** The `f` range over a region's MESHED vertices, and how many there were. */
const meshRange = (
  cut: Cut,
  which: 0 | 1,
): { readonly lo: number; readonly hi: number; readonly vertices: number } => {
  const tt = t(2e-2);
  const trim = trimmedSurface(cut.patch, { outer: cut.loops.loops[which], holes: [] }, tt);
  if (!trim.ok) throw new Error(trim.refusal.key);
  const m = trimmedMesh(trim.value, tt);
  if (!m.ok) throw new Error(m.refusal.key);
  /**
   * ⚠ This measures which SIDE of a cut a region lies on, which a coarse mesh
   * answers as well as a fine one — but a mesh that ran out of budget has a
   * different vertex count, and `vertices` is returned and asserted on. So the
   * verdict is required rather than ignored.
   */
  if (!m.value.met) {
    throw new Error(`coarse: ${m.value.worstDeviation} > ${m.value.asked}, ${m.value.stoppedBecause}`);
  }
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const p of m.value.mesh.positions) {
    lo = Math.min(lo, f(p));
    hi = Math.max(hi, f(p));
  }
  return { lo, hi, vertices: m.value.mesh.positions.length };
};

const rangeMemo = new Map<number, ReturnType<typeof meshRange>>();
const rangeOf = (cut: Cut, which: 0 | 1) => {
  const hit = rangeMemo.get(which);
  if (hit !== undefined) return hit;
  const made = meshRange(cut, which);
  rangeMemo.set(which, made);
  return made;
};

/** A loop walked the other way round — every edge reversed, in reverse order. */
const reversed = (loop: Loop): Loop => ({
  edges: [...loop.edges]
    .reverse()
    .map((e): Edge =>
      e.kind === "line"
        ? { kind: "line", from: e.to, to: e.from }
        : { kind: "arc", centre: e.centre, radius: e.radius, from: e.to, to: e.from },
    ),
});

const OUT_SUBTRACT: CutIntent = { op: "subtract", role: "minuend", sense: "outward" };
const OUT_INTERSECT: CutIntent = { op: "intersect", sense: "outward" };

describe("⚠⚠ the side a cut keeps, against the cutting plane's own equation", () => {
  it("⚠⚠⚠ picks the region the plane's equation puts on the kept side — both ways", () => {
    const cut = theCut();

    const positive = solidSideFromCut(cut.patch, cut.cutter, cut.loops, cut.curve, OUT_SUBTRACT, t());
    const negative = solidSideFromCut(cut.patch, cut.cutter, cut.loops, cut.curve, OUT_INTERSECT, t());
    expect(positive.ok, positive.ok ? "" : positive.refusal.key).toBe(true);
    expect(negative.ok, negative.ok ? "" : negative.refusal.key).toBe(true);
    if (!positive.ok || !negative.ok) return;

    expect(positive.value.kept).toBe("positiveNormal");
    expect(negative.value.kept).toBe("negativeNormal");
    // ⚠ The two intents must not agree. A selector stuck on one answer passes
    // half of everything below.
    expect(positive.value.solid).not.toBe(negative.value.solid);
    expect(positive.value.discarded).toBe(negative.value.solid);

    // ⚠⚠ The oracle. `min`/`max` of the plane's own signed equation over each
    // region's meshed vertices, with the far-side margin asserted so the
    // fixture can tell a right answer from a lucky one.
    const kept = rangeOf(cut, positive.value.solid);
    const gone = rangeOf(cut, positive.value.discarded);
    expect(kept.vertices, "the kept region meshed to nothing").toBeGreaterThan(1000);
    expect(gone.vertices, "the discarded region meshed to nothing").toBeGreaterThan(1000);
    expect(kept.lo, "a kept-region vertex is on the removed side").toBeGreaterThan(-1e-9);
    expect(gone.hi, "a discarded-region vertex is on the kept side").toBeLessThan(1e-9);
    expect(kept.hi, "the kept region does not reach the far side — the fixture cannot distinguish").toBeGreaterThan(5);
    expect(gone.lo, "the discarded region does not reach the far side").toBeLessThan(-3);
  });

  it("⚠ tests every sample of the cut, and they all agree", () => {
    const cut = theCut();
    const r = solidSideFromCut(cut.patch, cut.cutter, cut.loops, cut.curve, OUT_SUBTRACT, t());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // ⚠ The vacuity guard. `agreed` counting one, or zero, would make the
    // agreement claim vacuous while every assertion above still passed.
    expect(cut.curve.length).toBeGreaterThan(50);
    expect(r.value.agreed).toBe(cut.curve.length);
    // 0.8 measured over all 106 samples; far from the EPSILON*8 floor.
    expect(r.value.transversality).toBeGreaterThan(0.5);
    expect(r.value.transversality).toBeLessThanOrEqual(1);
  });

  /**
   * ⚠⚠ **Reversing a loop must not move the answer, and that is what needs the
   * handedness term.**
   *
   * A region is a region however you walk round it. The selector reads two
   * signs off each loop — the sign of its signed area, and which way it stores
   * the cut — and reversal flips BOTH, so their product is invariant. Drop
   * either factor and this test goes red while the natural-winding test above
   * stays green, because the cut cone's two loops both come out positively
   * wound and cannot tell the two factors apart.
   */
  it("⚠⚠ is unmoved by reversing either loop, and both at once", () => {
    const cut = theCut();
    const base = solidSideFromCut(cut.patch, cut.cutter, cut.loops, cut.curve, OUT_SUBTRACT, t());
    expect(base.ok).toBe(true);
    if (!base.ok) return;

    // ⚠ Measured: BOTH loops of this cut are positively wound (2.741 and 1.259,
    // summing to the domain's 4). Stated as an assertion because the test above
    // is only blind to the handedness term while that stays true.
    expect(loopArea(cut.loops.loops[0])).toBeGreaterThan(0);
    expect(loopArea(cut.loops.loops[1])).toBeGreaterThan(0);

    let checked = 0;
    for (const [a, b] of [[true, false], [false, true], [true, true]] as const) {
      const flipped: TrimLoops = {
        loops: [
          a ? reversed(cut.loops.loops[0]) : cut.loops.loops[0],
          b ? reversed(cut.loops.loops[1]) : cut.loops.loops[1],
        ],
        areas: cut.loops.areas,
      };
      const r = solidSideFromCut(cut.patch, cut.cutter, flipped, cut.curve, OUT_SUBTRACT, t());
      expect(r.ok, r.ok ? "" : `${a}/${b}: ${r.refusal.key}`).toBe(true);
      if (!r.ok) continue;
      expect(r.value.solid, `reversing ${a}/${b} moved the answer`).toBe(base.value.solid);
      checked++;
    }
    expect(checked, "no reversal was actually tried").toBe(3);
  });

  /**
   * ⚠⚠⚠ **Which way the tracer happened to march is not a fact about the
   * solid, and reversing the samples must not move the answer.**
   *
   * The cut's tangent comes out of `n₁ × n₂` up to sign, and the sample order
   * supplies that sign; the loops then supply their own, and the two have to
   * cancel. They do — but the cut cone only ever marches ONE way, so the
   * forward fixture is blind to the whole mechanism. Measured: dropping the
   * sample-order term entirely leaves every other test in this file green and
   * turns the double cone's genuine straddle into a confident answer.
   */
  it("⚠⚠⚠ is unmoved by reversing the order of the samples", () => {
    const cut = theCut();
    const forward = solidSideFromCut(cut.patch, cut.cutter, cut.loops, cut.curve, OUT_SUBTRACT, t());
    const backward = solidSideFromCut(cut.patch, cut.cutter, cut.loops, [...cut.curve].reverse(), OUT_SUBTRACT, t());
    expect(forward.ok && backward.ok).toBe(true);
    if (!forward.ok || !backward.ok) return;
    expect(backward.value.solid, "the march direction changed which region is solid").toBe(forward.value.solid);
    expect(backward.value.agreed).toBe(forward.value.agreed);
  });

  /**
   * ⚠⚠ **It reports the WORST transversality along the cut, not the first.**
   *
   * A scan that stopped after one sample would answer every other question in
   * this file correctly: the cut cone's first sample is 0.8 and its worst is
   * 0.8, to within 1e-13. So the fixture here is a SLICE of the same cut
   * beginning at its most transverse sample — `sin θ = 1` at the start and 0.8
   * at the end, a gap of 0.2 rather than of rounding.
   *
   * ⚠ `cutTransversality` takes no loops, which is what makes a slice a legal
   * input: a slice is a shorter cut, and the question *"how transverse is it"*
   * is about the two surfaces and these points alone.
   */
  it("⚠⚠ scans the whole cut for its worst transversality, not just the start", () => {
    const cut = theCut();
    const sines = cut.curve.map((c) => {
      const a = unitNormalAt(cut.patch, c.u1, c.v1, t());
      const b = unitNormalAt(cut.cutter, c.u2, c.v2, t());
      if (!a.ok || !b.ok) return Number.NaN;
      return length(cross(a.value, b.value));
    });
    const best = sines.indexOf(Math.max(...sines));
    const slice = cut.curve.slice(best);
    expect(slice.length, "the most transverse sample is the last — no slice to take").toBeGreaterThan(10);

    const r = cutTransversality(cut.patch, cut.cutter, slice, t());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // ⚠ The fixture's own distinguishing power, asserted: 0.2 of daylight
    // between the first sample and the worst one, so a scan that stops early
    // cannot pass by rounding.
    expect(sines[best] - r.value.worst, "the slice's ends are too alike to tell").toBeGreaterThan(0.15);
    expect(r.value.at, "the worst sample is the first one — the scan is untested").toBeGreaterThan(0);
    expect(r.value.worst).toBeCloseTo(Math.min(...sines.slice(best)), 12);
  });

  /**
   * ⚠⚠⚠ **Turn the cutting surface's parameterisation round and the answer has
   * to move — that is what "which side of the normal" MEANS.**
   *
   * The same plane spanned by `(0,1,0)` then `(1,0,1)` is the same set of
   * points with `n₂` reversed, and a point at `(u₂, v₂)` on one is at `(v₂, u₂)`
   * on the other — so the crossings transfer exactly, with no second trace and
   * no second tolerance. The patch, the loops and the cut are untouched.
   *
   * ⚠ A selector that had quietly latched onto something else about the regions
   * — which is larger, which came first, which way the patch faces — passes
   * every other test in this file and fails this one. And the second half is
   * the `CutterSense` check: saying `inward` about the reversed plane has to
   * give the original answer back, because it is the same statement about the
   * same material.
   */
  it("⚠⚠⚠ moves to the other region when the cutter's normal is reversed", () => {
    const cut = theCut();
    const back = plane([0, 0, 4], [0, 1, 0], [1, 0, 1], 12, t());
    const swapped: SurfaceCrossing[] = cut.curve.map((c) => ({
      point: c.point,
      u1: c.u1,
      v1: c.v1,
      u2: c.v2,
      v2: c.u2,
      gap: c.gap,
      // ⚠ Carried, not recomputed: swapping the two parameter pairs describes
      // the SAME point on the same two surfaces, and `band` is a property of
      // how those surfaces meet there rather than of which pair is written
      // first. Recomputing it would be a second implementation of the thing
      // this test is holding fixed.
      band: c.band,
    }));
    // ⚠ The transfer is checked before it is used: the same 3D point, to the
    // last bit, or the rest of this test is about a different geometry.
    let moved = 0;
    for (let i = 0; i < swapped.length; i++) {
      const p = surfacePointAt(back, swapped[i].u2, swapped[i].v2);
      expect(Math.hypot(p.x - cut.curve[i].point.x, p.y - cut.curve[i].point.y, p.z - cut.curve[i].point.z)).toBeLessThan(1e-9);
      moved++;
    }
    expect(moved).toBe(cut.curve.length);

    const forward = solidSideFromCut(cut.patch, cut.cutter, cut.loops, cut.curve, OUT_SUBTRACT, t());
    const reverse = solidSideFromCut(cut.patch, back, cut.loops, swapped, OUT_SUBTRACT, t());
    const declared = solidSideFromCut(cut.patch, back, cut.loops, swapped, { op: "subtract", role: "minuend", sense: "inward" }, t());
    expect(forward.ok && reverse.ok && declared.ok).toBe(true);
    if (!forward.ok || !reverse.ok || !declared.ok) return;
    expect(reverse.value.solid, "reversing the cutter's normal left the answer alone").not.toBe(forward.value.solid);
    expect(declared.value.solid, "declaring the reversed normal inward did not undo it").toBe(forward.value.solid);
  });

  /**
   * ⚠⚠ The closed form the file's argument rests on, pinned so it cannot drift:
   * with `t = n₁ × n₂`, `n₂ · (n₁ × t) = −|n₁|² sin²θ` exactly.
   *
   * ⚠ This is a SELF-consistency check and is labelled one. It says the code
   * computes the algebra its comment claims; it says nothing about whether that
   * algebra picks the right region, which is what the oracle above is for.
   */
  it("⚠ the discriminator's magnitude is |n₁|² sin²θ, at every sample", () => {
    const cut = theCut();
    let worst = 0;
    let checked = 0;
    for (const c of cut.curve) {
      const jet = surfaceJetAt(cut.patch, c.u1, c.v1);
      const n1 = cross(jet.du, jet.dv);
      const n1hat = unitNormalAt(cut.patch, c.u1, c.v1, t());
      const n2 = unitNormalAt(cut.cutter, c.u2, c.v2, t());
      if (!n1hat.ok || !n2.ok) continue;
      const sine = length(cross(n1hat.value, n2.value));
      const actual = dot(n2.value, cross(n1, cross(n1, n2.value)));
      const predicted = -(length(n1) ** 2) * sine ** 2;
      worst = Math.max(worst, Math.abs(actual - predicted) / Math.abs(predicted));
      checked++;
    }
    expect(checked).toBe(cut.curve.length);
    expect(worst).toBeLessThan(1e-12);
  });
});

describe("⚠⚠ a second discriminator that reads none of the same things", () => {
  /**
   * ⚠⚠⚠ **Independent, and the word is load-bearing.** `solidSideFromCut`
   * reads the two surfaces' normals and never looks at a loop's shape;
   * `solidSideAtParameter` walks the loops' polygons and never evaluates a
   * normal. Two instruments agreeing is not corroboration when one reads the
   * other — these two share nothing but the loops themselves.
   *
   * ⚠ The points are chosen by the PLANE's equation, so the expected answer
   * comes from neither of them.
   */
  it("⚠⚠ a retained-point pick lands in the region the normals chose", () => {
    const cut = theCut();
    const chosen = solidSideFromCut(cut.patch, cut.cutter, cut.loops, cut.curve, OUT_SUBTRACT, t());
    expect(chosen.ok).toBe(true);
    if (!chosen.ok) return;

    let checked = 0;
    let onPositive = 0;
    let onNegative = 0;
    for (let i = 1; i < 12; i++) {
      for (let j = 1; j < 6; j++) {
        const u = (4 * i) / 12;
        const v = j / 6;
        const here = f(surfacePointAt(cut.patch, u, v));
        // ⚠ Only points unambiguously on one side: a point a hair from the cut
        // is a question about rounding, not about the selector.
        if (Math.abs(here) < 0.5) continue;
        const pick = solidSideAtParameter(cut.loops, v2(u, v), t());
        expect(pick.ok, pick.ok ? "" : `${u},${v}: ${pick.refusal.key}`).toBe(true);
        if (!pick.ok) continue;
        const expected = here > 0 ? chosen.value.solid : chosen.value.discarded;
        expect(pick.value.solid, `pick at ${u},${v} (f = ${here})`).toBe(expected);
        expect(pick.value.discarded).toBe(expected === 0 ? 1 : 0);
        expect(pick.value.clearance).toBeGreaterThan(0);
        checked++;
        if (here > 0) onPositive++;
        else onNegative++;
      }
    }
    // ⚠ The vacuity guard, and it has to be two-sided: a loop that only ever
    // reached points on ONE side of the plane would pass for a `solidSideAtParameter`
    // that returned a constant.
    expect(checked, "no pick was tested").toBeGreaterThan(20);
    expect(onPositive, "no pick on the positive side").toBeGreaterThan(3);
    expect(onNegative, "no pick on the negative side").toBeGreaterThan(3);
  });

  it("⚠ refuses a pick that lies ON the cut rather than inside either piece", () => {
    const cut = theCut();
    const mid = cut.curve[Math.floor(cut.curve.length / 2)];
    const r = solidSideAtParameter(cut.loops, v2(mid.u1, mid.v1), t());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.key).toBe("geometry.refuse.cutPickOnBoundary");
  });
});

describe("⚠⚠ what it refuses, and why each case is real", () => {
  /**
   * ⚠⚠⚠ **A DOUBLE CONE cut by a plane through its axis — the region really is
   * on both sides, and the cut is perfectly transverse while it happens.**
   *
   * `cone45` is both nappes, joined at the apex in the middle of `v`, and its
   * control points are NEGATED below the apex — so walking `v` past the apex
   * reverses the surface. Measured: `n̂₁` is `(0.707, 0, 0.707)` below the apex
   * and `(−0.707, 0, −0.707)` above it, and the region on one side of the
   * isoline `u = 2` sits at `y > 0` above and `y < 0` below. There is no answer
   * to give and the refusal says which sample disagreed.
   *
   * ⚠ `sin θ = 1` exactly at every sample here, so this cannot be confused with
   * `cutSideTangent` — the two refusals are two conditions, not one condition
   * under two names.
   */
  it("⚠⚠ refuses a region that is on both sides of the cutter", () => {
    const patch = cone45(6, t());
    const axial = plane([0, 0, 0], [1, 0, 0], [0, 0, 1], 12, t());
    const curve: SurfaceCrossing[] = [];
    for (const v1 of [0, 0.25, 0.5, 0.75, 1.5, 1.75, 2]) {
      // ⚠ `v = 1` is the apex and is deliberately not sampled: the normal is
      // undefined there and that is a different refusal.
      const c = crossingNear(patch, axial, { u1: 2, v1, u2: 0.5, v2: 0.5 }, t());
      expect(c.ok, c.ok ? "" : `v=${v1}: ${c.refusal.key}`).toBe(true);
      if (!c.ok) continue;
      curve.push(c.value);
    }
    expect(curve.length).toBe(7);
    // The march refines the seed, so pin the ends onto the domain bounds — a
    // cut has to reach the boundary for `trimLoopsFromCurve` to divide anything.
    const param = curve.map((c) => v2(2, c.v1));
    const ends = [v2(2, 0), ...param.slice(1, -1), v2(2, 2)];
    const loops = trimLoopsFromCurve(patch, ends, t());
    expect(loops.ok, loops.ok ? "" : loops.refusal.key).toBe(true);
    if (!loops.ok) return;

    const transverse = cutTransversality(patch, axial, curve, t());
    expect(transverse.ok).toBe(true);
    if (transverse.ok) expect(transverse.value.worst).toBeGreaterThan(0.99);

    const r = solidSideFromCut(patch, axial, loops.value, curve, OUT_SUBTRACT, t());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.key).toBe("geometry.refuse.cutRegionStraddles");
    expect(Number(r.refusal.params?.agreed)).toBeGreaterThan(0);
  });

  /**
   * ⚠⚠ A cylinder and a plane TANGENT along a ruling. They meet, and the
   * meeting is not a cut: `n₁ × n₂` has no direction, so neither region has a
   * side. Measured `sin θ = 1.26e-16` against a floor of 1.78e-15.
   */
  it("⚠⚠ refuses a cutter that grazes the patch instead of crossing it", () => {
    const cyl = cylinderZ(5, 0, 10, t());
    const grazing = plane([5, 0, 5], [0, 1, 0], [0, 0, 1], 12, t());
    const curve: SurfaceCrossing[] = [];
    for (const v of [0.4, 0.6]) {
      const c = crossingNear(cyl, grazing, { u1: 0, v1: v, u2: 0.5, v2: v }, t());
      expect(c.ok, c.ok ? "" : c.refusal.key).toBe(true);
      if (c.ok) curve.push(c.value);
    }
    expect(curve.length).toBe(2);
    const r = cutTransversality(cyl, grazing, curve, t());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.key).toBe("geometry.refuse.cutSideTangent");
    expect(Number(r.refusal.params?.sine)).toBeLessThan(Number.EPSILON * 8);
  });

  /**
   * ⚠ Loops from a DIFFERENT cut on the same patch. Neither walks this cut, so
   * neither can be said to be on a side of it — and answering by area, or by
   * order, would be the guess this whole file exists to avoid.
   */
  it("⚠ refuses loops that did not come from this cut", () => {
    const cut = theCut();
    const other = trimLoopsFromCurve(cut.patch, [v2(0, 0.25), v2(4, 0.25)], t());
    expect(other.ok).toBe(true);
    if (!other.ok) return;
    const r = solidSideFromCut(cut.patch, cut.cutter, other.value, cut.curve, OUT_SUBTRACT, t());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.key).toBe("geometry.refuse.cutRegionsNotOpposed");
  });

  it("⚠ refuses the same region handed in twice", () => {
    const cut = theCut();
    const doubled: TrimLoops = {
      loops: [cut.loops.loops[0], cut.loops.loops[0]],
      areas: cut.loops.areas,
    };
    const r = solidSideFromCut(cut.patch, cut.cutter, doubled, cut.curve, OUT_SUBTRACT, t());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.key).toBe("geometry.refuse.cutRegionsNotOpposed");
  });

  it("⚠ will not take a direction from a single point", () => {
    const cut = theCut();
    const r = cutTransversality(cut.patch, cut.cutter, [cut.curve[0]], t());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.key).toBe("geometry.refuse.tooFewControlPoints");
  });
});

/**
 * ⚠⚠ **The boolean convention, which is a table and not geometry.**
 *
 * Nothing here evaluates a surface. That is the point of the split: the part
 * that is a convention is written once, in one place, and can be read and
 * argued with without running anything.
 */
describe("⚠⚠ the operation a caller states, mapped to a side", () => {
  const ALL: readonly (readonly [CutIntent, string])[] = [
    [{ op: "unite", sense: "outward" }, "positiveNormal"],
    [{ op: "intersect", sense: "outward" }, "negativeNormal"],
    [{ op: "subtract", role: "minuend", sense: "outward" }, "positiveNormal"],
    [{ op: "subtract", role: "subtrahend", sense: "outward" }, "negativeNormal"],
    [{ op: "unite", sense: "inward" }, "negativeNormal"],
    [{ op: "intersect", sense: "inward" }, "positiveNormal"],
    [{ op: "subtract", role: "minuend", sense: "inward" }, "negativeNormal"],
    [{ op: "subtract", role: "subtrahend", sense: "inward" }, "positiveNormal"],
  ];

  it("⚠ is the whole table, in all eight rows", () => {
    let checked = 0;
    for (const [intent, want] of ALL) {
      expect(keptSideFor(intent), JSON.stringify(intent)).toBe(want);
      checked++;
    }
    expect(checked, "the table was not walked").toBe(8);
  });

  it("⚠⚠ reversing the cutter's sense flips every row, and no row is fixed", () => {
    let checked = 0;
    for (const [intent, want] of ALL.slice(0, 4)) {
      const flipped = { ...intent, sense: "inward" } as CutIntent;
      expect(keptSideFor(flipped)).not.toBe(want);
      checked++;
    }
    expect(checked).toBe(4);
  });

  /**
   * ⚠⚠ The two rows that carry the whole decision. A union keeps what is
   * outside the other body and so does the minuend of a subtraction; an
   * intersection keeps what is inside and so does the subtrahend. A table that
   * collapsed those pairs the other way round would still be a table.
   */
  it("⚠⚠ groups the operations the way the material does", () => {
    expect(keptSideFor({ op: "unite", sense: "outward" })).toBe(
      keptSideFor({ op: "subtract", role: "minuend", sense: "outward" }),
    );
    expect(keptSideFor({ op: "intersect", sense: "outward" })).toBe(
      keptSideFor({ op: "subtract", role: "subtrahend", sense: "outward" }),
    );
    expect(keptSideFor({ op: "unite", sense: "outward" })).not.toBe(
      keptSideFor({ op: "intersect", sense: "outward" }),
    );
  });
});

