import type { SectionPoint } from "./solid";
import { num, ok, refuse, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import { v2, type Vec2 } from "../core/vec";

/**
 * Filleting a solid of revolution, by rounding its MERIDIAN.
 *
 * ⚠⚠ **A cylinder, a cone and a revolve are one problem, and writing them as
 * three is how one of them silently keeps a bug.** Each is a 2D profile in
 * `(ρ, z)` — how far out from the axis, how far along it — turned through a
 * full turn. Rounding an edge of the solid is rounding a CORNER of that
 * profile, at the same radius, because a fillet on a circular edge is a torus
 * whose meridian cross-section is a circle of radius `r`.
 *
 * So there is no cone formula. There is a rounded polygon and one integral.
 *
 * ⚠ **The cylinder's own closed form used to be written out by hand** — discs,
 * `ρ(z) = (R − r) + √(r² − (r − z)²)` — and it was right, and it does not
 * generalise: a cylinder's two rims are both square to the side, and a cone's
 * are not, so the fillet's centre is no longer simply `r` in from both
 * surfaces. The replacement had to reproduce the hand-written answer to the
 * last digit before it could be trusted with a cone.
 *
 * ⚠⚠ **`cone-cylindrical` is the case that earns the shared path.** A cone
 * whose two radii are equal IS a cylinder — Draft makes one by typing the same
 * number twice — and its filleted volume must equal the cylinder's exactly.
 * Two code paths are precisely where it would not.
 */

/** One piece of a meridian: a straight run, or a circular arc. */
export type Meridian =
  | { readonly kind: "line"; readonly from: Vec2; readonly to: Vec2 }
  | {
      readonly kind: "arc";
      readonly centre: Vec2;
      readonly radius: number;
      readonly from: number;
      readonly to: number;
    };

/** `x` is ρ, distance from the axis; `y` is z, distance along it. */
export const meridianPoint = (m: Meridian, t: number): Vec2 =>
  m.kind === "line"
    ? v2(m.from.x + (m.to.x - m.from.x) * t, m.from.y + (m.to.y - m.from.y) * t)
    : (() => {
        const a = m.from + (m.to - m.from) * t;
        return v2(m.centre.x + m.radius * Math.cos(a), m.centre.y + m.radius * Math.sin(a));
      })();

/**
 * The volume swept by a closed meridian, turned about the z axis.
 *
 * ⚠ Green's theorem rather than Pappus. Pappus needs the region's area and the
 * radius of its centroid, and a profile with rounded corners has neither in a
 * form worth writing down. `∫∫ ρ dA = ∮ (ρ²/2) dz` needs only the boundary, and
 * both piece types integrate in closed form — so the answer stays exact instead
 * of becoming a quadrature.
 */
/**
 * A section as the revolution maths wants it: `rho` on x, `z` on y, wound
 * anticlockwise.
 *
 * ⚠⚠ **The rho→x, z→y mapping exists exactly once, here.** It used to be
 * implicit in a `Vec2` whose meaning was carried by a comment, and the
 * transposition that comment was guarding against compiled fine.
 *
 * ⚠ Orientation is normalised rather than required: Draft's section is a
 * drafter's profile and may be given either way round, and the integrals
 * downstream are signed, so a clockwise profile would report a negative volume
 * — the kind of wrong that looks like a bug somewhere else entirely. Both
 * `fillet.ts` and `mesh.ts` had their own copy of this loop; two copies of a
 * winding rule is how the two disagree later.
 */
export function orientedProfile(section: readonly SectionPoint[]): Vec2[] {
  const points = section.map((p) => v2(p.rho, p.z));
  /**
   * ⚠⚠ **The winding is decided about the profile's OWN first point.**
   *
   * A shoelace on absolute coordinates does not merely lose precision far from
   * the origin — it loses the SIGN, and in three distinct ways. Measured:
   *
   *     a 1-unit loop at 1e9      shoelace 0.000  -> Math.sign is 0: NO DIRECTION
   *     a 1e-4 loop at 1e10       sign FLIPPED
   *     a 1e-3 loop at 1e6        magnitude out by 122x
   *
   * ⚠ The first is the one worth naming, and Draft's session found it in four
   * of their own winding functions: not a wrong sign but **a third state the
   * type does not contemplate**. `number` has room for zero; "which way round
   * is this loop" does not. A test asserting the sign is RIGHT passes; the
   * assertion has to be that a sign EXISTS.
   */
  const o = points[0] ?? v2(0, 0);
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const j = (i + 1) % points.length;
    area += (points[i].x - o.x) * (points[j].y - o.y) - (points[j].x - o.x) * (points[i].y - o.y);
  }
  return area < 0 ? points.reverse() : points;
}

