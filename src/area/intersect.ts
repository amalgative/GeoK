import type { Tolerance } from "../core/tolerance";
import { v2, type Vec2 } from "../core/vec";
import type { Edge } from "./area";

/**
 * Where two boundary edges meet — the foundation of every area boolean.
 *
 * ⚠⚠ **Closed form, never sampled.** REGION's whole point is that arcs stay
 * arcs; solving a quadratic is exact and a sampled root is not. Draft spent a
 * week keeping circles from DXF as circles, and an intersection that misses by
 * a sampling step puts the loss in the geometry rather than in a channel.
 *
 * ⚠⚠ **Tangency is the case that decides whether this works.** Two circles
 * touching at one point, or a line grazing an arc, give a quadratic whose
 * discriminant is zero — and floating point never gives exactly zero. Treating
 * a small negative discriminant as "no intersection" loses the touch entirely;
 * treating any small value as a double root invents one. Four of the
 * adversarial cases are tangencies, including one deliberately missed by 1e-9, and
 * they exist because this is where an area boolean is wrong or right.
 */

/** A meeting point, with where it falls on each edge. */
export interface Crossing {
  readonly point: Vec2;
  /** Position along each edge, 0 at its start and 1 at its end. */
  readonly ta: number;
  readonly tb: number;
  /**
   * ⚠ True when the edges TOUCH without crossing — tangent, or meeting end to
   * end. A boolean must not treat these as transitions between inside and
   * outside, or a shape that merely kisses another gets carved at the kiss.
   */
  readonly tangential: boolean;
}

const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
const sub = (a: Vec2, b: Vec2): Vec2 => v2(a.x - b.x, a.y - b.y);

/** Signed sweep of an arc, carrying its direction. */
const sweep = (e: Extract<Edge, { kind: "arc" }>): number => e.to - e.from;

/**
 * Where along an arc an angle falls, as a fraction of its sweep — or `null` if
 * the angle is outside it.
 *
 * ⚠ The wrap is the whole difficulty. An arc from 350° to 10° contains 0°, and
 * an arc from 10° to 350° the long way round contains 180°. Comparing raw
 * angles gets both wrong. The parameter is computed from the SIGNED sweep, so
 * direction is carried rather than reasoned about at each site.
 */
function arcParam(e: Extract<Edge, { kind: "arc" }>, angle: number, tolAngle: number): number | null {
  const span = sweep(e);
  // ⚠ An arc of no sweep has no parameterisation to place an angle on. The
  // bound is the ANGLE tolerance the caller supplied, not a constant: on a
  // 1 mm radius and a 1 m radius the same angular slack is a different length,
  // which is the whole reason tolerance travels with the operation.
  if (Math.abs(span) <= tolAngle) return null;
  let d = (angle - e.from) % (2 * Math.PI);
  // Bring `d` into the same rotational sense as the sweep.
  if (span > 0 && d < 0) d += 2 * Math.PI;
  if (span < 0 && d > 0) d -= 2 * Math.PI;
  const t = d / span;
  // ⚠ The slack is an ANGLE converted to a parameter, not a bare epsilon: on a
  // 300° arc and on a 2° arc the same distance is a very different fraction.
  const slack = tolAngle / Math.abs(span);
  if (t < -slack || t > 1 + slack) return null;
  return Math.min(1, Math.max(0, t));
}

const arcPoint = (e: Extract<Edge, { kind: "arc" }>, angle: number): Vec2 =>
  v2(e.centre.x + e.radius * Math.cos(angle), e.centre.y + e.radius * Math.sin(angle));

/**
 * Every point where two edges meet.
 *
 * ⚠ Overlapping collinear lines and concentric coincident arcs return their
 * shared ENDPOINTS rather than a continuum, marked tangential. A boolean
 * cannot consume an interval of crossings, and the endpoints are what the
 * stitching needs; the shared span between them is handled by the
 * inside/outside classification, which is where it belongs.
 */
export function intersectEdges(a: Edge, b: Edge, tol: Tolerance): Crossing[] {
  if (a.kind === "line" && b.kind === "line") return lineLine(a, b, tol);
  if (a.kind === "line" && b.kind === "arc") return lineArc(a, b, tol, false);
  if (a.kind === "arc" && b.kind === "line") return lineArc(b, a, tol, true);
  if (a.kind === "arc" && b.kind === "arc") return arcArc(a, b, tol);
  return [];
}

