import { num, ok, refuse, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import { dist, type Vec3 } from "../core/vec";
import type { NurbsSurface } from "./surface";
import { branchPointNear, degeneracyAt, nearlyTangent } from "./branchPoint";
import type { CrossingCurve, TraceStop } from "./traceCrossing";

/** One end of one traced curve. */
export interface EndRef {
  readonly curve: number;
  readonly which: "first" | "last";
}

/** A vertex that several curve ends meet at, solved rather than averaged. */
export interface SharedVertex {
  readonly point: Vec3;
  readonly u1: number;
  readonly v1: number;
  readonly u2: number;
  readonly v2: number;
  /** The solve's own residual — the bound that decided what shares it. */
  readonly residual: number;
  readonly ends: readonly EndRef[];
}

/** An end that could not be given a vertex, and the reason. */
export interface LooseEnd extends EndRef {
  readonly why: TraceStop | "branchPointUnsolved";
}

export interface VertexSet {
  readonly vertices: readonly SharedVertex[];
  readonly loose: readonly LooseEnd[];
}

/**
 * ⚠⚠ **How far two solves of the SAME vertex may sit apart, RELATIVE to the
 * model — with both sides of the decision measured.**
 *
 * The first version of this scaled the bound by the solver's own reported
 * residual, on the reasoning that a bound travelling with its measurement is
 * the only defensible kind. **It does not work here, and the reason is
 * instructive:** near a tangency the residual and the position error are not
 * proportional. Measured at `r = 0.3`, two solves reporting residuals of
 * 4.8e-16 and 2.5e-12 sat **1.9e-11 apart** — seven times the larger residual,
 * where an earlier sweep had suggested a factor of two was generous. A solve
 * can be extremely well converged and still sit further from the true point
 * than its residual suggests, because the conditioning is what relates them.
 *
 * So the bound is relative to the MODEL, and both sides are measured:
 *
 *     two solves of ONE vertex, worst over 7 radii × 4 tolerances   6.35e-11
 *     two GENUINELY distinct vertices, the discriminating fixture   3.33e-5
 *
 * Five and a half orders between them.
 *
 * ⚠⚠ The SHAPE is derived; the multiplier is not, and the difference is worth
 * being exact about. `branchPointNear` differentiates its system by forward
 * differences stepped at `cbrt(EPSILON)`, so the Jacobian carries a relative
 * error of that order and Newton's floor is its square — `EPSILON^(2/3) =
 * 3.67e-11`. The measured worst noise was **6.35e-11**, within a factor of 1.7
 * of that prediction, which is what makes `EPSILON^(2/3)` the right form
 * rather than a coincidence.
 *
 * ⚠ The multiplier of 64 is CHOSEN, with both margins measured: it sits about
 * 37× above the worst observed noise and 1.4e4 below the nearest genuinely
 * distinct vertex. A tighter multiple would be defensible on the derivation and
 * fragile in practice — `4×` was tried and leaves only 2.3× above a noise floor
 * that was itself the worst of a finite sweep. The failure a thin margin causes
 * is SPLITTING one vertex into two, which every combinatorial check downstream
 * would then report as a hole.
 *
 * ⚠ A genuinely identity-based pairing would enumerate branch points per
 * surface pair and compare nothing at all. This is the pragmatic stand-in, and
 * saying so matters more than the margin.
 *
 * ⚠⚠ **Two mutants survive here and both report the same fact: the valley is
 * five orders wide.** Changing the exponent to `EPSILON^(1/2)` survives, and so
 * does dropping the model scale entirely. Every one of those lands between
 * 6.35e-11 and 3.33e-5, so no fixture separates them — which is the margin
 * being genuinely large rather than a hole in the tests.
 *
 * ⚠ The scale factor is nevertheless kept, and the reason is a case no fixture
 * here reaches: an absolute bound stops being expressible once the model is
 * large enough, which is the `4.5e6` boundary this repository measured for a
 * flat 1e-9. Relative is right for the same reason it was right there, and the
 * mutant surviving means untested rather than unnecessary.
 */
const AGREEMENT_RELATIVE = 64 * Number.EPSILON ** (2 / 3);

/**
 * The model's own scale, from the surfaces rather than from the points being
 * compared.
 *
 * ⚠ `selfintersect.ts` learned this the hard way: a window scaled to the
 * quantity under test collapses exactly where that quantity is small, so a
 * vertex near the origin would get a bound near zero however large the model
 * is. The scale is a property of the surfaces and is computed once.
 */
function modelScale(s1: NurbsSurface, s2: NurbsSurface): number {
  let scale = 0;
  for (const surface of [s1, s2]) {
    for (const row of surface.controls) {
      for (const p of row) {
        scale = Math.max(scale, Math.abs(p.x), Math.abs(p.y), Math.abs(p.z));
      }
    }
  }
  return scale;
}

/**
 * Group the ends of traced curves into the vertices they share.
 *
 * ⚠⚠ **Adjacency first, geometry second — and it is worth being exact about
 * what "adjacency" does here.** Every curve passed in lies on the SAME surface
 * pair, so the caller has already partitioned by topology before any distance
 * is computed; ends on unrelated surfaces can never be compared at all. Within
 * that partition, geometry only has to PLACE a vertex, never to decide which
 * ends belong to one.
 *
 * ⚠⚠⚠ **An end is solved when the GEOMETRY there says a branch point, not when
 * the march happened to stop for the right reason.** This used to switch on
 * `stoppedBecause`, solving only `degeneracy`; a solvable vertex was measured
 * being discarded by that switch, and the block at the test below carries the
 * case. `traceCrossing`'s stop cause is still
 * REPORTED — a loose end names why its march stopped, which is what a caller
 * assembling a shell needs — it is no longer what decides.
 *
 * What each cause still means, for the caller reading a loose end:
 *
 * - `degeneracy` — the tangent reversed in the last step.
 * - `patchBoundary` — the curve ran out of SURFACE, not out of curve. It
 *   continues onto an adjoining face. ⚠ `adjoin.ts`'s `adjoiningEdges` finds WHERE
 *   it continues, as of 2026-09-17; what is still missing here is face adjacency that
 *   this package does not yet have. ⚠⚠ **And it is ALSO what a march reports when
 *   the vertex it reached sits on the parameter seam**, which is the seam case
 *   and the reason this is no longer a gate.
 * - `crossingLost`, `toleranceUnreachable` — the refiner gave up. Nothing
 *   establishes where the curve really ends.
 * - `degenerateBound` — the curve ends ON a collapsed iso-line, at a parameter
 *   taken from `surfaceDomain` rather than converged to. ⚠⚠ **It carries a
 *   STRONGER proof than `degeneracy` does — the end is exact, and `reach` is
 *   0.** Added 2026-09-18 with the stop itself.
 *
 *   ⚠⚠⚠ Two changes landed on this function the same day and the second changed
 *   WHY the first is true. The note added with `degenerateBound` said it is
 *   reported loose "because this function has not been taught to place it" —
 *   true of the stop-cause switch that was here then. That switch is gone: the
 *   test below now asks the GEOMETRY rather than the label. A collapsed iso-line
 *   end is still not placed, but now because its frame collapses and
 *   `frameOutranksAlignment` refuses a collapsed frame rather than reading
 *   alignment off arithmetic noise — a different and better reason.
 * - `closed` — no ends at all.
 *
 * ⚠ Reported loose is not a failure. It is the honest half of the answer, and
 * a caller assembling a shell needs to know which ends were placed by a solve
 * and which are still open questions.
 */
export function pairEnds(
  s1: NurbsSurface,
  s2: NurbsSurface,
  curves: readonly CrossingCurve[],
  tol: Tolerance,
): Result<VertexSet> {
  if (curves.length === 0) {
    return refuse("geometry.refuse.pairingHasNoCurves", { curves: num(0) });
  }

  const scale = modelScale(s1, s2);
  if (!(scale > 0)) {
    return refuse("geometry.refuse.pairingHasNoCurves", { curves: num(curves.length) });
  }
  const agreement = scale * AGREEMENT_RELATIVE;

  const vertices: SharedVertex[] = [];
  const loose: LooseEnd[] = [];

  for (let c = 0; c < curves.length; c++) {
    const curve = curves[c];
    if (curve.points.length === 0) {
      return refuse("geometry.refuse.pairingHasNoCurves", { curves: num(curves.length) });
    }
    if (curve.closed) continue;

    const ends = [
      { which: "first" as const, at: curve.points[0], why: curve.stoppedBecause.first },
      {
        which: "last" as const,
        at: curve.points[curve.points.length - 1],
        why: curve.stoppedBecause.last,
      },
    ];

    for (const end of ends) {
      /**
       * ⚠⚠⚠ **Ask the GEOMETRY at the stopped end, not which check tripped
       * first.** This read `end.why !== "degeneracy"` and threw everything else
       * away, and what that costs was measured: the
       * Steinmetz vertex at `(+r, 0, 0)` sits exactly on the parameter seam of
       * both cylinders, so the march reaches it and reports `patchBoundary` — it
       * ran out of DOMAIN at the same step it ran out of curve. The end is
       * **4.9e-7 from the vertex** and `branchPointNear` handed that very end
       * solves it **in two steps**. Two curves in gave 1 vertex and 3 loose ends
       * where the geometry has 2 vertices and 4 ends at them.
       *
       * ⚠ Not a quirk of a symmetric fixture. A surface of revolution's seam is
       * placed by whoever modelled it, and a tee's tangency lies on the axis of
       * symmetry — which is exactly where a modeller puts the seam.
       *
       * ⚠⚠ Why the cause cannot be the test had already been written down: it names which check tripped first, not what the curve did.
       * The SAME Steinmetz edge is symmetric, both its ends are branch points,
       * and they report `degeneracy` at one and `crossingLost` at the other.
       * `crossingLost` spans a real geometric end and an instrument failure,
       * which a B-rep must treat oppositely, and no refinement of the cause
       * separates them.
       *
       * ⚠ The geometric question is self-protecting where an unconditional solve
       * would not be. Solving every end regardless — the obvious alternative —
       * is unsafe because Newton was measured crossing from a start at
       * `x = +1.632` to the branch point at `x = −3`: an end that genuinely
       * continues onto another face would be handed a vertex from the far side
       * of the body. An end with no tangency near it fails this test, so the
       * solver is never asked.
       */
      const geometry = degeneracyAt(s1, s2, end.at.u1, end.at.v1, end.at.u2, end.at.v2);
      if (!nearlyTangent(geometry)) {
        loose.push({ curve: c, which: end.which, why: end.why });
        continue;
      }
      const solved = branchPointNear(s1, s2, end.at, tol);
      if (!solved.ok) {
        loose.push({ curve: c, which: end.which, why: "branchPointUnsolved" });
        continue;
      }

      /**
       * ⚠ The comparison, and the only one in this function. Two solves belong
       * to one vertex when they agree to within what the solver says about
       * itself — never within a fixed distance, and never within the
       * modelling tolerance, which is a statement about the drawing rather
       * than about this arithmetic.
       */
      const existing = vertices.find((v) => dist(v.point, solved.value.point) <= agreement);
      if (existing === undefined) {
        vertices.push({
          point: solved.value.point,
          u1: solved.value.u1,
          v1: solved.value.v1,
          u2: solved.value.u2,
          v2: solved.value.v2,
          residual: solved.value.residual,
          ends: [{ curve: c, which: end.which }],
        });
      } else {
        (existing.ends as EndRef[]).push({ curve: c, which: end.which });
      }
    }
  }

  return ok({ vertices, loose });
}
