import type { Vec2 } from "../core/vec";

/**
 * The parametric solids a fillet can be taken of — T3.
 *
 * ⚠⚠ **These mirror Draft's `SolidPrimitive` deliberately and must keep
 * mirroring it.** Draft's existing interfaces are targeted exactly rather than
 * paralleled, and `src/engine/scene/solid.ts` is where the real definitions
 * live. The field names here — `length`, `width`, `height`,
 * `radius`, `topRadius`, `loop` — are Draft's, not this package's preferences,
 * so an adapter is a cast and not a translation. `test/fillet/contract.test.ts`
 * reads Draft's file and fails if the two have drifted.
 *
 * ⚠ **Draft's union has eleven members and this has four.** That is the point
 * of T3 rather than a gap in it: a fillet on a body whose parameters are known
 * is *"a genuinely different and much easier problem than filleting
 * arbitrary B-rep"*, and the moment two solids are booleaned the result is a
 * mesh and the hard problem is back. What is missing here must REFUSE, by name,
 * and `filletable()` below is where that happens.
 */

/** A rectangular prism: `length` along local X, `width` along Y, `height` along Z. */
export interface FilletBox {
  readonly kind: "box";
  readonly length: number;
  readonly width: number;
  readonly height: number;
}

/** A circular prism: `radius` in plan, `height` along local Z. */
export interface FilletCylinder {
  readonly kind: "cylinder";
  readonly radius: number;
  readonly height: number;
}

/**
 * A closed 2D profile swept along local Z.
 *
 * ⚠ `loop` is Draft's cached, resolved profile in the solid's LOCAL frame —
 * the same array `ExtrusionParams.loop` holds. This package does not resolve
 * `profileId`; a profile that has not been resolved is not geometry yet.
 */
export interface FilletExtrusion {
  readonly kind: "extrusion";
  /**
   * ⚠⚠ **This kernel is exact about THIS LOOP, and the loop is not what the
   * drafter drew.**
   *
   * Draft builds it with `profileLoop(entity)`, which flattens the profile to a
   * polyline at a tolerance defaulting to **0.01 drawing units** — and no call
   * site in Draft passes a different one. So a circle reaches this type as a
   * polygon, and every closed form in `fillet.ts` is exact about the polygon.
   *
   * ⚠ Both halves are true and only saying the first is what misleads: the
   * arithmetic here really is exact, and *"an exact fillet of a drafter's
   * circle"* is a claim it does not support. **The approximation happened one
   * repository upstream, before the loop arrived**, and nothing here can see it
   * — a polygon carries no memory of having been a circle, which is the same
   * sentence `filletSolidIsMesh` uses about a booleaned body.
   *
   * ⚠ Recorded because the distinction is invisible from inside this file and
   * because "exact" was being said about the whole path, by me, for a day.
   * Whether the 0.01 should be scale-relative is Draft's question, not this
   * type's; what belongs here is that the premise exists.
   */
  readonly loop: readonly Vec2[];
  readonly height: number;
  /**
   * ⚠⚠ **Draft's Direction and Taper, declared here ONLY so they can be
   * refused.** A TAPERED extrusion's rims are not congruent and its
   * cross-section is not constant — every formula in `fillet.ts` assumes both.
   * ⛔ A SHEARED one keeps both, and fails at the CORNER instead: its side faces
   * are parallelograms, so the edges meeting a vertex are no longer
   * perpendicular. `fillet.ts` carries the reason and the measurement. Leaving these off the type
   * would not make them go away: Draft's params carry them, the adapter casts,
   * and a tapered solid would be filleted as though it were a straight prism
   * and given a confident wrong number. Present and refused is the honest state.
   */
  readonly slide?: Vec2;
  readonly taper?: number;
}

