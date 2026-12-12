import { num, ok, refuse, type Result } from "../core/refusal";
import { dist, v2, type Vec2, type Vec3 } from "../core/vec";

/**
 * Triangulating a polygon with holes — T6's last step.
 *
 * A STEP face is a surface plus trimming loops: one outer boundary and any
 * number of inner ones. Meshing it is a two-dimensional problem in the
 * surface's parameter space, and this file is the whole of it.
 *
 * **Ear clipping, after bridging the holes into the outer loop.** Not because it
 * is the best triangulation — it is not; a constrained Delaunay would give
 * better-shaped triangles — but because it is the one whose failure modes are
 * knowable. Every ear it cuts is a triangle with no other vertex inside it, so
 * the result never self-overlaps, and when it cannot proceed it says so instead
 * of emitting a fan and hoping. The refusal rule again: the alternative to a correct
 * triangulation is a refusal, not a plausible one.
 *
 * ⚠ **This is a mesher, not a healer.** A loop that self-intersects, or a hole
 * that pokes outside its outer boundary, is a malformed face; shape healing on
 * malformed input is not done here, and refusing is the honest alternative.
 */

/**
 * Twice the signed area — positive when the ring runs counter-clockwise.
 *
 * ⚠⚠ **Measured about the ring's own first point.** The second factor here is
 * a SUM of coordinates, so far from the origin it is huge while the answer is
 * small, and the sign does not survive. Measured on the bare form:
 *
 *     a 1-unit ring at 1e9    -> exactly 0: Math.sign is 0, NO WINDING
 *     a 1e-4 ring at 1e10     -> sign FLIPPED
 *
 * ⚠ This decides which way a face is wound and therefore which side of a
 * triangulated STEP face is out. A zero here does not produce a wrong normal;
 * it produces a face with no stated direction, which every consumer then
 * guesses at differently.
 *
 * ⚠ STEP import happens to be safe today because faces are projected into
 * face-local coordinates before reaching here — verified to 1e8. This makes it
 * safe by construction rather than by that projection continuing to exist.
 */
function signedArea(ring: readonly Vec2[]): number {
  if (ring.length === 0) return 0;
  const o = ring[0];
  let total = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    total += (ring[j].x - ring[i].x) * ((ring[j].y - o.y) + (ring[i].y - o.y));
  }
  return total;
}

const cross = (a: Vec2, b: Vec2, c: Vec2): number =>
  (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

/** Is `p` inside triangle `abc`, boundary included? */
function inTriangle(a: Vec2, b: Vec2, c: Vec2, p: Vec2): boolean {
  return (
    (c.x - p.x) * (a.y - p.y) >= (a.x - p.x) * (c.y - p.y) &&
    (a.x - p.x) * (b.y - p.y) >= (b.x - p.x) * (a.y - p.y) &&
    (b.x - p.x) * (c.y - p.y) >= (c.x - p.x) * (b.y - p.y)
  );
}

/**
 * Triangulate `outer` with `holes`, over a shared vertex list.
 *
 * Returns index triples into a vertex array laid out as `outer` followed by
 * each hole in turn — the caller keeps the 3D positions in that same order, so
 * a boundary vertex is the one the edge tessellation produced rather than a
 * re-evaluation of the surface at a re-derived parameter. That matters: two
 * faces meeting along an edge must share the *same* points, or the mesh has a
 * crack down every edge that no tolerance closes.
 */
/**
 * The most boundary points this will ear-clip — refuse rather than grind.
 *
 * ⚠⚠ **Ear clipping is quadratic, and without a bound a legitimate request
 * turns into an unbounded wait with no way to tell it from a crash.** Measured
 * here, on a regular ring, one face:
 *
 * ```
 *     500 vertices     105 ms        4000 vertices    4042 ms
 *    1000 vertices     311 ms        8000 vertices   13959 ms
 *    2000 vertices    1219 ms       16000 vertices   46080 ms
 * ```
 *
 * A circle of radius `r` tessellated to sag `τ` needs about `π·√(r/2τ)` points,
 * so an 8 mm cylinder asked for τ = 1e-7 arrives here with roughly 20 000 — a
 * minute for ONE face, and the whole file proportionally worse. Nothing was
 * wrong with such a request; there was simply no answer to it and no saying so.
 *
 * This was found by the mutation runner rather than by a test: the mutant that
 * makes the tessellator use the MODELLING tolerance instead of the tessellation
 * one used to die with 44 failing tests, and after the deviation measure got
 * more thorough it started reporting HUNG instead. A timeout is not a kill, and
 * chasing it down found a real limit with nothing guarding it.
 *
 * 4000 is where a single face already costs four seconds. It is a limit on this
 * ALGORITHM, not on the geometry — a sweep-line triangulator would move it — so
 * the refusal names the number rather than implying the face is impossible.
 */
const MAX_RING_VERTICES = 4000;

export function triangulate(
  outer: readonly Vec2[],
  holes: readonly (readonly Vec2[])[],
  /**
   * The 3D position of each vertex, indexed as the result is.
   *
   * ⚠⚠ **Used ONLY to judge which ear to cut, and that is not a refinement.**
   * A trimmed face is triangulated in parameter space because that is where the
   * trimming loops live — but parameter space has no metric worth optimising in:
   * on a cylinder `u` is radians and `v` is millimetres, so a triangle spanning
   * 1.5 radians of a 2 mm radius (3 mm of arc) measures 1.5 while one spanning
   * 30 mm of length measures 30. An ear chooser working in `(u, v)` therefore
   * prefers to keep triangles short along the axis and let them sweep half the
   * fillet — precisely backwards. Measured: two of the filleted box's fillet
   * cylinders came out at a deviation of 0.225 against a tolerance of 0.05,
   * while a third with the same ring size came out at 0.034, and the difference
   * was nothing but which way round the aspect ratio fell.
   *
   * Containment stays in parameter space, where it is correct — a point is
   * inside a trimming loop or it is not, and that is a question about `(u, v)`.
   */
  positions?: readonly Vec3[],
): Result<[number, number, number][]> {
  if (outer.length < 3) {
    return refuse("geometry.refuse.polygonTooSmall", { vertices: num(outer.length) });
  }

  const total = outer.length + holes.reduce((n, hole) => n + hole.length, 0);
  if (total > MAX_RING_VERTICES) {
    return refuse("geometry.refuse.polygonTooManyVertices", {
      vertices: num(total),
      limit: num(MAX_RING_VERTICES),
    });
  }

  // Work on a single ring: index into the caller's flat vertex numbering, with
  // bridges duplicating the two vertices they join, which is what keeps the
  // ring simple while the underlying vertex list stays shared.
  const points: Vec2[] = [...outer];
  const index: number[] = outer.map((_, i) => i);
  let base = outer.length;
  const holeRings: { points: Vec2[]; index: number[] }[] = [];
  for (const hole of holes) {
    holeRings.push({ points: [...hole], index: hole.map((_, i) => base + i) });
    base += hole.length;
  }

  // Orientation is normalised rather than assumed: STEP states a bound's
  // orientation flag separately from the loop's own winding, and a reader that
  // trusted either alone would triangulate half the faces inside out.
  if (signedArea(points) < 0) {
    points.reverse();
    index.reverse();
  }
  for (const ring of holeRings) {
    if (signedArea(ring.points) > 0) {
      ring.points.reverse();
      ring.index.reverse();
    }
  }

  let ring = { points, index };
  for (const hole of holeRings.sort((a, b) => rightmost(b.points).x - rightmost(a.points).x)) {
    const bridged = bridge(ring, hole);
    if (!bridged.ok) return bridged;
    ring = bridged.value;
  }

  return earClip(ring, positions);
}

const rightmost = (ring: readonly Vec2[]): Vec2 =>
  ring.reduce((best, p) => (p.x > best.x ? p : best), ring[0]);

/**
 * Join a hole into the outer ring with a two-way bridge.
 *
 * The hole's rightmost vertex is connected to the outer vertex that is visible
 * from it and nearest in x. Rightmost, because the ray cast to find visibility
 * goes to +x and a vertex further right would need a longer ray through more of
 * the polygon; that is the classic choice and the reason for it is that the
 * segment to the right of the rightmost hole vertex is guaranteed to leave the
 * hole immediately.
 */
function bridge(
  outer: { points: Vec2[]; index: number[] },
  hole: { points: Vec2[]; index: number[] },
): Result<{ points: Vec2[]; index: number[] }> {
  let holeAt = 0;
  for (let i = 1; i < hole.points.length; i++) {
    if (hole.points[i].x > hole.points[holeAt].x) holeAt = i;
  }
  const source = hole.points[holeAt];

  let outerAt = -1;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let i = 0; i < outer.points.length; i++) {
    const candidate = outer.points[i];
    if (candidate.x < source.x) continue;
    const d = (candidate.x - source.x) ** 2 + (candidate.y - source.y) ** 2;
    if (d < bestDistance && inSector(outer.points, i, source) && visible(outer.points, i, source, hole.points)) {
      bestDistance = d;
      outerAt = i;
    }
  }
  if (outerAt < 0) {
    // Every candidate was blocked, which means the hole is not inside the outer
    // ring — a malformed face, not a triangulation this code should improvise
    // around.
    return refuse("geometry.refuse.polygonHoleNotInside", { vertices: num(hole.points.length) });
  }

  const points: Vec2[] = [];
  const index: number[] = [];
  for (let i = 0; i <= outerAt; i++) {
    points.push(outer.points[i]);
    index.push(outer.index[i]);
  }
  for (let k = 0; k < hole.points.length; k++) {
    const i = (holeAt + k) % hole.points.length;
    points.push(hole.points[i]);
    index.push(hole.index[i]);
  }
  // The bridge is traversed twice — once into the hole and once back out — so
  // both endpoints appear a second time. That is what makes a ring with a hole
  // a simple polygon rather than one with a slit of zero width.
  points.push(hole.points[holeAt]);
  index.push(hole.index[holeAt]);
  for (let i = outerAt; i < outer.points.length; i++) {
    points.push(outer.points[i]);
    index.push(outer.index[i]);
  }
  return ok({ points, index });
}

