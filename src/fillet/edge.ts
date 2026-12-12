import { num, ok, refuse, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import type { Vec2 } from "../core/vec";
import type {
  FilletBox,
  FilletCone,
  FilletCylinder,
  FilletExtrusion,
  FilletRevolution,
} from "./solid";

/**
 * ⚠⚠⚠ **BEFORE DERIVING AN EDGE OPERATION, READ THIS. It is a checklist, not
 * a finding, and it is here because this is where a derivation is STARTED.**
 *
 * **Every edge operation in this file has three terms, and the third is the one
 * that gets forgotten.** Two host faces lose a strip; the new face is added; and
 * **the two faces at the ENDS of the edge each lose a notch.** The end term is
 * a per-edge CONSTANT with no length in it, so it is invisible in any fixture
 * where one edge is checked in isolation against a volume — and volume has no
 * counterpart for it at all, so a volume-only check cannot see it ever.
 *
 * ⚠⚠ **It has now been omitted and re-measured THREE times in this repository**
 * — the box fillet, the extrusion rims, and the chamfer — each time by someone
 * who had already read the previous one's note. Its shape:
 *
 *     fillet, right angle    −2(1 − π/4)r²        per edge
 *     rim of an extrusion    carried by Σcot(θ/2), which is why that form has no
 *                            separate notch term and why it was the fix
 *     chamfer, dihedral ψ    −d² sin ψ            per edge
 *
 * ⚠ The other two standing items, for the same reason:
 *
 *   - **Validate at an ASYMMETRIC point before a symmetric one.** A square
 *     patch hides a u/v swap, `[0,1]²` hides two affine maps, `θ = π/2` hides
 *     every `1/sin θ`, and a rectangle hides `cot(θ/2)` against `1/sin θ`.
 *   - **A corner term is not transferable between operations.** A fillet's
 *     corners are the expensive part because a rolling ball puts a sphere
 *     patch there; a chamfer's are the cheap part because planes meet in a
 *     facet. Carrying the conclusion without the premise is how the chamfer
 *     was mispriced as "weeks".
 *
 * Fillets on SELECTED edges — the operation a drafter means by "fillet".
 *
 * ⚠⚠ **Different from `filletSolid`, which rounds EVERY edge of a primitive.**
 * That tier answers "round this box off"; this one answers "round *that* edge".
 * They share no arithmetic: whole-solid fillets are a Minkowski sum and fall out
 * of the Steiner coefficients, and a single edge does not — remove one edge's
 * material and the body is no longer the offset of anything.
 *
 * ## ⚠ Why this starts on primitives and not on imported solids
 *
 * `ImportedSolid` carries a `Mesh` and nothing else. The STEP reader BUILDS the
 * surfaces (`readSurface` returns a full union and is exported), reads
 * `EDGE_CURVE` entities and reads face loops — and the boundary discards all of
 * it. **So "fillet an edge of an imported solid" is a reader problem before it
 * is a fillet problem**, and the only thing buildable against a mesh today is a
 * mesh fillet, which is three orders short of the tier's 1e-6 requirement and
 * would take its accuracy from the import tolerance rather than from the fillet.
 *
 * ⚠⚠ Primitives first is therefore not a simplification, it is the ordering that
 * keeps **one untrusted thing at a time**: here every quantity has a closed form,
 * so the rolling-ball geometry is proven against arithmetic before it ever meets
 * a reader's output. Draft's ruling, and the reason is theirs.
 */

/**
 * The twelve edges of a box, named by the two faces they join.
 *
 * ⚠ Named rather than numbered. `"+x+y"` is the edge where the `+x` and `+y`
 * faces meet, and a drafter or a caller can work out which one that is; edge 7
 * of 12 is a number whose meaning lives in whichever file assigned it. The order
 * within a name is canonical — `x` before `y` before `z` — so every edge has
 * exactly one spelling and a set of them cannot contain the same edge twice.
 */
export const BOX_EDGES = [
  "-x-y", "-x+y", "+x-y", "+x+y",
  "-x-z", "-x+z", "+x-z", "+x+z",
  "-y-z", "-y+z", "+y-z", "+y+z",
] as const;

export type BoxEdgeId = (typeof BOX_EDGES)[number];

/** Which axis an edge runs ALONG — the one absent from its name. */
const runsAlong = (id: BoxEdgeId): "x" | "y" | "z" =>
  !id.includes("x") ? "x" : !id.includes("y") ? "y" : "z";

/** The two signs of an edge, in the order the two named axes appear. */
const signsOf = (id: BoxEdgeId): readonly [number, number] => [
  id[0] === "+" ? 1 : -1,
  id[2] === "+" ? 1 : -1,
];

/** The two axes an edge's name mentions, in canonical order. */
const facesOf = (id: BoxEdgeId): readonly ["x" | "y" | "z", "x" | "y" | "z"] => [
  id[1] as "x" | "y" | "z",
  id[3] as "x" | "y" | "z",
];

const extentOf = (box: FilletBox, axis: "x" | "y" | "z"): number =>
  axis === "x" ? box.length : axis === "y" ? box.width : box.height;


export interface FilletedEdges<Id extends string = string> {
  /**
   * The volume, in closed form.
   *
   * ⚠ A 90° convex edge of length `L` rounded at `r` removes the corner prism
   * less the quarter-cylinder that replaces it: `(1 − π/4)·r²·L`. Exact, not
   * integrated, and not measured from a mesh.
   */
  readonly volume: number;
  /**
   * The surface area, in closed form.
   *
   * ⚠⚠ Three terms per edge and the third is the one that gets forgotten: the
   * two host faces each lose a strip `r` wide (`−2rL`), the fillet adds a
   * quarter-cylinder (`+πrL/2`), **and the two faces at the ENDS of the edge
   * each lose a corner notch of `(1 − π/4)r²`**. Rounding an edge reduces area,
   * because `π/2 < 2`.
   */
  readonly area: number;
  readonly radius: number;
  /**
   * The edges actually rounded, canonically spelled and de-duplicated.
   *
   * ⚠ Generic in the id type so a box result cannot be handed a cylinder's
   * `"+z"` — the two solids name their edges in different vocabularies and
   * widening this to `string` would let one pass for the other.
   */
  readonly edges: readonly Id[];
}

/**
 * Round selected edges of a box.
 *
 * ⚠ Uniform radius. A per-edge radius is a real request and it is not refused
 * here because it is hard — it is absent because nothing has asked for it, and
 * adding a parameter nobody passes is how an interface acquires a shape its
 * caller never wanted.
 */
export function filletBoxEdges(
  box: FilletBox,
  selection: readonly BoxEdgeId[],
  radius: number,
  _tol: Tolerance,
): Result<FilletedEdges<BoxEdgeId>> {
  if (!Number.isFinite(radius) || radius <= 0) {
    return refuse("geometry.refuse.filletRadiusNotPositive", { radius: num(radius) });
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
   * ⚠⚠ **The fillet must fit on BOTH faces it touches**, or it runs off the
   * side of one of them and the surface it was supposed to be tangent to is no
   * longer there.
   */
  for (const id of edges) {
    for (const axis of facesOf(id)) {
      const across = extentOf(box, axis);
      if (radius > across) {
        return refuse("geometry.refuse.filletRadiusTooLarge", {
          radius: num(radius), limit: num(across),
        });
      }
    }
  }

  /**
   * ⚠ Two PARALLEL edges on the same face, both rounded, eat toward each other.
   * They never share a vertex, so `meetAtCorner` says nothing about them, and
   * the failure is silent: the volumes stay additive while the solid has already
   * lost the flat between them.
   */
  for (let i = 0; i < edges.length; i++) {
    for (let j = i + 1; j < edges.length; j++) {
      const a = edges[i];
      const b = edges[j];
      if (runsAlong(a) !== runsAlong(b)) continue;
      const [fa, ga] = facesOf(a);
      const [sa, ta] = signsOf(a);
      const [sb, tb] = signsOf(b);
      // They share a face when one of their two constraints agrees; the gap is
      // then the extent along the axis where they differ.
      const differsOn = sa !== sb ? fa : ta !== tb ? ga : null;
      const sharesFace = (sa === sb) !== (ta === tb);
      if (!sharesFace || differsOn === null) continue;
      if (2 * radius > extentOf(box, differsOn)) {
        return refuse("geometry.refuse.filletWouldSelfIntersect", {
          radius: num(radius), gap: num(extentOf(box, differsOn)),
        });
      }
    }
  }

  const notch = 1 - Math.PI / 4;
  let volume = box.length * box.width * box.height;
  let area = 2 * (box.length * box.width + box.length * box.height + box.width * box.height);
  for (const id of edges) {
    const along = extentOf(box, runsAlong(id));
    volume -= notch * radius * radius * along;
    area += (Math.PI / 2 - 2) * radius * along - 2 * notch * radius * radius;
  }

  /**
   * ⚠⚠ **The corner corrections, by inclusion–exclusion over the material each
   * edge removes.**
   *
   * Two rounded edges meeting at a vertex remove overlapping material, so the
   * per-edge sum above double-counts it and the overlap must be ADDED back.
   * Three edges overlap pairwise AND triply, so the triple comes off again.
   *
   * The pair overlap is a closed integral. With `u = r−x`, `v = r−y`, `w = r−z`
   * the doubly-removed region is `{u²+v² > r², v²+w² > r²}` over `[0,r]³`, so
   *
   *     ∫₀^r (r − √(r²−v²))² dv  =  r³ ∫₀^{π/2} (1−cos θ)² cos θ dθ
   *                              =  r³ (1 − π/2 + 2/3)  =  r³ (5/3 − π/2)
   *
   * ⚠ The triple is fixed by an INDEPENDENT limit rather than integrated: a cube
   * of side `a` with all twelve edges at `r = a/2` is a SPHERE, so the whole
   * expression must collapse to `(4/3)πr³`. That forces `3·pair − triple =
   * 2 − 7π/12`, hence `triple = 3 − 11π/12`. **Checked: agreement 1.14e-13, and
   * `r → 0` returns the box exactly.**
   *
   * ## ⚠⚠⚠ AND `TRIPLE_V` IS NOT THE TRIPLE OVERLAP — IT IS TWO THINGS
   *
   * The paragraph above says the triple *"comes off again"*, which reads as the
   * set-theoretic triple intersection. **It is not, and the difference is a real
   * corner.** Measured on a 1100³ grid and then derived in closed form:
   *
   *     PAIR_V   = 5/3 − π/2      = 0.095870   ✅ IS the pairwise overlap, exactly
   *     triple overlap            = 0.058019   = 1 + √2 − 3π/4
   *     TRIPLE_V = 3 − 11π/12     = 0.120207
   *     the difference            = 0.062188   = 2 − √2 − π/6
   *
   * ⚠ The set triple falls out of two Steinmetz solids, so it owes nothing to
   * this file: the bicylinder is `16/3` and the tricylinder `8(2 − √2)`, one
   * octant each, giving `1 − (3·π/4 − 3·⅔ + (2 − √2)) = 1 + √2 − 3π/4`. The
   * decomposition closes to **3.3e-16**.
   *
   * ⚠⚠ So a fillet of three edges meeting at a vertex is **not** the union of
   * their removals either — the rolling ball leaves a sphere-patch corner, and
   * `2 − √2 − π/6` is what it costs. The constant is right; calling it the
   * triple overlap is what would mislead the next person to generalise it.
   *
   * ⛔ **The identical defect sits in `chamfer.ts`**, found an hour earlier and
   * for the same reason — there `TRIPLE_V = d³/3` is `d³/4` of overlap plus
   * `d³/12` of planar facet. **Same author, same hour, same habit of explaining
   * a verified number.** Draft PM predicted the second instance from the first;
   * this is that prediction paying.
   *
   * ## ⚠⚠⚠ AND `TRIPLE_A` IS TWO THINGS AS WELL — the fourth of four
   *
   *     9 − 11π/4  =  3 + 3√2 − 9π/4   +   3(2 − √2) − π/2
   *     the constant  set-theoretic         what the rolling ball's SPHERE
   *                   triple, three         patch costs against the corner
   *                   cylinders             three cylinders would have left
   *
   * Run the per-edge terms above over one corner cube and add the corner
   * correction: the shipped constants land on `π/2`, the sphere octant. Had the
   * triple been set-theoretic the same sum would land on the TRICYLINDER octant
   * `3(2 − √2)` — which is the value the naming implies and the code does not
   * produce. **`PAIR_A` is genuinely the pairwise term**, landing on the
   * bicylinder octant `2`; that control is what keeps this a defect in one term.
   *
   * ⚠⚠ Four instances now — `TRIPLE_V` and `TRIPLE_A`, in this file and in
   * `chamfer.ts` — and the mechanism is no longer a coincidence: **a corner
   * patch exists only where THREE edges meet, so the triple is the only term
   * that can absorb it.** A pair never has one. Draft's PM asked me to assume
   * the first two were not the only two; they were not.
   *
   * ⚠⚠ The area constants were found the other way round — the sphere limit
   * gives the full corner `6 − 7π/4`, and an independent measurement gives the
   * two-edge corner `5 − 3π/2`; the triple then follows as `9 − 11π/4`. **A vertex has no
   * length, so the two-different-lengths trick that isolated the end-cap notch
   * cannot separate a pair term from a triple term.** What separates them is a
   * case with a different ratio of the two: a two-edge corner has one pair and
   * no triple, a three-edge corner has three pairs and one triple. Two
   * equations, two unknowns, and the fixture was designed before the algebra.
   */
  const PAIR_V = 5 / 3 - Math.PI / 2;
  const TRIPLE_V = 3 - (11 * Math.PI) / 12;
  const PAIR_A = 5 - (3 * Math.PI) / 2;
  const TRIPLE_A = 9 - (11 * Math.PI) / 4;

  const chosen = new Set<string>(edges);
  for (const sx of ["-", "+"]) {
    for (const sy of ["-", "+"]) {
      for (const sz of ["-", "+"]) {
        // The three edges meeting at this corner, in canonical spelling.
        const incident = [`${sx}x${sy}y`, `${sx}x${sz}z`, `${sy}y${sz}z`];
        const k = incident.filter((e) => chosen.has(e)).length;
        const pairs = (k * (k - 1)) / 2;
        volume += pairs * PAIR_V * radius ** 3;
        area += pairs * PAIR_A * radius ** 2;
        if (k === 3) {
          volume -= TRIPLE_V * radius ** 3;
          area -= TRIPLE_A * radius ** 2;
        }
      }
    }
  }

  return ok({ volume, area, radius, edges });
}


/**
 * The two edges of a cylinder, named by the cap they bound.
 *
 * ⚠ A cylinder has no vertices, so it has no corner blends — the whole
 * inclusion–exclusion apparatus the box needed is absent here, and its absence
 * is the reason this is a separate function rather than a branch. What it has
 * instead is two PARALLEL edges facing each other down the axis, which is the
 * hazard the box's `filletWouldSelfIntersect` was written for: they share no
 * vertex, so a corner check says nothing about them.
 */
/**
 * Does `used` genuinely exceed `available`, or only by its own rounding?
 *
 * ⚠⚠ **A setback is `r/tan(θ/2)`, and `tan(π/4)` is `0.9999999999999999`.** So a
 * right-angled corner's setback comes out as `3.5000000000000004` rather than
 * `3.5`, two of them sum to one ulp above the side they must fit inside, and an
 * exact `>` refuses a solid that is exactly admissible.
 *
 * ⚠ Found by Draft asking whether the revolution/cone agreement was asserted
 * over a RANGE or only at a degenerate point. Widened to a range, it immediately
 * disagreed with `filletCylinderEdges` at `2r = H` — where the cylinder path
 * compares `2·r > H` in exact arithmetic, accepts, and is RIGHT: the two fillets
 * meet, the side vanishes, and what remains is a sphere of volume `(4/3)πr³`.
 * **Two implementations of one predicate, differing only in rounding, and only a
 * range could show it.**
 *
 * ⚠ The slack is four ulps of the larger operand — the accumulated rounding of a
 * tangent, a division and an addition — rather than a chosen epsilon. It is
 * derived from the arithmetic that produced the numbers, so it does not mean one
 * thing on a 1 mm fillet and another on a survey grid.
 */
const exceeds = (used: number, available: number): boolean =>
  used > available + 4 * Number.EPSILON * Math.max(Math.abs(used), Math.abs(available));

export const CYLINDER_EDGES = ["-z", "+z"] as const;

export type CylinderEdgeId = (typeof CYLINDER_EDGES)[number];

/**
 * Round the rim or rims of a cylinder.
 *
 * ⚠⚠ **A rounded rim is a quarter TORUS**, major radius `R − r`, minor `r`, and
 * both quantities follow from Pappus rather than from an integral:
 *
 *     kept volume  = (πr²/4)·2π·(R − r + 4r/3π)   = (π²r²/2)(R−r) + 2πr³/3
 *     added area   = (πr/2)·2π·(R − r + 2r/π)     = π²r(R−r) + 2πr²
 *
 * — the quarter DISC's centroid sits `4r/3π` from its centre, the quarter ARC's
 * `2r/π`, and using one for the other is the mistake this comment exists to
 * prevent. The material removed is the annular corner block `πr²(2R − r)` less
 * the torus that replaces it.
 *
 * ⚠ **Checked at a limit that owes nothing to the derivation: at `r = R` the rim
 * rounds away entirely and the solid becomes a cylinder of height `H − r` capped
 * by a HEMISPHERE.** Volume and area both agree there exactly — `0.00e+00`, not
 * approximately — which is the same shape of check as the box's cube-to-sphere.
 */
export function filletCylinderEdges(
  cylinder: FilletCylinder,
  selection: readonly CylinderEdgeId[],
  radius: number,
  _tol: Tolerance,
): Result<FilletedEdges<CylinderEdgeId>> {
  if (!Number.isFinite(radius) || radius <= 0) {
    return refuse("geometry.refuse.filletRadiusNotPositive", { radius: num(radius) });
  }
  for (const [name, v] of [["radius", cylinder.radius], ["height", cylinder.height]] as const) {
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
    if (!(CYLINDER_EDGES as readonly string[]).includes(id)) {
      return refuse("geometry.refuse.filletEdgeNotFound", { edge: id });
    }
  }

  // ⚠ The fillet eats `r` inward from the rim, so it must fit on the cap.
  if (radius > cylinder.radius) {
    return refuse("geometry.refuse.filletRadiusTooLarge", {
      radius: num(radius), limit: num(cylinder.radius),
    });
  }
  // ⚠ And `r` down the side, per rim.
  if (radius > cylinder.height) {
    return refuse("geometry.refuse.filletRadiusTooLarge", {
      radius: num(radius), limit: num(cylinder.height),
    });
  }
  /**
   * ⚠⚠ **Both rims, eating toward each other.** The two edges are parallel and
   * share no vertex, so nothing about corners applies — and the arithmetic below
   * stays additive whether or not the side survives, which is exactly how this
   * would produce a confident wrong number rather than a visible failure.
   */
  if (edges.length === 2 && exceeds(2 * radius, cylinder.height)) {
    return refuse("geometry.refuse.filletWouldSelfIntersect", {
      radius: num(radius), gap: num(cylinder.height),
    });
  }

  const R = cylinder.radius;
  const H = cylinder.height;
  const r = radius;
  let volume = Math.PI * R * R * H;
  let area = 2 * Math.PI * R * R + 2 * Math.PI * R * H;
  for (const _ of edges) {
    const corner = Math.PI * r * r * (2 * R - r);
    const torus = ((Math.PI * Math.PI * r * r) / 2) * (R - r) + (2 * Math.PI * r ** 3) / 3;
    volume -= corner - torus;
    area +=
      -2 * Math.PI * R * r -
      Math.PI * r * (2 * R - r) +
      Math.PI * Math.PI * r * (R - r) +
      2 * Math.PI * r * r;
  }
  return ok({ volume, area, radius, edges });
}

/** The rims of a cone or frustum, named by the cap they bound. */
export const CONE_EDGES = ["-z", "+z"] as const;

export type ConeEdgeId = (typeof CONE_EDGES)[number];

/**
 * One rim of a frustum, in the `(ρ, z)` half-plane — the change it makes to
 * volume and to area.
 *
 * ⚠⚠ **NOT a quarter torus.** A cylinder's rim meets its cap at a right angle
 * and a cone's does not: the interior angle is `θ = acos(û₁·û₂)`, and the fillet
 * arc subtends `φ = π − θ`. A quarter torus is the special case `θ = π/2`, which
 * is why this function reproduces `filletCylinderEdges` EXACTLY when the two
 * radii are equal — checked, and the check is what validates the whole
 * construction at once.
 *
 * The removed region is a kite minus a circular sector:
 *
 *     setback   t = r / tan(θ/2)          along each face from the corner
 *     kite      A = t·r                   two right triangles about the centre
 *     sector    A = ½r²φ                  the material the ball does reach
 *
 * ⚠ Both are revolved by Pappus, which needs their CENTROIDS and not their
 * areas — the sector's sits `4r·sin(φ/2)/(3φ)` from the centre and the arc's
 * `2r·sin(φ/2)/φ`. **Those two are different numbers and using one for the other
 * is the same trap as the cylinder's disc-versus-arc**, one level of generality
 * up.
 */
function coneRim(
  R0: number,
  R1: number,
  H: number,
  r: number,
  top: boolean,
): { readonly dV: number; readonly dA: number; readonly setback: number } {
  const corner: [number, number] = top ? [R1, H] : [R0, 0];
  const u1: [number, number] = [-1, 0];
  const slant = Math.hypot(R0 - R1, H);
  const u2: [number, number] = top
    ? [(R0 - R1) / slant, -H / slant]
    : [(R1 - R0) / slant, H / slant];
  const theta = Math.acos(Math.max(-1, Math.min(1, u1[0] * u2[0] + u1[1] * u2[1])));
  const phi = Math.PI - theta;
  const t = r / Math.tan(theta / 2);
  const bn = Math.hypot(u1[0] + u2[0], u1[1] + u2[1]);
  const b: [number, number] = [(u1[0] + u2[0]) / bn, (u1[1] + u2[1]) / bn];
  const reach = r / Math.sin(theta / 2);
  const C: [number, number] = [corner[0] + reach * b[0], corner[1] + reach * b[1]];
  const T1: [number, number] = [corner[0] + t * u1[0], corner[1] + t * u1[1]];
  const T2: [number, number] = [corner[0] + t * u2[0], corner[1] + t * u2[1]];

  const kite = t * r;
  const sector = 0.5 * r * r * phi;
  const kiteRho = (2 * corner[0] + T1[0] + T2[0] + 2 * C[0]) / 6;
  const sectorRho = C[0] - ((4 * r * Math.sin(phi / 2)) / (3 * phi)) * b[0];
  const removed = kite - sector;
  const rho = (kite * kiteRho - sector * sectorRho) / removed;

  const arcRho = C[0] - ((2 * r * Math.sin(phi / 2)) / phi) * b[0];
  return {
    dV: -removed * 2 * Math.PI * rho,
    dA:
      -Math.PI * (corner[0] * corner[0] - T1[0] * T1[0]) -
      Math.PI * (corner[0] + T2[0]) * t +
      r * phi * 2 * Math.PI * arcRho,
    setback: t,
  };
}

/**
 * Round the rim or rims of a cone or frustum.
 *
 * ⚠⚠ **A true cone's apex is refused by name.** `FilletCone` carries a
 * `topRadius`, so the type is a FRUSTUM and a cone is the case where that radius
 * is zero — at which point the upper rim is a point, and a point has no dihedral
 * for a ball to roll into. See `filletApexIsNotAnEdge`.
 */
export function filletConeEdges(
  cone: FilletCone,
  selection: readonly ConeEdgeId[],
  radius: number,
  _tol: Tolerance,
): Result<FilletedEdges<ConeEdgeId>> {
  if (!Number.isFinite(radius) || radius <= 0) {
    return refuse("geometry.refuse.filletRadiusNotPositive", { radius: num(radius) });
  }
  for (const [name, v] of [
    ["radius", cone.radius], ["topRadius", cone.topRadius], ["height", cone.height],
  ] as const) {
    if (!Number.isFinite(v)) {
      return refuse("geometry.refuse.filletSolidNotFinite", { field: name, value: num(v) });
    }
    if (v < 0 || (v === 0 && name !== "topRadius")) {
      return refuse("geometry.refuse.filletSolidDegenerate", { field: name, value: num(v) });
    }
  }

  const edges = [...new Set(selection)];
  if (edges.length === 0) {
    return refuse("geometry.refuse.filletEdgeNotSelected", { count: num(0) });
  }
  for (const id of edges) {
    if (!(CONE_EDGES as readonly string[]).includes(id)) {
      return refuse("geometry.refuse.filletEdgeNotFound", { edge: id });
    }
  }
  // ⚠⚠ Before any measurement: the apex is not an edge, and saying so is a
  // different answer from "that radius does not fit".
  if (cone.topRadius === 0 && edges.includes("+z")) {
    // ⚠ No parameters: a cone has exactly one apex, so naming it says nothing
    // the message does not already say. A carried-but-unsaid parameter is what
    // the i18n catalogue flags, and padding the sentence to use it would be
    // writing prose to satisfy a test.
    return refuse("geometry.refuse.filletApexIsNotAnEdge", {});
  }

  const R0 = cone.radius;
  const R1 = cone.topRadius;
  const H = cone.height;
  const slant = Math.hypot(R0 - R1, H);

  let volume = ((Math.PI * H) / 3) * (R0 * R0 + R0 * R1 + R1 * R1);
  let area = Math.PI * (R0 * R0 + R1 * R1) + Math.PI * (R0 + R1) * slant;
  let slantUsed = 0;
  for (const id of edges) {
    const top = id === "+z";
    const rimRadius = top ? R1 : R0;
    const step = coneRim(R0, R1, H, radius, top);
    /**
     * ⚠⚠ **The setback, not the radius, is what has to fit.** On a cone they
     * differ by `tan(θ/2)`, so a radius that fits a cylinder of the same rim can
     * run off a shallow cone's cap — and as `topRadius → 0` the upper rim
     * shrinks until no positive radius fits at all. That is the computable
     * condition, and it is on `t` rather than on `r`.
     */
    if (step.setback > rimRadius) {
      return refuse("geometry.refuse.filletRadiusTooLarge", {
        radius: num(radius), limit: num(rimRadius),
      });
    }
    slantUsed += step.setback;
    volume += step.dV;
    area += step.dA;
  }
  /**
   * ⚠ Both rims eating toward each other ALONG THE SLANT — the cylinder's
   * parallel-rim case, except the distance they share is the slant length rather
   * than the height, and each consumes its own setback rather than `r`.
   */
  if (exceeds(slantUsed, slant)) {
    return refuse("geometry.refuse.filletWouldSelfIntersect", {
      radius: num(radius), gap: num(slant),
    });
  }
  return ok({ volume, area, radius, edges });
}

/**
 * A vertical edge of an extrusion, named by the profile corner it stands on.
 *
 * ⚠⚠ **The first primitive whose edge COUNT depends on its input.** A box always
 * has twelve and a cylinder always two; an extrusion has one vertical edge per
 * profile corner, so the vocabulary is generated rather than enumerated.
 */
export const extrusionEdgeId = (corner: number): string => `v${corner}`;

/**
 * The two RIMS of an extrusion — the closed loops where a cap meets the walls.
 *
 * ⚠⚠ **A rim is ONE feature even though the B-rep sees N edges.** Naming the
 * loop rather than its segments is what makes the corner terms tractable: the
 * arithmetic below is a property of the whole closed profile, and a selection
 * that could take three of eight segments would not have a `Σ cot(θ/2)` to sum
 * over. Partial rims are absent for that reason, not because nobody asked.
 */
export const EXTRUSION_RIMS = ["+z", "-z"] as const;

/**
 * The interior angle at each corner of a closed profile, in the material.
 *
 * ⚠ Orientation-independent: the signed area decides which way the loop runs and
 * the angles are measured accordingly. A profile handed in clockwise is not a
 * different shape, and a formula that assumed counter-clockwise would report
 * every convex corner as concave.
 */
/**
 * ⚠ Exported for `chamfer.ts` and NOT re-exported from `index.ts`: a chamfer at
 * a profile corner needs the same interior angle a fillet does, and a second
 * copy of a winding-order calculation is exactly the kind of duplicate that
 * drifts. It is internal to the package, so `publicSurface.test.ts` is unaffected.
 */
export function interiorAngles(loop: readonly Vec2[]): number[] {
  const n = loop.length;
  let twice = 0;
  for (let i = 0; i < n; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % n];
    twice += a.x * b.y - b.x * a.y;
  }
  const ccw = twice > 0;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const prev = loop[(i - 1 + n) % n];
    const here = loop[i];
    const next = loop[(i + 1) % n];
    /**
     * ⚠⚠ The EXTERIOR turn from the incoming direction to the outgoing one, and
     * the interior angle is `π − turn`. A left turn on a counter-clockwise loop
     * is convex, so its turn is positive and its interior angle is below `π`.
     *
     * ⚠ The first version of this took the angle between the two vectors POINTING
     * AWAY from the corner and adjusted it, which inverted the classification
     * entirely: every corner of a rectangle came back concave and the one genuine
     * reflex corner of an L came back convex. **Both halves wrong is what made it
     * visible** — a fixture with only convex corners would have shown a blanket
     * refusal and looked like an over-strict guard.
     */
    const inX = here.x - prev.x;
    const inY = here.y - prev.y;
    const outX = next.x - here.x;
    const outY = next.y - here.y;
    const cross = (ccw ? 1 : -1) * (inX * outY - inY * outX);
    const dot = inX * outX + inY * outY;
    out.push(Math.PI - Math.atan2(cross, dot));
  }
  return out;
}

