import { num, ok, refuse, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import { cross, length, type Vec3 } from "../core/vec";
import { surfaceDomain, surfaceJetAt, type NurbsSurface } from "./surface";
import type { SurfaceCrossing } from "./intersect3";

/** A point where two surfaces meet AND their normals align. */
export interface BranchPoint {
  readonly point: Vec3;
  readonly u1: number;
  readonly v1: number;
  readonly u2: number;
  readonly v2: number;
  /** Residual of the system solved, in the units it was posed in. */
  readonly residual: number;
  readonly steps: number;
}

/**
 * The two things that can be degenerate where a branch point is looked for,
 * measured at one pair of parameters and **never summed**.
 *
 * ⚠⚠ **Both are dimensionless ratios of quantities read at the SAME point, so
 * the pair can be compared without choosing a number.** That is the whole
 * reason this type exists rather than two loose scalars: it was measured that
 * the case is named by **which of the two is smaller**, and a
 * comparison between two measured quantities has no threshold in it.
 *
 * - `frameCollapse` small means the PARAMETERISATION has collapsed — a sphere's
 *   pole, a cone's apex — and the normal there is the cross product of a vector
 *   with a vector that is nearly zero, which is rounding noise pointing
 *   somewhere arbitrary.
 * - `normalAlignment` small means the two surfaces are genuinely TANGENT.
 *
 * ⚠ The first degeneracy measure tried was `|S_u×S_v|/(|S_u||S_v|)`
 * and it reported `1.0` at a pole — it is the sine of the angle between the
 * derivatives and divides out the very magnitude in question. `frameCollapse`
 * is a ratio of LENGTHS for that reason.
 *
 * ⚠ `normalAlignment` is `NaN` when either frame is exactly zero, and every
 * comparison against `NaN` is false. That is deliberate: an exactly collapsed
 * frame has no normal at all, so every question asked of it must answer "no".
 */
export interface Degeneracy {
  /** `min(|S_u|,|S_v|)/max(|S_u|,|S_v|)`, the WORSE of the two surfaces. */
  readonly frameCollapse: number;
  /** `|n₁×n₂|/(|n₁||n₂|)` — the sine of the angle between the two normals. */
  readonly normalAlignment: number;
}

/** `min(|S_u|,|S_v|)/max(|S_u|,|S_v|)` — how square the parameter frame is. */
function frameRatio(du: Vec3, dv: Vec3): number {
  const a = length(du);
  const b = length(dv);
  const hi = Math.max(a, b);
  return hi > 0 ? Math.min(a, b) / hi : 0;
}

/** Measure both degeneracies at one pair of parameters. */
export function degeneracyAt(
  s1: NurbsSurface,
  s2: NurbsSurface,
  u1: number,
  v1: number,
  u2: number,
  v2: number,
): Degeneracy {
  const a = surfaceJetAt(s1, u1, v1);
  const b = surfaceJetAt(s2, u2, v2);
  const n1 = cross(a.du, a.dv);
  const n2 = cross(b.du, b.dv);
  const scale = length(n1) * length(n2);
  return {
    frameCollapse: Math.min(frameRatio(a.du, a.dv), frameRatio(b.du, b.dv)),
    normalAlignment: scale > 0 ? length(cross(n1, n2)) / scale : Number.NaN,
  };
}

/**
 * ⚠⚠ **"Orders below" rather than "smaller", and it is one CHOSEN factor
 * shared by both predicates below.** *Which of the two is smaller* needs no
 * number; *one is orders below the other* needs exactly one, because as a
 * strict binary the comparison calls an ordinary transversal point a pole
 * (`frameCollapse` 3.54e-1 against `normalAlignment` 1.00e+0 — smaller, and not
 * degenerate at all). The bound was named earlier without being chosen; this
 * is where it is chosen.
 *
 * Both margins are measured, in `test/nurbs/branchPointClassifier.test.ts`:
 *
 *     the widest alignment at an end that MUST be solved      2.62e-2
 *     the narrowest at one that must NOT be                   6.29e-1
 *
 * A factor of **24**, and 10 sits 3.8× above one side and 6.3× below the other
 * — balanced in the log, which is the only sense in which a ratio can be.
 *
 * ⚠ The SHAPE is derived even though the multiplier is not: every quantity
 * compared here is a dimensionless ratio read at one point, so the comparison
 * carries no unit, no model scale and no tolerance. It was measured that the
 * separation *widens* as the step shrinks — 91 → 12,000 for a pole — so
 * refining the instrument moves the cases away from this bound, not towards it.
 */
const SEPARATION = 10;

/**
 * Are the two surfaces here orders away from PERPENDICULAR — could a branch
 * point be in this neighbourhood at all?
 *
 * ⚠⚠ **`normalAlignment` alone, and `frameCollapse` deliberately not, because
 * `frameCollapse` is not invariant under reparameterisation and this question
 * must be.** `min(|S_u|,|S_v|)/max(…)` measures the ASPECT of the parameter
 * frame as much as its collapse: measured on two crossing cylinders of radius 3
 * whose length is 10,000, `frameCollapse` reads **2.12e-4 at a perfectly good
 * frame** — a thousand times smaller than the 3.54e-1 the same geometry gives
 * at length 12 — purely because the patch is long and thin. A gate comparing
 * the two therefore throws away real vertices on a pipe in a long run, which is
 * `pairEnds.test.ts`'s own fixture. ⚠ The earlier measurements of that
 * comparison used fixtures whose two parameter directions happen to be
 * comparable, so none of them could see this.
 *
 * A sine has one non-arbitrary reference — **1, the perpendicular case** — and
 * it is scale-free, parameterisation-free and unit-free. That is what this
 * compares against.
 *
 * ⚠ This is a question about the NEIGHBOURHOOD, not a verdict. It exists to
 * stop `branchPointNear` being seeded somewhere Newton will wander from, which
 * was measured: a start 36 march-steps from any
 * branch point converged onto one on the far side of the body. The verdict is
 * `normalsAlignAt`, after the solve.
 */
export function nearlyTangent(d: Degeneracy): boolean {
  return d.normalAlignment * SEPARATION <= 1;
}

/**
 * Is the ALIGNMENT the degenerate thing here, rather than the FRAME?
 *
 * ⚠⚠ Asked only where `normalAlignment` is already at the arithmetic floor — a
 * solved branch point reads 8e-17 to 1.4e-10 — so the anisotropy that defeats
 * `nearlyTangent`'s use of it cannot reach this comparison: it would take a
 * patch 1e8 times longer than it is wide before a good frame read below a
 * solved alignment. The long-cylinder fixture above reads `frameCollapse`
 * 2.12e-4 against an alignment of ~1e-16, which is twelve orders of margin.
 */
export function frameOutranksAlignment(d: Degeneracy): boolean {
  return d.normalAlignment * SEPARATION <= d.frameCollapse;
}

/**
 * Do the two surfaces' normals align at this pair of parameters?
 *
 * ⚠⚠ **Exported so it can be tested WITHOUT the solver**, on Draft's reasoning
 * and it is a correction to mine. I had recorded this check and the direction
 * projection in `branchPointNear` as mutually redundant, because mutating
 * either alone survives the suite. They are not redundant — they have different
 * roles. The projection is the solver's OBJECTIVE; this is the VERIFIER's
 * criterion.
 *
 * ⚠⚠⚠ **"The solver never produces an impostor, so this never fires" was
 * WRONG, and measured wrong on 2026-09-18.** It fires in the shipping path.
 * `test/nurbs/branchPointEnumeration.probe.test.ts` has the case: two ends of
 * one march both report `degeneracy` at `(−r, 0, 0)` and only one solves —
 * at r = 0.3, 3 and 30 — and at r ≥ 3 the REFUSED end is 7× the closer of the
 * two. The refusal is this verifier, reached in 3–14 steps, far short of
 * `maxSteps`; raising the cap to 200 changes nothing.
 *
 * ⚠⚠ The other half of the old note was right, and is the reason the error
 * survived: disabling this check leaves `branchPoint.test.ts` and
 * `twoBranchPoints.test.ts` **green at 13 passed**. It was genuinely unpinned,
 * so "it never fires" and "nothing here would notice if it did" were
 * indistinguishable from inside the suite. The probe above is what tells them
 * apart, and it now fails when this is disabled.
 *
 * ⚠ That is the state this repository has spent a week calling dangerous: a
 * defence against a future regression that nothing has demonstrated can catch
 * anything. Handing it the impostor directly is what converts "survives its
 * mutant" into "kills what it exists to kill", and the impostor cost two wrong
 * formulations to find — it should not be spent only on the integration path.
 *
 * ⚠ `sqrt(EPSILON)`, because near a tangency the normal direction is
 * ill-conditioned: a position accurate to the last bit still leaves the normals
 * measurably apart. Both sides measured — true branch points 8e-17 to 1.4e-10,
 * the impostor 9.2e-1.
 *
 * ⚠⚠⚠ **AND `scale > 0` WAS THE WRONG GUARD, measured 2026-09-18.** It catches
 * an EXACTLY zero frame and nothing else. At a sphere's south pole one ULP off
 * the exact parameter — `u = 1 + 2.4e-12` — `|n₁|` is `3.1e-15`, which is pure
 * rounding noise pointing in an arbitrary direction, `scale > 0` holds, and the
 * reported `sin θ` is `3.4e-12` against a TRUE `sin θ` of **1**: the two
 * surfaces are PERPENDICULAR there and this returned `true`.
 * The fixture is a sphere of radius 5 against a cylinder of radius 2.5 through
 * its centre, at `(0,0,−5)`.
 *
 * The remedy is `frameOutranksAlignment` above, and it is one instrument rather
 * than a second guard: ask whether the FRAME or the ALIGNMENT is the degenerate
 * thing. At that pole `frameCollapse` is `6.3e-17` against `normalAlignment`
 * `3.4e-12` — the frame is five orders worse, so the alignment is a reading of
 * noise and the answer is no.
 *
 * ⚠⚠ **What this costs, stated rather than discovered later: a surface that is
 * genuinely tangent AT a pole or apex is now REFUSED rather than accepted.**
 * `c.step`'s corner sphere against the plane it fillets is exactly that case —
 * true `sin θ` is `4.0e-16` and the sphere's own frame there is `7.2e-16`. The
 * old code accepted it, by the luck of which way the noise pointed; the
 * perpendicular impostor above, which it also accepted, shows that luck is all it was. At a collapsed frame
 * the normal carries no information in either direction, so a refusal is the
 * honest answer and is preferred to a best-effort. Measured over the real
 * corpus: of the accepted points on the STEP
 * fixtures, the ones this changes are all at a pole or an apex.
 */
export function normalsAlignAt(
  s1: NurbsSurface,
  s2: NurbsSurface,
  u1: number,
  v1: number,
  u2: number,
  v2: number,
): boolean {
  const d = degeneracyAt(s1, s2, u1, v1, u2, v2);
  // ⚠ `NaN` — an exactly collapsed frame — fails this, which is what the old
  // `scale > 0` guard did and is still right.
  if (!(d.normalAlignment <= Math.sqrt(Number.EPSILON))) return false;
  return frameOutranksAlignment(d);
}

/** Solve a 4×4 system by Gaussian elimination with partial pivoting. */
function solve4(a: readonly (readonly number[])[], b: readonly number[]): number[] | null {
  const m = a.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < 4; c++) {
    let best = c;
    for (let r = c + 1; r < 4; r++) if (Math.abs(m[r][c]) > Math.abs(m[best][c])) best = r;
    if (!(Math.abs(m[best][c]) > 0)) return null;
    [m[c], m[best]] = [m[best], m[c]];
    for (let r = 0; r < 4; r++) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      for (let k = c; k < 5; k++) m[r][k] -= f * m[c][k];
    }
  }
  return [0, 1, 2, 3].map((i) => m[i][4] / m[i][i]);
}

