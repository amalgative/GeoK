import { num, ok, refuse, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import {
  BOX_EDGES, CONE_EDGES, CYLINDER_EDGES, interiorAngles,
  type BoxEdgeId, type ConeEdgeId, type CylinderEdgeId, type FilletedEdges,
} from "./edge";
import type {
  FilletBox, FilletCone, FilletCylinder, FilletExtrusion, FilletRevolution,
} from "./solid";
import type { Vec2 } from "../core/vec";

/**
 * ⚠⚠⚠ **Chamfers — a fillet's straight-cut sibling, and CHEAPER for a reason
 * worth stating.**
 *
 * The structure is identical to `filletBoxEdges`: a per-edge term, then
 * inclusion–exclusion over the vertices where the cuts overlap. What differs is
 * what sits at a corner. **A rolling ball puts a SPHERE PATCH there and three
 * planes put a FACET**, so a chamfer's corner is a polytope corner and its
 * volume is rational where a fillet's is transcendental:
 *
 *     fillet   pair 5/3 − π/2      triple 3 − 11π/12
 *     chamfer  pair d³/3           triple d³/3
 *
 * ⚠ That single fact predicts the whole cost. No arc subdivision, no sphere
 * patches, no seam welding, no radial refinement, and no `withinTolerance`
 * question — **a flat facet has no tolerance.** The offset mesher that dominated
 * the pyramid fillet is not needed here at all.
 *
 * ⚠⚠ **I predicted the opposite**, by carrying "the corners are where the cost
 * lives" out of the pyramid work without its premise. The corners genuinely were
 * the cost *there*; the property that made them so was the rolling ball. See the
 * checklist at the top of `edge.ts`.
 */

/**
 * The general per-edge terms, at an arbitrary dihedral — derived once here so
 * the box is a special case of them rather than a separate formula.
 *
 * For an interior dihedral `ψ` and a symmetric setback `d` on each face, the
 * removed cross-section is a triangle with two sides `d` meeting at `ψ`, and the
 * chamfer face is its third side:
 *
 *     removed area   ½d² sin ψ                   at π/2:  d²/2
 *     face width     2d sin(ψ/2)                 at π/2:  d√2
 *     Δarea per L    2d(sin(ψ/2) − 1)            at π/2:  d(√2 − 2)
 *     END NOTCHES    −d² sin ψ                   at π/2:  −d²
 *
 * ⚠⚠ The last line is the term this repository has now forgotten three times.
 * It is a per-edge CONSTANT, so no fixture that varies only edge length can see
 * it, and volume has no counterpart for it at all.
 */
export const chamferCrossSection = (d: number, dihedral: number): number =>
  0.5 * d * d * Math.sin(dihedral);

export const chamferFaceWidth = (d: number, dihedral: number): number =>
  2 * d * Math.sin(dihedral / 2);

/**
 * ⚠⚠⚠ **PROVISIONAL, and deliberately in ONE place.** The interior angle at
 * which a chamfer's corner facet changes shape.
 *
 * A corner facet is the plane through the chamfer faces' own nearest corners —
 * `V + d·ê + d·m̂` for each edge at `V` and each face adjacent to it. Above this
 * angle those are four distinct points (a quadrilateral); below it the
 * quadrilateral self-crosses and the facet is the triangle through `Q0, Q1, Q2`.
 *
 * **In force: the DERIVED value, `π/2`** — where the quad's cap points cross,
 * `sin(θ/2) − cos(θ/2) = 0`.
 *
 * ⛔ **Set to the derived value provisionally, without waiting on the choice —
 * the choice itself is still open.** A larger, obtuse limit is another valid
 * convention, so this is a preference, not a correction.
 *
 * ⚠ Changing this constant switches the kernel's convention and nothing else
 * needs to move — **both regimes are implemented either way.** That is the
 * whole reason the decision could be deferred, and it stops being true the
 * moment a second copy of this angle appears anywhere.
 *
 * ⚠⚠ The two conventions differ **only** within about `d` of an obtuse vertex;
 * they are identical along every edge.
 */
export const CORNER_REGIME_LIMIT = Math.PI / 2;

/** `|upright wedge ∩ one rim wedge|` at a vertex of interior angle `θ`, per `d³`. */
const cornerPairUprightRim = (theta: number): number =>
  (Math.sin(theta) * (3 - Math.sin(theta))) / 6;

/** The set-theoretic triple overlap of the three wedges, per `d³`. */
const cornerTripleSet = (theta: number): number =>
  (Math.sin(theta) * (2 - Math.sin(theta))) / 4;

/**
 * The facet's own volume, per `d³` — what the corner facet removes beyond the
 * three wedges. In the slack variables both regimes are `α·S + β·C < K` clipped
 * by `ζ ≥ 0`; only the three coefficients differ.
 */
const cornerFacetVolume = (theta: number): number => {
  const u = Math.sin(theta / 2);
  const v = Math.cos(theta / 2);
  const m = Math.sin(theta);
  const quad = theta >= CORNER_REGIME_LIMIT;
  const alpha = quad ? u * u : 1 / u - v;
  const beta = quad ? v * v : v;
  const K = quad ? u * u * m : (2 - m) * v;
  const star = (K - beta * (2 - m)) / (alpha + beta);
  const max = K / alpha;
  const lo = star ** 3 / 3 + ((2 - m) * star ** 2) / 2;
  const hi = ((K * (max ** 2 - star ** 2)) / 2 - (alpha * (max ** 3 - star ** 3)) / 3) / beta;
  return (lo + hi) / (2 * m);
};

/**
 * The whole corner VOLUME correction, per `d³`, at a vertex where a rim and that
 * vertex's upright are both chamfered. At `θ = π/2` this is `d³/3`, which is
 * what `chamferBoxEdges` adds at a trihedral corner — reached from a different
 * derivation entirely.
 */
const cornerVolume = (theta: number): number =>
  2 * cornerPairUprightRim(theta) - cornerTripleSet(theta) - cornerFacetVolume(theta);

/**
 * The whole corner AREA correction, per `d²`, at the same vertex. Six pieces:
 * the side faces' doubly-removed `d×d` square (`+2`), the cap's doubly-removed
 * corner triangle (`+sinθ/2`), the upright chamfer face cut flat by the facet
 * (`−2u`), the cap cut past `Q0` (quad only), the rim strips' extra trim, and
 * the facet's own area. At `θ = π/2` it is `2·PAIR_A − TRIPLE_A`.
 */
const cornerArea = (theta: number): number => {
  const u = Math.sin(theta / 2);
  const v = Math.cos(theta / 2);
  const m = Math.sin(theta);
  const c = Math.cos(theta);
  if (theta >= CORNER_REGIME_LIMIT) {
    // ⚠ `sinθ/(1+cosθ)` IS `tan(θ/2)` — written that way it needs no guard at all.
    // The tolerance-discipline check caught the epsilon I had reached for first, and the identity
    // is exact where the quotient was merely almost always finite.
    const hi = Math.min(1, u / v);
    const rim = ((2 * Math.SQRT2) / m) * (m * hi - ((1 + c) * hi * hi) / 2);
    return 2 + m / 2 - 2 * u - (u - v) * (u + v - 1 / u) - rim + (2 * u - v) * Math.sqrt(u * u + 1);
  }
  return 2 + m / 2 - 2 * u - Math.SQRT2 + u * Math.sqrt((1 / u - v) ** 2 + 1);
};

const runsAlong = (id: BoxEdgeId): "x" | "y" | "z" =>
  !id.includes("x") ? "x" : !id.includes("y") ? "y" : "z";

const facesOf = (id: BoxEdgeId): readonly ("x" | "y" | "z")[] =>
  (["x", "y", "z"] as const).filter((a) => id.includes(a));

const extentOf = (box: FilletBox, axis: "x" | "y" | "z"): number =>
  axis === "x" ? box.length : axis === "y" ? box.width : box.height;

/**
 * Cut selected edges of a box back by `distance` on each adjacent face.
 *
 * ⚠ Uniform setback and symmetric, which is what a drafter means by "chamfer 3".
 * An asymmetric chamfer — different setbacks on the two faces — is a real
 * request and is absent because nothing has asked for it, not because it is
 * hard: `chamferCrossSection` would take two distances instead of one.
 */
export function chamferBoxEdges(
  box: FilletBox,
  selection: readonly BoxEdgeId[],
  distance: number,
  _tol: Tolerance,
): Result<FilletedEdges<BoxEdgeId>> {
  if (!Number.isFinite(distance) || distance <= 0) {
    return refuse("geometry.refuse.filletRadiusNotPositive", { radius: num(distance) });
  }
  for (const [name, v] of [
    ["length", box.length], ["width", box.width], ["height", box.height],
  ] as const) {
    if (!Number.isFinite(v)) {
      return refuse("geometry.refuse.filletSolidNotFinite", { field: name, value: num(v) });
    }
    if (v <= 0) {
      return refuse("geometry.refuse.filletSolidDegenerate", { field: name, value: num(v) });
    }
  }

  const edges = [...new Set(selection)];
  if (edges.length === 0) {
    return refuse("geometry.refuse.filletEdgeNotSelected", { count: num(0) });
  }
  for (const id of edges) {
    if (!(BOX_EDGES as readonly string[]).includes(id)) {
      return refuse("geometry.refuse.filletEdgeNotFound", { edge: id });
    }
  }

  /**
   * ⚠ A chamfer eats `distance` into each adjacent face, so two chamfers facing
   * each other across a face need `2d` of it — the same condition the fillet
   * has and for the same reason, with `d` in place of `r`.
   */
  for (const id of edges) {
    for (const axis of facesOf(id)) {
      if (2 * distance > extentOf(box, axis)) {
        return refuse("geometry.refuse.filletRadiusTooLarge", {
          radius: num(distance), extent: num(extentOf(box, axis)),
        });
      }
    }
  }

  const d = distance;
  // ⚠ Every box edge is a right angle, so `sin ψ = 1` and `sin(ψ/2) = √½`
  // throughout. Written through the general helpers anyway, so that an
  // extrusion or a pyramid reuses these lines rather than re-deriving them.
  const RIGHT = Math.PI / 2;
  const perLengthVolume = chamferCrossSection(d, RIGHT);
  const perLengthArea = chamferFaceWidth(d, RIGHT) - 2 * d;
  const endNotches = d * d * Math.sin(RIGHT);

  let volume = box.length * box.width * box.height;
  let area = 2 * (box.length * box.width + box.length * box.height + box.width * box.height);
  for (const id of edges) {
    const along = extentOf(box, runsAlong(id));
    volume -= perLengthVolume * along;
    area += perLengthArea * along - endNotches;
  }

  /**
   * ⚠⚠ **The corner corrections, and both constants are RATIONAL.**
   *
   * At a vertex the three cuts are `x + y < d`, `x + z < d`, `y + z < d` over
   * the positive octant. Two of them overlap in `∫₀^d (d − x)² dx = d³/3`.
   *
   * ⚠⚠⚠ **This comment used to say all three overlap in the same `d³/3`. THEY
   * DO NOT — the triple intersection is `d³/4`.** Measured on a 900³ grid and
   * confirmed by hand: `|A∩B∩C| = d³/4`, not `d³/3`.
   *
   * **`TRIPLE_V` is right and its stated reason was wrong**, which is a harder
   * defect than a wrong number because nothing fails. It is two things summed:
   *
   *     d³/3   =   d³/4        +   d³/12
   *     the    =   set-theoretic +  the corner FACET a chamfer cuts
   *     constant   triple overlap   where three chamfered edges meet
   *
   * ⚠⚠ **A chamfer of several edges is NOT the union of their wedges.** Three
   * chamfer planes meeting at a vertex leave a spike of material that the
   * operation removes with a planar corner facet, and that facet is `d³/12` at
   * a right angle.
   *
   * ⛔ It was found while trying to generalise `TRIPLE_V` to a non-right angle,
   * and it is the reason that generalisation cannot be a single constant: the
   * OVERLAP and the FACET have different geometry and must be derived apart.
   *
   * ## ⚠⚠⚠ AND `TRIPLE_A` IS TWO THINGS FOR THE SAME REASON
   *
   * Asked of the constant next to it, the question gives the same answer:
   *
   *     (3 − √3)/2  =  3/2 − 3√2/4     +   3√2/4 − √3/2
   *     the constant   set-theoretic       what the corner FACET costs
   *                    triple, three       in AREA
   *                    planes to a point
   *
   * Run the per-edge terms above over one corner cube and add the corner
   * correction: the shipped constants land on `√3/2`, the equilateral facet of
   * side `d√2` that the operation actually builds. The set-theoretic triple would land
   * on `3√2/4`, the bare three-plane corner. **`PAIR_A` is genuinely the
   * pairwise term** — it lands on the two bare planes, `√2` — which is the
   * control saying the defect is in the triple and not in the scheme.
   *
   * ⚠⚠ **The mechanism, now that four instances agree:** a corner patch exists
   * only where THREE edges meet, so the triple is the only term that can absorb
   * it, and a pair never has one. That is predictive — any inclusion–exclusion
   * corner scheme for an operation that CREATES geometry at a vertex will hide
   * that geometry in its triple. Pinned in `test/fillet/chamfer.test.ts`.
   */
  const PAIR_V = (d * d * d) / 3;
  const TRIPLE_V = (d * d * d) / 3;
  const PAIR_A = d * d * (2 - Math.SQRT2);
  const TRIPLE_A = (d * d * (3 - Math.sqrt(3))) / 2;

  const chosen = new Set<string>(edges);
  for (const sx of ["-", "+"]) {
    for (const sy of ["-", "+"]) {
      for (const sz of ["-", "+"]) {
        const incident = [`${sx}x${sy}y`, `${sx}x${sz}z`, `${sy}y${sz}z`];
        const k = incident.filter((e) => chosen.has(e)).length;
        const pairs = (k * (k - 1)) / 2;
        volume += pairs * PAIR_V;
        area += pairs * PAIR_A;
        if (k === 3) {
          volume -= TRIPLE_V;
          area -= TRIPLE_A;
        }
      }
    }
  }

  return ok({ volume, area, radius: distance, edges, collapsedFaces: [] });
}

/**
 * ⚠⚠⚠ **A chamfer on a REVOLVED rim is the box's triangle, turned about the
 * axis — and that one sentence is what stops the cylinder being a special case.**
 *
 * `chamferBoxEdges` multiplies a cross-section by an edge LENGTH, which is
 * right for a prism and wrong for anything revolved: the material near the axis
 * sweeps less volume than the material far from it. **Pappus is the correction,
 * and it needs the CENTROID rather than the length:**
 *
 *     removed volume = 2π·ρ̄(triangle)·area(triangle)
 *     area change    = 2π·ρ̄(AB)·|AB| − 2π·ρ̄(PA)·d − 2π·ρ̄(PB)·d
 *
 * The triangle is exactly the one `chamferCrossSection` describes — two sides
 * `d` meeting at the interior dihedral — so `sin ψ` appears here as the cross
 * product of the two unit directions and no angle is ever taken.
 *
 * ⚠⚠ **Working in directions rather than in an angle is the point.** The
 * dihedral at a cone's rim is `arccos(±(R₀ − R₁)/L)`, and a formula written in
 * terms of that angle has to get the SIGN right at each rim — the bottom rim of
 * a narrowing cone is acute and its top rim is obtuse. Passing the two unit
 * vectors carries the sign by construction, and `arccos` is never called.
 *
 * ⚠ `u` and `v` are UNIT directions in the `(ρ, z)` half-plane, pointing from
 * the rim into the cap and into the side respectively.
 */
function revolvedRim(
  rho0: number,
  z0: number,
  u: readonly [number, number],
  v: readonly [number, number],
  d: number,
): { readonly dV: number; readonly dA: number } {
  const a: [number, number] = [rho0 + u[0] * d, z0 + u[1] * d];
  const b: [number, number] = [rho0 + v[0] * d, z0 + v[1] * d];
  // |u × v| is sin ψ, and `chamferCrossSection(d, ψ)` is ½d²sin ψ — the same
  // number, reached without naming the angle.
  const triangle = 0.5 * d * d * Math.abs(u[0] * v[1] - u[1] * v[0]);
  const centroid = (rho0 + a[0] + b[0]) / 3;
  // ⚠ A revolved SEGMENT's area is 2π times its own centroid times its length —
  // the midpoint, not the triangle's centroid. Using one for the other is the
  // mistake `filletCylinderEdges` records for the quarter disc and arc.
  const band = (p: readonly [number, number], q: readonly [number, number]): number =>
    2 * Math.PI * ((p[0] + q[0]) / 2) * Math.hypot(q[0] - p[0], q[1] - p[1]);
  return {
    dV: -2 * Math.PI * centroid * triangle,
    dA: band(a, b) - band(a, [rho0, z0]) - band([rho0, z0], b),
  };
}

/** Shared by both rim solids: the checks that do not depend on the shape. */
function rimPreconditions<Id extends string>(
  distance: number,
  dimensions: readonly (readonly [string, number])[],
  selection: readonly Id[],
  known: readonly string[],
): Result<readonly Id[]> {
  if (!Number.isFinite(distance) || distance <= 0) {
    return refuse("geometry.refuse.filletRadiusNotPositive", { radius: num(distance) });
  }
  for (const [name, v] of dimensions) {
    if (!Number.isFinite(v)) {
      return refuse("geometry.refuse.filletSolidNotFinite", { field: name, value: num(v) });
    }
    // ⚠ `topRadius` is the one dimension allowed to be zero: that is a cone
    // with an apex, not a degenerate solid.
    if (v < 0 || (v === 0 && name !== "topRadius")) {
      return refuse("geometry.refuse.filletSolidDegenerate", { field: name, value: num(v) });
    }
  }
  const edges = [...new Set(selection)];
  if (edges.length === 0) {
    return refuse("geometry.refuse.filletEdgeNotSelected", { count: num(0) });
  }
  for (const id of edges) {
    if (!known.includes(id)) return refuse("geometry.refuse.filletEdgeNotFound", { edge: id });
  }
  return ok(edges);
}

/**
 * Cut the rim or rims of a cylinder back by `distance` on each adjacent face.
 *
 * ⚠ The closed form falls out of `revolvedRim` and is worth writing down because
 * it is short and because it is NOT the prism answer:
 *
 *     removed = π·d²·(R − d/3)          against the prism's  π·R·d²
 *
 * The `−πd³/3` is the curvature correction — the exact analogue of the box's end
 * notches, and the term that a chamfer written as "cross-section × edge length"
 * silently omits. On `R = 10, d = 4.5` it is 6% of the answer.
 */
export function chamferCylinderEdges(
  cylinder: FilletCylinder,
  selection: readonly CylinderEdgeId[],
  distance: number,
  _tol: Tolerance,
): Result<FilletedEdges<CylinderEdgeId>> {
  const pre = rimPreconditions(
    distance,
    [["radius", cylinder.radius], ["height", cylinder.height]],
    selection,
    CYLINDER_EDGES,
  );
  if (!pre.ok) return pre;
  const edges = pre.value;

  const R = cylinder.radius;
  const H = cylinder.height;
  if (distance > R) {
    return refuse("geometry.refuse.filletRadiusTooLarge", { radius: num(distance), limit: num(R) });
  }
  if (distance > H) {
    return refuse("geometry.refuse.filletRadiusTooLarge", { radius: num(distance), limit: num(H) });
  }
  // ⚠ Two rims eating toward each other down the side, exactly as the fillet's
  // parallel-rim case — and additive arithmetic would keep answering past it.
  if (edges.length === 2 && 2 * distance > H) {
    return refuse("geometry.refuse.filletWouldSelfIntersect", {
      radius: num(distance), gap: num(H),
    });
  }

  let volume = Math.PI * R * R * H;
  let area = 2 * Math.PI * R * R + 2 * Math.PI * R * H;
  for (const id of edges) {
    const step =
      id === "+z"
        ? revolvedRim(R, H, [-1, 0], [0, -1], distance)
        : revolvedRim(R, 0, [-1, 0], [0, 1], distance);
    volume += step.dV;
    area += step.dA;
  }
  return ok({ volume, area, radius: distance, edges });
}

/**
 * Cut the rim or rims of a cone or frustum back by `distance` on each face.
 *
 * ⚠⚠ The two rims are NOT mirror images. On a narrowing cone the bottom rim is
 * acute and the top rim obtuse, so the same `distance` removes different volumes
 * from each — measured on `R₀=10, R₁=6, H=20, d=2`: **113.397 at the bottom
 * against 67.330 at the top.** A formula that treated them alike would be out by
 * 40% and would still look plausible.
 */
export function chamferConeEdges(
  cone: FilletCone,
  selection: readonly ConeEdgeId[],
  distance: number,
  _tol: Tolerance,
): Result<FilletedEdges<ConeEdgeId>> {
  const pre = rimPreconditions(
    distance,
    [["radius", cone.radius], ["topRadius", cone.topRadius], ["height", cone.height]],
    selection,
    CONE_EDGES,
  );
  if (!pre.ok) return pre;
  const edges = pre.value;

  const R0 = cone.radius;
  const R1 = cone.topRadius;
  const H = cone.height;
  // ⚠⚠ Before any measurement: an apex is not an edge, and that is a different
  // answer from "that distance does not fit". `filletConeEdges` says the same.
  if (R1 === 0 && edges.includes("+z")) {
    return refuse("geometry.refuse.filletApexIsNotAnEdge", {});
  }

  const slant = Math.hypot(R0 - R1, H);
  // The unit direction UP the side, in the (ρ, z) half-plane.
  const up: readonly [number, number] = [(R1 - R0) / slant, H / slant];

  let volume = ((Math.PI * H) / 3) * (R0 * R0 + R0 * R1 + R1 * R1);
  let area = Math.PI * (R0 * R0 + R1 * R1) + Math.PI * (R0 + R1) * slant;
  for (const id of edges) {
    const rimRadius = id === "+z" ? R1 : R0;
    // ⚠ The cap has to hold the setback, and on the upper rim of a narrowing
    // cone there may be almost no cap at all.
    if (distance > rimRadius) {
      return refuse("geometry.refuse.filletRadiusTooLarge", {
        radius: num(distance), limit: num(rimRadius),
      });
    }
    const step =
      id === "+z"
        ? revolvedRim(R1, H, [-1, 0], [-up[0], -up[1]], distance)
        : revolvedRim(R0, 0, [-1, 0], up, distance);
    volume += step.dV;
    area += step.dA;
  }
  // ⚠ Both rims eat along the SLANT, not along the height — the cone's version
  // of the cylinder's parallel-rim guard, and the distance they share is longer.
  if (edges.length === 2 && 2 * distance > slant) {
    return refuse("geometry.refuse.filletWouldSelfIntersect", {
      radius: num(distance), gap: num(slant),
    });
  }
  return ok({ volume, area, radius: distance, edges });
}

/**
 * Cut selected corners of a revolved profile back by `distance` on each face.
 *
 * ⚠⚠ **One family of edges and nothing else** — the property `filletRevolutionEdges`
 * states and the reason this is short: *"a revolution has no ends in the swept
 * direction, so every term carries the same 2πρ̄ Pappus factor."* There are no
 * vertex blends, no end caps, and therefore no inclusion–exclusion. Each chosen
 * corner is one `revolvedRim` and the terms simply add.
 *
 * ⚠⚠⚠ **The rectangle-is-a-cylinder check tests the WIRING, not the arithmetic,
 * and saying which matters.** A revolution of a rectangle is a cylinder and of a
 * trapezoid is a frustum, so this must reproduce `chamferCylinderEdges` and
 * `chamferConeEdges` — but all three call `revolvedRim`, so agreement between
 * them is one function agreeing with itself. **It catches picking the wrong
 * corner or the wrong direction; it cannot catch a wrong centroid.**
 *
 * ⚠ `filletRevolutionEdges` gets genuine corroboration from its two
 * independent derivations; this one does not have that and does not claim it.
 */
export function chamferRevolutionEdges(
  solid: FilletRevolution,
  selection: readonly string[],
  distance: number,
  _tol: Tolerance,
): Result<FilletedEdges> {
  if (!Number.isFinite(distance) || distance <= 0) {
    return refuse("geometry.refuse.filletRadiusNotPositive", { radius: num(distance) });
  }
  const n = solid.section.length;
  if (n < 3) {
    return refuse("geometry.refuse.filletSolidDegenerate", { field: "section", value: num(n) });
  }
  for (const [i, p] of solid.section.entries()) {
    if (!Number.isFinite(p.rho) || !Number.isFinite(p.z)) {
      return refuse("geometry.refuse.filletSolidNotFinite", {
        field: `section[${i}]`, value: num(p.rho),
      });
    }
  }

  const ids = [...new Set(selection)];
  if (ids.length === 0) {
    return refuse("geometry.refuse.filletEdgeNotSelected", { count: num(0) });
  }
  const chosen: number[] = [];
  for (const id of ids) {
    const at = /^r(\d+)$/.exec(id);
    const i = at === null ? -1 : Number(at[1]);
    if (i < 0 || i >= n) return refuse("geometry.refuse.filletEdgeNotFound", { edge: id });
    chosen.push(i);
  }

  const plane: Vec2[] = solid.section.map((p) => ({ x: p.rho, y: p.z }));
  const angles = interiorAngles(plane);
  for (const i of chosen) {
    // ⚠ A corner ON the axis sweeps a rim of radius zero — a point, not an
    // edge. The cone's apex arriving through a different door, and it reuses
    // that sentence rather than inventing a second one for the same fact.
    if (solid.section[i].rho === 0) {
      return refuse("geometry.refuse.filletApexIsNotAnEdge", {});
    }
    // ⚠⚠ A concave corner would ADD material, and `revolvedRim` returns a
    // negative volume unconditionally — so this is a refusal rather than a
    // wrong number, which is the distinction a refusal exists for.
    if (angles[i] > Math.PI) {
      return refuse("geometry.refuse.filletConcaveEdgeUnsupported", { corner: num(i) });
    }
  }

  /**
   * ⚠ The setback IS `distance`, on both adjacent segments, which is what makes
   * a chamfer simpler than the fillet here: the fillet's is `r/tan(θ/2)` and
   * varies with the corner, so a radius that fits one corner can run off its
   * neighbour. A chamfer consumes `d` at every corner it is applied to.
   */
  const picked = new Set(chosen);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const length = Math.hypot(plane[j].x - plane[i].x, plane[j].y - plane[i].y);
    const used = (picked.has(i) ? distance : 0) + (picked.has(j) ? distance : 0);
    if (used > length) {
      return refuse("geometry.refuse.filletWouldSelfIntersect", {
        radius: num(distance), gap: num(length),
      });
    }
  }

  // The unchamfered body, by Pappus on the profile itself — the same two sums
  // `filletRevolutionEdges` takes, and for the same reason.
  let twice = 0;
  let moment = 0;
  let surface = 0;
  for (let i = 0; i < n; i++) {
    const a = plane[i];
    const b = plane[(i + 1) % n];
    const cross = a.x * b.y - b.x * a.y;
    twice += cross;
    moment += (a.x + b.x) * cross;
    surface += Math.PI * (a.x + b.x) * Math.hypot(b.x - a.x, b.y - a.y);
  }
  const planArea = Math.abs(twice) / 2;
  if (planArea === 0) {
    return refuse("geometry.refuse.filletSolidDegenerate", { field: "section", value: num(0) });
  }
  let volume = planArea * 2 * Math.PI * (moment / (3 * twice));
  let area = surface;

  for (const i of chosen) {
    const P = plane[i];
    const A = plane[(i - 1 + n) % n];
    const B = plane[(i + 1) % n];
    const l1 = Math.hypot(A.x - P.x, A.y - P.y);
    const l2 = Math.hypot(B.x - P.x, B.y - P.y);
    const step = revolvedRim(
      P.x, P.y,
      [(A.x - P.x) / l1, (A.y - P.y) / l1],
      [(B.x - P.x) / l2, (B.y - P.y) / l2],
      distance,
    );
    volume += step.dV;
    area += step.dA;
  }
  return ok({ volume, area, radius: distance, edges: ids });
}