function lineLine(
  a: Extract<Edge, { kind: "line" }>,
  b: Extract<Edge, { kind: "line" }>,
  tol: Tolerance,
): Crossing[] {
  const r = sub(a.to, a.from);
  const s = sub(b.to, b.from);
  const denom = r.x * s.y - r.y * s.x;
  const qp = sub(b.from, a.from);
  const lenA = Math.hypot(r.x, r.y);
  const lenB = Math.hypot(s.x, s.y);
  if (lenA < tol.modelling || lenB < tol.modelling) return [];

  // ⚠ The parallel test is on the SINE of the angle between them, scaled by
  // both lengths — not on `denom` alone, which grows with the segments and
  // would call two long nearly-parallel lines "crossing" and two short ones
  // "parallel" for the same geometry.
  if (Math.abs(denom) <= tol.modelling * lenA * lenB) {
    const across = Math.abs(qp.x * r.y - qp.y * r.x) / lenA;
    if (across > tol.modelling) return []; // parallel, not collinear
    // Collinear: report the overlap's ends, as touches rather than crossings.
    const t = (p: Vec2): number => dot(sub(p, a.from), r) / (lenA * lenA);
    // ⚠ Slack as a FRACTION of each segment, from the modelling tolerance —
    // the same distance is a large fraction of a short edge and a negligible
    // one of a long edge.
    const sa = tol.modelling / lenA;
    const sb = tol.modelling / lenB;
    const marks = [
      { t: t(b.from), p: b.from, tb: 0 },
      { t: t(b.to), p: b.to, tb: 1 },
      { t: 0, p: a.from, tb: dot(sub(a.from, b.from), s) / (lenB * lenB) },
      { t: 1, p: a.to, tb: dot(sub(a.to, b.from), s) / (lenB * lenB) },
    ].filter((m) => m.t >= -sa && m.t <= 1 + sa && m.tb >= -sb && m.tb <= 1 + sb);
    return dedupe(marks.map((m) => ({
      point: m.p, ta: clamp01(m.t), tb: clamp01(m.tb), tangential: true,
    })), tol);
  }

  const ta = (qp.x * s.y - qp.y * s.x) / denom;
  const tb = (qp.x * r.y - qp.y * r.x) / denom;
  const slackA = tol.modelling / lenA;
  const slackB = tol.modelling / lenB;
  if (ta < -slackA || ta > 1 + slackA || tb < -slackB || tb > 1 + slackB) return [];
  const point = v2(a.from.x + ta * r.x, a.from.y + ta * r.y);
  // Meeting exactly at an end of either segment is a touch, not a crossing.
  const atEnd = ta <= slackA || ta >= 1 - slackA || tb <= slackB || tb >= 1 - slackB;
  return [{ point, ta: clamp01(ta), tb: clamp01(tb), tangential: atEnd }];
}

function lineArc(
  line: Extract<Edge, { kind: "line" }>,
  arc: Extract<Edge, { kind: "arc" }>,
  tol: Tolerance,
  swapped: boolean,
): Crossing[] {
  const d = sub(line.to, line.from);
  const len = Math.hypot(d.x, d.y);
  if (len < tol.modelling || arc.radius < tol.modelling) return [];
  const f = sub(line.from, arc.centre);

  const A = len * len;
  const B = 2 * dot(f, d);
  const C = dot(f, f) - arc.radius * arc.radius;
  const disc = B * B - 4 * A * C;

  /**
   * ⚠⚠ The tangency window, in DISTANCE rather than in discriminant units.
   *
   * `disc` has units of length⁴; comparing it to a plain epsilon makes the
   * tangency test depend on how big the shape is. What is actually being asked
   * is "is the line within tolerance of grazing the circle", so the
   * discriminant is converted back to a distance: √disc / (2·len) is how far
   * apart the two roots are along the line.
   */
  const rootGap = disc <= 0 ? 0 : Math.sqrt(disc) / (2 * A) * len;
  if (disc < 0 && -disc > (2 * tol.modelling * len * len) ** 2) return [];

  const roots = disc <= 0 || rootGap <= tol.modelling
    ? [-B / (2 * A)]                                   // one touch
    : [(-B - Math.sqrt(disc)) / (2 * A), (-B + Math.sqrt(disc)) / (2 * A)];
  const tangent = disc <= 0 || rootGap <= tol.modelling;

  const out: Crossing[] = [];
  const slack = tol.modelling / len;
  for (const t of roots) {
    if (t < -slack || t > 1 + slack) continue;
    const p = v2(line.from.x + t * d.x, line.from.y + t * d.y);
    const angle = Math.atan2(p.y - arc.centre.y, p.x - arc.centre.x);
    const ta = arcParam(arc, angle, tol.modelling / arc.radius);
    if (ta === null) continue;
    const endA = tol.modelling / Math.abs(arc.radius * sweep(arc) || arc.radius);
    const atEnd = t <= slack || t >= 1 - slack || ta <= endA || ta >= 1 - endA;
    out.push(swapped
      ? { point: arcPoint(arc, angle), ta, tb: clamp01(t), tangential: tangent || atEnd }
      : { point: p, ta: clamp01(t), tb: ta, tangential: tangent || atEnd });
  }
  return dedupe(out, tol);
}