export function revolvedVolume(meridian: readonly Meridian[]): number {
  let total = 0;
  for (const m of meridian) {
    if (m.kind === "line") {
      // ∫(ρ²/2)dz with ρ linear: (Δz/2)·(ρ₀² + ρ₀ρ₁ + ρ₁²)/3.
      const dz = m.to.y - m.from.y;
      total += (dz / 2) * ((m.from.x ** 2 + m.from.x * m.to.x + m.to.x ** 2) / 3);
    } else {
      // ρ = ρc + r·cos θ, z = zc + r·sin θ, dz = r·cos θ dθ.
      const { centre: c, radius: r } = m;
      const term = (a: number): number =>
        (r / 2) *
        (c.x ** 2 * Math.sin(a) +
          2 * c.x * r * (a / 2 + Math.sin(2 * a) / 4) +
          r ** 2 * (Math.sin(a) - Math.sin(a) ** 3 / 3));
      total += term(m.to) - term(m.from);
    }
  }
  return 2 * Math.PI * total;
}

/**
 * The area swept by the same meridian — Pappus, which DOES apply piecewise:
 * `A = 2π ∫ ρ ds` along the boundary.
 *
 * ⚠ A piece lying on the axis sweeps nothing, and falls out of the integral by
 * itself because `ρ = 0` there. Nothing needs to special-case it.
 */
export function revolvedArea(meridian: readonly Meridian[]): number {
  let total = 0;
  for (const m of meridian) {
    if (m.kind === "line") {
      const len = Math.hypot(m.to.x - m.from.x, m.to.y - m.from.y);
      total += ((m.from.x + m.to.x) / 2) * len;
    } else {
      // ∫ρ ds = ∫(ρc + r cos θ)·r·|dθ|.
      //
      // ⚠⚠ **`|dθ|`, and the bars are the whole point.** An arc at a CONCAVE
      // corner is traversed backwards — its span is negative, because the
      // boundary turns the other way there — and arc length does not care.
      // Integrating the signed parameter instead SUBTRACTS that arc's surface:
      // `revolve-stepped` came out 11.5% light and `revolve-groove` 20.8%,
      // while both volumes stayed exact to 4e-16, because Green's theorem for
      // the volume is genuinely signed and Pappus for the area is not.
      //
      // ⚠ Found by the area assertion, which nothing in the tier asked for. It is a
      // second, independent function of the same geometry, and this is the
      // second time it has caught something the volume could not see.
      const { centre: c, radius: r } = m;
      const sign = m.to >= m.from ? 1 : -1;
      total += sign * r * (c.x * (m.to - m.from) + r * (Math.sin(m.to) - Math.sin(m.from)));
    }
  }
  return 2 * Math.PI * total;
}

/**
 * The area a closed profile encloses — Green's theorem, exact for lines and arcs.
 *
 * ⚠ Signed, and positive for a counter-clockwise profile. Used by the extrusion
 * path, where it is the cross-section rather than a meridian; the same rounded
 * outline serves both, which is why it lives here.
 */
export function profileArea(profile: readonly Meridian[]): number {
  let total = 0;
  for (const m of profile) {
    if (m.kind === "line") {
      total += (m.from.x * m.to.y - m.to.x * m.from.y) / 2;
    } else {
      const { centre: c, radius: r } = m;
      const term = (a: number): number =>
        (r * (c.x * Math.sin(a) - c.y * Math.cos(a)) + r * r * a) / 2;
      total += term(m.to) - term(m.from);
    }
  }
  return total;
}

/** The length of the same outline. ⚠ `|Δθ|`, for the reason `revolvedArea` says. */
export function profilePerimeter(profile: readonly Meridian[]): number {
  let total = 0;
  for (const m of profile) {
    total +=
      m.kind === "line"
        ? Math.hypot(m.to.x - m.from.x, m.to.y - m.from.y)
        : m.radius * Math.abs(m.to - m.from);
  }
  return total;
}

/**
 * Round the marked corners of a closed meridian polygon at radius `r`.
 *
 * ⚠⚠ **The tangent distance is `r/tan(φ/2)`, not `r`.** For a right-angled
 * corner they are equal, which is why a cylinder can be written out by hand and
 * why doing so teaches you nothing about a cone. At a shallow corner — the top
 * rim of `cone-steep`, where the slant is nearly vertical — the fillet reaches
 * far further along both edges than its radius, and a reader who assumed `r`
 * would produce a solid that is wrong without looking wrong.
 *
 * ⚠ Refuses rather than truncating when two fillets would overlap: if a corner
 * needs more room along an edge than the edge has, there is no such solid, and
 * the answer is to say so.
 */