/**
 * Round selected VERTICAL edges of an extrusion.
 *
 * ⚠⚠ **A box is an extrusion of a rectangle, so this must reproduce
 * `filletBoxEdges` exactly on one** — the degeneracy check Draft named as the
 * free oracle hiding inside the type hierarchy. It does, to 1e-14, and that one
 * agreement covers the angle, the setback, the plan area and BOTH area terms.
 *
 * ## ⚠ The three families, and which term is invisible to volume
 *
 * A vertical edge at a corner of interior angle `θ` contributes
 *
 *     volume  −= A·H                      A = t·r − ½r²(π−θ),  t = r/tan(θ/2)
 *     area    += (rφ − 2t)·H              φ = π − θ
 *             −= 2A                       ⚠⚠ the two END CAPS, per edge
 *
 * **The last term is a per-edge CONSTANT and volume has no counterpart for it**,
 * so dropping it leaves the volume exactly right — the box's end-cap notch
 * again, one generality up. Draft asked for that answer before the algebra and
 * predicted it would be "yes, and here is which"; it is.
 *
 * ⚠ Separating it needs two axes, not one: two heights with the same profile
 * split `H`-proportional from constant, and two profiles of EQUAL PERIMETER with
 * different corner counts split perimeter-proportional from per-corner.
 */
