import { num, ok, refuse, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import { cross, dot, length, sub, v2, v3, type Vec2, type Vec3 } from "../core/vec";
import { loopArea, type Loop } from "../area/area";
import { classify, distanceToBoundary } from "../area/split";
import type { SurfaceCrossing } from "./intersect3";
import { surfaceJetAt, unitNormalAt, type NurbsSurface } from "./surface";
import type { TrimLoops } from "./trimLoops";

/**
 * **Which of the two regions a cut produces is SOLID.**
 *
 * `trimLoopsFromCurve` divides a patch's domain in two and deliberately returns
 * both, because *"which one is solid depends on the boolean being performed,
 * not on the geometry"*. That sentence is right and it is only half an answer:
 * once the caller has said which boolean it is performing, the rest **is**
 * geometry, and it has an exact closed form. This file is that half.
 *
 * ## ⚠⚠ The division of labour, which is the whole design
 *
 * Two questions are tangled together in "which side survives", and every wrong
 * answer this could give comes from answering one of them with the other:
 *
 *   1. **Which side of the CUTTING SURFACE does the caller want to keep?** Not
 *      a geometric question at all. It is fixed by the operation (subtract,
 *      intersect, unite), by which operand this patch belongs to, and by which
 *      way the cutting surface's normal points relative to the body it bounds.
 *      `keptSideFor` is that table and nothing else — no geometry is read, and
 *      it is the only place in this package where a boolean convention lives.
 *   2. **Which of the two regions lies on that side?** Entirely geometric,
 *      exactly decidable, and answered by `solidSideFromCut` below.
 *
 * ⚠ `solidSideFromCut` takes a `CutIntent` rather than a bare side, so the
 * first question cannot be skipped. There is no default and no inference from
 * the areas, the sizes, or which region "looks like" the body — inferring
 * intent from geometry is precisely the failure mode `trimLoops.ts` refuses to
 * commit, and doing it one file later would not make it better.
 *
 * ## ⚠⚠⚠ The discriminator is EXACT and it is a SIGN, not a sample
 *
 * At any point of the cut, the region's interior leaves the curve in a
 * direction lying in the patch's tangent plane. Take
 *
 *     n₁ = S_u × S_v                 the patch's normal (its own parameterisation)
 *     n₂ = the cutting surface's UNIT normal
 *     t  = ±(n₁ × n₂)                the cut's tangent, signed by the sample order
 *     d  = n₁ × t                    "left of travel", in the surface
 *
 * and then `sign(n₂ · d)` says which side of the cutting surface the region on
 * the left of the cut lies on. Nothing is sampled, nothing is offset by an
 * epsilon, and no parameter-space distance is formed — the three cross products
 * are closed form and the answer is read off a sign.
 *
 * ⚠ The magnitude carries no information and that is worth knowing rather than
 * discovering. Substituting `t = σ(n₁ × n₂)` and expanding,
 *
 *     n₂ · (n₁ × t) = −σ |n₁|² sin²θ
 *
 * where θ is the angle between the surfaces. So the ANSWER is `−σ` times the
 * loop's own orientation, and the magnitude is purely the transversality —
 * which is exactly the quantity that has to be non-zero for a side to exist at
 * all. `test/nurbs/solidSide.test.ts` pins that identity, so the implementation
 * cannot drift from the algebra that justifies it.
 *
 * ## ⚠⚠ What it CANNOT decide, said plainly
 *
 * The test is first order: it is a statement about a neighbourhood of the cut,
 * not about the whole region. It is promoted to a statement about the whole
 * region by **every sample along the cut agreeing**, and that promotion has one
 * hole this file cannot close: a region that leaves the cutting surface on one
 * side, wanders, and re-crosses it along a SECOND branch of the intersection
 * that the traced curve never visited. The samples would all agree and the
 * answer would be wrong for part of the region.
 *
 * ⚠ That is not a defect in the discriminator, it is a missing precondition:
 * `trimLoopsFromCurve` divides a patch by ONE curve, so a patch that meets the
 * cutter in two branches was never divided into two regions in the first place.
 * It is the open item.
 */

/**
 * Which side of the CUTTING SURFACE survives, named by that surface's own
 * normal.
 *
 * ⚠ Not "inside"/"outside" and not "left"/"right". A cutting surface need not
 * bound anything and need not be closed — the plane in `closedShell.test.ts`
 * does not — so the only side-naming available that is always defined is the
 * one its normal gives.
 */
export type KeptSide = "positiveNormal" | "negativeNormal";

/**
 * Which way the cutting surface's normal points relative to the body it cuts
 * with.
 *
 * ⚠⚠ **This is a fact about the CALLER's model that this package cannot see.**
 * `n₁ = S_u × S_v` is a property of the parameterisation, and a STEP file is
 * free to write a face's surface either way round — that is what
 * `ADVANCED_FACE`'s `same_sense` flag is for. A caller that has a solid knows
 * which way out is; a patch on its own does not.
 */
export type CutterSense = "outward" | "inward";

/**
 * What the caller is doing, in the caller's own vocabulary.
 *
 * ⚠⚠ A discriminated union rather than a record with an optional `role`,
 * because a subtraction's answer DEPENDS on which side of the minus sign this
 * patch is on and a union's does not. Making `role` optional would let a caller
 * ask for `subtract` without saying, and the honest options at that point are a
 * refusal or a guess — so the type removes the question instead.
 */
export type CutIntent =
  | { readonly op: "unite"; readonly sense: CutterSense }
  | { readonly op: "intersect"; readonly sense: CutterSense }
  | {
      readonly op: "subtract";
      /** `minuend` is the body being cut FROM; `subtrahend` is the tool. */
      readonly role: "minuend" | "subtrahend";
      readonly sense: CutterSense;
    };

/**
 * The boolean convention, as a table — the only place it is written down.
 *
 * Read with the cutter's normal pointing OUT of the other body, so "positive"
 * means *the part of my body that is outside the other body*:
 *
 * | operation           | my body keeps        | side              |
 * |---------------------|----------------------|-------------------|
 * | `A ∪ B`, either     | what is outside      | `positiveNormal`  |
 * | `A ∩ B`, either     | what is inside       | `negativeNormal`  |
 * | `A − B`, on `A`     | what is outside `B`  | `positiveNormal`  |
 * | `A − B`, on `B`     | what is inside `A`   | `negativeNormal`  |
 *
 * ⚠⚠ **The last row selects a face and does not orient it.** The subtrahend's
 * surviving faces become the wall of the cavity and must be REVERSED, because
 * the material is now on the other side of them. Selection and orientation are
 * two decisions and this function makes exactly one of them; this says so
 * where a caller will read it, because a face on the right side of a
 * cut and inside out is the one wrong answer a manifold check will not catch —
 * `closedShell.test.ts` flips a single triangle and shows the AREA is unmoved.
 *
 * ⚠ `inward` flips the whole table rather than any part of it: it re-labels
 * which side of the surface the other body's material is on, and every row is
 * expressed in those terms.
 */
export function keptSideFor(intent: CutIntent): KeptSide {
  const outsideSurvives =
    intent.op === "unite" ? true : intent.op === "intersect" ? false : intent.role === "minuend";
  const positive = intent.sense === "outward" ? outsideSurvives : !outsideSurvives;
  return positive ? "positiveNormal" : "negativeNormal";
}

/** Which region survives, and how firmly the question was answered. */
export interface SolidSide {
  /** The index into `TrimLoops.loops` of the region that is solid. */
  readonly solid: 0 | 1;
  /** The other one — stated rather than left to `1 - solid`, so a caller that
   *  discards it cannot get the arithmetic wrong on the way. */
  readonly discarded: 0 | 1;
  /** The side the intent asked for, after `keptSideFor` resolved it. */
  readonly kept: KeptSide;
  /**
   * The smallest `|sin θ|` between the two surfaces over the samples tested —
   * how far the cut is from being a tangency, dimensionless and in `[0, 1]`.
   *
   * ⚠ A small value does not make the answer wrong; the sign is still the
   * sign. It means the two surfaces hug along the cut, so the first-order
   * argument holds over a shorter distance either side of it than usual, and a
   * caller with a reason to care has the number.
   */
  readonly transversality: number;
  /** How many samples along the cut were tested, all of which agreed. */
  readonly agreed: number;
}

/**
 * The transversality of a cut: the smallest `|sin θ|` between the two surfaces
 * over the given crossings, and where it occurred.
 *
 * ⚠⚠ Exported on its own because it answers a question a caller has before it
 * has an intent — *is this even a cut?* — and because it is the one place a
 * refusal can be raised without any loops existing. Below the floor the cross
 * product `n₁ × n₂` has no direction left in it, so the cut has no tangent, so
 * neither region has a side. That is a fact about the two surfaces alone.
 */
export function cutTransversality(
  patch: NurbsSurface,
  cutter: NurbsSurface,
  curve: readonly SurfaceCrossing[],
  tol: Tolerance,
): Result<{ readonly worst: number; readonly at: number }> {
  if (curve.length < 2) {
    return refuse("geometry.refuse.tooFewControlPoints", {
      count: num(curve.length),
      needed: num(2),
    });
  }
  let worst = Number.POSITIVE_INFINITY;
  let at = 0;
  for (let i = 0; i < curve.length; i++) {
    const frame = frameAt(patch, cutter, curve[i], tol);
    if (!frame.ok) return frame;
    if (frame.value.sine < worst) {
      worst = frame.value.sine;
      at = i;
    }
  }
  /**
   * ⚠ **A ROUNDING floor, not a tolerance, and it is derived rather than
   * chosen.** `|n̂₁ × n̂₂| = sin θ` between two unit vectors, so a few ULP is
   * where the cross product stops carrying a direction and starts carrying the
   * error of the products that formed it. `traceCrossing` reaches for the same
   * `EPSILON * 8` for the same reason, and the tolerance discipline would have
   * something to say about any number written here instead.
   *
   * ⚠⚠ Measured, so the separation is a fact rather than a hope. The floor is
   * 1.78e-15. A cylinder tangent to a plane along a ruling measures `sin θ =`
   * **1.26e-16** at radius 5 and **1.05e-16** at radius 3 — both a little over
   * an order BELOW it. The cut cone of `closedShell.test.ts` gives 0.8 at its
   * worst over 106 samples and a double cone cut by a plane through its axis
   * gives exactly 1 — **fourteen orders ABOVE it.** Nothing is being judged
   * here; only rounding is being excluded.
   */
  if (!(worst > Number.EPSILON * 8)) {
    return refuse("geometry.refuse.cutSideTangent", {
      sine: num(worst),
      index: num(at),
    });
  }
  return ok({ worst, at });
}

/**
 * Which region of a cut is solid — the answer, or the reason there is not one.
 *
 * `loops` and `curve` must be the two halves of the same cut: `curve` is what
 * `traceCrossing` produced and `loops` is what `trimLoopsFromCurve` made of
 * `curve.map(p => v2(p.u1, p.v1))`.
 *
 * ⚠ The two are tied together by EXACT coordinate equality on the first
 * segment, not by a tolerance and not by trust. A caller that passes loops from
 * a different cut is told so (`cutRegionsNotOpposed`) rather than answered.
 */
export function solidSideFromCut(
  patch: NurbsSurface,
  cutter: NurbsSurface,
  loops: TrimLoops,
  curve: readonly SurfaceCrossing[],
  intent: CutIntent,
  tol: Tolerance,
): Result<SolidSide> {
  /**
   * ⚠ This evaluates both surfaces' jets once per sample and the loop below
   * does it again — four jets per sample rather than two. Measured on the cut
   * cone, 106 samples: **3.3 ms** for the whole call, against **1,361 ms** and
   * **1,298 ms** to mesh the two regions it is choosing between. Threading the
   * frames through would couple the two functions for a saving nothing in this
   * package can feel, and `cutTransversality` is exported precisely so a caller
   * can ask it on its own.
   */
  const transverse = cutTransversality(patch, cutter, curve, tol);
  if (!transverse.ok) return transverse;

  /**
   * ⚠⚠ The per-sample side, for the region on the LEFT of the cut as the
   * samples run. Every sample, not one — and the agreement is the only thing
   * that lifts a first-order statement about a neighbourhood into a claim about
   * a whole region. A single sample would pass on the double cone below.
   */
  let side = 0;
  let agreed = 0;
  for (let i = 0; i < curve.length; i++) {
    const s = leftSideAt(patch, cutter, curve, i, tol);
    if (!s.ok) return s;
    if (s.value === 0) continue;
    if (side === 0) side = s.value;
    else if (side !== s.value) {
      return refuse("geometry.refuse.cutRegionStraddles", {
        agreed: num(agreed),
        samples: num(curve.length),
        index: num(i),
      });
    }
    agreed++;
  }
  if (side === 0 || agreed === 0) {
    // Every sample coincided with its neighbours, so the samples describe a
    // point rather than a cut and no direction can be taken from their order.
    return refuse("geometry.refuse.tooFewControlPoints", {
      count: num(agreed),
      needed: num(1),
    });
  }

  /**
   * ⚠⚠ **The loop's own contribution is a sign too, and both halves of it
   * matter.** A loop puts its interior on the left of its travel only when it
   * is wound counter-clockwise, and it travels the cut forwards only if it
   * happens to be the loop that does. `loopArea` is the signed integral, so the
   * first is read off its sign; the second is read off which way the loop
   * actually stores the cut's first segment.
   *
   * ⚠ Measured on the cut cone: both loops come back POSITIVE (2.741 and
   * 1.259, summing to the domain's 4), so the handedness term is +1 for both
   * and the two regions are separated entirely by the traversal term. A test
   * that only ever saw that fixture could not tell the two factors apart, which
   * is why `solidSide.test.ts` reverses a loop and asserts the answer moves.
   */
  const a = v2(curve[0].u1, curve[0].v1);
  const b = v2(curve[1].u1, curve[1].v1);
  const sigma = [0, 1].map((i) => {
    const loop = loops.loops[i];
    const walk = traversalOf(loop, a, b);
    const area = loopArea(loop);
    return walk === 0 || area === 0 ? 0 : walk * Math.sign(area);
  });
  if (sigma[0] === 0 || sigma[1] === 0 || sigma[0] === sigma[1]) {
    return refuse("geometry.refuse.cutRegionsNotOpposed");
  }

  const kept = keptSideFor(intent);
  const want = kept === "positiveNormal" ? 1 : -1;
  // `side` is the side of region 0 when sigma[0] is +1; the loop's own sign
  // carries it the rest of the way.
  const solid = side * sigma[0] === want ? 0 : 1;
  return ok({
    solid: solid === 0 ? 0 : 1,
    discarded: solid === 0 ? 1 : 0,
    kept,
    transversality: transverse.value.worst,
    agreed,
  });
}

/** Which region a caller's own pick landed in, and by how much. */
export interface PickedSide {
  readonly solid: 0 | 1;
  readonly discarded: 0 | 1;
  /**
   * How far the pick sits from the nearest loop boundary, **in parameter
   * space**.
   *
   * ⚠⚠ Named for what it is rather than for what a reader will want it to be.
   * `trimmed.ts` is emphatic that a `(u, v)` distance is not a distance on the
   * surface — on a cylinder `u` is radians and `v` is millimetres — so this
   * number orders picks on ONE patch and must never be compared between
   * patches or converted to a length.
   */
  readonly clearance: number;
}

/**
 * Which region contains a parameter the caller already knows is retained.
 *
 * ⚠⚠ **A second, independent discriminator, and the reason to have one is that
 * it reads nothing the first one reads.** `solidSideFromCut` reads the two
 * surfaces' normals and never looks at the loops' shape; this reads the loops'
 * shape and never looks at a surface. When both are available they are a real
 * cross-check rather than one instrument reporting another's answer — and when
 * the cut is tangential, so the first refuses, this one still answers.
 *
 * ⚠ It needs something the first does not: a point the caller KNOWS survives.
 * A drafter's pick on the face is one; a point of the operand's interior mapped
 * back to the patch is another. This package cannot produce one, which is why
 * this is the second entry and not the first.
 *
 * ⚠⚠ The containment is `area/split`'s existing even-odd caster, which is
 * exact for arcs as well as lines and already refuses to guess about a point on
 * a boundary — so the one thing it brings, a tolerance in PARAMETER space, is
 * inherited rather than invented here. That is the cost of this path, and it
 * is the reason `solidSideFromCut` is the primary one.
 */
export function solidSideAtParameter(
  loops: TrimLoops,
  pick: Vec2,
  tol: Tolerance,
): Result<PickedSide> {
  const sides = [0, 1].map((i) => classify({ outer: loops.loops[i], holes: [] }, pick, tol));
  if (sides[0] === "on" || sides[1] === "on") {
    return refuse("geometry.refuse.cutPickOnBoundary", { u: num(pick.x), v: num(pick.y) });
  }
  const inside = sides.map((s) => s === "in");
  if (inside[0] === inside[1]) return refuse("geometry.refuse.cutRegionsNotOpposed");
  const solid = inside[0] ? 0 : 1;
  /**
   * ⚠ To the CONTAINING region's own boundary, not to the nearer of the two.
   * The two happen to be equal — every path from a point inside one region to
   * the other region's boundary crosses this one's first — but "happen to be
   * equal" is a fact a reader has to derive, and the quantity meant here is the
   * containing region's.
   */
  const clearance = distanceToBoundary({ outer: loops.loops[solid], holes: [] }, pick, tol);
  return ok({ solid, discarded: solid === 0 ? 1 : 0, clearance });
}

// ── the closed forms, which nothing outside this file needs ─────────────────

/** `n₁`, the unit `n₂`, and `sin θ` between them, at one crossing. */
function frameAt(
  patch: NurbsSurface,
  cutter: NurbsSurface,
  c: SurfaceCrossing,
  tol: Tolerance,
): Result<{ readonly n1: Vec3; readonly n2: Vec3; readonly sine: number }> {
  const jet = surfaceJetAt(patch, c.u1, c.v1);
  const n1 = cross(jet.du, jet.dv);
  /**
   * ⚠ Both normals go through `unitNormalAt` rather than through a raw cross
   * product, because a pole is `(0, 0, 0)` exactly and a zero vector answers
   * every question below with a confident nothing. The refusal that comes back
   * names the parameter, which is what a caller needs to go and look.
   */
  const u1 = unitNormalAt(patch, c.u1, c.v1, tol);
  if (!u1.ok) return u1;
  const u2 = unitNormalAt(cutter, c.u2, c.v2, tol);
  if (!u2.ok) return u2;
  return ok({ n1, n2: u2.value, sine: length(cross(u1.value, u2.value)) });
}

/**
 * The side of the cutter that the region on the LEFT of the cut occupies at
 * sample `i`: `+1`, `−1`, or `0` when the samples give no direction there.
 *
 * ⚠ "Left" is `n₁ × t` — left of travel as seen from the `n₁` side — and the
 * mapping from parameter-space left to that direction is exact rather than
 * assumed: writing the parameter-space left `(−b, a)` in the surface basis
 * gives `d = −b S_u + a S_v`, and `d · (n₁ × t) = (a² + b²)(EG − F²) > 0` for
 * every non-degenerate parameterisation. So the two agree on the SIDE always,
 * and this form needs no `2 × 2` solve to find `(a, b)`.
 */
function leftSideAt(
  patch: NurbsSurface,
  cutter: NurbsSurface,
  curve: readonly SurfaceCrossing[],
  i: number,
  tol: Tolerance,
): Result<number> {
  const frame = frameAt(patch, cutter, curve[i], tol);
  if (!frame.ok) return frame;
  const { n1, n2 } = frame.value;
  const raw = cross(n1, n2);

  /**
   * ⚠⚠ **The sample ORDER is where the sign comes from, and it is the only
   * thing in this file that reads more than one point.** `n₁ × n₂` gives the
   * cut's tangent up to sign, and which of the two the caller's samples run
   * along is not derivable from the surfaces — it is how the march happened to
   * set off. The chord supplies that one bit and nothing else: no length of it
   * is used, so no tolerance enters.
   *
   * ⚠ The nearest DISTINCT neighbour, walking outward. A traced curve can
   * repeat a point at a seam or where a step was rejected, and a zero chord
   * would answer `0` for a sample that has a perfectly good direction.
   */
  const here = curve[i].point;
  let chosen = 0;
  for (let step = 1; step < curve.length && chosen === 0; step++) {
    for (const j of [i + step, i - step]) {
      if (j < 0 || j >= curve.length) continue;
      const along = dot(raw, sub(curve[j].point, here));
      if (along === 0) continue;
      chosen = (j > i ? 1 : -1) * Math.sign(along);
      break;
    }
  }
  if (chosen === 0) return ok(0);
  const t = v3(raw.x * chosen, raw.y * chosen, raw.z * chosen);
  return ok(Math.sign(dot(n2, cross(n1, t))));
}

/**
 * Whether `loop` walks the directed segment `a → b` (`+1`), `b → a` (`−1`), or
 * neither (`0`).
 *
 * ⚠⚠ **Exact coordinate equality, and that is not an optimisation.**
 * `trimLoopsFromCurve` stores the caller's own `Vec2` values, so a loop built
 * from this curve holds bit-identical numbers; a loop built from a different
 * one does not, and no near-miss is meaningful. The tolerance model would need
 * a parameter-space tolerance to say otherwise, and `trimLoops.ts` spends three paragraphs
 * explaining why there is no such thing.
 */
function traversalOf(loop: Loop, a: Vec2, b: Vec2): number {
  for (const e of loop.edges) {
    if (e.kind !== "line") continue;
    if (e.from.x === a.x && e.from.y === a.y && e.to.x === b.x && e.to.y === b.y) return 1;
    if (e.from.x === b.x && e.from.y === b.y && e.to.x === a.x && e.to.y === a.y) return -1;
  }
  return 0;
}