/**
 * Does `p` lie strictly inside the interior angle the ring makes at `ring[at]`?
 * The ring runs counter-clockwise, so the interior is on the left.
 *
 * ⚠⚠ **A ring that already carries a bridge has the bridge's end vertex TWICE,
 * at one position, and only one copy faces a given direction.** Choosing the
 * first copy found joined the next hole into the wrong copy's corner: the new
 * bridge left the ring through the sliver between the old bridge and the hole's
 * edge, the ring overlapped itself there, and the ear clipper refused. Measured
 * 2026-09-23 on `brick_thick_single_hole.stp` #1181 and
 * `brick_thin.stp` #3174 / #4556: studs in a COLUMN share their rightmost `x`,
 * so each hole's nearest visible vertex is the previous hole's bridge end —
 * two copies, equal distance, and the first was the wrong one. For a vertex
 * with one copy this is true whenever the vertex is visible from inside, so it
 * changes nothing else.
 */
function inSector(ring: readonly Vec2[], at: number, p: Vec2): boolean {
  const n = ring.length;
  const v = ring[at];
  const before = ring[(at + n - 1) % n];
  const after = ring[(at + 1) % n];
  const leftOfNext = cross(v, after, p) > 0;
  const rightOfPrev = cross(v, before, p) < 0;
  return cross(before, v, after) > 0 ? leftOfNext && rightOfPrev : leftOfNext || rightOfPrev;
}

/**
 * Is the segment from `source` to `ring[at]` clear of every edge of `ring`, and
 * does it pass through no vertex of `ring` or of the hole it leaves?
 *
 * ⚠⚠ **The vertex test is what a strict crossing test cannot see, and its
 * absence refused every face in a row of equal holes.** `segmentsCross` is
 * strict, so a bridge running exactly THROUGH a vertex, or along an edge, is
 * "visible". The rightmost-vertex argument above only guarantees the bridge
 * leaves the hole when that vertex is UNIQUE: a circle sampled with a vertical
 * chord on its right has two, and a hole directly below another at the same
 * `x` offers a candidate straight down that chord. Measured 2026-09-23 on the
 * foreign corpus: `2230_Extruded_aluminum_box_94mm.step` (faces #1016 and
 * #1030, four holes) and `brick_thick_single_hole`,
 * `brick_thin` (two faces) and `motor` — six plates of studs in rows, every
 * ring simple and no two rings crossing, all refused `polygonNotSimple` and
 * their whole bodies with them. The bridge from `(−36.444, 11.259)` ran down
 * to `(−36.444, −10.541)` through its own hole's vertex `(−36.444, 10.541)`,
 * overlapping the hole's edge, and the ear clipper found no ear.
 *
 * ⚠ Exact collinearity only (`cross === 0`), which is the only kind a tie in
 * `x` produces, and points coincident with either end are not "on" it: a
 * bridge's own duplicated endpoints sit exactly there by construction.
 */