/**
 * One point on a half-section turned about an axis.
 *
 * ⚠⚠ **Named fields, not `Vec2`, and the reason is a bug that already
 * happened.** This was `Vec2[]` with a comment saying which of `x` and `y`
 * was radial — and a comment is exactly what fails here, because
 * `{x: z, y: rho}` and `{x: rho, y: z}` are the same type. A transposed
 * meridian compiled, ran, and produced a confident wrong solid; the only thing
 * that caught it was a guard on Draft's side, in Draft's repository.
 *
 * ⚠⚠ **What this does NOT buy — and I claimed otherwise in the commit that
 * introduced it.** `{ rho: p.t, z: p.r }` — the swap that actually matters —
 * COMPILES. TypeScript checks field names and types; both are `number`, so
 * which value goes into which name is not a type question and never will be.
 * Draft's session tested it rather than repeat my sentence back to me, which
 * is the only reason this comment is right:
 *
 *     { rho: q.t, z: q.r }   the swap that matters    tsc ACCEPTS
 *     { x: q.r,   y: q.t }   the old field names      tsc rejects
 *
 * The type moved from accepting BOTH orders silently to accepting ONE order
 * silently. Strictly better, still silent.
 *
 * What it DID buy, and it is worth the churn: the rename **broke every caller
 * on migration**, forcing the seam to be re-derived consciously instead of
 * carried across by pattern-match. Draft's revolved-rectangle test remains the
 * only thing standing between us and a solid of the right size, closed, and
 * the wrong shape — marked load-bearing there, because "the fields have
 * distinct names now, this test is redundant" is exactly the argument someone
 * will make. Closing the category properly needs nominal types (branded
 * `Rho`/`Z`) on both sides; it is narrowed, not closed.
 */
/**
 * A length measured OUT FROM the axis of revolution, and a length measured
 * ALONG it. Two plain numbers that must never be exchanged.
 *
 * ⚠⚠ **Structural brands, declared independently in each repository — NOT
 * shared by import.** `unique symbol` brands are nominal by construction, so
 * a `Radial` declared here and one declared in Draft would be unrelated types
 * and Draft would have to import this package into its core scene model. It
 * must not: a revolution exists whether or not anyone ever fillets it. A
 * literal-typed marker is structural, so two identical declarations in two
 * packages ARE the same type, with nothing crossing between them.
 *
 * ⚠ The marker is REQUIRED, not optional. An optional one leaves plain
 * `number` assignable and the whole thing evaporates silently.
 *
 * Measured before adopting, rather than reasoned about:
 *
 *     { rho: q.t, z: q.r }     the swap that matters       REJECTED
 *     { rho: q.r, z: q.t }     correct, no import crossing  compiles
 *     { rho: 5, z: 10 }        plain numbers               REJECTED
 *     const s: Radial = a + b  ⚠ arithmetic DECAYS         REJECTED
 *
 * That last line is why the brand stops at this boundary and does not enter
 * the maths. `a + b` on two `Radial`s is `number`, so branding the geometry
 * would mean a cast on nearly every line — and a cast is exactly where the
 * safety leaks back out. Brands everywhere plus casts everywhere is strictly
 * worse than no brands: the same hole, buried in more noise.
 */
export type Radial = number & { readonly __unit: "radial" };
export type Axial = number & { readonly __unit: "axial" };

/**
 * ⚠⚠ **There is deliberately NO `sectionPoint(rho, z)` constructor.**
 *
 * A numeric constructor would accept `sectionPoint(p.t, p.r)` without
 * complaint and hand the leak straight back. Callers supply values that are
 * ALREADY branded on their own side — Draft's `ProfilePoint` carries the same
 * two markers — so the transposition is refused at the seam by the values
 * themselves rather than by a function trusting its arguments.
 *
 * ⚠ This narrows the category; it does not close it. Whoever first turns a
 * plain `number` into a `Radial` is unchecked by definition, and that is one
 * known site per repository instead of every place a point is built. Draft's
 * revolved-rectangle test is still the only thing that catches a swap which
 * gets past both.
 */
export interface SectionPoint {
  /** Distance OUT FROM the axis of revolution. Never negative. */
  readonly rho: Radial;
  /** Position ALONG the axis. */
  readonly z: Axial;
}

export interface FilletRevolution {
  readonly kind: "revolution";
  readonly section: readonly SectionPoint[];
}

/** A circular base tapering to `topRadius`; zero gives a true cone. */
export interface FilletCone {
  readonly kind: "cone";
  readonly radius: number;
  readonly topRadius: number;
  readonly height: number;
}

export type FilletSolid =
  | FilletBox
  | FilletWedge
  | FilletPyramid
  | FilletCylinder
  | FilletCone
  | FilletExtrusion
  | FilletRevolution;

/**
 * ⚠⚠ **The bodies whose result is a MESH, which is the hard problem T3 names.**
 *
 * > *"the moment two solids are booleaned, the result is a mesh, and filleting
 * > that is the hard problem again. So T3 ships a fillet that works on
 * > primitives and refuses on boolean results — with a reason."*
 *
 * This list is separate from "everything else this kernel does not do" because
 * the two are different answers to a drafter. A sphere is not filletable here
 * because `FilletSolid`'s kinds do not include it and might one day; a UNION is
 * not
 * filletable because its parameters are gone — it is triangles now, and no
 * later version of this tier changes that.
 *
 * ⚠ This read "T3's FOUR kinds" until 2026-09-06, when the union had five —
 * `FilletRevolution` was added and the sentence beside it was not. It is
 * written against the type now rather than against a number, because a count in
 * prose is a thing that has to be kept true and a name is not. Telling both the same thing would
 * hide which one is a missing feature and which is a boundary.
 *
 * ⚠ It was a longer list once, naming every kind Draft has, and a mutation
 * survived: deleting the whole check changed nothing, because the caller's
 * `default` branch already refused with the same key and the same parameters.
 * A list that alters no behaviour is a comment pretending to be code. Narrowing
 * it to the case that gets its OWN message is what made it load-bearing.
 */
