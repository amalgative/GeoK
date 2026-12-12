import { num, ok, refuse, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import { cross, length, v3, type Vec3 } from "../core/vec";
import { surfaceDomain, surfaceJetAt, type NurbsSurface } from "./surface";

/** A point lying on two surfaces at once, with the parameters of each. */
export interface SurfaceCrossing {
  readonly point: Vec3;
  readonly u1: number;
  readonly v1: number;
  readonly u2: number;
  readonly v2: number;
  /**
   * How far apart the two surface points ended up.
   *
   * ⚠⚠⚠ **THIS IS NOT AN ACCURACY, AND IT IS NOT A DISTANCE TO THE
   * INTERSECTION.** It is the residual of the solve — how nearly the two
   * surfaces agree AT the parameters reported — and near a tangency the two
   * quantities part company by six orders.
   *
   * Measured, on a cylinder of radius 2 tangent to the plane `x = 2` along a
   * whole line: the returned points sit **3.5e-6 off the true line** while
   * reporting **gaps of 3.3e-12**, which is inside `tol.modelling = 1e-11`. The
   * traced length came out 10.000000 against a true 10, so the error is
   * invisible to every length- or area-shaped check.
   *
   * ⚠ The mechanism is not numerical, it is geometric: `gap` measures along the
   * SEPARATION of the surfaces and the error runs TRANSVERSE to their
   * intersection, and the factor between the two is `1/sin θ`. See `band`,
   * which is that factor applied.
   */
  readonly gap: number;
  /**
   * ⚠⚠⚠ **The accuracy `gap` is not: how far transverse to the intersection
   * this point could move and still have been accepted as a crossing.**
   *
   * `tol.modelling / |sin θ|`, where `θ` is the angle between the two surfaces'
   * unit normals here. The derivation is one line and has no constant in it: a
   * point displaced by `d` transverse to the intersection, inside surface 1's
   * own tangent plane, leaves surface 2 by `d · sin θ`; the refiner accepts
   * anything within `tol.modelling`, so it accepts a band of half-width
   * `tol.modelling / sin θ` about the true curve. At a transversal crossing
   * `sin θ ≈ 1` and the band IS the modelling tolerance. At a tangency it is
   * not, and that is the whole point.
   *
   * ⚠⚠ **Measured against the analytic curve**, on the B-rep boolean
   * fixtures, at `tol.modelling = 1e-11`. The last column
   * is the largest distance from any traced point to the exact intersection:
   *
   * | pair | `gap` | smallest `band` | true error |
   * |---|---|---|---|
   * | plane drilled by a cylinder (`sin θ = 1`) | 7.8e-12 | **1.00e-11** | 7.3e-12 |
   * | plane 1e-8 below a sphere's pole (`sin θ = 6.3e-5`) | 4.8e-12 | **1.58e-7** | 7.0e-8 |
   * | cylinder tangent to a plane (`sin θ ≤ 1.7e-6`) | 3.3e-12 | **5.73e-6** | 3.5e-6 |
   *
   * ⚠⚠⚠ **`gap` is 3e-12 to 8e-12 in every row while the true error moves by
   * six orders — that constancy is what makes it useless, not its size.**
   * `band` moves with the error: 1.38×, 2.25× and 1.64× of it, over the same
   * range.
   *
   * ⚠⚠ **It is the width the refiner would ACCEPT, not the error this point
   * actually has, and the difference shows up as it being conservative by
   * whatever margin the point got lucky by.** On a sphere cut squarely by a
   * plane the traced points land 1.8e-15 from the exact circle while `band`
   * reports 1.09e-11 — six thousand times over. That is not a defect: nothing
   * about the solve promised the better number.
   *
   * ⚠ And in the other direction it is a first-order estimate rather than a
   * bound, so it CAN read low. At a pure tangency the separation grows
   * quadratically with transverse distance — for a cylinder of radius R a
   * displacement `y` gives `gap = y²/2R` and `sin θ = y/R` — and measured on the
   * tangent cylinder's tightest seed it read 4.40e-6 against a true 4.55e-6,
   * **3% under**. Do not read `band` as a guarantee. Read it as the order of
   * magnitude `gap` refuses to give, and note that `traceCrossing` uses it by
   * comparing it to a tolerance rather than by reporting it as an error.
   *
   * ⚠ `Infinity` when either surface has no normal here at all — a pole, an
   * apex, any collapsed parameter row — because then no transverse direction is
   * defined and nothing is being claimed. `traceCrossing` overrides it to `0`
   * for a point it places ON a collapsed iso-line, where the parameter is the
   * domain bound itself rather than something the refiner converged to; that is
   * a fact about how that point was made, the same fact `reach = 0` records.
   */
  readonly band: number;
}

/**
 * `sin θ` between two surfaces' normals at a crossing, from the jets already in
 * hand — and `0` where either surface has no normal at all.
 *
 * ⚠ The two normals are made UNIT before the cross product, so the result is a
 * sine and not `|n₁||n₂| sin θ`. `traceCrossing`'s own direction test divides by
 * the same product for the same reason: a bare `|n₁ × n₂|` depends on how the
 * surfaces happen to be parameterised.
 */
function normalSine(
  a: { readonly du: Vec3; readonly dv: Vec3 },
  b: { readonly du: Vec3; readonly dv: Vec3 },
): number {
  const n1 = cross(a.du, a.dv);
  const n2 = cross(b.du, b.dv);
  const l1 = length(n1);
  const l2 = length(n2);
  if (!(l1 > 0) || !(l2 > 0)) return 0;
  return (
    length(cross({ x: n1.x / l1, y: n1.y / l1, z: n1.z / l1 }, { x: n2.x / l2, y: n2.y / l2, z: n2.z / l2 }))
  );
}

/**
 * The band of positions a refiner working to `tol` would accept at a crossing
 * whose surfaces meet at `sin θ`. See `SurfaceCrossing.band`.
 */
export function crossingBand(sine: number, tol: Tolerance): number {
  return sine > 0 ? tol.modelling / sine : Number.POSITIVE_INFINITY;
}

/** Solve a 3×3 system by Gaussian elimination with partial pivoting. */
function solve3(a: number[][], b: number[]): number[] | null {
  const m = a.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < 3; c++) {
    let best = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(m[r][c]) > Math.abs(m[best][c])) best = r;
    // ⚠ `!(x > 0)` rather than `< some small number`: the pivot is unusable
    // exactly when it is zero or NaN, and this form catches both without
    // anyone choosing a threshold. A number typed into a comparison is
    // the beginning of the end. Reached only by parallel or coincident planes,
    // where a whole column of `JJᵀ` is exactly zero; see the test file.
    if (!(Math.abs(m[best][c]) > 0)) return null;
    [m[c], m[best]] = [m[best], m[c]];
    for (let r = 0; r < 3; r++) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      for (let k = c; k < 4; k++) m[r][k] -= f * m[c][k];
    }
  }
  return [m[0][3] / m[0][0], m[1][3] / m[1][1], m[2][3] / m[2][2]];
}