function visible(
  ring: readonly Vec2[],
  at: number,
  source: Vec2,
  hole: readonly Vec2[] = [],
): boolean {
  const target = ring[at];
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    if (i === at || j === at) continue;
    if (segmentsCross(source, target, ring[j], ring[i])) return false;
  }
  const on = (p: Vec2): boolean => {
    if ((p.x === source.x && p.y === source.y) || (p.x === target.x && p.y === target.y)) return false;
    if (cross(source, target, p) !== 0) return false;
    const t = (p.x - source.x) * (target.x - source.x) + (p.y - source.y) * (target.y - source.y);
    const len = (target.x - source.x) ** 2 + (target.y - source.y) ** 2;
    return t > 0 && t < len;
  };
  for (const p of ring) if (on(p)) return false;
  for (const p of hole) if (on(p)) return false;
  return true;
}

function segmentsCross(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const d1 = cross(a, b, c);
  const d2 = cross(a, b, d);
  const d3 = cross(c, d, a);
  const d4 = cross(c, d, b);
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
}

/**
 * Ear clipping over a linked ring, choosing the BEST ear rather than the first.
 *
 * ⚠⚠ **Choosing the first valid ear is what "textbook ear clipping" means, and
 * on a trimmed face it produces a mesh that is valid and useless.** The case
 * that showed it: a cylinder's side face is a rectangle in parameter space with
 * a hundred COLLINEAR points along its top and bottom — the two circular edges,
 * which are straight lines in `(u, v)`. Three collinear points are never an ear,
 * so the only cuttable vertices are the four corners, and clipping from a corner
 * fans the whole rectangle into triangles spanning a quarter of the
 * circumference each.
 *
 * ⚠⚠ **And the ear flags must be kept CURRENT, which is the subtler half.** The
 * usual optimisation refreshes only the two neighbours of each cut, on the
 * reasoning that nothing else changed. Something else did: a convex vertex that
 * was not an ear because some vertex sat inside its triangle BECOMES one the
 * moment that blocker is removed. Refreshing only neighbours leaves it flagged
 * false for ever, the pool of candidates shrinks toward the few vertices near
 * the last cut, and the chooser fans anyway — with a cost function that would
 * have known better if it had been offered the alternative.
 *
 * Measured on a cone 20 tall between radii 10 and 3: every triangle came back
 * with a longest edge of 23.85, which is exactly the chord from a point on the
 * top circle to the far side of the bottom one. A fan, wearing a quality metric.
 *
 * So each blocked vertex records WHICH vertex blocks it, and removing a vertex
 * refreshes exactly the vertices it was blocking. Exact, and it keeps the whole
 * clip quadratic rather than cubic.
 */
