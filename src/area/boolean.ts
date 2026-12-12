import { num, ok, refuse, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import type { Vec2 } from "../core/vec";
import { edgeEnd, edgeStart, loopArea, nonFiniteEdge, normaliseLoop, unmeasurableEdge, type Area, type AreaOp, type Edge, type Loop } from "./area";
import { boundaryTangentAt, boundsOf, classify, containsPoint, edgeLength, pointAt, reverseEdge, shiftEdge, splitLoop, tangentOf, type Side } from "./split";
import { selfIntersections } from "./selfintersect";

/**
 * The point a boolean computes relative to — see `areaFrameOf` and the
 * `frame` parameter of `areaBoolean`.
 *
 * ⚠ Structurally a `Vec2`, and deliberately not a distinct brand. A caller
 * that already holds the corner it wants — `{ x: 0, y: 0 }` for a surface
 * domain rooted there — must be able to pass it without a ceremony, and a
 * brand would buy nothing: the property that matters is not *where* the frame
 * came from, it is that **the same value reaches every call in a composition**,
 * and no type can express that.
 */
export type AreaFrame = Vec2;

/**
 * The frame `areaBoolean` would choose for these areas — the box corner over
 * all of them.
 *
 * ⚠⚠ **Pass this, over EVERY area in a composition, when several booleans have
 * to agree vertex for vertex.** `areaBoolean(a, b, op, tol)` defaults to
 * `areaFrameOf([a, b])`, which is exactly right for one call and exactly wrong
 * for several: two calls with different operand pairs get different corners,
 * and `(p − o) + o` is not `p` when `o` moves.
 *
 * Measured composing a cut cone's two trimmed faces
 * with one level plane as two separate intersections. The pairs' own corners
 * are `(0, 0)` and `(0, 0.2500209600856242)`, the second being a parabola's own
 * minimum `v`; **11 of 110** vertices fail `(p − o) + o === p` under the second;
 * downstream that is 22 shared-boundary vertices one ulp apart, 20 unwelded mesh
 * vertices, **six boundary cycles instead of two**, and `shell()` refusing
 * `shellFaceDegenerate`. With one frame over all three areas: **0 of 110 move**,
 * two cycles, χ = 2, genus 0.
 *
 * ⚠ Returns a frame for an EMPTY list rather than `null`, unlike `boundsOf`,
 * which it otherwise is. `null` here would push a `??` onto every call site and
 * the fallback a caller reaches for is `undefined`, which silently means *per
 * pair* — the defect. There is no value of this function that reintroduces it.
 */
export function areaFrameOf(areas: readonly Area[]): AreaFrame {
  return boundsOf(areas) ?? { x: 0, y: 0 };
}

/**
 * Union, subtract and intersect of two areas — T7.
 *
 * ⚠ The refusal that used to stand here — `areaBooleanNotBuilt` — is gone,
 * because it now IS built. The distinction it was defending still holds and is
 * why the key stays in the catalogue: *unbuilt is not the same as refused*.
 *
 * *Unbuilt is not the same as refused*. A function that does not exist
 * yet is a compile error at the call site and tells a caller nothing; one that
 * silently returns the first operand is worse. A named refusal lets Draft wire
 * its REGION commands NOW, drive them in the running app, and show a
 * drafter a sentence that is true — and it disappears the day the first case
 * passes rather than being edited away by whoever notices it last.
 *
 * ⚠ The adversarial case set landed BEFORE this file, and most of it is
 * degeneracies: shared edges whole and partial, a vertex exactly on an edge,
 * external and internal tangency, identical inputs, disjoint inputs whose union
 * is TWO areas, a hole that exactly fills, a near-tangency missed by 1e-9, and
 * an overlap 1e-6 wide.
 *
 * ## ⚠⚠ `frame` — for several booleans that must agree vertex for vertex
 *
 * Optional and defaulting to `areaFrameOf([a, b])`, which is what this function
 * always did. Omit it and nothing about this call changes, bit for bit.
 *
 * Supply `areaFrameOf(all)` over every area in a composition — several cuts
 * composed onto one surface, a trim divided against three existing faces — and
 * every one of those booleans computes in the same frame, so a vertex two of
 * them share comes back as the same double rather than as two doubles one ulp
 * apart. See the localisation comment below for why that is not a tolerance
 * question.
 */
export function areaBoolean(
  a: Area,
  b: Area,
  op: AreaOp,
  tol: Tolerance,
  frame?: AreaFrame,
): Result<readonly Area[]> {
  /**
   * ⚠⚠ Checked before the operands, and it is the only thing that is.
   *
   * Every other refusal below describes the DRAWING; this one describes the
   * argument the caller just added. A frame is one value that reaches every
   * coordinate of both operands, so a non-finite one does not produce a wrong
   * area — it produces `NaN` everywhere and then whichever later test happens
   * to misfire, which is the failure `nonFiniteEdge` exists to prevent one
   * operand at a time. Reporting it first also reports the newest thing.
   *
   * ⚠ `undefined` is not a bad frame, it is *no* frame, and means the historic
   * behaviour: `areaFrameOf([a, b])`.
   */
  if (frame !== undefined && !(Number.isFinite(frame.x) && Number.isFinite(frame.y))) {
    return refuse("geometry.refuse.areaFrameNotFinite", { x: num(frame.x), y: num(frame.y) });
  }

  // ⚠ Input is validated FIRST, so that a malformed area is told what is wrong
  // with it rather than being told the feature does not exist. The two are
  // different answers and only one of them is the caller's to act on.
  for (const [which, area] of [["a", a], ["b", b]] as const) {
    for (const loop of [area.outer, ...area.holes]) {
      /**
       * ⚠⚠ Finiteness FIRST. NaN loses every comparison, so a bad coordinate
       * does not surface as NaN — it surfaces as whichever later test happens
       * to misfire. See `nonFiniteEdge` for the three wrong causes this used
       * to give.
       */
      const bad = nonFiniteEdge(loop);
      if (bad !== null) {
        return refuse("geometry.refuse.areaCoordinateNotFinite", {
          operand: which,
          index: num(bad),
        });
      }
      /**
       * ⚠⚠ Immediately after finiteness, and BEFORE the self-intersection test,
       * because that test is one of the things this protects. `nonFiniteEdge`
       * asks whether the inputs are real numbers; every coordinate here passes
       * it, and the overflow happens inside the arithmetic that runs next.
       * Measured on a plain square: at side 1e160 the shoelace gives Infinity
       * AND the self-intersection test reports three crossings a square does
       * not have — so without this the refusal was `areaLoopSelfIntersects`,
       * naming a cause the geometry does not have.
       */
      const huge = unmeasurableEdge(loop);
      if (huge !== null) {
        const e = loop.edges[huge];
        const reach =
          e.kind === "line"
            ? Math.max(Math.abs(e.to.x), Math.abs(e.to.y))
            : Math.max(Math.abs(e.centre.x), Math.abs(e.centre.y)) + Math.abs(e.radius);
        return refuse("geometry.refuse.areaLoopTooLargeToMeasure", {
          which,
          index: num(huge),
          extent: num(reach),
        });
      }
      const norm = normaliseLoop(loop, tol.modelling);
      const open = openBy(norm, tol);
      if (open !== null) {
        return refuse("geometry.refuse.areaLoopNotClosed", {
          operand: which,
          gap: num(open),
        });
      }
      /**
       * ⚠⚠ Checked AFTER closure and BEFORE any measurement. A loop that crosses
       * itself has one area under even-odd and another under signed winding, and
       * every number downstream — the shoelace sum, the containment test, the
       * wall classification — silently picks one. Refusing is the only answer
       * that does not require guessing which the author meant. See
       * selfintersect.ts for the two real hatch boundaries this was found on.
       */
      const crossings = selfIntersections(norm, tol);
      if (crossings.length > 0) {
        return refuse("geometry.refuse.areaLoopSelfIntersects", {
          operand: which,
          crossings: num(crossings.length),
          at: `${crossings[0].x.toFixed(4)}, ${crossings[0].y.toFixed(4)}`,
        });
      }
    }
  }

  /**
   * ⚠⚠ **A feature at the tolerance cannot be resolved, and fragmenting is
   * worse than refusing.**
   *
   * Measured — two squares of side `s` overlapping in a quarter, unioned at a
   * modelling tolerance of 1e-9:
   *
   *     s/tol    1   refuses cleanly (areaLoopNotClosed)
   *     s/tol    2   WRONG: 4 areas, total area 0.000, ok: true
   *     s/tol    5   WRONG: 6 areas, 0.000
   *     s/tol   10   WRONG: 6 areas, 0.000
   *     s/tol   20   refuses (areaBooleanOpenResult)
   *     s/tol   50   correct
   *
   * The band from 2 to 10 is the dangerous one: a successful result carrying
   * six areas and no area at all. Below it the boundary fails to close and
   * says so; above it everything works.
   *
   * ⚠ The threshold is 50 and it is EMPIRICAL, not derived. The sweep above is
   * the whole justification: 20 already refuses by another route and 50 is the
   * first ratio that is reliably right. It has margin because the failure is
   * silent and the cost of refusing is a message.
   *
   * ⚠ Not restrictive in practice: at a typical 1e-9 tolerance this refuses
   * edges shorter than 5e-8 mm. A drawing with features that small has a
   * tolerance problem before it has a boolean problem, which is what the
   * refusal says.
   *
   * ⚠ Checked on the shortest EDGE rather than the bounding box, because the
   * fragments a boolean creates are bounded by its edges and not by its extent
   * — a large area with one hair-thin edge fails in exactly the same way.
   */
  const RESOLVABLE = 50;
  for (const [which, area] of [["a", a], ["b", b]] as const) {
    for (const loop of [area.outer, ...area.holes]) {
      for (const e of loop.edges) {
        const len = edgeLength(e);
        if (len > 0 && len < RESOLVABLE * tol.modelling) {
          return refuse("geometry.refuse.areaFeatureBelowTolerance", {
            operand: which,
            length: num(len),
            needed: num(RESOLVABLE * tol.modelling),
          });
        }
      }
    }
  }

  /**
   * ⚠⚠ **Everything is computed near the ORIGIN, then moved back.**
   *
   * Measured, by Draft's session sweeping distance from the origin — which is
   * an axis I had not swept, exactly as my unit-scale fixtures were an axis
   * they had not swept:
   *
   *     size 1e-3 at 1e6   ->  returned ZERO AREA, ok: true
   *     size 1    at 1e9   ->  returned ZERO AREA, ok: true
   *     size 1e-2 at 1e7   ->  wrong by 88x
   *
   * Ordinary catastrophic cancellation: subtracting coordinates near 1e9
   * leaves nothing to compute with. ⚠ A site plan on a survey grid puts every
   * coordinate near 1e6 as a matter of course — this is not an exotic input.
   *
   * The 3D booleans already answer it — *"the result is framed on
   * the FIRST operand ... it is also what keeps the mesh's coordinates small"*
   * — so this is that rule, applied where it was missing.
   *
   * ⚠ Both operands are shifted by the SAME amount, so no relationship between
   * them changes; the arithmetic simply happens where doubles have digits to
   * spare. Arc radii and angles are untouched by a translation.
   *
   * ⚠⚠⚠ **And that argument covers ONE call. Across several it is false, which
   * is what `frame` is for.**
   *
   * `boundsOf`'s own comment names the hazard and was one call short of
   * covering it: *"two operands sharing it get identical shifts. A centroid
   * would differ in the last bits between the two calls that must agree."* Two
   * calls with different PAIRS differ in the last bits for exactly that reason.
   * The shift is a translation, so it is exact only where `p − o` is exact;
   * where it is not, `(p − o) + o` lands one ulp from `p`, and a vertex two
   * faces must agree on comes back twice, half a nanometre apart, welding to
   * nothing, and one such ulp has been followed all the way to a refused shell.
   *
   * ⚠ The remedy is not a rounder origin or a wider weld — both were considered
   * and both are tolerances. It is that **`o` be the same value for every call
   * that must agree**, at which point `(p − o) + o` may be wrong but is wrong
   * identically, and the vertices still coincide. That is a property the caller
   * owns, because only the caller knows which calls those are.
   *
   * ⚠ A caller that supplies a frame also takes on the localisation: a frame
   * far from the geometry puts the arithmetic back where the table above
   * measures zero area. `areaFrameOf(everythingInTheComposition)` is the answer
   * and is why it exists — its corner is as close as one shared corner can be.
   */
  const origin = frame ?? areaFrameOf([a, b]);
  const near0 = (x: Area): Area => ({
    outer: { edges: x.outer.edges.map((e) => shiftEdge(e, -origin.x, -origin.y)) },
    holes: x.holes.map((h) => ({ edges: h.edges.map((e) => shiftEdge(e, -origin.x, -origin.y)) })),
  });
  const back = (x: Area): Area => ({
    outer: { edges: x.outer.edges.map((e) => shiftEdge(e, origin.x, origin.y)) },
    holes: x.holes.map((h) => ({ edges: h.edges.map((e) => shiftEdge(e, origin.x, origin.y)) })),
  });
  a = near0(a);
  b = near0(b);

  const an = { outer: normaliseLoop(a.outer, tol.modelling), holes: a.holes.map((h) => normaliseLoop(h, tol.modelling)) };
  const bn = { outer: normaliseLoop(b.outer, tol.modelling), holes: b.holes.map((h) => normaliseLoop(h, tol.modelling)) };
  const aLoops = [an.outer, ...an.holes];
  const bLoops = [bn.outer, ...bn.holes];

  /**
   * ⚠⚠ Each boundary is cut by the OTHER area, then every resulting piece is
   * classified whole. A fragment cannot be partly inside — that is the entire
   * reason for splitting first — so one interior sample decides it, taken at
   * the midpoint where it is furthest from both ends.
   */
  /**
   * ⚠⚠ THREE cases, not two. A fragment lying ALONG the other boundary is
   * neither inside nor outside, and a shared wall is ordinary rather than
   * exotic — two of the adversarial cases are exactly this.
   *
   * The rule for `on` is that **A contributes it and B does not**. Both
   * operands describe the same piece of boundary; keeping both gives two
   * coincident walls and a stitch with two ways out of the same point, and
   * keeping neither leaves a gap. Choosing A is arbitrary but must be
   * consistent, and it is stated here rather than falling out of ordering.
   *
   * ⚠ This rule is not complete. Where a shared wall runs in OPPOSITE
   * directions in the two operands the areas abut rather than overlap, and
   * `subtract` in particular then wants the wall gone rather than kept.
   * Distinguishing those needs the coincident partner's direction, which this
   * does not yet look up.
   */
  /**
   * ⚠⚠ THREE cases, not two, and the third splits again by DIRECTION.
   *
   * A fragment lying along the other boundary is neither inside nor outside.
   * Worse, the same coincident geometry means two opposite things: boundaries
   * running the SAME way put both interiors on the same side (the areas
   * overlap); running OPPOSITE they abut, lying either side of a shared wall.
   *
   *   union      overlapping -> keep the wall      abutting -> DROP, it is interior
   *   intersect  overlapping -> keep the wall      abutting -> drop, nothing there
   *   subtract   overlapping -> drop, B ate it     abutting -> keep, B is outside
   *
   * Identical coordinates, opposite answers. Nothing but direction separates
   * them, which is why `boundaryTangentAt` exists at all.
   *
   * ⚠ B never contributes an `on` fragment. Both operands describe the same
   * piece of boundary; keeping both gives two coincident walls and a stitch
   * with two ways out of one point.
   */
  const keep: Edge[] = [];

  for (const frag of splitLoop({ edges: aLoops.flatMap((l) => l.edges) }, bLoops, tol)) {
    const mid = pointAt(frag, 0.5);
    const side: Side = classify(bn, mid, tol);
    if (side === "on") {
      const mine = tangentOf(frag, 0.5);
      const theirs = boundaryTangentAt(bn, mid, tol);
      // ⚠ No tangent recoverable (a degenerate stub) — treat as overlapping,
      // the case that keeps the boundary. Dropping on uncertainty loses a wall.
      const sameWay = mine === null || theirs === null || mine.x * theirs.x + mine.y * theirs.y >= 0;
      if (op === "subtract" ? !sameWay : sameWay) keep.push(frag);
      continue;
    }
    if (op === "union" ? side === "out" : op === "intersect" ? side === "in" : side === "out") {
      keep.push(frag);
    }
  }

  for (const frag of splitLoop({ edges: bLoops.flatMap((l) => l.edges) }, aLoops, tol)) {
    const side: Side = classify(an, pointAt(frag, 0.5), tol);
    if (side === "on") continue;
    const want = op === "union" ? side === "out" : side === "in";
    if (!want) continue;
    // ⚠ REVERSED for subtract. The part of B's boundary inside A becomes the
    // wall of a bite taken out of A, and a wall faces the other way from the
    // boundary it came from. Keeping the direction gives a loop of the right
    // length enclosing the wrong side — closed, plausible, and inside out.
    keep.push(op === "subtract" ? reverseEdge(frag) : frag);
  }

  const loops = stitch(keep, tol);
  if (loops === null) {
    return refuse("geometry.refuse.areaBooleanOpenResult", { op });
  }
  const built = assemble(loops, tol);

  /**
   * ⚠⚠ **A union of two non-empty areas is never empty.** This is arithmetic,
   * not a heuristic, and it holds at every scale and every distance.
   *
   * Before this, a failure to keep any boundary at all came back as `ok` with
   * an empty list — and an empty list is a LEGITIMATE answer for `intersect`
   * (two disjoint squares meet in nothing). So "I could not do this" and "the
   * answer is nothing" were the same value. That is the one outcome that
   * cannot be told apart from a correct result, which is why it gets a
   * refusal of its own rather than trust in the caller.
   *
   * ⚠ Localising above should mean this never fires. It is here because the
   * localisation is a fix, and a fix does not inherit immunity from the class
   * it fixes — Draft's phrase, and the third time today it has applied.
   */
  // ⚠ UNION only. `intersect` of disjoint areas is legitimately empty, and so
  // is `subtract` when B covers A — `identical-squares / subtract` is exactly
  // that and is legitimately 0. Writing this as "not intersect" swept subtract
  // in with it and turned two correct answers into refusals; the case set
  // caught it immediately. Union is the only operation where empty is
  // arithmetically impossible.
  if (op === "union" && built.length === 0) {
    const inputs = Math.abs(loopArea(an.outer)) + Math.abs(loopArea(bn.outer));
    if (inputs > 0) {
      /**
       * ⚠ Reuses `areaBooleanOpenResult` rather than declaring a key of its
       * own. A dedicated `areaBooleanLostEverything` was written first and
       * proved UNREACHABLE — with the computation localised and loopArea
       * fixed, nothing produces it, and extreme inputs refuse earlier with
       * `areaLoopNotClosed`. This repository deletes refusals nobody can
       * trigger; I applied that rule to `areaBooleanNotBuilt` an hour before
       * writing this one and it applies here too. The CHECK stays — a union
       * that loses everything is exactly "could not produce a coherent
       * result" — but it does not get a promise of its own in the catalogue.
       */
      return refuse("geometry.refuse.areaBooleanOpenResult", { op });
    }
  }
  return ok(built.map(back));
}

/**
 * Chain fragments end to end into closed loops.
 *
 * ⚠⚠ Returns `null` rather than a partial answer when a chain cannot be
 * closed. A boolean that returns the loops it managed is the worst possible
 * result here: watertight-looking output missing a wall. Say so instead.
 */
function stitch(frags: readonly Edge[], tol: Tolerance): Loop[] | null {
  const used = new Array<boolean>(frags.length).fill(false);
  const near = (p: Vec2, q: Vec2): boolean =>
    Math.hypot(p.x - q.x, p.y - q.y) <= tol.modelling * 10;

  const loops: Loop[] = [];
  for (let i = 0; i < frags.length; i++) {
    if (used[i]) continue;
    const chain: Edge[] = [frags[i]];
    used[i] = true;
    let guard = frags.length + 1;
    for (;;) {
      const tail = edgeEnd(chain[chain.length - 1]);
      // ⚠ `chain.length > 1` was wrong: a full circle is ONE edge whose start
      // is its end, and requiring a second edge meant it could never close.
      // A single closed edge is a loop.
      if (near(tail, edgeStart(chain[0]))) break;
      let found = -1;
      for (let j = 0; j < frags.length; j++) {
        if (!used[j] && near(tail, edgeStart(frags[j]))) { found = j; break; }
      }
      // ⚠ A chain that runs out of continuations has not closed, and no amount
      // of tolerance widening makes that honest.
      if (found < 0) return null;
      used[found] = true;
      chain.push(frags[found]);
      if (guard-- <= 0) return null;
    }
    loops.push({ edges: chain });
  }
  return loops;
}

/**
 * Sort closed loops into areas: which are boundaries, which are holes in them.
 *
 * ⚠ Decided by CONTAINMENT, not by winding. A hole may legitimately arrive
 * wound either way — Draft's sections are drafters' profiles — and taking the
 * sign as the answer means a correctly-shaped hole in a clockwise outer loop
 * becomes a second area. Containment asks the question directly.
 *
 * ⚠⚠ Disjoint operands make the union TWO areas, which is why this returns a
 * list. A signature returning one area cannot express that, and would have to
 * either refuse a legal input or merge two shapes that do not touch.
 */
function assemble(loops: readonly Loop[], tol: Tolerance): Area[] {
  const ranked = [...loops].sort((x, y) => Math.abs(loopArea(y)) - Math.abs(loopArea(x)));
  const areas: Area[] = [];
  const holes = new Set<number>();

  for (let i = 0; i < ranked.length; i++) {
    if (holes.has(i)) continue;
    const mine: Loop[] = [];
    for (let j = i + 1; j < ranked.length; j++) {
      if (holes.has(j)) continue;
      const probe = pointAt(ranked[j].edges[0], 0.5);
      if (containsPoint({ outer: ranked[i], holes: [] }, probe, tol)) {
        holes.add(j);
        mine.push(ranked[j]);
      }
    }
    areas.push({ outer: ranked[i], holes: mine });
  }
  return areas;
}

/**
 * How far a loop misses closing, or `null` if it closes.
 *
 * ⚠ A loop is closed by ADJACENCY — each edge starts where the last ended, and
 * the last ends where the first began. There is no flag to trust and none to
 * get out of step with the geometry.
 */
function openBy(loop: Loop, tol: Tolerance): number | null {
  if (loop.edges.length === 0) return Number.POSITIVE_INFINITY;
  let worst = 0;
  for (let i = 0; i < loop.edges.length; i++) {
    const end = edgeEnd(loop.edges[i]);
    const next = edgeStart(loop.edges[(i + 1) % loop.edges.length]);
    worst = Math.max(worst, Math.hypot(end.x - next.x, end.y - next.y));
  }
  return worst > tol.modelling ? worst : null;
}