function arcArc(
  a: Extract<Edge, { kind: "arc" }>,
  b: Extract<Edge, { kind: "arc" }>,
  tol: Tolerance,
): Crossing[] {
  const d = sub(b.centre, a.centre);
  const dist = Math.hypot(d.x, d.y);
  const { radius: r1 } = a;
  const { radius: r2 } = b;

  // ⚠ Concentric and equal radius: the arcs lie on the SAME circle. Their
  // shared span is not a set of crossings, so the shared endpoints are
  // reported instead — the same choice as collinear lines, for the same reason.
  if (dist <= tol.modelling) {
    if (Math.abs(r1 - r2) > tol.modelling) return [];
    const out: Crossing[] = [];
    for (const [ang, ta] of [[a.from, 0], [a.to, 1]] as const) {
      const tb = arcParam(b, ang, tol.modelling / r2);
      if (tb !== null) out.push({ point: arcPoint(a, ang), ta, tb, tangential: true });
    }
    for (const [ang, tb] of [[b.from, 0], [b.to, 1]] as const) {
      const ta = arcParam(a, ang, tol.modelling / r1);
      if (ta !== null) out.push({ point: arcPoint(b, ang), ta, tb, tangential: true });
    }
    return dedupe(out, tol);
  }

  // ⚠⚠ Tangency again, and in DISTANCE. `dist - (r1+r2)` is how far apart two
  // externally tangent circles are; `|dist - |r1-r2||` the same for internal
  // tangency. Both are lengths and both are compared to the modelling
  // tolerance — unlike a discriminant, which is not.
  const outerGap = dist - (r1 + r2);
  const innerGap = Math.abs(r1 - r2) - dist;
  if (outerGap > tol.modelling || innerGap > tol.modelling) return [];
  const tangent = Math.abs(outerGap) <= tol.modelling || Math.abs(innerGap) <= tol.modelling;

  const aLen = (dist * dist - r2 * r2 + r1 * r1) / (2 * dist);
  const h2 = r1 * r1 - aLen * aLen;
  const h = h2 <= 0 ? 0 : Math.sqrt(h2);
  const base = v2(a.centre.x + (aLen * d.x) / dist, a.centre.y + (aLen * d.y) / dist);
  const offs: Vec2[] = tangent || h <= tol.modelling
    ? [v2(0, 0)]
    : [v2((-d.y * h) / dist, (d.x * h) / dist), v2((d.y * h) / dist, (-d.x * h) / dist)];

  const out: Crossing[] = [];
  for (const o of offs) {
    const p = v2(base.x + o.x, base.y + o.y);
    const ta = arcParam(a, Math.atan2(p.y - a.centre.y, p.x - a.centre.x), tol.modelling / r1);
    const tb = arcParam(b, Math.atan2(p.y - b.centre.y, p.x - b.centre.x), tol.modelling / r2);
    if (ta === null || tb === null) continue;
    // ⚠ Arc-length slack turned into a parameter fraction, per arc.
    const endA = tol.modelling / Math.abs(r1 * sweep(a) || r1);
    const endB = tol.modelling / Math.abs(r2 * sweep(b) || r2);
    const atEnd = ta <= endA || ta >= 1 - endA || tb <= endB || tb >= 1 - endB;
    out.push({ point: p, ta, tb, tangential: tangent || atEnd });
  }
  return dedupe(out, tol);
}

const clamp01 = (t: number): number => Math.min(1, Math.max(0, t));

/**
 * ⚠ Two roots that land on the same point within tolerance are ONE crossing.
 * A near-tangency produces two roots a hair apart, and a boolean handed both
 * would open and immediately close a region of zero width — a sliver that is
 * not in the geometry.
 */
function dedupe(list: Crossing[], tol: Tolerance): Crossing[] {
  const out: Crossing[] = [];
  for (const c of list) {
    if (!out.some((o) => Math.hypot(o.point.x - c.point.x, o.point.y - c.point.y) <= tol.modelling)) {
      out.push(c);
    }
  }
  return out;
}