/**
 * Solve for the branch point near a guess — where two surfaces meet **and**
 * their normals align.
 *
 * ⚠⚠ **This is what makes the join's tolerance question disappear rather than
 * get answered.** A marched curve stops short of a branch point by an amount
 * that is arbitrary within a bound — measured, uniformly spread across one
 * step, following neither model scale nor tolerance. Bridging that gap by
 * deciding two points are "the same point" needs a number that cannot be
 * chosen. Solving for the point instead means **both edges reference one
 * vertex by identity**, and there is no tolerance left to be wrong.
 *
 * The system is square: `S₁ − S₂ = 0` is three equations, and one more says the
 * normals are parallel. Four equations, four unknowns.
 *
 * ⚠⚠ **The fourth equation is a COMPONENT of `n₁ × n₂`, not its squared norm,
 * and the difference is four orders of accuracy.** `|n₁ × n₂|²` vanishes
 * quadratically at the branch point — a double root — so Newton converges
 * only linearly on it. Measured on the Steinmetz edge, from ends 3.3e-2 and
 * 2.0e-2 away:
 *
 *     |n₁ × n₂|²      54–60 iterations, converged to 9e-7
 *     one component    3 iterations, converged to 4e-16 and to 0 exactly
 *
 * ⚠ The component is chosen ONCE from the starting guess and held fixed.
 * Re-choosing it per iteration would make the system discontinuous, and Newton
 * on a discontinuous system is not Newton.
 */