/**
 * Refine a guess onto the intersection of two surfaces.
 *
 * ⚠⚠ **This is the atom of every surface–surface intersection algorithm**, and
 * it is where T5 starts. Marching a curve, splitting a patch, tracing a loop —
 * all of them need to land a point on both surfaces first, and all of them
 * inherit whatever this does at a tangency.
 *
 * `F = S₁(u₁,v₁) − S₂(u₂,v₂) = 0` is **three equations in four unknowns**,
 * because the solution set is a CURVE rather than a point. So there is no
 * unique answer and Newton cannot be applied directly. The step taken is the
 * **minimum-norm** one — `J⁺F` via `Jᵀ(JJᵀ)⁻¹` — which moves onto the curve
 * without sliding along it, and therefore converges to the crossing nearest the
 * guess rather than to an arbitrary one.
 *
 * ⚠⚠ **A tangency is FOUND here, not refused**, and the first version of this
 * file claimed the opposite. The reasoning that looked right — `JJᵀ` goes
 * singular when the normals align, therefore a singular `JJᵀ` means tangency —
 * is wrong in the direction that matters. Measured: a plane touching a sphere
 * at its pole converges to the contact point (gap 5e-13), two externally
 * tangent spheres converge, and a cylinder tangent to a plane along a whole
 * line converges everywhere along it. Tangent surfaces *do* meet, so the point
 * exists and Newton finds it; it is merely isolated rather than on a curve.
 *
 * What actually makes the step blow up is the surfaces **not meeting near the
 * guess**: Newton wanders off, reaches a place where the parameterisation is
 * degenerate — the pole of a sphere, where `S_u` vanishes identically — and the
 * system loses rank there for reasons that have nothing to do with the other
 * surface. A plane a whole millimetre clear of the sphere took this branch with
 * a gap of 3.97. Naming that refusal `surfacesTangent` told the caller a fact
 * about their geometry that the code had never established, and it was the
 * exact inverse of the truth.
 *
 * So the refusal names the OBSERVATION — the step became unbounded — and
 * explicitly declines to name a cause, because disjoint, degenerate and
 * coincident surfaces are indistinguishable from inside this loop.
 *
 * ⚠⚠ The tolerance is in MODEL space: `gap` is a distance between two 3D
 * points, not between parameters. A parameter-space tolerance would mean
 * radians on one surface and millimetres on the other.
 */