/**
 * Chamfer the UPRIGHT edges of an extrusion — the box's per-edge term at an
 * arbitrary interior angle.
 *
 * ⚠⚠ **The box IS this, at θ = π/2.** Every term below reduces to
 * `chamferBoxEdges`' when the profile is a rectangle, which is what says the
 * generalisation is a generalisation and not a second formula:
 *
 *     volume  −= ½d²·sin θ · H
 *     area    += (2d·sin(θ/2) − 2d)·H          the two faces each lose d
 *             −= d²·sin θ                      ⚠ the two END CAPS, per edge
 *
 * ⚠ The end-cap term is a per-edge CONSTANT and volume has no counterpart for
 * it, so dropping it leaves the volume exactly right and the area quietly wrong.
 * `filletExtrusionEdges` records the same term one generality up; this project
 * has now forgotten it three times and measured it three times.
 *
 * ## ⚠⚠⚠ THE RIMS — derived 2026-09-10, from the INNER PARALLEL BODY
 *
 * They refused until now, honestly: *"two adjacent rim segments meet at every
 * profile corner and what happens there is a third shape."* That was true and it
 * was a statement about effort not yet spent, so it is a gap rather than a
 * boundary — unlike the pyramid apex, which is a property of the geometry.
 *
 * ⚠⚠ **Derived rather than carried over from the box**, because this file
 * already records one prediction made by transporting a premise: *"the corners
 * are where the cost lives"*, carried out of the pyramid work without the
 * rolling ball that made it true. So:
 *
 * A chamfer of a rim removes, at each point of the cap, whatever depth the
 * nearest edge's cut reaches — so the removed volume is the integral over the
 * cap of `(d − dist to the boundary)⁺`. Layer-cake that against the eroded
 * polygon's area, `A(r) = A − P·r + r²·Σcot(θᵢ/2)`:
 *
 *     removed = ∫₀ᵈ [A − A(r)] dr  =  ½d²·P − (d³/3)·Σ cot(θᵢ/2)
 *
 * and the chamfer surface is that same family of eroded boundaries lifted at
 * 45°, whose perimeter is `P(r) = P − 2r·Σcot(θᵢ/2)`, giving
 *
 *     Δarea = P·d·(√2 − 2) + d²·(1 − √2)·Σ cot(θᵢ/2)
 *
 * ⚠⚠ **The box is the special case `Σcot = 4`, and it falls out** — including
 * the end-notch term this project has forgotten three times. That is what says
 * this is a generalisation rather than a second formula.
 *
 * ⚠⚠ **`Σcot(θ/2)` is the whole of the corner term**, so a corpus of right
 * angles cannot see it: `cot(45°) = 1` and the sum degenerates to the corner
 * COUNT. The corpus was censused for that BEFORE it was built.
 *
 * ## ⛔ Rims and uprights together are still refused
 *
 * A rim chamfer and an upright chamfer meeting at one corner make a third shape
 * neither derivation covers — the same thing `filletExtrusionEdges` refuses with
 * `filletSelectionInteracts`, and for the same reason. Each family alone is
 * exact; the pair is not derived.
 */