export function branchPointNear(
  s1: NurbsSurface,
  s2: NurbsSurface,
  start: SurfaceCrossing,
  tol: Tolerance,
  maxSteps = 40,
): Result<BranchPoint> {
  const d1 = surfaceDomain(s1);
  const d2 = surfaceDomain(s2);
  const lo = [d1.u[0], d1.v[0], d2.u[0], d2.v[0]];
  const hi = [d1.u[1], d1.v[1], d2.u[1], d2.v[1]];
  const clamp = (p: number[]): number[] => p.map((x, i) => Math.min(hi[i], Math.max(lo[i], x)));

  let p = clamp([start.u1, start.v1, start.u2, start.v2]);

  /**
   * ⚠⚠ **The scalar is `n₁ × n₂` projected onto ITS OWN starting direction, not
   * onto a coordinate axis** — and getting that wrong produced a solver that
   * confidently returned points which were not branch points at all.
   *
   * `n₁ × n₂` is perpendicular to both normals, so when the normals are
   * independent it lies in a one-dimensional space: a single well-chosen scalar
   * does characterise it. A COORDINATE component is not that scalar. Measured
   * with one: a sphere cut by a plane, which has no branch point anywhere,
   * "converged" in 5 steps to a point genuinely on both surfaces — residual
   * 3e-15 — with the two normals **66° apart** (`sin θ = 0.917`). The chosen
   * component happened to vanish while the other two did not.
   *
   * Projecting onto the direction the cross product actually points in at the
   * start keeps the scalar meaningful, still vanishes linearly, and still
   * converges in a handful of steps.
   */
  const reference = ((): Vec3 | null => {
    const a = surfaceJetAt(s1, p[0], p[1]);
    const b = surfaceJetAt(s2, p[2], p[3]);
    const c = cross(cross(a.du, a.dv), cross(b.du, b.dv));
    const len = length(c);
    if (!(len > 0)) return null;
    return { x: c.x / len, y: c.y / len, z: c.z / len };
  })();
  if (reference === null) {
    // Already aligned at the guess: nothing to drive to zero, and the position
    // equations alone are three in four unknowns.
    return refuse("geometry.refuse.branchPointDegenerate", { steps: num(0) });
  }

  /** The residual: three coordinate differences and one alignment component. */
  const G = (q: readonly number[]): number[] => {
    const a = surfaceJetAt(s1, q[0], q[1]);
    const b = surfaceJetAt(s2, q[2], q[3]);
    const n1 = cross(a.du, a.dv);
    const n2 = cross(b.du, b.dv);
    const c = cross(n1, n2);
    // ⚠ RELATIVE: |n₁ × n₂| scales with |n₁||n₂|, so an absolute component
    // would make the fourth equation's weight depend on how the surfaces
    // happen to be parameterised.
    const scale = length(n1) * length(n2);
    if (!(scale > 0)) return [Number.NaN, Number.NaN, Number.NaN, Number.NaN];
    return [
      a.point.x - b.point.x,
      a.point.y - b.point.y,
      a.point.z - b.point.z,
      (c.x * reference.x + c.y * reference.y + c.z * reference.z) / scale,
    ];
  };

  let residual = Number.POSITIVE_INFINITY;
  for (let step = 0; step < maxSteps; step++) {
    const g = G(p);
    if (!g.every(Number.isFinite)) {
      return refuse("geometry.refuse.branchPointDegenerate", { steps: num(step) });
    }
    /**
     * ⚠⚠ **Two criteria in their OWN units, never summed.** The first version
     * took `hypot` of all four residual components — three distances in model
     * units and one dimensionless projection — and compared the total to the
     * modelling tolerance. That is the unstated-unit problem in miniature: at
     * `r = 0.3` the position terms are small, the mixed total reached 1e-12
     * while the normals were still measurably apart, and the solver stopped
     * short of the point it was converging on.
     *
     * The position part is a distance and belongs against the caller's
     * modelling tolerance. The alignment part is a sine and belongs against
     * machine epsilon — measured at the exact Steinmetz vertex, doubles give
     * `sin θ = 1.5e-16` at every radius from 0.3 to 30, so a few ULP is the
     * real floor and nothing looser is justified.
     */
    const gap = Math.hypot(g[0], g[1], g[2]);
    residual = Math.hypot(...g);
    if (gap <= tol.modelling && Math.abs(g[3]) <= Math.sqrt(Number.EPSILON)) {
      /**
       * ⚠⚠ **Verify the actual condition before returning it.** The scalar
       * above is one projection, and a projection vanishing is necessary but
       * not sufficient. Checking `|n₁ × n₂|` itself costs one cross product and
       * is what stands between a branch point and a plausible impostor — the
       * bug this replaced returned a point with its normals 66° apart.
       */
      const a2 = surfaceJetAt(s1, p[0], p[1]);
      const b2 = surfaceJetAt(s2, p[2], p[3]);
      const sinTheta =
        length(cross(cross(a2.du, a2.dv), cross(b2.du, b2.dv))) /
        Math.max(length(cross(a2.du, a2.dv)) * length(cross(b2.du, b2.dv)), Number.MIN_VALUE);
      /**
       * ⚠⚠ **`sqrt(EPSILON)`, and the reason is conditioning rather than
       * precision.** Near a tangency the normal direction is ill-conditioned:
       * a position accurate to the last bit still leaves the normals measurably
       * apart, because they are turning fastest exactly where they meet. So a
       * ULP-level bound on `sin θ` demands a position accuracy no arithmetic
       * can supply, and asking for it makes the solver fail on geometry it has
       * actually solved.
       *
       * Measured on the Steinmetz vertices, both sides of the decision:
       *
       *     true branch point, r = 0.3 … 30      8e-17 … 1.4e-10
       *     the impostor this check exists for   9.2e-1
       *
       * Six orders separate the worst true case from the bound and seven
       * separate the bound from the impostor, so nothing about the choice is
       * delicate. ⚠ An earlier `EPSILON × 64` passed at r = 0.3 and 3 and
       * failed at 30 — it was satisfiable by luck of scale, which is the shape
       * this repository has spent a week learning to distrust.
       */
      // ⚠ One implementation of the criterion, shared with the exported
      // predicate above, so the unit test and the solver cannot disagree.
      if (!normalsAlignAt(s1, s2, p[0], p[1], p[2], p[3])) {
        return refuse("geometry.refuse.branchPointNotFound", {
          steps: num(step),
          residual: num(sinTheta),
        });
      }
      const at = surfaceJetAt(s1, p[0], p[1]);
      return ok({
        point: at.point,
        u1: p[0],
        v1: p[1],
        u2: p[2],
        v2: p[3],
        residual,
        steps: step,
      });
    }

    // ⚠ A numeric Jacobian, stepped by `cbrt(EPSILON)` — the derived choice
    // already made elsewhere, balancing truncation against rounding.
    const J: number[][] = [[], [], [], []];
    for (let j = 0; j < 4; j++) {
      const h = Math.max(Math.abs(p[j]), 1) * Math.cbrt(Number.EPSILON);
      const q = clamp(p.map((x, i) => (i === j ? x + h : x)));
      const actual = q[j] - p[j];
      if (actual === 0) {
        return refuse("geometry.refuse.branchPointDegenerate", { steps: num(step) });
      }
      const g2 = G(q);
      if (!g2.every(Number.isFinite)) {
        return refuse("geometry.refuse.branchPointDegenerate", { steps: num(step) });
      }
      for (let i = 0; i < 4; i++) J[i][j] = (g2[i] - g[i]) / actual;
    }

    const dx = solve4(J, g);
    if (dx === null) {
      return refuse("geometry.refuse.branchPointDegenerate", { steps: num(step) });
    }
    p = clamp(p.map((x, i) => x - dx[i]));
  }

  return refuse("geometry.refuse.branchPointNotFound", {
    steps: num(maxSteps),
    residual: num(residual),
  });
}