export function filletExtrusionEdges(
  solid: FilletExtrusion,
  selection: readonly string[],
  radius: number,
  _tol: Tolerance,
): Result<FilletedEdges> {
  if (!Number.isFinite(radius) || radius <= 0) {
    return refuse("geometry.refuse.filletRadiusNotPositive", { radius: num(radius) });
  }
  if (solid.slide !== undefined || solid.taper !== undefined) {
    // ⚠ A shear is not a taper — see `fillet.ts` for why each is refused.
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
   * ⚠⚠ **A rim and a vertical edge cannot be rounded together here, and it is
   * not a near-miss — EVERY vertical edge ends on BOTH rims.** So the two
   * selections always meet, and where they meet is a vertex at which a rim
   * fillet runs into a vertical fillet. That corner has its own blend and it is
   * in neither derivation: the rim's `Σ cot(θ/2)` counts corners of the closed
   * profile, and the vertical edge's end-cap term assumes the cap it ends on is
   * still flat. Returning their sum would be wrong by a corner apiece, silently.
   */
  if (rims.length > 0 && chosen.length > 0) {
    return refuse("geometry.refuse.filletSelectionInteracts", {
      edge: rims[0],
      other: extrusionEdgeId(chosen[0]),
    });
  }

  const angles = interiorAngles(solid.loop);
  for (const i of chosen) {
    if (angles[i] > Math.PI) {
      return refuse("geometry.refuse.filletConcaveEdgeUnsupported", { corner: num(i) });
    }
  }

  const setback = (i: number): number => radius / Math.tan(angles[i] / 2);
  /**
   * ⚠⚠ **One interaction per adjacent pair of corners, and it is NOT `2r`.**
   * The two ends of a profile segment set back by DIFFERENT amounts, because
   * their interior angles differ — so the condition is on the sum of two
   * setbacks against that segment's own length, and it is not symmetric.
   */
  const picked = new Set(chosen);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const here = solid.loop[i];
    const next = solid.loop[j];
    const length = Math.hypot(next.x - here.x, next.y - here.y);
    const used = (picked.has(i) ? setback(i) : 0) + (picked.has(j) ? setback(j) : 0);
    if (exceeds(used, length)) {
      return refuse("geometry.refuse.filletWouldSelfIntersect", {
        radius: num(radius), gap: num(length),
      });
    }
  }

  let twice = 0;
  let perimeter = 0;
  for (let i = 0; i < n; i++) {
    const a = solid.loop[i];
    const b = solid.loop[(i + 1) % n];
    twice += a.x * b.y - b.x * a.y;
    perimeter += Math.hypot(b.x - a.x, b.y - a.y);
  }
  const plan = Math.abs(twice) / 2;
  let volume = plan * solid.height;
  let area = 2 * plan + perimeter * solid.height;

  /**
   * ⚠⚠ **A rim, by the INWARD-OFFSET band rather than segment by segment.**
   *
   * A ball of radius `r` rolling along the inside of the rim sweeps the profile
   * inward by `h(ζ) = r − √(r²−ζ²)` as it descends `ζ` from the cap. So the
   * removed material is a stack of offset bands, and a convex-or-not polygon's
   * inward offset by `h` has area `P·h − h²·Σcot(θᵢ/2)` and perimeter
   * `P − 2h·Σcot(θᵢ/2)`. Integrating both against the ball profile:
   *
   *     ∫₀^r h dζ = (1 − π/4)r²        ∫₀^r h² dζ = (5/3 − π/2)r³
   *     ∫₀^r h·r/√(r²−ζ²) dζ = (π/2 − 1)r²
   *
   *     volume −= (1 − π/4)r²·P  −  (5/3 − π/2)r³·K
   *     area   += (π/2 − 2)r·P   +  (3 − π)r²·K          K = Σ cot(θᵢ/2)
   *
   * ⚠⚠ **`K` is the whole of what the first attempt got wrong, twice over.**
   * That version summed a per-segment term and then added a pair correction of
   * `(5/3 − π/2)r³/sin θ` per corner. Both faults live in the same place:
   *
   *   1. the per-segment form has no END NOTCHES — a closed rim looks like it
   *      has no free ends and every segment has two;
   *   2. `1/sin θ` is not `cot(θ/2)`. They agree at exactly one angle, `π/2`,
   *      which is every corner of the rectangle it was validated on. On an
   *      octagon they differ by a factor of 3.4.
   *
   * The band form has neither term to forget: one `K` carries both, and it
   * reproduces `filletBoxEdges` on a rectangle to the last bit — checked, not
   * asserted, in `test/fillet/edge.test.ts`.
   *
   * ⚠ **Reflex corners are ACCEPTED here, unlike a vertical edge.** A rim edge
   * is cap-against-wall and so is convex whatever the profile does; the reflex
   * corner is in the plan, where `cot(θ/2)` simply goes negative and ADDS
   * material back. An L-profile's `K` is exactly 4 — five right angles at `+1`
   * and one 270° corner at `−1`.
   */
  if (rims.length > 0) {
    // ⚠ The setback and the offset shrink are the SAME quantity, `r·cot(θ/2)`.
    // Not a coincidence worth hiding: both ask how far along a segment a corner
    // consumes, one for a vertical blend and one for the rolling ball's centre.
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const here = solid.loop[i];
      const next = solid.loop[j];
      const length = Math.hypot(next.x - here.x, next.y - here.y);
      if (exceeds(setback(i) + setback(j), length)) {
        return refuse("geometry.refuse.filletWouldSelfIntersect", {
          radius: num(radius), gap: num(length),
        });
      }
    }
    // ⚠ Two rims eat from opposite ends, so the wall has to survive both.
    if (exceeds(radius * rims.length, solid.height)) {
      return refuse("geometry.refuse.filletWouldSelfIntersect", {
        radius: num(radius), gap: num(solid.height),
      });
    }
    const K = angles.reduce((sum, theta) => sum + 1 / Math.tan(theta / 2), 0);
    const m = rims.length;
    volume += m * (-(1 - Math.PI / 4) * radius * radius * perimeter
      + (5 / 3 - Math.PI / 2) * radius ** 3 * K);
    area += m * ((Math.PI / 2 - 2) * radius * perimeter + (3 - Math.PI) * radius * radius * K);
    return ok({ volume, area, radius, edges: rims });
  }

  for (const i of chosen) {
    const theta = angles[i];
    const phi = Math.PI - theta;
    const t = setback(i);
    const removedPlan = t * radius - 0.5 * radius * radius * phi;
    volume -= removedPlan * solid.height;
    area += (radius * phi - 2 * t) * solid.height - 2 * removedPlan;
  }
  return ok({ volume, area, radius, edges: ids });
}