export function crossingNear(
  s1: NurbsSurface,
  s2: NurbsSurface,
  start: { readonly u1: number; readonly v1: number; readonly u2: number; readonly v2: number },
  tol: Tolerance,
  maxSteps = 40,
): Result<SurfaceCrossing> {
  const d1 = surfaceDomain(s1);
  const d2 = surfaceDomain(s2);
  const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

  /**
   * ⚠⚠ **The guess is clamped BEFORE the loop, not only inside it.**
   *
   * Every iteration clamps the parameters it produces, which looked like
   * enough. It is not: the convergence test sits at the TOP of the loop, so a
   * guess that already satisfies it is returned exactly as handed in — never
   * having passed through a clamp. `traceCrossing` does hand in out-of-domain
   * guesses, because it extrapolates the next parameters along the tangent and
   * the far end of a step can overshoot the edge.
   *
   * Measured before this line existed: a traced sphere–sphere circle came back
   * with `u1 = −0.002609` and `u1 = 4.003139` on a domain of `[0, 4]`. Those
   * points had been evaluated by `surfaceJetAt` outside the domain — which is
   * extrapolation, not the surface — and they are the reason the curve's two
   * ends missed each other by 2.7e-2 and it was reported open.
   *
   * ⚠ Same argument as `trimOutsideDomain`: a parameter outside the domain
   * still EVALUATES to something, so nothing downstream fails. It just
   * describes a point on a surface that does not exist there.
   */
  let u1 = clamp(start.u1, d1.u[0], d1.u[1]);
  let v1 = clamp(start.v1, d1.v[0], d1.v[1]);
  let u2 = clamp(start.u2, d2.u[0], d2.u[1]);
  let v2 = clamp(start.v2, d2.v[0], d2.v[1]);
  let gap = Number.POSITIVE_INFINITY;

  for (let step = 0; step < maxSteps; step++) {
    const a = surfaceJetAt(s1, u1, v1);
    const b = surfaceJetAt(s2, u2, v2);
    const f = [a.point.x - b.point.x, a.point.y - b.point.y, a.point.z - b.point.z];
    gap = Math.hypot(f[0], f[1], f[2]);
    if (gap <= tol.modelling) {
      return ok({
        point: v3(a.point.x, a.point.y, a.point.z),
        u1,
        v1,
        u2,
        v2,
        gap,
        band: crossingBand(normalSine(a, b), tol),
      });
    }

    // J is 3×4: [∂S₁/∂u₁, ∂S₁/∂v₁, −∂S₂/∂u₂, −∂S₂/∂v₂].
    const J = [
      [a.du.x, a.dv.x, -b.du.x, -b.dv.x],
      [a.du.y, a.dv.y, -b.du.y, -b.dv.y],
      [a.du.z, a.dv.z, -b.du.z, -b.dv.z],
    ];
    const JJt = [0, 1, 2].map((i) =>
      [0, 1, 2].map((j) => J[i][0] * J[j][0] + J[i][1] * J[j][1] + J[i][2] * J[j][2] + J[i][3] * J[j][3]),
    );
    const scale = Math.max(...JJt.map((row) => Math.max(...row.map(Math.abs))));
    const y = solve3(JJt, f);
    if (y === null) {
      return refuse("geometry.refuse.crossingStepUnbounded", { gap: num(gap) });
    }
    /**
     * ⚠ A rank check that is RELATIVE. `solve3` refuses only an exactly zero
     * pivot; a nearly singular system gives a huge step, which is worse than
     * refusing because it lands somewhere plausible.
     */
    const stepSize = Math.hypot(
      J[0][0] * y[0] + J[1][0] * y[1] + J[2][0] * y[2],
      J[0][1] * y[0] + J[1][1] * y[1] + J[2][1] * y[2],
      J[0][2] * y[0] + J[1][2] * y[1] + J[2][2] * y[2],
    );
    // `scale` is provably positive here: it is the largest magnitude in `JJᵀ`,
    // and an all-zero `JJᵀ` would have given `solve3` a zero first pivot and
    // returned above. So no floor is needed under the division.
    // ⚠ `Number.isFinite` is a BACKSTOP for the guard above, not a separate
    // case: it fires zero times while that return stands, and catches the NaN
    // the singular solve would produce if it did not.
    if (!Number.isFinite(stepSize) || stepSize > 1e8 * (gap / scale + 1)) {
      return refuse("geometry.refuse.crossingStepUnbounded", { gap: num(gap) });
    }

    u1 = clamp(u1 - (J[0][0] * y[0] + J[1][0] * y[1] + J[2][0] * y[2]), d1.u[0], d1.u[1]);
    v1 = clamp(v1 - (J[0][1] * y[0] + J[1][1] * y[1] + J[2][1] * y[2]), d1.v[0], d1.v[1]);
    u2 = clamp(u2 - (J[0][2] * y[0] + J[1][2] * y[1] + J[2][2] * y[2]), d2.u[0], d2.u[1]);
    v2 = clamp(v2 - (J[0][3] * y[0] + J[1][3] * y[1] + J[2][3] * y[2]), d2.v[0], d2.v[1]);
  }

  return refuse("geometry.refuse.crossingDidNotConverge", {
    steps: num(maxSteps),
    gap: num(gap),
  });
}
