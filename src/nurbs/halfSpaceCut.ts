import { ok, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import type { Area, Loop } from "../area/area";
import { areaBoolean } from "../area/boolean";

/**
 * ⚠⚠⚠ **The two things a SECOND cut needed that a first one did not — one of
 * which has since moved upstream, leaving this file with one export.**
 *
 * The cheapest informative experiment in this package was named as *"subtract
 * a half-space from the closed shell `closedShell.test.ts` already builds, and require `shell()` to accept the
 * result with χ = 2, genus 0, and a signed volume matching the frustum closed
 * form"*. It predicted the experiment would fail **at composing the second cut
 * with the existing trim**, and said so as the reason to run it.
 *
 * It does not fail there. It failed twice, in two places that prediction did
 * not name, and **only one of the two is still a caller's problem:**
 *
 * 1. **A cut across a SEAM arrived as a closed curve with one end deleted.**
 *    ⚠⚠⚠ **FIXED UPSTREAM 2026-09-19 and no longer lives here.** It was
 *    `cutAcrossSeam`, which restored the deleted parameter from this side of
 *    the boundary; `traceCrossing` now declines to delete it, because the fact
 *    that made the restoration exact — the seam identifies `(uLo, v)` with
 *    `(uHi, v)`, read off the control net by `seamsOf` — is a fact the TRACER
 *    can read too, and then no caller has to know. `CrossingCurve.acrossSeam`
 *    reports it.
 *
 *    ⚠ The function was DELETED rather than left as a harmless pass-through:
 *    with the end no longer deleted it would have appended a second copy of it,
 *    so "correct either way" was not available. A repair that survives its own
 *    cause is a trap.
 *
 * 2. **Two area booleans that must agree on a shared boundary are not
 *    guaranteed to.** `areaBoolean` computes near the origin and moves the
 *    result back, and the origin is the bounding box of THE PAIR it was given.
 *    Two calls with different pairs get different origins, and `(p − o) + o` is
 *    not `p`. `divideTrim` takes both halves out of ONE pair for that reason.
 *    ⚠ This one is still here because the proper fix — letting a caller supply
 *    the frame — is a change to `src/area/boolean.ts`.
 *
 * ⚠ Neither was a new algorithm. Both are a caller declining to introduce an
 * error that nothing downstream can undo, which is the same job `cutCone.ts`'s
 * exact-position merge does and the same one `shell.ts` refuses to do on the
 * caller's behalf. ⚠⚠ And the first one shows where such a decline BELONGS:
 * as far upstream as the evidence for it reaches. The evidence was the control
 * net, which the tracer already holds.
 *
 * ⚠⚠ What this file does NOT contain is a point-in-solid test, a branch
 * enumerator, or a coincident-face classifier. Those are still absent; a
 * half-space subtraction is the one boolean that needs none of them, which is
 * why it is the one that can be built here.
 */

/** The two halves a cut divides one already-trimmed face into. */
export interface DividedTrim {
  /** The part of `trim` inside the dividing loop. */
  readonly inside: readonly Area[];
  /** The part outside it. ⚠ Either may be empty — a cut can miss a face. */
  readonly outside: readonly Area[];
}

/**
 * Divide an existing trim by one region of a second cut, exactly.
 *
 * `trimLoopsFromCurve` divides a patch's DOMAIN RECTANGLE and has no notion of
 * an existing trim, which was the next unknown. It is not a missing algorithm: T7's `areaBoolean` already takes two
 * areas of lines and arcs in the plane, which is exactly what two trims are, and
 * `trimmed.ts` chose `Area` for the trim precisely so that this reuse exists.
 *
 * ⚠⚠⚠ **What is missing is that TWO calls are not guaranteed to agree, and the
 * obvious spelling of this composition makes two calls.**
 *
 * `areaBoolean` shifts both operands to the origin before computing and shifts
 * the result back, because a boolean on survey coordinates near 1e6 otherwise
 * returns zero area. The shift is `boundsOf([a, b])` — the box corner over **the
 * pair** — and its own comment says why the corner and not a centroid: *"two
 * operands sharing it get identical shifts. A centroid would differ in the last
 * bits between the two calls that must agree."* ⚠ That reasoning is right and
 * it covers one call. Across two calls with different pairs the origins differ,
 * and `(p − o) + o` is not `p`.
 *
 * ⚠⚠ **Measured**, composing the cut cone's two trimmed faces with the plane
 * `z = 3` and keeping the half ABOVE it:
 *
 * - the two calls' origins are `(0, 0)` and `(0, 0.2500209600856242)` — the
 *   second operand pair's lowest `v` is the parabola's own minimum
 * - `(p − o) + o !== p` for **11 of the 110** vertices of the first cut
 * - so **22 near-miss pairs** on the shared boundary, every one `1.110e-16`
 *   apart in `v` — one ulp — beside 39 that agree bit for bit
 * - meshed, that is **20 unwelded vertices** whose twins are `8.9e-16` to
 *   `1.3e-15` apart, **362 open edges instead of 268**, **six boundary cycles
 *   instead of two**, and `shell()` refusing `shellFaceDegenerate` on a cap of
 *   two corners
 *
 * ⚠ It is exactly the failure `trimmedMesh.ts` anatomised at a patch join:
 * *"two numbers poison every vertex on the edge"*. Here the two numbers are one
 * ulp of a translation.
 *
 * ⚠⚠ The fix is this function's whole content: **both halves come out of ONE
 * operand pair.** `trim ∖ by` is `trim ∩ (the other region of the cut)` because
 * the two regions of a cut partition the domain, so the second half never needs
 * a second pair — and with the same pair the shift is the same shift and every
 * shared vertex survives it identically. Measured: the same composition then
 * gives **50 bit-identical shared vertices, two boundary cycles, `euler = 2`,
 * `genus = 0`** and the upper frustum's volume.
 *
 * ⚠⚠⚠ **And that makes the ARGUMENT ORDER load-bearing, so read it before
 * calling.** This function guarantees that ITS two results agree with each
 * other. It guarantees nothing between two separate calls, and the obvious way
 * to compose a cut with the two faces an earlier cut produced makes exactly
 * that mistake:
 *
 *     divideTrim(faceA, keep, tol).inside      ⚠ two pairs, two origins
 *     divideTrim(faceB, keep, tol).inside      ⚠ their shared edge is a crack
 *
 *     divideTrim(keep, faceA, tol)             ✓ one pair: inside is keep ∩ A,
 *                                                outside is keep ∩ B
 *
 * The second spelling works because `faceA` and `faceB` PARTITION the domain,
 * which is what `trimLoopsFromCurve` returning both regions means. A caller
 * whose faces do not partition anything has no such spelling available and is
 * back to two pairs; that is a real limit.
 *
 * ⚠ This is a constraint on the CALLER, not a repair of `areaBoolean` — the
 * right fix there is to let a caller supply the frame, which is a change to a
 * file this lane does not own. It is the open item.
 */
export function divideTrim(trim: Area, by: Loop, tol: Tolerance): Result<DividedTrim> {
  const region: Area = { outer: by, holes: [] };
  const inside = areaBoolean(trim, region, "intersect", tol);
  if (!inside.ok) return inside;
  const outside = areaBoolean(trim, region, "subtract", tol);
  if (!outside.ok) return outside;
  return ok({ inside: inside.value, outside: outside.value });
}
