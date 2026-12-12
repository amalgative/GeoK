import { ok, refuse, type Result } from "./refusal";

/**
 * The tolerance model — *this is what kills kernels*.
 *
 * Not the algorithms. The question of what "the same point" means, answered
 * inconsistently in forty places. Three requirements come out of that, and all
 * three are structural rather than advisory:
 *
 * 1. **Every operation takes an explicit tolerance.** No global constant, no
 *    default that callers forget to override. There is deliberately no exported
 *    `DEFAULT_TOLERANCE` in this file, and `test/toleranceDiscipline.test.ts`
 *    fails the build if a tolerance-shaped literal appears anywhere in `src/`
 *    outside this module. The first inline `1e-9` is the beginning of the end,
 *    and the cure is to grep for it; that test is the grep, run every time.
 *
 * 2. **Two tolerances, never conflated.** See the field comments below.
 *
 * 3. **Tolerance travels with geometry.** Every geometric value in this package
 *    carries the tolerance it was built at, so a body built at 0.01 is not
 *    silently compared at 1e-9. Combining two values takes the COARSER of the
 *    two (`coarser` below) — a result cannot be more certain than its least
 *    certain input, and taking the finer would be a claim the inputs do not
 *    support.
 */
export interface Tolerance {
  /**
   * **Are these two points the same point?** In world units.
   *
   * The one that decides identity: whether a curve is closed, whether an
   * intersection is a single tangential root or two crossings, whether a
   * Newton iteration has arrived. Comparisons, not shapes.
   */
  readonly modelling: number;

  /**
   * **How far may a chord deviate from the curve?** In world units.
   *
   * The one that decides fidelity: the maximum distance between the true curve
   * and the polyline that stands in for it on screen, in a length integral, or
   * in a mesh. Nothing about identity, and — crucially — routinely three or
   * more orders of magnitude COARSER than `modelling`, because a screen pixel
   * is not a micron.
   *
   * ⚠ Draft has a live example of what conflating the two costs: `HPGAPTOL`
   * against the weld tolerance that closes a circle's flattened path, where
   * `cos(2π) ≠ cos(0)` by ~1e-16. One number cannot be both the size of a gap a
   * hatch may bridge and the size of a float's rounding.
   */
  readonly tessellation: number;
}

/**
 * Build a tolerance, refusing values that cannot mean anything.
 *
 * Zero is refused as well as negative: a tolerance of zero asks every
 * convergence loop in this package to run until two doubles are bit-identical,
 * which for an iterative root find means "until the iteration cap", i.e. a
 * refusal — and a tolerance whose only possible outcome is a refusal is a
 * caller's mistake worth naming at the point they made it rather than four
 * frames down.
 *
 * `tessellation` is NOT required to be coarser than `modelling`. It usually is,
 * and a kernel that enforced it would be refusing the legitimate case of a
 * caller who wants a mesh finer than their identity threshold — a hatch pattern
 * on a large-coordinate site plan is exactly that.
 */
export function tolerance(modelling: number, tessellation: number): Result<Tolerance> {
  for (const [name, value] of [
    ["modelling", modelling],
    ["tessellation", tessellation],
  ] as const) {
    if (!Number.isFinite(value)) {
      return refuse("geometry.refuse.toleranceNotFinite", { field: name, value: String(value) });
    }
    if (value <= 0) {
      return refuse("geometry.refuse.toleranceNotPositive", { field: name, value: String(value) });
    }
  }
  return ok({ modelling, tessellation });
}

/**
 * The tolerance a result built from both inputs must carry.
 *
 * Field-wise maximum. See the class comment: a result cannot be more certain
 * than its least certain input.
 */
export const coarser = (a: Tolerance, b: Tolerance): Tolerance => ({
  modelling: Math.max(a.modelling, b.modelling),
  tessellation: Math.max(a.tessellation, b.tessellation),
});

/**
 * Are these two scalars the same, at this tolerance?
 *
 * **Scale-relative, matching Draft's `eq` in `src/engine/geometry/vec.ts`**, and
 * for the reason Draft records there: a drawing in millimetres on a state-plane
 * coordinate system has values in the millions, where doubles carry ~1e-10
 * relative precision and a fixed absolute epsilon would call distinct points
 * equal — or, worse, call equal points distinct after a transform. The absolute
 * floor handles the neighbourhood of zero where a relative test degenerates.
 *
 * Divergence from Draft here would be a bug in this package by construction on
 * FINITE values: two implementations of "the same point" is the forty-places
 * failure this model exists to prevent, and the two repositories share a definition even though
 * they cannot yet share a file.
 *
 * ⚠ **One deliberate divergence, on non-finite values.** Draft's `eq` reaches
 * its relative branch with `diff` infinite and `Math.max(|a|, |b|)` infinite,
 * and `Infinity <= 1e-9 * Infinity` is true — so it reports that `Infinity` and
 * `1e300` are the same number. Nothing in Draft can reach that (its coordinates
 * come from parsed geometry), and nothing here can either (`nurbsCurve` refuses
 * non-finite controls and knots), but this function is exported as part of the
 * tolerance model and a caller is entitled to a defensible answer. This is a difference
 * worth Draft's session knowing about rather than one worth copying.
 */
export function sameScalar(a: number, b: number, modelling: number): boolean {
  if (a === b) return true; // fast path, and what makes ±Infinity equal itself
  const diff = Math.abs(a - b);
  // NaN falls out here too: every comparison below would be false anyway, and
  // saying so once is clearer than relying on that three times.
  if (!Number.isFinite(diff)) return false;
  if (diff <= modelling) return true;
  return diff <= modelling * Math.max(Math.abs(a), Math.abs(b));
}
