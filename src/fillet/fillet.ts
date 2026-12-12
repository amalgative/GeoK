import { polygonSelfIntersects } from "../area/selfintersect";
import { num, ok, refuse, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import { v2, type Vec2 } from "../core/vec";
import { orientedProfile, profileArea, profilePerimeter, revolvedArea, revolvedVolume, roundMeridian } from "./revolve";
import type { FilletExtrusion, FilletSolid, FilletWedge, SectionPoint } from "./solid";

/**
 * Analytic fillets on parametric primitives — T3.
 *
 * ⚠⚠ **The fillet is EXACT, not tessellated, and the requirement is what says
 * so.** A fillet's volume is required to 1e-6. No mesh reaches
 * 1e-6 on a volume at any tolerance a drafter would wait for — the STEP importer
 * next door manages 0.3% at τ = 0.05 and 0.03% at 0.005 — so a requirement three
 * orders tighter than that is not a demand for a finer mesh. It is telling you
 * the answer has to be a closed form.
 *
 * ⚠⚠ **And there is one, because filleting every edge of a CONVEX body is a
 * Minkowski sum.** Round every edge of a solid at radius `r` and what you have
 * is the body shrunk by `r`, swollen by a ball of radius `r`: the rounded edges
 * are the ball sweeping along each edge, the rounded corners are the ball
 * sitting in each one. Steiner's formula gives that volume in four terms —
 * volume, surface, integrated mean curvature, and the ball:
 *
 *     V(K ⊕ rB) = V(K) + A(K)·r + M(K)·r² + (4/3)πr³
 *
 * ⚠ **It applies only where the body is convex**, and that is the boundary of
 * this tier rather than an implementation detail. A concave edge takes material
 * ADDED where a convex one takes it away, so an L-shaped extrusion is not a
 * Minkowski sum of anything and its volume is not this formula. `filletSolid`
 * refuses such a profile rather than returning a number that looks right.
 */

/** What a fillet produced: the shape's exact volume, and what it is made of. */
export interface FilletedSolid {
  /**
   * The volume, in closed form.
   *
   * ⚠ Not measured from a mesh. A caller that tessellates this solid and sums
   * its triangles will get a slightly SMALLER number, because a tessellation
   * inscribes a convex surface — and this is the one that is right.
   */
  readonly volume: number;
  /** The total surface area, also in closed form. */
  readonly area: number;
  /** The radius actually applied — the same one asked for, once accepted. */
  readonly radius: number;
  /**
   * ⚠ Faces whose flat has been consumed entirely by the fillets either side of
   * it. At `r` exactly half a box's height the top and bottom fillets meet and
   * the flat between them is a line; this names those faces so a caller can say
   * so rather than draw a zero-area rectangle. Empty in the ordinary case.
   */
  readonly collapsedFaces: readonly string[];
}

/**
 * The three Steiner coefficients of a convex primitive: volume, surface area,
 * and the integral of mean curvature.
 *
 * ⚠ `mean` is `∫H dA` over the surface, which for a polyhedron is a sum over
 * EDGES rather than over faces — each edge contributes `½·(π − dihedral)·length`.
 * A box's twelve edges each turn through π/2, so `M = ½·(π/2)·(4a + 4b + 4c) =
 * π(a + b + c)`, which is the coefficient the box formula carries. Writing it
 * as the general quantity rather than as three hard-coded polynomials is what
 * lets an extrusion reuse it.
 */
interface Steiner {
  readonly volume: number;
  readonly area: number;
  readonly mean: number;
}

/** `V(K ⊕ rB)` — Steiner's formula, the whole of this tier's arithmetic. */
const swollenVolume = (k: Steiner, r: number): number =>
  k.volume + k.area * r + k.mean * r * r + (4 / 3) * Math.PI * r ** 3;

/** `A(K ⊕ rB)` — the same series differentiated, which is what area is. */
const swollenArea = (k: Steiner, r: number): number =>
  k.area + 2 * k.mean * r + 4 * Math.PI * r * r;


/**
 * The name of the first field of a solid that is not a real number, or `null`.
 *
 * ⚠ Returns the FIELD, not just a boolean. "This cylinder's radius is not a
 * number" is actionable where "this cylinder is invalid" is not, and the caller
 * cannot work it out — the object it passed came from a drafter's input or
 * another repository's adapter.
 */
function notFinite(solid: FilletSolid): string | null {
  const fields: [string, number][] =
    solid.kind === "box"
      ? [["length", solid.length], ["width", solid.width], ["height", solid.height]]
      : solid.kind === "wedge"
      ? [["length", solid.length], ["width", solid.width], ["height", solid.height]]
      : solid.kind === "pyramid"
      ? [["sides", solid.sides], ["radius", solid.radius],
         ["topRadius", solid.topRadius], ["height", solid.height]]
      : solid.kind === "cylinder"
        ? [["radius", solid.radius], ["height", solid.height]]
        : solid.kind === "cone"
          ? [["radius", solid.radius], ["topRadius", solid.topRadius], ["height", solid.height]]
          : solid.kind === "extrusion"
            ? [["height", solid.height], ...solid.loop.flatMap((p, i): [string, number][] => [
                [`loop[${i}].x`, p.x],
                [`loop[${i}].y`, p.y],
              ])]
            : solid.section.flatMap((p, i): [string, number][] => [
                [`section[${i}].rho`, p.rho],
                [`section[${i}].z`, p.z],
              ]);
  for (const [name, value] of fields) if (!Number.isFinite(value)) return name;
  return null;
}

/**
 * The closed outline a solid is swept from, where it has one — `null` for the
 * primitives whose shape is fixed by their dimensions and cannot cross itself.
 *
 * ⚠ A revolution's meridian is in `(rho, z)`, and a crossing there is exactly
 * as fatal as one in an extrusion's `(x, y)`: the swept body has no consistent
 * inside, and the volume integral returns whatever the winding happens to sum
 * to. Measured on a bow-tie section: **-102.53**.
 */
/**
 * A wedge as the extrusion it is: a right triangle with legs `length` and
 * `height`, pushed `width` along its own axis.
 *
 * ⚠ The triangle is taken in the plane of `length × height` and extruded along
 * the width, which is a RIGID ROTATION of how Draft holds it. Volume and area
 * do not care, and neither does a fillet radius — but the mapping is written
 * down here rather than inlined so the one place it could be transposed is the
 * one place a test can point at.
 */
export const wedgeAsExtrusion = (w: FilletWedge): FilletExtrusion => ({
  kind: "extrusion",
  loop: [v2(0, 0), v2(w.length, 0), v2(0, w.height)],
  height: w.width,
});

function crossSection(solid: FilletSolid): readonly Vec2[] | null {
  if (solid.kind === "wedge") return wedgeAsExtrusion(solid).loop;
  if (solid.kind === "extrusion") return solid.loop;
  if (solid.kind === "revolution") return solid.section.map((p) => v2(p.rho, p.z));
  return null;
}

export function filletSolid(
  solid: FilletSolid,
  radius: number,
  tol: Tolerance,
): Result<FilletedSolid> {
  if (!Number.isFinite(radius) || radius <= 0) {
    return refuse("geometry.refuse.filletRadiusNotPositive", { radius: num(radius) });
  }

  /**
   * ⚠⚠ **Every kind, in ONE place — which is the whole finding.**
   *
   * The finite check and the self-intersection check were both added to
   * `filletExtrusion` alone, because an extrusion was the case in front of me.
   * Auditing for that asymmetry afterwards — *when one path refuses something
   * its siblings do not, did they decide differently or simply arrive later?* —
   * found what the siblings did instead:
   *
   *     cylinder, NaN radius      ok: true, volume NaN, area NaN
   *     cylinder, Infinity height ok: true, volume NaN, one non-finite vertex
   *     revolution, bowtie section ok: true, volume -102.53, 6,660 triangles
   *
   * ⚠ All three are the worst category this project names: not a refusal with
   * the wrong reason, and not a crash, but a SUCCESSFUL result carrying a
   * number nobody can use. A negative volume for a solid is the revolution's
   * version of the negative AREA a self-crossing hatch returned, found the same
   * day, in code with no shared lineage.
   *
   * So the checks live above the switch. A per-kind check is a check three
   * kinds do not have.
   */
  const bad = notFinite(solid);
  if (bad !== null) {
    return refuse("geometry.refuse.filletSolidNotFinite", { kind: solid.kind, field: bad });
  }
  const profile = crossSection(solid);
  if (profile !== null && polygonSelfIntersects(profile, tol)) {
    return refuse("geometry.refuse.profileSelfIntersects", { vertices: num(profile.length) });
  }

  switch (solid.kind) {
    case "box":
      return filletBox(solid.length, solid.width, solid.height, radius, tol);
    case "cylinder":
      return filletOfRevolution(
        [v2(0, 0), v2(solid.radius, 0), v2(solid.radius, solid.height), v2(0, solid.height)],
        [false, true, true, false],
        radius,
        tol,
      );
    case "cone":
      return filletCone(solid.radius, solid.topRadius, solid.height, radius, tol);
    case "revolution":
      return filletRevolution(solid.section, radius, tol);
    case "extrusion":
      return filletExtrusion(solid, radius, tol);
    /**
     * ⚠⚠ **Not a new derivation — the extrusion path, handed the triangle.**
     * Every term a wedge needs already exists and was already checked on
     * profiles that are not rectangles. Writing a wedge-specific
     * formula would have been a second implementation of arithmetic that ships,
     * and the two could then disagree.
     */
    case "wedge":
      return filletExtrusion(wedgeAsExtrusion(solid), radius, tol);
    case "pyramid":
      return filletPyramid(
        solid.sides, solid.radius, solid.topRadius, solid.height, radius, tol,
      );
  }
}

/**
 * A box, filleted on all twelve edges.
 *
 * ⚠⚠ **`r` may not reach half the smallest side, and the boundary is not where
 * it first looks.** At `r = H/2` the fillets from the top and bottom edges meet
 * along a line and the side's flat vanishes — the solid still exists, but its
 * faces do not. At `r > H/2` there is no solid at all.
 */
function filletBox(
  length: number,
  width: number,
  height: number,
  r: number,
  tol: Tolerance,
): Result<FilletedSolid> {
  const sides = [length, width, height];
  if (sides.some((s) => !Number.isFinite(s) || s <= 0)) {
    return refuse("geometry.refuse.filletSolidDegenerate", {
      kind: "box",
      length: num(length),
      width: num(width),
      height: num(height),
    });
  }

  const smallest = Math.min(...sides);
  // ⚠ Strictly greater-or-equal: `r = smallest/2` is the degenerate case above,
  // not the last good one. Compared through the modelling tolerance so that a
  // radius a drafter typed as exactly half does not turn on a rounding bit.
  if (2 * r > smallest - tol.modelling) {
    return refuse("geometry.refuse.filletRadiusTooLarge", {
      radius: num(r),
      limit: num(smallest / 2),
    });
  }

  const a = length - 2 * r;
  const b = width - 2 * r;
  const c = height - 2 * r;
  const inner: Steiner = {
    volume: a * b * c,
    area: 2 * (a * b + b * c + c * a),
    // Twelve edges, each turning through π/2: ½·(π/2)·(4a + 4b + 4c).
    mean: Math.PI * (a + b + c),
  };

  return ok({
    volume: swollenVolume(inner, r),
    area: swollenArea(inner, r),
    radius: r,
    collapsedFaces: [],
  });
}

/**
 * A cone or frustum, filleted on its circular edges.
 *
 * ⚠⚠ **A true cone's top is a POINT, not an edge, so there is nothing there to
 * round.** `topRadius === 0` gives a three-sided meridian with ONE corner to
 * fillet, and a reader that assumed two rims would try to round the apex and
 * get a solid that is wrong.
 *
 * ⚠ `topRadius === radius` is a cylinder, and goes down this same path rather
 * than being detected and diverted. That is the point of the shared meridian:
 * `cone-cylindrical` must equal `cylinder-plain` exactly, and two code paths
 * are where it would not.
 */

/**
 * ⚠⚠ **The eroded body of a pyramid or frustum — `P ⊖ rB`, and the whole
 * derivation rests on it.**
 *
 * A whole-solid fillet of a CONVEX polyhedron is the morphological OPENING,
 * `(P ⊖ rB) ⊕ rB`: the union of every ball of radius `r` that fits inside. The
 * erosion of a convex polytope moves each face plane inward by `r` along its own
 * normal and keeps the normals, so `Q` is another frustum — and Steiner then
 * gives the dilation in closed form.
 *
 * ⚠ Working in APOTHEMS, not circumradii. A face is offset along its normal, and
 * it is the apothem that measures from the axis to a face; the circumradius
 * measures to a vertex and reappears only in the lateral EDGE length below.
 * Confusing the two is the defect this derivation actually had — it survived the
 * prism case, where the two runs are equal because there is no taper at all.
 */
interface ErodedFrustum {
  readonly ab: number;
  readonly at: number;
  readonly h: number;
  readonly s: number;
  readonly k: number;
  readonly tip: boolean;
}

/**
 * The fillet of a pyramid, by the opening.
 *
 * ## ⚠⚠ Where the opening is exact, and where the fillet is not unique
 *
 * **Every vertex of a FRUSTUM is trihedral** — base or top, plus two sides — and
 * there the opening is exact: a ball can touch all three faces at once, so the
 * rolling-ball blend genuinely IS a sphere patch. Same for a TRIANGULAR
 * pyramid, whose apex has three faces.
 *
 * ⚠⚠ **A pyramid apex with four or more faces is different in kind.** No ball
 * touches four planes at once, so the rolling-ball fillet is **not unique**
 * there. This makes the canonical choice; another construction may make a
 * different one, and **that is an ambiguity in the operation, not an error**.
 *
 * ⚠ The oracles that carry this file are the prism identity, the box identity
 * and the cone limit — all against code that already ships.
 */
function erode(a0: number, a1: number, height: number, r: number): ErodedFrustum | null {
  const s = (a0 - a1) / height;
  const k = Math.hypot(1, s);
  const ab = a0 - r * (k + s);
  let at = a1 - r * (k - s);
  let h = height - 2 * r;
  if (ab <= 0 || h <= 0) return null;
  if (at <= 0) {
    // ⚠ The top has eroded to nothing, so the side planes meet: `Q` is a
    // pyramid and its own apex binds before the top plane does. There is no
    // top plane at all when the solid was a true pyramid to begin with.
    if (s <= 0) return null;
    h = ab / s;
    at = 0;
    if (h <= 0) return null;
    return { ab, at, h, s, k, tip: true };
  }
  return { ab, at, h, s, k, tip: false };
}

function filletPyramid(
  sides: number,
  radius: number,
  topRadius: number,
  height: number,
  r: number,
  _tol: Tolerance,
): Result<FilletedSolid> {
  if (
    !Number.isInteger(sides) ||
    sides < 3 ||
    ![radius, height].every((v) => Number.isFinite(v) && v > 0) ||
    !(topRadius >= 0)
  ) {
    return refuse("geometry.refuse.filletSolidDegenerate", {
      kind: "pyramid",
      sides: num(sides),
      radius: num(radius),
      topRadius: num(topRadius),
      height: num(height),
    });
  }
  const N = sides;
  /**
   * ⚠⚠ **Normalised so the wider end is the base, because a frustum turned
   * over is the SAME SOLID.** Without this the diverging case would need its
   * own tip branch at the other end — two code paths for one shape, free to
   * disagree. `test/fillet/pyramid.test.ts` asserts the invariance that this
   * makes true by construction.
   */
  const [wide, narrow] = radius >= topRadius ? [radius, topRadius] : [topRadius, radius];
  const c = Math.cos(Math.PI / N);
  const t = Math.tan(Math.PI / N);
  const q = erode(wide * c, narrow * c, height, r);
  if (q === null) {
    return refuse("geometry.refuse.filletRadiusTooLarge", {
      radius: num(r),
      extent: num(Math.min(narrow * c, height / 2)),
    });
  }
  const { ab, at, h, s, k } = q;

  const polyArea = (a: number): number => N * t * a * a;
  const polyPerimeter = (a: number): number => 2 * N * t * a;
  // ⚠ The trapezoid's own height uses the APOTHEM run; the lateral EDGE joins
  // two VERTICES, so its run is the circumradius difference. They coincide only
  // when there is no taper.
  const faceSlant = Math.hypot(h, ab - at);
  const edgeLength = Math.hypot(h, (ab - at) / c);

  const VQ = (h / 3) * N * t * (ab * ab + at * at + ab * at);
  const AQ = polyArea(ab) + polyArea(at) + N * t * (ab + at) * faceSlant;
  /**
   * ⚠ The mean-curvature integral, `M = ½ Σ L_e θ_e`, with `θ_e` the angle
   * between the two OUTWARD face normals — which is the exterior dihedral,
   * because both normals are perpendicular to the edge they share. Erosion
   * preserves normals, so these are `P`'s angles as well as `Q`'s.
   */
  const MQ =
    0.5 *
    (polyPerimeter(ab) * Math.acos(-s / k) +
      polyPerimeter(at) * Math.acos(s / k) +
      N * edgeLength * Math.acos((Math.cos((2 * Math.PI) / N) + s * s) / (1 + s * s)));

  /**
   * ⚠ A frustum whose top has eroded away has genuinely lost its top face — the
   * fillets from the sides meet over it. A body that was a true pyramid never
   * had one, so nothing collapsed and the list stays empty: "gone" and "never
   * there" are different answers and a caller can act on only one of them.
   */
  const collapsedFaces = q.tip && narrow > 0 ? ["top"] : [];

  return ok({
    volume: VQ + AQ * r + MQ * r * r + ((4 * Math.PI) / 3) * r ** 3,
    area: AQ + 2 * MQ * r + 4 * Math.PI * r * r,
    radius: r,
    collapsedFaces,
  });
}

function filletCone(
  R: number,
  topRadius: number,
  height: number,
  r: number,
  tol: Tolerance,
): Result<FilletedSolid> {
  if (![R, height].every((v) => Number.isFinite(v) && v > 0) || !(topRadius >= 0)) {
    return refuse("geometry.refuse.filletSolidDegenerate", {
      kind: "cone",
      radius: num(R),
      topRadius: num(topRadius),
      height: num(height),
    });
  }
  const apex = topRadius <= tol.modelling;
  return filletOfRevolution(
    apex
      ? [v2(0, 0), v2(R, 0), v2(0, height)]
      : [v2(0, 0), v2(R, 0), v2(topRadius, height), v2(0, height)],
    apex ? [false, true, false] : [false, true, true, false],
    r,
    tol,
  );
}

/**
 * A closed profile extruded along Z, filleted on all three families of edge.
 *
 * ⚠⚠ **There is one formula and it covers CONCAVE profiles too**, which the
 * Minkowski-sum route does not. At every height the cross-section is the
 * 2D-rounded profile `R` eroded by
 *
 *     d(z) = r − √(r² − (r − z)²)
 *
 * near each rim and by nothing in between — and 2D Steiner gives the eroded
 * area as `A − P·d + πd²` for ANY simple closed curve, because the total
 * turning of one is 2π whether it is convex or not. Integrating over the
 * height:
 *
 *     V = A_R·H − 2·P_R·r²(1 − π/4) + 2π·r³(5/3 − π/2)
 *
 * with `∫₀^r d ds = r²(1 − π/4)` and `∫₀^r d² ds = r³(5/3 − π/2)`.
 *
 * ⚠ `extrude-rectangle` is a box stated the other way, and it reproduces
 * `box-plain`'s Steiner answer — 22849.604415297 — exactly.
 */
function filletExtrusion(
  solid: { readonly loop: readonly Vec2[]; readonly height: number; readonly slide?: Vec2; readonly taper?: number },
  r: number,
  tol: Tolerance,
): Result<FilletedSolid> {
  /**
   * ⚠⚠ **Refused, not ignored — but a SHEAR and a TAPER fail for different
   * reasons, and this guard used to give the taper's reason for both.**
   *
   * A taper varies the cross-section and leaves the rims non-congruent, which
   * is what every formula below assumes away.
   *
   * ⛔ **A shear does neither.** Slide the top of a prism sideways and every
   * horizontal slice is the same polygon translated, and both rims stay
   * congruent. What actually breaks is the CORNER: the side faces become
   * parallelograms, so the two edges meeting a vertex inside a side face stop
   * being perpendicular and the rim dihedral stops being 90°. Every corner term
   * — `PAIR_V`, `TRIPLE_V` and their areas — assumes both.
   *
   * ⚠ Measured 2026-09-10 on an independent implementation: at a sheared vertex
   * the corner face is **not planar**, 4.1e-1 out of plane at `d = 0.8`. There
   * is no planar facet to compute there, by anyone.
   */
  if (solid.slide !== undefined || solid.taper !== undefined) {
    return refuse("geometry.refuse.filletSolidNotPrimitive", {
      kind: solid.taper !== undefined ? "tapered extrusion" : "sheared extrusion",
    });
  }
  /**
   * ⚠⚠ **A kind check is not a geometry check.** Everything below asks what the
   * solid IS — an extrusion, not sheared, not tapered, tall enough, enough
   * vertices — and nothing asked what its profile DOES. A bow-tie profile has
   * no consistent inside, so it has no volume to compute.
   *
   * ⚠ It did not silently succeed, which is why this went unnoticed: it refused
   * `filletRadiusTooLarge` — at EVERY radius, measured down to 1e-6 on a 10x10
   * profile. That refusal is false and actively misleading. A drafter told the
   * radius is too large makes it smaller, and no radius will ever work.
   *
   * Draft's session found the same gap on their side, in `profileRefusal`,
   * which asked what an entity was and never what its boundary did.
   */
  // ⚠ The finiteness and self-intersection checks that stood here are GONE, not
  // moved quietly: they are above the switch in `filletSolid` now, where all
  // five kinds get them. Kept here they would be unreachable, and this
  // repository deletes checks nobody can trigger — the same rule that removed
  // `areaBooleanNotBuilt`.

  /**
   * ⚠⚠ **The profile is moved to the origin before anything is computed.**
   *
   * Every quantity below is a shoelace or a perimeter — translation-invariant
   * in exact arithmetic and NOT in doubles. Measured, after the same defect was
   * found in `loopArea`:
   *
   *     a 0.02 profile at the origin   volume 3.839e-6   correct
   *     a 0.02 profile at 1e6          volume 4.301e-6   ⚠ 12% WRONG, silently
   *     a 0.02 profile at 1e8          refuses filletRadiusTooLarge
   *
   * ⚠ That last one is worse than the wrong number. The radius is not too
   * large — the arithmetic lost the geometry and the refusal blamed the
   * caller's input for it. A misleading refusal sends someone to change a
   * value that was never the problem.
   *
   * ⚠ Volume, area and the fillet limit are all invariant under translation,
   * so nothing has to be moved back. Only the numbers are returned.
   */
  const anchorPt = solid.loop[0] ?? v2(0, 0);
  solid = {
    ...solid,
    loop: solid.loop.map((p) => v2(p.x - anchorPt.x, p.y - anchorPt.y)),
  };

  if (solid.loop.length < 3) {
    return refuse("geometry.refuse.polygonTooSmall", { vertices: num(solid.loop.length) });
  }
  if (!Number.isFinite(solid.height) || solid.height <= 0) {
    return refuse("geometry.refuse.filletSolidDegenerate", { kind: "extrusion", height: num(solid.height) });
  }
  for (const p of solid.loop) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
      return refuse("geometry.refuse.filletSolidDegenerate", { kind: "extrusion" });
    }
  }
  // ⚠ The two rims must fit in the height, and `r = H/2` is the degenerate case
  // where they meet with no side between them — refused, as it is for a box.
  if (2 * r > solid.height - tol.modelling) {
    return refuse("geometry.refuse.filletRadiusTooLarge", {
      radius: num(r),
      limit: num(solid.height / 2),
    });
  }

  let signed = 0;
  for (let i = 0; i < solid.loop.length; i++) {
    const j = (i + 1) % solid.loop.length;
    signed += solid.loop[i].x * solid.loop[j].y - solid.loop[j].x * solid.loop[i].y;
  }
  const points = signed < 0 ? [...solid.loop].reverse() : [...solid.loop];

  const rounded = roundMeridian(points, points.map(() => true), r, tol);
  if (!rounded.ok) return rounded;

  const A = profileArea(rounded.value);
  const P = profilePerimeter(rounded.value);

  // ⚠ The eroded section must survive to the flat face at `d = r`. This is a
  // NECESSARY condition and not a sufficient one: a profile can pinch in the
  // middle while its area stays positive, and detecting that in general is a
  // medial-axis question this does not attempt. What it catches is the gross
  // case — a profile thinner than twice the radius everywhere.
  if (A - P * r + Math.PI * r * r <= tol.modelling || P - 2 * Math.PI * r <= tol.modelling) {
    return refuse("geometry.refuse.filletRadiusTooLarge", { radius: num(r), limit: num(A / P) });
  }

  const H = solid.height;
  const volume = A * H - 2 * P * r * r * (1 - Math.PI / 4) + 2 * Math.PI * r ** 3 * (5 / 3 - Math.PI / 2);
  // Two flats eroded by r, the straight sides, and the two rims — the rim being
  // the perimeter carried around a quarter turn: ∫(P − 2πd)·r dφ.
  const flats = 2 * (A - P * r + Math.PI * r * r);
  const sides = P * (H - 2 * r);
  const rims = 2 * r * ((P * Math.PI) / 2 - 2 * Math.PI * r * (Math.PI / 2 - 1));
  return ok({ volume, area: flats + sides + rims, radius: r, collapsedFaces: [] });
}