function earClip(
  ring: { points: Vec2[]; index: number[] },
  positions?: readonly Vec3[],
): Result<[number, number, number][]> {
  const points = ring.points;
  const n = points.length;
  const prev = Array.from({ length: n }, (_, i) => (i + n - 1) % n);
  const next = Array.from({ length: n }, (_, i) => (i + 1) % n);
  const alive = new Array<boolean>(n).fill(true);

  /**
   * Two ring points at the same place, judged against the RING'S OWN SIZE.
   *
   * ⚠⚠ Not an absolute epsilon, and not exact equality. Exact equality does not
   * fire: the collapsed corners of a filleted square arrive **1.18e-19** apart
   * rather than identical, because one is `-0` and the other a rounding crumb
   * of the same computation. An absolute epsilon is the trap Draft's session
   * named on their own sweep — a fixed tolerance means one thing on a 1 mm
   * detail and another on a survey grid, and it stops distinguishing exactly
   * where the drawing is largest.
   *
   * ⚠ And not a TOLERANCE either — every operation takes one explicitly, and
   * `test/toleranceDiscipline.test.ts` caught the `1e-12` this was first
   * written with. It was right to. This is not a question about the
   * model, it is a question about doubles: how far apart can two coordinates be
   * and still be the same number badly spelled? That is `Number.EPSILON` scaled
   * to the magnitude in play, and it needs no caller's opinion.
   *
   * Eight ulps of the ring's largest coordinate. At a 1000-wide cap that is
   * 1.8e-12 — seven orders above the 1.18e-19 crumb it must catch, and seven
   * BELOW the 5e-5 spacing of the real arc samples beside it. That gap is the
   * whole argument for the threshold, and it is wide because the two things
   * being separated are of genuinely different kinds.
   */
  let extent = 0;
  for (const p of points) extent = Math.max(extent, Math.abs(p.x), Math.abs(p.y));
  const together = Math.max(extent, 1) * Number.EPSILON * 8;
  const coincident = (p: Vec2, q: Vec2): boolean =>
    Math.abs(p.x - q.x) <= together && Math.abs(p.y - q.y) <= together;
  let remaining = n;
  let head = 0;

  /** −1 when `i` is an ear, otherwise the vertex standing in the way. */
  const blockerOf = (i: number): number => {
    const a = points[prev[i]];
    const b = points[i];
    const c = points[next[i]];
    /**
     * ⚠⚠ **A vertex sitting exactly on one of its own neighbours is an ear,
     * even though it is not convex.**
     *
     * `cross` is exactly zero for three points where two coincide, so the
     * convexity test below rejects it, and a ring whose every remaining vertex
     * is one of a coincident pair has no ear at all — the clipper reports
     * `polygonNotSimple` for a polygon that is nothing of the kind.
     *
     * Measured: a filleted square extrusion, radius 0.001 on a half-diagonal of
     * 1000, arrives here as twelve vertices for four corners —
     *
     *     2:(0, 999.998585786)   3:(0, 999.998585786)
     *     5:(-999.998585786, 0)  6:(-999.998585786, 0)
     *     8, 9, 10 all at (0, -999.998585786)
     *
     * with the closest remaining pair 1.18e-19 apart. That is not damage: at
     * `d = r` a convex corner's arc radius reaches zero and its samples all
     * collapse onto the centre, which `mesh.ts` documents as intended. Seven of
     * fourteen ROTATIONS of that one square refused, because whether the
     * collapse lands on identical doubles depends on the angle.
     *
     * ⚠ Cutting it emits a triangle of zero area, and that is the point rather
     * than a defect: the boundary edge between the twins still belongs to two
     * triangles, so the cap stays watertight. Dropping the duplicate instead —
     * the obvious fix — cracks the cap along that edge, which the
     * `extrude-thin-web` watertightness test catches.
     */
    const degenerate = coincident(a, b) || coincident(b, c);
    if (!degenerate && cross(a, b, c) <= 0) return prev[i];
    for (let j = next[next[i]]; j !== prev[i]; j = next[j]) {
      const p = points[j];
      // ⚠⚠ **A vertex COINCIDENT with one of the ear's own corners does not
      // block it**, and skipping those is what makes a face with holes
      // triangulable at all. Bridging a hole into the outer ring traverses the
      // bridge twice, so both of its endpoints appear in the ring twice at
      // exactly the same position. An inclusive containment test — which is the
      // correct test, because a vertex genuinely on an ear's edge does block it
      // — then finds every duplicate sitting on its own twin and rejects every
      // ear that touches one.
      //
      // Measured: a 60×40 plate with three drilled holes, whose two faces with
      // holes both came back as `polygonNotSimple` with 74 vertices left. Every
      // other fixture in the set has faces with a single outer boundary, so
      // nothing else in this suite could have found it.
      //
      // ⚠⚠ **Exact here, and TOLERANT twelve lines up in `coincident()` — both
      // are right, and the difference is which producer made the pair.** A
      // bridge duplicates one ring vertex, so its twin is bit-identical and
      // `===` finds it. A corner whose arc radius has collapsed to zero
      // produces samples that are merely *close* — measured at 1.18e-19, and
      // whether they land on identical doubles depends on the ROTATION: seven
      // of fourteen rotations of one square refused. That family is what
      // `coincident()` is for.
      if ((p.x === a.x && p.y === a.y) || (p.x === b.x && p.y === b.y) || (p.x === c.x && p.y === c.y)) {
        continue;
      }
      if (inTriangle(a, b, c, p)) return j;
    }
    return -1;
  };

  const ear = new Array<boolean>(n).fill(false);
  const blocks: Set<number>[] = Array.from({ length: n }, () => new Set<number>());
  const blockedBy = new Array<number>(n).fill(-1);

  const refresh = (i: number): void => {
    const was = blockedBy[i];
    if (was >= 0) blocks[was].delete(i);
    const now = blockerOf(i);
    blockedBy[i] = now;
    ear[i] = now < 0;
    if (now >= 0) blocks[now].add(i);
  };
  for (let i = 0; i < n; i++) refresh(i);

  /**
   * Smaller is better: the ear's CIRCUMRADIUS, in space where space is known.
   *
   * ⚠⚠ **Not the longest edge, which was tried and is actively wrong.** The
   * boundary of a face carries long runs of nearly-collinear vertices — a
   * circular edge on a cylinder is a straight line in `(u, v)`, and the points
   * along it are collinear to within the float noise of the parameter solve.
   * Three of them make a sliver with a tiny area, two short edges, and
   * therefore the *cheapest* longest edge in the whole ring. The chooser ate
   * the entire top edge of a cone in slivers and then fanned what was left,
   * producing exactly the mesh the metric was introduced to prevent.
   *
   * Circumradius is `abc / 4A`, so it goes to infinity as the area goes to
   * zero: a sliver is the most expensive ear rather than the cheapest, and a
   * well-proportioned one is the least. It needs no threshold to say what
   * "degenerate" means, which is the property worth having — the tolerance
   * model's argument about magic constants applies to shape as much as to distance.
   */
  const cost = (i: number): number => {
    const p3 = positions;
    const a = p3 ? p3[ring.index[prev[i]]] : undefined;
    const b = p3 ? p3[ring.index[i]] : undefined;
    const c = p3 ? p3[ring.index[next[i]]] : undefined;
    const ab = a && b ? dist(a, b) : Math.hypot(points[prev[i]].x - points[i].x, points[prev[i]].y - points[i].y);
    const bc = b && c ? dist(b, c) : Math.hypot(points[i].x - points[next[i]].x, points[i].y - points[next[i]].y);
    const ca = c && a ? dist(c, a) : Math.hypot(points[next[i]].x - points[prev[i]].x, points[next[i]].y - points[prev[i]].y);
    // Heron, in the numerically stable ordering: the naive form loses every
    // significant figure on precisely the slivers this is here to detect.
    const [x, y, z] = [ab, bc, ca].sort((m, n) => n - m);
    const under = (x + (y + z)) * (z - (x - y)) * (z + (x - y)) * (x + (y - z));
    const area = under <= 0 ? 0 : Math.sqrt(under) / 4;
    return area === 0 ? Number.POSITIVE_INFINITY : (ab * bc * ca) / (4 * area);
  };

  const out: [number, number, number][] = [];
  while (remaining > 3) {
    let best = -1;
    let bestCost = Number.POSITIVE_INFINITY;
    let seen = 0;
    for (let i = head; seen < remaining; i = next[i], seen++) {
      if (!ear[i]) continue;
      const c = cost(i);
      // `best < 0` so that a ring whose every remaining ear is degenerate still
      // makes progress rather than reporting a polygon it can in fact finish.
      if (best < 0 || c < bestCost) {
        bestCost = c;
        best = i;
      }
    }
    if (best < 0) {
      // No ear anywhere in a ring of more than three vertices means the ring is
      // not a simple polygon — self-intersecting, or with a hole bridge that
      // could not be placed. Shape healing is not done here.
      return refuse("geometry.refuse.polygonNotSimple", { remaining: num(remaining) });
    }

    const a = prev[best];
    const c = next[best];
    out.push([ring.index[a], ring.index[best], ring.index[c]]);
    alive[best] = false;
    ear[best] = false;
    next[a] = c;
    prev[c] = a;
    remaining--;
    if (head === best) head = c;

    // Everything `best` was blocking may now be an ear, and its two neighbours
    // have new triangles. Nothing else can have changed.
    const unblocked = [...blocks[best]];
    blocks[best].clear();
    for (const i of unblocked) if (alive[i]) refresh(i);
    refresh(a);
    refresh(c);
  }

  // The last three survivors, found by walking from any live vertex.
  let start = head;
  while (!alive[start]) start = (start + 1) % n;
  out.push([ring.index[start], ring.index[next[start]], ring.index[next[next[start]]]]);
  return ok(out);
}