export function chamferExtrusionEdges(
  solid: FilletExtrusion,
  selection: readonly string[],
  distance: number,
  _tol: Tolerance,
): Result<FilletedEdges> {
  if (!Number.isFinite(distance) || distance <= 0) {
    return refuse("geometry.refuse.filletRadiusNotPositive", { radius: num(distance) });
  }
  if (solid.slide !== undefined || solid.taper !== undefined) {
    // ⚠⚠ A taper's uprights are not vertical and its cross-section varies. A
    // SHEAR keeps both the cross-section and congruent rims — what it breaks is
    // the corner, where the side faces become parallelograms and the edges stop
    // meeting at a right angle. `fillet.ts` carries the measurement.
    return refuse("geometry.refuse.filletSolidNotPrimitive", {
      kind: solid.taper !== undefined ? "tapered extrusion" : "sheared extrusion",
    });
  }
  if (!Number.isFinite(solid.height)) {
    return refuse("geometry.refuse.filletSolidNotFinite", {
      field: "height", value: num(solid.height),
    });
  }
  if (solid.height <= 0 || solid.loop.length < 3) {
    return refuse("geometry.refuse.filletSolidDegenerate", {
      field: solid.height <= 0 ? "height" : "loop", value: num(solid.height),
    });
  }
  for (const [i, p] of solid.loop.entries()) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
      return refuse("geometry.refuse.filletSolidNotFinite", {
        field: `loop[${i}]`, value: num(p.x),
      });
    }
  }

  const n = solid.loop.length;
  const ids = [...new Set(selection)];
  if (ids.length === 0) {
    return refuse("geometry.refuse.filletEdgeNotSelected", { count: num(0) });
  }
  const chosen: number[] = [];
  const rims: string[] = [];
  for (const id of ids) {
    if (id === "+z" || id === "-z") {
      rims.push(id);
      continue;
    }
    const at = /^v(\d+)$/.exec(id);
    const i = at === null ? -1 : Number(at[1]);
    if (i < 0 || i >= n) return refuse("geometry.refuse.filletEdgeNotFound", { edge: id });
    chosen.push(i);
  }
  /**
   * ⚠⚠⚠ **This pairing used to be REFUSED**, because *"a rim and an upright meet
   * at a corner, and what happens there is a third shape neither derivation
   * covers."* That third shape is the corner facet, and it is derived now —
   * `CORNER_REGIME_LIMIT` above.
   *
   * ⚠ `filletExtrusionEdges` still refuses the same pairing. A rolling ball
   * leaves a sphere patch where a chamfer leaves a plane, and that corner has
   * not been derived at a general angle — only at the right angle, where it is
   * `2 − √2 − π/6`. **Lifting one does not license lifting the other.**
   */

  const plane = solid.loop.map((p) => ({ x: p.x, y: p.y }));
  const angles = interiorAngles(plane);
  for (const i of chosen) {
    // ⚠⚠ A reflex corner's chamfer ADDS material; the arithmetic below removes
    // it unconditionally, so this is a refusal rather than a wrong number.
    if (angles[i] > Math.PI) {
      return refuse("geometry.refuse.filletConcaveEdgeUnsupported", { corner: num(i) });
    }
  }

  // ⚠ Two chosen corners sharing a side face each eat `d` into it, exactly as
  // the box's `2d > extent` check — and here the two ends can be chosen
  // independently, so the used amount is per endpoint rather than doubled.
  const picked = new Set(chosen);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const length = Math.hypot(plane[j].x - plane[i].x, plane[j].y - plane[i].y);
    const used = (picked.has(i) ? distance : 0) + (picked.has(j) ? distance : 0);
    if (used > length) {
      return refuse("geometry.refuse.filletWouldSelfIntersect", {
        radius: num(distance), gap: num(length),
      });
    }
  }

  let twice = 0;
  let perimeter = 0;
  for (let i = 0; i < n; i++) {
    const a = plane[i];
    const b = plane[(i + 1) % n];
    twice += a.x * b.y - b.x * a.y;
    perimeter += Math.hypot(b.x - a.x, b.y - a.y);
  }
  const planArea = Math.abs(twice) / 2;
  if (planArea === 0) {
    return refuse("geometry.refuse.filletSolidDegenerate", { field: "loop", value: num(0) });
  }

  const H = solid.height;
  const d = distance;
  let volume = planArea * H;
  let area = 2 * planArea + perimeter * H;

  for (const i of chosen) {
    const theta = angles[i];
    volume -= chamferCrossSection(d, theta) * H;
    area += (chamferFaceWidth(d, theta) - 2 * d) * H - d * d * Math.sin(theta);
  }

  if (rims.length > 0) {
    /**
     * ⚠⚠ `Σ cot(θ/2)` over EVERY corner, not over a selection: a rim chamfer
     * runs the whole way round the cap, so every corner of the profile
     * contributes whether or not anyone named it.
     */
    let cot = 0;
    for (const theta of angles) cot += 1 / Math.tan(theta / 2);
    /**
     * ⚠⚠⚠ **The erosion must stay COMBINATORIAL, and this is the condition.**
     * `A(r) = A − P·r + r²·Σcot` holds only while the eroded polygon has the
     * same edges. An edge vanishes when its two corners' setbacks eat it, and
     * past that the formula keeps returning a number — the confident wrong
     * answer a refusal exists to prevent. Checked per edge, at `d` rather than in the limit.
     */
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const length = Math.hypot(plane[j].x - plane[i].x, plane[j].y - plane[i].y);
      const eaten = d * (1 / Math.tan(angles[i] / 2) + 1 / Math.tan(angles[j] / 2));
      if (eaten >= length) {
        return refuse("geometry.refuse.filletRadiusTooLarge", {
          radius: num(d), limit: num(length / (eaten / d)),
        });
      }
    }
    // ⚠ Two rims eat toward each other down the height, exactly as a cylinder's.
    if (rims.length === 2 && 2 * d > H) {
      return refuse("geometry.refuse.filletWouldSelfIntersect", { radius: num(d), gap: num(H) });
    }
    for (const _ of rims) {
      volume -= (d * d * perimeter) / 2 - ((d * d * d) / 3) * cot;
      area += perimeter * d * (Math.SQRT2 - 2) + d * d * (1 - Math.SQRT2) * cot;
    }
  }

  /**
   * ⚠⚠ **The corner, once per (selected upright, selected rim).** A vertex with
   * no chamfered upright has no trihedral corner — its two rim edges meet in the
   * mitre the `Σcot` term above already carries — and an upright with no rim
   * chamfered never reaches a cap. So this loop is empty unless BOTH were named,
   * which is exactly the case that used to refuse.
   */
  for (const i of chosen) {
    for (const _ of rims) {
      volume += cornerVolume(angles[i]) * d * d * d;
      area += cornerArea(angles[i]) * d * d;
    }
  }

  return ok({ volume, area, radius: distance, edges: ids });
}