/** A rim of a revolution, named by the profile corner that sweeps it. */
export const revolutionEdgeId = (corner: number): string => `r${corner}`;

/**
 * Round selected rims of a revolution.
 *
 * ⚠⚠ **Every profile corner sweeps a circular rim, and there are no other
 * edges** — a revolution is smooth all the way round, so unlike the extrusion
 * there is no second family and no vertex blend. That is also the answer to the
 * invisible-to-volume question, and it is **"no, and here is why"**: a
 * revolution has no ends in the swept direction, so every term carries the same
 * `2πρ̄` Pappus factor and volume and area move together. The extrusion's
 * per-edge constant came from its two end caps; a revolution has none.
 *
 * ## ⚠ Two free oracles, and together they close a cycle
 *
 * A revolution of a RECTANGLE is a cylinder and of a TRAPEZOID is a frustum, so
 * this must reproduce `filletCylinderEdges` and `filletConeEdges` exactly. Those
 * two were derived on different days by different routes — axis-aligned Pappus,
 * then a kite-and-sector at a general dihedral — and this is a third. **A
 * compensating error would have to survive all three.**
 *
 * ⚠ `filletConeEdges` is NOT refactored to delegate here, and that is
 * deliberate rather than duplication left lying about. Elsewhere this repository
 * collapses two copies of one algorithm — `subdivide` into `subdivideInto`,
 * `distanceToSegment` into `distanceToSegmentAt` — because two copies of the
 * same maths drift. **Here the independence is the instrument**: the moment one
 * delegates to the other, the agreement between them stops being evidence. The
 * drift risk is covered by asserting the agreement rather than by removing it.
 */