/**
 * ⚠⚠ Bodies that exist only as a MESH, so filleting them is T3's hard problem
 * rather than an analytic one: *"the moment two solids are booleaned, the
 * result is a mesh, and filleting that is the hard problem again."*
 *
 * ⚠ `fillet` joined this list on 2026-09-04, found by the drift census reading
 * Draft's `solid.ts` — not by anyone noticing. Draft shipped a `fillet` solid
 * kind that day, and until this line the adapter answered it with
 * `filletSolidUnknownKind`: "this library has never heard of a fillet", from
 * the library that computes them. Draft's own `FilletParams` carries a
 * `MeshCache` and says the source is *"consumed, not erased — exactly as a
 * boolean's operands are"*, which is the whole argument for it belonging here.
 *
 * The distinction matters because the two refusals send you to different
 * places: "unknown kind" says the caller is wrong, "this is a mesh" says the
 * request is understood and cannot be met analytically.
 *
 * ⚠⚠ **`imported` joined on 2026-09-06, and the census found it WHILE Draft was
 * committing it.** Draft landed `09cd1493` — *"A third mesh body: the imported
 * solid kind"* — during a run in this repository, and the drift test went red
 * on the next full suite, minutes later. Nobody told this kernel; the test read
 * Draft's `solid.ts` and saw the union had grown.
 *
 * ⚠ It belongs here for the same reason `fillet` does and Draft's own type says
 * so: `ImportedParams` carries a `MeshCache` and the body exists only as
 * triangles. Without this line the adapter answered a STEP-imported solid with
 * *"this library has never heard of an imported"*, in the same week this kernel
 * shipped the STEP importer that produces them.
 *
 * ⚠⚠ **Twice now this list has been a fortnight behind Draft and both times the
 * census was what noticed.** That is the argument for reading a peer's source
 * rather than restating it: a hand-written list agrees with itself.
 */
// ⚠ `chamfer` since 2026-10-03: Draft stores a chamfered solid as the mesh
// `chamferMesh` returned, exactly as it stores a fillet, and the census read
// it as drift the day Draft's CHAMFER landed.
export const MESH_BODIES = ["boolean", "fillet", "imported", "chamfer"] as const;

export type MeshBody = (typeof MESH_BODIES)[number];

/**
 * ⚠⚠ **Draft's other solid kinds — known to exist, and not filleted here.**
 *
 * This is the third answer, and it took a peer session to see that it was
 * missing. A `sphere` is a gap: Draft has it, this kernel does not do it yet,
 * and one day a name comes off this list. A kind that is on NEITHER this list
 * nor the filletable four is a different event entirely — it means **Draft has
 * grown a solid kind this adapter has never seen**, the two repositories have
 * drifted, and the promise that Draft's interfaces are targeted exactly is no
 * longer true. That deserves its own refusal rather than joining a queue of
 * known gaps, because a queue is something you wait on and drift is something
 * you fix.
 *
 * ⚠ An earlier version had a list like this and a mutation SURVIVED against it:
 * deleting the whole check changed nothing, because the `default` branch
 * refused identically. The answer then was to narrow the list to the bodies
 * that get their own message. The answer now is that there are three messages,
 * not two — which makes this list load-bearing for the reason the first one
 * never was, and the mutant dies.
 */
/**
 * A wedge: a box whose top face has collapsed to a single edge.
 *
 * ⚠⚠ **The same three numbers a box takes, and it is HALF a box.** Draft's
 * `wedgeGeometry` keeps the base rectangle and lifts only the two corners above
 * the local −X edge, so the body is a right triangular prism — which is to say
 * **an extrusion of a right triangle**, and this kernel already fillets
 * extrusions of arbitrary profiles.
 *
 * ⚠ So it is declared as its own kind and implemented as a reduction. Naming it
 * `extrusion` at the boundary would have been shorter and wrong: Draft sends
 * `{kind: "wedge", length, width, height}`, and a caller should not have to know
 * that a wedge is a triangle on its side to get an answer.
 */