/**
 * ⚠⚠⚠ **Delaunay edge flips over an existing triangulation, because the ear
 * clipper's output is almost entirely slivers.**
 *
 * Measured 2026-09-18 on a trimmed cone face, at a tolerance coarse enough that
 * no refinement runs, so this is `triangulate`'s own output: **98.1% of its 108
 * triangles have shape quality below 0.1, and at least one has quality exactly
 * 0.0** — a perfectly degenerate triangle. An ear clipper chooses a cut that is
 * *legal*, never one that is *well shaped*, so a ring sampled densely along its
 * boundary is cut into a fan of splinters.
 *
 * ⚠⚠ Refinement cannot repair this and was measured not to: bisecting a sliver's
 * longest edge yields two smaller slivers, and longest-edge propagation moved a
 * slivered face from 1409 ppm of over-measure to 1404. See the note in
 * `src/step/refineFace.ts`. **Shape has to be fixed where it is created.**
 *
 * ⚠ Flipping cannot change which region is covered — it re-cuts a quadrilateral
 * along its other diagonal — so it cannot change the triangulated AREA in
 * parameter space, only the shape of the pieces. That is what makes it safe to
 * apply to a trimmed region: the trim is preserved by construction.
 *
 * `constrained` holds edges that must never be flipped, keyed `"lo,hi"` — the
 * ring edges, which are the trim boundary itself.
 */
/**
 * `d` lies inside the circumcircle of `a, b, c` — the Delaunay test, as the sign
 * of a 3x3 determinant on points lifted to the paraboloid.
 *
 * ⚠ Assumes `a, b, c` wound counter-clockwise; the caller orients them.
 *
 * ⚠⚠ Exported ONLY so `test/mesh/delaunayFlips.test.ts` can pin the property
 * that `delaunayFlips` relies on instead of a convexity guard — that a
 * non-convex quad is never Delaunay-indicated. A test carrying its own copy of
 * this determinant would pin a property of the copy, and the two would agree
 * until one of them changed.
 */
export function inCircle(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const ax = a.x - d.x;
  const ay = a.y - d.y;
  const bx = b.x - d.x;
  const by = b.y - d.y;
  const cx = c.x - d.x;
  const cy = c.y - d.y;
  const det =
    (ax * ax + ay * ay) * (bx * cy - cx * by) -
    (bx * bx + by * by) * (ax * cy - cx * ay) +
    (cx * cx + cy * cy) * (ax * by - bx * ay);
  return det > 0;
}