export function roundMeridian(
  points: readonly Vec2[],
  round: readonly boolean[],
  r: number,
  tol: Tolerance,
): Result<Meridian[]> {
  const n = points.length;

  /**
   * ⚠⚠ **Every edge's outward normal, computed ONCE — this is what makes a
   * rounded corner join its straight run bitwise.**
   *
   * The first version derived the tangent points from the corner (`v + a·r/tan`)
   * and the arc's endpoints from `atan2` of those points. Both were correct and
   * they disagreed in the last bit: a collapsed corner came out at
   * `4.000000000000001` where the line beside it reached exactly `4`. On a
   * revolved solid that costs nothing, because every ring holds both points.
   * On an extruded one the flat faces cracked along twelve edges, and closing
   * that by merging near-duplicates handed the ear clipper a 1e-15 sliver and a
   * `polygonNotSimple` refusal.
   *
   * Deriving both from the same `n` removes the disagreement instead of
   * absorbing it: the tangent point is `centre − s·r·n`, the arc's radial
   * direction there is `−s·n`, and eroding the line by `d` gives
   * `centre − s·(r + d)·n` — the same expression the eroded arc evaluates. At
   * `d = r` on a convex corner both land on the centre, exactly, and the vertex
   * table returns one index for them.
   */
  const normal: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const dx = points[j].x - points[i].x;
    const dy = points[j].y - points[i].y;
    const len = Math.hypot(dx, dy);
    if (len === 0) return refuse("geometry.refuse.filletSolidDegenerate", { kind: "revolution" });
    // Counter-clockwise, so the interior is to the left and OUT is to the right.
    normal.push(v2(dy / len, -dx / len));
  }

  const tangent: number[] = new Array(n).fill(0);
  const centre: (Vec2 | null)[] = new Array(n).fill(null);
  const span: [number, number][] = new Array(n).fill([0, 0]);

  for (let i = 0; i < n; i++) {
    if (!round[i]) continue;
    const v = points[i];
    const p = points[(i - 1 + n) % n];
    const q = points[(i + 1) % n];
    const inLen = Math.hypot(v.x - p.x, v.y - p.y);
    const outLen = Math.hypot(q.x - v.x, q.y - v.y);
    if (inLen === 0 || outLen === 0) {
      return refuse("geometry.refuse.filletSolidDegenerate", { kind: "revolution" });
    }
    // Directions AWAY from the corner, along each edge.
    const a = v2((p.x - v.x) / inLen, (p.y - v.y) / inLen);
    const b = v2((q.x - v.x) / outLen, (q.y - v.y) / outLen);
    const cosPhi = Math.max(-1, Math.min(1, a.x * b.x + a.y * b.y));
    const phi = Math.acos(cosPhi);
    if (phi <= tol.modelling || Math.PI - phi <= tol.modelling) {
      // A straight run or a fold-back: there is no corner here to round.
      return refuse("geometry.refuse.filletSolidDegenerate", { kind: "revolution" });
    }
    const half = phi / 2;
    tangent[i] = r / Math.tan(half);
    const bis = v2(a.x + b.x, a.y + b.y);
    const bisLen = Math.hypot(bis.x, bis.y);
    const reach = r / Math.sin(half);
    const c = v2(v.x + (bis.x / bisLen) * reach, v.y + (bis.y / bisLen) * reach);
    centre[i] = c;

    // ⚠ The angles come from the EDGE NORMALS, not from `atan2` of a tangent
    // point. `s` is which side of the edge the centre fell on: +1 at a convex
    // corner, −1 at a concave one, and it is measured rather than deduced.
    const before = (i - 1 + n) % n;
    const sBefore = Math.sign((c.x - v.x) * normal[before].x + (c.y - v.y) * normal[before].y) || 1;
    const sAfter = Math.sign((c.x - v.x) * normal[i].x + (c.y - v.y) * normal[i].y) || 1;
    let from = Math.atan2(-sBefore * normal[before].y, -sBefore * normal[before].x);
    let to = Math.atan2(-sAfter * normal[i].y, -sAfter * normal[i].x);
    while (to - from > Math.PI) to -= 2 * Math.PI;
    while (to - from < -Math.PI) to += 2 * Math.PI;
    span[i] = [from, to];
  }

  // ⚠ Two fillets sharing an edge must fit on it, or the solid does not exist.
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const len = Math.hypot(points[j].x - points[i].x, points[j].y - points[i].y);
    if (tangent[i] + tangent[j] > len + tol.modelling) {
      return refuse("geometry.refuse.filletRadiusTooLarge", {
        radius: num(r),
        limit: num((r * len) / Math.max(tangent[i] + tangent[j], Number.MIN_VALUE)),
      });
    }
  }

  const out: Meridian[] = [];
  /** Where edge `k`'s straight run starts or ends, given the arc beside it. */
  const meet = (corner: number, edge: number, fallback: Vec2): Vec2 => {
    const c = centre[corner];
    if (c === null) return fallback;
    const s =
      Math.sign(
        (c.x - points[corner].x) * normal[edge].x + (c.y - points[corner].y) * normal[edge].y,
      ) || 1;
    return v2(c.x - s * r * normal[edge].x, c.y - s * r * normal[edge].y);
  };

  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const here = points[i];
    const next = points[j];
    if (round[i]) out.push({ kind: "arc", centre: centre[i]!, radius: r, from: span[i][0], to: span[i][1] });
    const start = meet(i, i, here);
    const end = meet(j, i, next);
    // A run of zero length is dropped, not emitted: at `r = R` a cone's cap
    // vanishes entirely, and a segment from a point to itself is not a face.
    if (Math.hypot(end.x - start.x, end.y - start.y) > tol.modelling) {
      out.push({ kind: "line", from: start, to: end });
    }
  }
  return ok(out);
}