/**
 * A profile turned about an axis, filleted at every corner it has.
 *
 * ⚠⚠ **The first solid with CONCAVE corners, where a fillet ADDS material.**
 * Every other kind here is convex, so every one could be checked against "the
 * fillet made it smaller" — true, useful, and wrong the moment a stepped shaft
 * arrives. At the corner where a wide disc meets a narrow shaft the interior
 * angle is 270°, the fillet's centre lies OUTSIDE the material, and the arc
 * bulges into the void rather than into the solid.
 *
 * ⚠ `roundMeridian` needed no change for this, which was worth checking rather
 * than assuming. `acos` returns the angle in [0, π] — the EXTERIOR wedge at a
 * reflex corner — and the centre it places from that is exactly where a concave
 * fillet's centre belongs; the arc's direction then flips out of the
 * shorter-way normalisation on its own.
 *
 * ⚠ Corners ON the axis are not rounded. A profile vertex at `ρ = 0` is not an
 * edge of the revolved solid at all — it is a point on the axis, where the flat
 * face closes — and rounding it would invent a feature the solid does not have.
 */
function filletRevolution(
  section: readonly SectionPoint[],
  r: number,
  tol: Tolerance,
): Result<FilletedSolid> {
  if (section.length < 3) {
    return refuse("geometry.refuse.polygonTooSmall", { vertices: num(section.length) });
  }
  for (const p of section) {
    if (!Number.isFinite(p.rho) || !Number.isFinite(p.z) || p.rho < 0) {
      return refuse("geometry.refuse.filletSolidDegenerate", { kind: "revolution" });
    }
  }

  const points = orientedProfile(section);

  return filletOfRevolution(
    points,
    points.map((p) => p.x > tol.modelling),
    r,
    tol,
  );
}