/** Twice the signed area of `o, p, q` — positive when counter-clockwise. */
export function turn(o: Vec2, p: Vec2, q: Vec2): number {
  return (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
}

export function delaunayFlips(
  points: readonly Vec2[],
  triangles: readonly (readonly [number, number, number])[],
  constrained: ReadonlySet<string>,
  maxPasses = 8,
): [number, number, number][] {
  const tris: [number, number, number][] = triangles.map((t) => [t[0], t[1], t[2]]);
  const key = (a: number, b: number): string => (a < b ? `${a},${b}` : `${b},${a}`);


  for (let pass = 0; pass < maxPasses; pass++) {
    // edge -> the (triangle, opposite-vertex) pairs that use it
    /**
     * ⚠⚠⚠ The DIRECTION each triangle traverses the edge is recorded, not just
     * which triangles touch it.
     *
     * Deriving `a, b` from the sorted key instead loses it, and then half the
     * flips come out wound backwards — a defect no area measurement can see,
     * because `|u × v| / 2` is orientation-blind. It was caught by a signed
     * VOLUME over the STEP corpus: `g.step` kept a bit-identical surface area of
     * 6122.670421 while its volume went 13302 to 3446, which is the signature of
     * triangles cancelling rather than adding.
     */
    const shared = new Map<string, { t: number; from: number; to: number; opp: number }[]>();
    tris.forEach((t, i) => {
      for (let e = 0; e < 3; e++) {
        const from = t[e];
        const to = t[(e + 1) % 3];
        const opp = t[(e + 2) % 3];
        const k = key(from, to);
        const list = shared.get(k);
        if (list === undefined) shared.set(k, [{ t: i, from, to, opp }]);
        else list.push({ t: i, from, to, opp });
      }
    });

    let flips = 0;
    const touched = new Set<number>();
    for (const [k, use] of shared) {
      if (use.length !== 2 || constrained.has(k)) continue;
      const [t1, t2] = use;
      if (touched.has(t1.t) || touched.has(t2.t)) continue;
      // ⚠ `a → b` as the FIRST triangle traverses it, so the winding below is
      // stated in that triangle's own orientation rather than in index order.
      const a = t1.from;
      const b = t1.to;
      const c = t1.opp;
      const d = t2.opp;
      /**
       * ⚠ The orientation this pair is wound in. `t1` and `t2` agree by
       * construction in a consistent mesh, so `t1`'s own sign is the answer —
       * except when `t1` is exactly degenerate, where there is no sign to read
       * and `t2` is asked instead. Two exactly-degenerate triangles have no
       * orientation to preserve at all, and flipping between them is the noise
       * case the guard below exists for, so that pair is left alone.
       */
      const s3 = turn(points[a], points[b], points[c]);
      const s = s3 !== 0 ? s3 : turn(points[b], points[a], points[d]);
      if (s === 0) continue;
      // Orient a,b,c counter-clockwise for the in-circle test.
      const ccw = s > 0 ? [a, b, c] : [b, a, c];
      if (!inCircle(points[ccw[0]], points[ccw[1]], points[ccw[2]], points[d])) continue;
      /**
       * ⚠⚠⚠ **A flip may not INVERT either triangle it produces — a convexity
       * guard, reinstated on 2026-09-18 after being removed as never deciding,
       * because it decides.**
       *
       * The removal was measured and the measurement was right about what it
       * measured: across 1.2 million random shared-edge configurations — down to
       * a jitter of 1e-9 and coordinates at 1e6 — the in-circle test refused
       * every non-convex quad the convexity test would have. That is the
       * classical theorem, and in that regime floating point honours it.
       *
       * ⚠⚠ **It does not honour it in the regime `refineByCircumcentres`
       * creates.** Measured on `i.step` at τ = 0.005 with circumcentre
       * refinement on the STEP path: on one NURBS face the flip pass produced
       * its **first inverted triangle in round 3**, and by round 9 there were
       * 36 of them. The host triangles at that point had signed areas of
       * **1e-22 to 1e-28** with coordinates at 1e-12 — aspect ratios sixteen
       * orders of magnitude past the sweep's worst, where the in-circle
       * determinant is entirely rounding noise.
       *
       * ⚠⚠⚠ And an inverted triangle is an OVERLAP, which breaks the premise
       * `insertInteriorPoints` rests on — that a point lies strictly inside at
       * most one triangle. With overlaps present it found **two and even four**
       * hosts for one point and inserted the same circumcentre repeatedly as
       * fresh vertices, until three distinct vertex indices carried
       * bit-identical parameters. That is where the **NaN triangle quality**
       * came from: a triangle with zero area AND zero perimeter, `0/0`.
       *
       * ⚠ Stated as *preserve the orientation* rather than as *the quad is
       * convex*, because the invariant being protected is the one that matters
       * and it is the one that can be checked on the OUTPUT. It costs two cross
       * products, and only on a flip the in-circle test has already indicated —
       * cheaper than the three-per-candidate-edge form that was removed.
       *
       * ⚠ The property test in `test/mesh/delaunayFlips.test.ts` that pinned
       * "non-convex never wants a flip" is kept and extended rather than
       * deleted: it now sweeps the degenerate band too, and records that the
       * property FAILS there. A guard's stated limits are a claim.
       */
      const q1 = turn(points[a], points[d], points[c]);
      const q2 = turn(points[b], points[c], points[d]);
      if (s > 0 ? !(q1 > 0 && q2 > 0) : !(q1 < 0 && q2 < 0)) continue;
      /**
       * ⚠ With `t1 = (a, b, c)` and `t2 = (b, a, d)` — a consistent pair
       * traverses the shared edge in OPPOSITE directions — the flip is
       * `(a, d, c)` and `(b, c, d)`. Both preserve the pair's orientation, and
       * they traverse the new diagonal `c–d` opposite ways, as they must.
       */
      tris[t1.t] = [a, d, c];
      tris[t2.t] = [b, c, d];
      touched.add(t1.t);
      touched.add(t2.t);
      flips++;
    }
    if (flips === 0) break;
  }
  return tris;
}

/**
 * ⚠⚠⚠ **Interior points, because flipping cannot move a point.**
 *
 * `delaunayFlips` took a slivered face's over-measure from 1409 ppm to 141, and
 * then stopped: the region's SIBLING was bit-identical with flips on, because it
 * was already Delaunay. **A Delaunay triangulation of a badly distributed point
 * set is still slivered.** The ring arrives densely sampled along its boundary —
 * every trim edge subdivided until its chord is honest in 3D — and with *no
 * interior points at all*, and a polygon like that has no well-shaped
 * triangulation to find. The cutting was never the whole problem.
 *
 * Each candidate is inserted by splitting the triangle that contains it into
 * three and restoring the Delaunay property locally, which is the standard
 * incremental construction. Candidates outside the region, or inside no
 * triangle, are skipped — so a caller may offer points freely and the trim is
 * preserved by construction, exactly as it is for flips.
 *
 * ⚠ `constrained` is honoured throughout: a boundary edge is never flipped, so
 * the region's outline cannot move however many points are added.
 */
/**
 * The circumcentre of `a, b, c`, or null when they are collinear.
 *
 * ⚠ Exported so the refinement below and its tests share one definition.
 */
export function circumcentre(a: Vec2, b: Vec2, c: Vec2): Vec2 | null {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (d === 0 || !Number.isFinite(d)) return null;
  const a2 = a.x * a.x + a.y * a.y;
  const b2 = b.x * b.x + b.y * b.y;
  const c2 = c.x * c.x + c.y * c.y;
  const x = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d;
  const y = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d;
  return Number.isFinite(x) && Number.isFinite(y) ? v2(x, y) : null;
}

/** `4√3·A / (a² + b² + c²)` — 1 for equilateral, towards 0 for a sliver. */
export function shapeQuality(a: Vec2, b: Vec2, c: Vec2): number {
  const area = Math.abs(turn(a, b, c)) / 2;
  const s =
    (b.x - a.x) ** 2 + (b.y - a.y) ** 2 +
    (c.x - b.x) ** 2 + (c.y - b.y) ** 2 +
    (a.x - c.x) ** 2 + (a.y - c.y) ** 2;
  return s === 0 ? 0 : (4 * Math.sqrt(3) * area) / s;
}

export function insertInteriorPoints(
  points: readonly Vec2[],
  triangles: readonly (readonly [number, number, number])[],
  constrained: ReadonlySet<string>,
  candidates: readonly Vec2[],
  /**
   * ⚠⚠⚠ **How far apart two points have to be to be two points — the caller's
   * MODELLING tolerance, in the units this triangulation is expressed in.**
   *
   * Required rather than defaulted, on the rule that every operation takes an
   * explicit tolerance: there is no length this file could choose that would be
   * right in both a parameter space scaled to millimetres and one that is not.
   *
   * ⚠⚠ Without it this inserted points a hair from a vertex it already had, and
   * kept going. Measured on `f.step` at τ = 0.05, on a PLANE whose local origin
   * sits at 3D `(34, 6, 4)`: refinement ground a corner down until three
   * candidates landed at parameters `1.2e-15` apart. Those are three genuinely
   * distinct points in `(u, v)` — and **the ULP of 34 is 7.1e-15**, so all three
   * evaluated to the *bit-identical* 3D position. The face came out carrying a
   * triangle with zero area and zero perimeter, whose shape quality is `0/0`:
   * **NaN**, and a normal nothing can compute.
   *
   * ⚠ So the floor is not a tuning knob and not a cost bound. It is the
   * statement that a point closer than this to one already present is not a new
   * point, which is exactly what `Tolerance.modelling` means everywhere else in
   * this package.
   */
  minSeparation: number,
): { points: Vec2[]; triangles: [number, number, number][]; inserted: number } {
  const pts: Vec2[] = [...points];
  let tris: [number, number, number][] = triangles.map((t) => [t[0], t[1], t[2]]);
  let inserted = 0;

  /** Barycentric containment, strict: a point on an edge is not "inside". */
  const contains = (t: readonly [number, number, number], p: Vec2): boolean => {
    const a = pts[t[0]];
    const b = pts[t[1]];
    const c = pts[t[2]];
    const d0 = turn(a, b, p);
    const d1 = turn(b, c, p);
    const d2 = turn(c, a, p);
    return (d0 > 0 && d1 > 0 && d2 > 0) || (d0 < 0 && d1 < 0 && d2 < 0);
  };

  for (const p of candidates) {
    const host = tris.findIndex((t) => contains(t, p));
    if (host < 0) continue;
    const [a, b, c] = tris[host];
    /**
     * ⚠ Only the HOST's three vertices, not every point in the mesh. A point
     * strictly inside a triangle cannot be nearer to any other vertex than to
     * one of that triangle's own — which is a statement about a triangulation
     * that does not overlap itself, and is the second thing the inversion guard
     * in `delaunayFlips` is protecting. Scanning `pts` instead would make this
     * quadratic in the face, on a path that reaches 300,000 triangles.
     */
    if (
      Math.hypot(p.x - pts[a].x, p.y - pts[a].y) <= minSeparation ||
      Math.hypot(p.x - pts[b].x, p.y - pts[b].y) <= minSeparation ||
      Math.hypot(p.x - pts[c].x, p.y - pts[c].y) <= minSeparation
    ) {
      continue;
    }
    const n = pts.length;
    pts.push(p);
    // ⚠ The host is REPLACED rather than removed, so no index shifts and the
    // two new triangles append. Order does not matter to the flip pass.
    tris[host] = [a, b, n];
    tris.push([b, c, n], [c, a, n]);
    inserted++;
  }
  if (inserted > 0) tris = delaunayFlips(pts, tris, constrained);
  return { points: pts, triangles: tris, inserted };
}

/** An undirected edge, as the key `constrained` and `splittable` are keyed by. */
const edgeKey = (a: number, b: number): string => (a < b ? `${a},${b}` : `${b},${a}`);

/**
 * ⚠⚠⚠ **Splitting a constrained edge at its midpoint — the encroachment
 * remedy, and the one operation in this file that can CRACK a shell.**
 *
 * Ruppert's rule: when a circumcentre cannot be inserted because it falls
 * outside the region, the reason is a boundary segment standing between the bad
 * triangle and where its centre wants to go, and the remedy is to split that
 * segment instead. Without it a very thin strip is a fixed point — every
 * circumcentre lands outside, nothing is inserted, and the refinement simply
 * cannot help. `test/mesh/delaunayFlips.test.ts` pinned that as a known
 * limitation before this existed.
 *
 * ⚠⚠⚠ **A boundary edge is shared, vertex for vertex, with the face across it.**
 * Both sides tessellated the same 3D curve to the same tolerance and got the
 * same points, so adding a vertex here adds it on ONE side, and every such
 * vertex is a crack that no tolerance closes. `refineFace` refuses to split
 * boundary edges for exactly this reason and says so at length.
 *
 * ⚠⚠ So this is never applied to `constrained` — it is applied to `splittable`,
 * a set the caller must positively name, and which defaults to EMPTY. A caller
 * gets encroachment handling only by asserting that those particular edges
 * belong to it alone. **`src/step/face.ts` names none**: every constrained edge
 * on that path is a trim ring shared with a neighbour, so on the STEP path this
 * is refused by construction rather than by care. The strip in the tests names
 * all of them, because it is a standalone region with no neighbour — which is
 * what makes it the fixture that can demonstrate the mechanism at all.
 *
 * Returns the new vertex's index, or null when no triangle used that edge.
 */
function splitSegment(
  pts: Vec2[],
  tris: [number, number, number][],
  i: number,
  j: number,
): number | null {
  const n = pts.length;
  // ⚠ Snapshotted: the loop appends, and a triangle it appends can never carry
  // the edge being split, but re-reading `.length` would walk them anyway.
  const limit = tris.length;
  let touched = 0;
  for (let t = 0; t < limit; t++) {
    const tri = tris[t];
    for (let e = 0; e < 3; e++) {
      const p = tri[e];
      const q = tri[(e + 1) % 3];
      const r = tri[(e + 2) % 3];
      if (!((p === i && q === j) || (p === j && q === i))) continue;
      // ⚠ `p → q` becomes `p → n → q` in the triangle's OWN traversal direction,
      // so both halves keep the orientation the whole had. Deriving the pair
      // from sorted indices instead is how the flip pass wound half its output
      // backwards; the same trap, one function along.
      tris[t] = [p, n, r];
      tris.push([n, q, r]);
      touched++;
      break;
    }
  }
  if (touched === 0) return null;
  pts.push(v2((pts[i].x + pts[j].x) / 2, (pts[i].y + pts[j].y) / 2));
  return n;
}

/**
 * ⚠⚠⚠ **Delaunay refinement by circumcentre insertion — Chew's rule.**
 *
 * The naive alternative was tried first and is recorded because it is the
 * tempting one: a GRID of interior points at the boundary's own sampling
 * density. It made everything **worse** — a face at 25 ppm of over-measure went
 * to 1115, and its sliver fraction from 44.6% to 70.8% — because a grid point
 * landing a hair from a densely sampled boundary creates a new sliver between
 * them. **Adding points is not the remedy; adding them WHERE THE TRIANGLES ARE
 * BAD is.**
 *
 * A circumcentre is, by construction, at least the circumradius from every
 * vertex of its triangle, so inserting one cannot create the near-coincidence a
 * grid does. Poor triangles are treated worst-first so the budget is spent where
 * it buys the most.
 *
 * ⚠ Constrained edges are never flipped, so the region's outline is preserved
 * however many points go in — and a circumcentre outside the region lands in no
 * triangle and is skipped.
 *
 * ⚠⚠⚠ **It does not terminate on its own, and that is not a tuning question.**
 * Delaunay refinement is only guaranteed to stop where the input has no small
 * angles, and a trimmed STEP face is nothing but small angles: a corner where
 * two trim curves meet nearly tangentially is a wedge this will subdivide for
 * as long as it is given insertions. Measured with a flat cap of 20,000, it
 * ground `f.step`'s corner down to a feature size of **1.2e-15** — below the
 * resolution of the 3D positions those parameters evaluate to. `minSeparation`
 * is what stops it, and `maxInsertions` is what bounds the cost; neither one
 * substitutes for the other.
 */
export function refineByCircumcentres(
  points: readonly Vec2[],
  triangles: readonly (readonly [number, number, number])[],
  constrained: ReadonlySet<string>,
  minQuality: number,
  maxInsertions: number,
  /** See `insertInteriorPoints`. The caller's modelling tolerance, in these units. */
  minSeparation: number,
  /**
   * ⚠⚠⚠ Boundary edges this caller OWNS, and which may therefore be split when
   * a circumcentre is refused. Empty means "none of them", which is the safe
   * answer and the one `src/step/face.ts` gives. See `splitSegment`.
   */
  splittable: ReadonlySet<string> = new Set(),
): {
  points: Vec2[];
  triangles: [number, number, number][];
  inserted: number;
  /** How many constrained edges were split. Zero unless `splittable` was given. */
  split: number;
} {
  let pts: Vec2[] = [...points];
  let tris: [number, number, number][] = triangles.map((t) => [t[0], t[1], t[2]]);
  // ⚠ Copies: splitting an edge retires its key and adds the two halves, and
  // both sets have to follow or the halves become flippable and the outline
  // moves. The caller's sets are left as they were.
  const noFlip = new Set(constrained);
  const mine = new Set(splittable);
  let inserted = 0;
  let split = 0;
  for (let round = 0; round < 12 && inserted < maxInsertions; round++) {
    /**
     * ⚠⚠⚠ The circumcentre is computed BEFORE the worst-first sort, and
     * triangles without one are dropped here rather than later.
     *
     * Sorting by quality and then asking for circumcentres inserted **nothing**:
     * the worst triangles are exactly the DEGENERATE ones, which have no
     * circumcentre at all, so every candidate in the worst-first slice was null,
     * the round produced no insertions, and the loop broke on its first pass
     * while 18 usable centres sat further down the list. Worst-first is the
     * right priority only among triangles that can actually be treated.
     */
    const bad = tris
      .map((t, i) => {
        const c = circumcentre(pts[t[0]], pts[t[1]], pts[t[2]]);
        return {
          i,
          q: shapeQuality(pts[t[0]], pts[t[1]], pts[t[2]]),
          c,
          /**
           * ⚠ The circumRADIUS, kept so the floor can be applied to the
           * TRIANGLE and not only to the insertion. A triangle whose whole
           * circumcircle fits inside `minSeparation` has nothing in it to
           * distinguish: every point of it is the same point, so it is not a
           * candidate however bad its shape reads. Dropping it here is also
           * what stops the loop from spending its entire budget on a wedge it
           * cannot improve.
           */
          r: c === null ? 0 : Math.hypot(c.x - pts[t[0]].x, c.y - pts[t[0]].y),
        };
      })
      .filter((x): x is { i: number; q: number; c: Vec2; r: number } =>
        x.q < minQuality && x.c !== null && x.r > minSeparation)
      .sort((x, y) => x.q - y.q)
      .slice(0, Math.max(1, Math.min(maxInsertions - inserted, Math.ceil(tris.length / 4))));
    if (bad.length === 0) break;
    const wanted: Vec2[] = bad.map((x) => x.c);
    const grown = insertInteriorPoints(pts, tris, noFlip, wanted, minSeparation);
    if (grown.inserted > 0) {
      pts = grown.points;
      tris = grown.triangles;
      inserted += grown.inserted;
      continue;
    }
    /**
     * ⚠⚠ Nothing went in. Every candidate was outside the region, which is the
     * ENCROACHMENT case: the bad triangles are so obtuse that their centres lie
     * across a boundary segment. Ruppert's remedy is to split that segment, and
     * it is available only for segments this caller has said it owns.
     */
    const victims = blocking(
      pts,
      mine,
      bad.map((x) => ({
        from: v2(
          (pts[tris[x.i][0]].x + pts[tris[x.i][1]].x + pts[tris[x.i][2]].x) / 3,
          (pts[tris[x.i][0]].y + pts[tris[x.i][1]].y + pts[tris[x.i][2]].y) / 3,
        ),
        to: x.c,
      })),
    );
    if (victims.length === 0) break;
    let progressed = false;
    for (const [i, j] of victims.slice(0, Math.max(1, maxInsertions - inserted))) {
      const n = splitSegment(pts, tris, i, j);
      if (n === null) continue;
      noFlip.delete(edgeKey(i, j));
      mine.delete(edgeKey(i, j));
      for (const k of [edgeKey(i, n), edgeKey(n, j)]) {
        noFlip.add(k);
        mine.add(k);
      }
      inserted++;
      split++;
      progressed = true;
    }
    if (!progressed) break;
    tris = delaunayFlips(pts, tris, noFlip);
  }
  return { points: pts, triangles: tris, inserted, split };
}

/**
 * The owned segments that STAND BETWEEN a bad triangle and its circumcentre,
 * longest first.
 *
 * ⚠⚠ **The crossing test, not Ruppert's diametral circle — and the diametral
 * form was written first and measured to decide nothing here.** Ruppert asks
 * whether the point being inserted lies inside the circle having the segment as
 * its diameter, which is the right question when the centre is *near* the
 * boundary. The case this file actually has is a fan over a very thin strip,
 * where the triangles are so obtuse that their circumcircles are enormous and
 * every centre lands **far** outside — outside every diametral circle too, so
 * the textbook predicate returned nothing on the one fixture that needs it.
 *
 * ⚠ What is true of that case, and is what the remedy is for, is that the
 * straight line from the triangle to where its centre wants to go crosses the
 * boundary. That is the same statement as *"this segment is why the centre is
 * unusable"*, and it is the one the walk-to-the-circumcentre form in Shewchuk's
 * Triangle uses for exactly this situation.
 *
 * Longest first, because splitting the longest blocking segment is what relieves
 * the wedge; splitting a short one leaves the geometry it was blocking.
 */
function blocking(
  pts: readonly Vec2[],
  splittable: ReadonlySet<string>,
  rejected: readonly { from: Vec2; to: Vec2 }[],
): [number, number][] {
  /** Do the open segments `p1–p2` and `p3–p4` properly cross? */
  const crosses = (p1: Vec2, p2: Vec2, p3: Vec2, p4: Vec2): boolean => {
    const d1 = turn(p3, p4, p1);
    const d2 = turn(p3, p4, p2);
    const d3 = turn(p1, p2, p3);
    const d4 = turn(p1, p2, p4);
    return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
  };
  const out: { e: [number, number]; len: number }[] = [];
  for (const k of splittable) {
    const [i, j] = k.split(",").map(Number);
    if (pts[i] === undefined || pts[j] === undefined) continue;
    const len = Math.hypot(pts[j].x - pts[i].x, pts[j].y - pts[i].y);
    if (len === 0) continue;
    if (rejected.some((r) => crosses(r.from, r.to, pts[i], pts[j]))) out.push({ e: [i, j], len });
  }
  return out.sort((a, b) => b.len - a.len).map((x) => x.e);
}