export function filletRevolutionEdges(
  solid: FilletRevolution,
  selection: readonly string[],
  radius: number,
  _tol: Tolerance,
): Result<FilletedEdges> {
  if (!Number.isFinite(radius) || radius <= 0) {
    return refuse("geometry.refuse.filletRadiusNotPositive", { radius: num(radius) });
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
    /**
     * ⚠⚠ **A profile corner ON the axis sweeps a rim of radius ZERO, which is a
     * point and not an edge** — the cone's apex arriving through a different
     * door. Draft's PM asked for the existing sentence to be reused rather than
     * a second one invented for the same fact, and this is that reuse.
     */
    if (solid.section[i].rho === 0) {
      return refuse("geometry.refuse.filletApexIsNotAnEdge", {});
    }
    if (angles[i] > Math.PI) {
      return refuse("geometry.refuse.filletConcaveEdgeUnsupported", { corner: num(i) });
    }
  }

  const setback = (i: number): number => radius / Math.tan(angles[i] / 2);
  const picked = new Set(chosen);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const a = plane[i];
    const b = plane[j];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const used = (picked.has(i) ? setback(i) : 0) + (picked.has(j) ? setback(j) : 0);
    if (exceeds(used, length)) {
      return refuse("geometry.refuse.filletWouldSelfIntersect", {
        radius: num(radius), gap: num(length),
      });
    }
  }

  // The unfilleted body, by Pappus on the profile itself.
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
  const centroidRho = moment / (3 * twice);
  let volume = planArea * 2 * Math.PI * centroidRho;
  let area = surface;

  for (const i of chosen) {
    const P = plane[i];
    const A = plane[(i - 1 + n) % n];
    const B = plane[(i + 1) % n];
    const theta = angles[i];
    const phi = Math.PI - theta;
    const t = setback(i);
    const l1 = Math.hypot(A.x - P.x, A.y - P.y);
    const l2 = Math.hypot(B.x - P.x, B.y - P.y);
    const u1: [number, number] = [(A.x - P.x) / l1, (A.y - P.y) / l1];
    const u2: [number, number] = [(B.x - P.x) / l2, (B.y - P.y) / l2];
    const bn = Math.hypot(u1[0] + u2[0], u1[1] + u2[1]);
    const b: [number, number] = [(u1[0] + u2[0]) / bn, (u1[1] + u2[1]) / bn];
    const reach = radius / Math.sin(theta / 2);
    const C: [number, number] = [P.x + reach * b[0], P.y + reach * b[1]];
    const T1x = P.x + t * u1[0];
    const T2x = P.x + t * u2[0];

    /**
     * ⚠⚠ **There is no separate axis guard, and there was one until it was
     * measured.**
     *
     * "The fillet must not cross the axis" is not an extra condition: the
     * tangent point sits `t` along each adjacent segment from the corner, so a
     * fillet reaches past the axis exactly when its setback exceeds the segment
     * that ENDS on the axis — which the segment check above already tests, in
     * the right units, with the same rounding slack.
     *
     * ⚠ The guard that stood here tested `ρ_C − r ≤ 0 && ρ_T1 < 0` and refused a
     * cylinder at `r = R`, where `ρ_T1` computes to `−1.8e-15` rather than zero.
     * That is the hemisphere case — admissible, and `filletCylinderEdges`
     * accepts it — so the guard was both redundant AND wrong at the one radius
     * where it fired. **A second expression of a condition already tested is how
     * a boundary case gets two answers.**
     */
    const kite = t * radius;
    const sector = 0.5 * radius * radius * phi;
    const kiteRho = (2 * P.x + T1x + T2x + 2 * C[0]) / 6;
    const sectorRho = C[0] - ((4 * radius * Math.sin(phi / 2)) / (3 * phi)) * b[0];
    const removed = kite - sector;
    const rho = (kite * kiteRho - sector * sectorRho) / removed;
    const arcRho = C[0] - ((2 * radius * Math.sin(phi / 2)) / phi) * b[0];

    volume -= removed * 2 * Math.PI * rho;
    area +=
      -Math.PI * (P.x + T1x) * t -
      Math.PI * (P.x + T2x) * t +
      radius * phi * 2 * Math.PI * arcRho;
  }
  return ok({ volume, area, radius, edges: ids });
}