/**
 * Any solid of revolution, filleted: round the meridian's corners and integrate.
 *
 * ⚠⚠ **Every limit on the radius falls out of ONE rule** — that two fillets
 * sharing an edge must fit along it. The hand-written cylinder had three
 * separate comparisons (`r > R`, `2r > H`, and the note that one is inclusive
 * and the other is not) and each was reasoned out separately.
 * The tangent-fit check gives all three, with the inclusivity right by
 * construction: `r = R` fits exactly on a cap of length `R` and is accepted,
 * while `2r > H` overruns a side of length `H` and is refused.
 *
 * ⚠⚠ **And it accepts the limiting solid.** A cylinder with `r = R = H/2`
 * rounds away entirely and becomes a SPHERE — the fillets meet with no side and
 * no cap between them. This returns 4188.790205 for `R = 10`, which is
 * `(4/3)πR³` to the last digit. The shape exists and its volume is not in
 * doubt, so it is accepted rather than refused.
 */
function filletOfRevolution(
  points: readonly Vec2[],
  round: readonly boolean[],
  r: number,
  tol: Tolerance,
): Result<FilletedSolid> {
  const meridian = roundMeridian(points, round, r, tol);
  if (!meridian.ok) return meridian;

  // A face that rounded away leaves no straight run behind it. Naming them lets
  // a caller say "the cap is gone" instead of drawing a rectangle of zero area.
  const straights = meridian.value.filter((m) => m.kind === "line").length;
  const collapsed: string[] = [];
  if (straights < points.length - 1) collapsed.push("face");

  return ok({
    volume: revolvedVolume(meridian.value),
    area: revolvedArea(meridian.value),
    radius: r,
    collapsedFaces: collapsed,
  });
}