export interface FilletWedge {
  readonly kind: "wedge";
  readonly length: number;
  readonly width: number;
  readonly height: number;
}

/**
 * A pyramid: a regular `sides`-gon swept to a smaller one, or to a point.
 *
 * ⚠⚠ **`topRadius: 0` is the DEFAULT, not the exotic case.** Draft's
 * `pyramidCommand` sets it, and a drafter reaches a frustum only by noticing a
 * `Top radius` keyword — measured in the caller, because the geometry cannot
 * say which shape a person actually gets. An earlier plan here was to build the
 * frustum and refuse the tip, which would have shipped the detour and refused
 * the default.
 *
 * ⚠ `radius` is the CIRCUMradius, as Draft's `ringOf` uses it. The arithmetic
 * works in apothems (`radius·cos(π/N)`), because a face is offset along its own
 * normal and it is the apothem that measures to a face.
 */
export interface FilletPyramid {
  readonly kind: "pyramid";
  readonly sides: number;
  readonly radius: number;
  readonly topRadius: number;
  readonly height: number;
}

export const KNOWN_UNFILLETABLE = [
  /** A wedge's top is an EDGE, not a loop — its own construction, not a sweep. */
  "sweep",
  "loft",
] as const;

/**
 * ⚠⚠ **Solids with NO EDGE TO ROUND — a different answer from "not yet".**
 *
 * `sphere` and `torus` were on the list above until 2026-09-07, beside `wedge`
 * and `loft`, where they read as work owed. They are not: **a sphere has no
 * edge, and a closed torus has none either.** Filleting one is undefined rather
 * than unimplemented, and no future tier will close them.
 *
 * ⚠ Draft asked which of the six declared gaps a general selected-edge fillet
 * would subsume. Four do — `wedge`, `pyramid`, `sweep`, `loft` all have edges.
 * These two do not, and finding that out is what showed they had never belonged
 * on the list. ⚠⚠ **A six-item gap list was four items of work and two category
 * errors**, which is the same direction that list was wrong every previous
 * time.
 *
 * ⚠ Kept as its own exported constant rather than deleted, because a gap that is
 * silently dropped reads as forgotten and one that is reclassified with an
 * argument stays decided.
 *
 * ## ⚠⚠ "A CLOSED torus" — the qualifier, and what it does NOT mean
 *
 * Added 2026-09-10, because Draft's PM is putting this claim into a string a
 * customer reads and asked for the geometry stated precisely rather than in
 * general. **"Closed" here means "not a partial sweep". It does NOT mean
 * `radius > tubeRadius`**, and an unqualified reader would as reasonably take
 * it the second way — which would exclude the horn and spindle cases and make
 * this constant wrong for two bodies Draft can author.
 *
 * ⚠ Draft has no partial torus: `TorusParams` is `{ radius, tubeRadius }` and
 * `torusCommand` prompts three times, with no angle. `RevolutionParams` has no
 * sweep angle either. A trimmed toroidal patch reaches Draft only as
 * `kind: "imported"`, which is a mesh body and refuses for another reason.
 *
 * ⚠⚠ Draft DOES accept `radius <= tubeRadius` — it validates only `> 0`. So the
 * qualifier has to hold for all three, and it does. A revolved plane curve can
 * self-intersect only where the generating curve meets the axis (two distinct
 * `(u, v)` reach one point only at `rho = 0`) or where that curve crosses
 * itself, which a circle never does. So the whole question is how often
 * `(rho - R)^2 + z^2 = r^2` meets `rho = 0`, i.e. `z = +/- sqrt(r^2 - R^2)`:
 *
 *     ring     R > r     no solution     smooth everywhere
 *     horn     R = r     one tangency    ONE point at the origin
 *     spindle  R < r     two roots       TWO points on the axis
 *
 * **In no case is the singular set a CURVE**, so there is no edge to round on
 * any torus Draft can author and the refusal does not have to split. Confirmed
 * numerically as well as algebraically, at 2e6 samples of the generating circle
 * per case.
 *
 * ⚠ My first answer was that a spindle torus self-intersects along a CIRCLE,
 * which would have been a crease and would have forced the split. It was wrong,
 * and it was checked before being sent rather than after — a confident sentence
 * about another repository's geometry is the kind that gets quoted.
 */
export const EDGELESS_SOLIDS = ["sphere", "torus"] as const;

export type EdgelessSolid = (typeof EDGELESS_SOLIDS)[number];

export type KnownUnfilletable = (typeof KNOWN_UNFILLETABLE)[number];
