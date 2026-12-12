import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import {
  chamferBoxEdges, chamferConeEdges, chamferCrossSection, chamferCylinderEdges,
  chamferExtrusionEdges, chamferFaceWidth, chamferRevolutionEdges,
} from "../../src/fillet/chamfer";
import type { Axial, Radial } from "../../src/fillet/solid";
import { BOX_EDGES } from "../../src/fillet/edge";
import type { BoxEdgeId } from "../../src/fillet/edge";
import { filletBoxEdges, filletExtrusionEdges } from "../../src/fillet/edge";

const tol = () => {
  const r = tolerance(1e-9, 0.05);
  if (!r.ok) throw new Error(r.refusal.key);
  return r.value;
};
const box = (length: number, width: number, height: number) =>
  ({ kind: "box", length, width, height }) as const;

/**
 * ⚠⚠⚠ **A chamfer is a fillet with a PLANE instead of a rolling ball, and the
 * whole of its cost follows from that.**
 *
 * Same structure — per-edge term, then inclusion–exclusion over the vertices —
 * and rational constants where the fillet's are transcendental, because three
 * planes meet in a FACET where a ball leaves a sphere patch.
 */
describe("chamfering selected edges of a box", () => {
  describe("ARITHMETIC — the corner terms, derived", () => {
    /**
     * ⚠⚠⚠ **`TRIPLE_V` is TWO things, and the comment beside it said one.**
     *
     * A chamfer of several edges is **not** the union of their wedges. Over the
     * positive octant the three cuts are `x+y<d`, `x+t<d`, `y+t<d`; two overlap
     * in `d³/3` and **all three overlap in `d³/4`** — measured on a 900³ grid
     * and confirmed by hand. The constant the box uses is `d³/3`, and the
     * difference is a real corner FACET:
     *
     *     d³/3  =  d³/4 (set-theoretic triple)  +  d³/12 (the facet)
     *
     * **The number was always right; its stated reason was not**, which nothing
     * could fail on. Pinned here as the DECOMPOSITION rather than as the sum,
     * so a future generalisation to a non-right angle cannot quietly carry one
     * constant where two pieces of geometry live.
     *
     * ⚠ Asserted against `chamferBoxEdges`' own answers rather than
     * against the constant, so this is a claim about the SOLID and not about
     * the arithmetic agreeing with itself.
     */
    it("⚠⚠⚠ a chamfer removes the union PLUS d³/12 per trihedral vertex", () => {
      const along = (id: string, L: number, W: number, H: number) =>
        !id.includes("x") ? L : !id.includes("y") ? W : H;
      for (const [L, W, H, d, ids, label] of [
        [40, 30, 20, 3, ["+x+y", "+y+z", "+x+z"], "one full corner"],
        [40, 30, 20, 3, [...BOX_EDGES], "all twelve"],
        [20, 20, 20, 2, [...BOX_EDGES], "a cube at d=2"],
        [12, 9, 6, 1.25, [...BOX_EDGES], "12×9×6 at d=1.25"],
      ] as const) {
        const r = chamferBoxEdges({ kind: "box", length: L, width: W, height: H },
          ids as readonly BoxEdgeId[], d, tol());
        expect(r.ok, label).toBe(true);
        if (!r.ok) return;
        const removed = L * W * H - r.value.volume;

        const prisms = ids.reduce((sum, id) => sum + ((d * d) / 2) * along(id, L, W, H), 0);
        let pairs = 0;
        let triples = 0;
        for (const sx of "-+") for (const sy of "-+") for (const sz of "-+") {
          const k = [`${sx}x${sy}y`, `${sx}x${sz}z`, `${sy}y${sz}z`]
            .filter((e) => (ids as readonly string[]).includes(e)).length;
          pairs += (k * (k - 1)) / 2;
          if (k === 3) triples += 1;
        }
        // ⚠ The SET-THEORETIC union: pairs at d³/3, triples at d³/4.
        const union = prisms - pairs * (d ** 3 / 3) + triples * (d ** 3 / 4);
        expect(removed - union, `${label}: the facet, ${triples} trihedral vertices`)
          .toBeCloseTo(triples * (d ** 3 / 12), 9);
        // Non-vacuity: a selection with no trihedral vertex must show NO facet,
        // or the equality above would be satisfied by an empty correction.
        expect(triples, `${label} must have a trihedral vertex`).toBeGreaterThan(0);
      }
    });

    /**
     * ⚠⚠⚠ **The FILLET has the same defect, and this pins its decomposition
     * beside the chamfer's so the pair cannot drift apart.**
     *
     * `filletBoxEdges`' comment says the triple *"comes off again"*, which reads
     * as the set-theoretic triple intersection. It is not:
     *
     *     PAIR_V   = 5/3 − π/2   IS the pairwise overlap, exactly
     *     triple overlap         = 1 + √2 − 3π/4   ≈ 0.058019
     *     TRIPLE_V = 3 − 11π/12  ≈ 0.120207
     *     the corner             = 2 − √2 − π/6    ≈ 0.062188
     *
     * ⚠ The set triple owes nothing to this repository — it falls out of two
     * Steinmetz solids, the bicylinder `16/3` and the tricylinder `8(2 − √2)`,
     * one octant each. **That independence is what makes this a decomposition
     * rather than two names for one number.**
     */
    it("⚠⚠⚠ the FILLET's TRIPLE_V decomposes the same way, and its pair does not", () => {
      const S2 = Math.SQRT2;
      const PAIR_V = 5 / 3 - Math.PI / 2;
      const TRIPLE_V = 3 - (11 * Math.PI) / 12;
      const setTriple = 1 + S2 - (3 * Math.PI) / 4;
      const corner = 2 - S2 - Math.PI / 6;

      expect(setTriple + corner, "TRIPLE_V is the overlap plus a sphere-patch corner")
        .toBeCloseTo(TRIPLE_V, 12);
      // ⚠ The corner is not a rounding artefact: it is the LARGER half.
      expect(corner / TRIPLE_V, "the corner is more than half of the constant")
        .toBeGreaterThan(0.5);
      /**
       * ⚠⚠ **The PAIR is genuinely the overlap — the control that says the
       * defect is specific to the triple and not to the whole scheme.**
       *
       * Checked by QUADRATURE of the overlap integral rather than against a
       * literal. My first version of this line compared `PAIR_V` to a number I
       * had typed, got it wrong in the seventh digit, and would have been
       * asserting my own transcription either way.
       */
      let quad = 0;
      const M = 20000;
      for (let i = 0; i < M; i++) {
        const t = ((i + 0.5) * Math.PI) / (2 * M);
        quad += (1 - Math.cos(t)) ** 2 * Math.cos(t) * (Math.PI / (2 * M));
      }
      expect(quad, "the pairwise constant IS the pairwise overlap").toBeCloseTo(PAIR_V, 8);
      // ⚠ And the triple is NOT, by a margin no quadrature error could explain.
      expect(Math.abs(setTriple - TRIPLE_V), "and the triple is NOT")
        .toBeGreaterThan(0.06);
    });

    /**
     * ⚠⚠⚠ **AND SO DOES EVERY `TRIPLE_A`. The sweep Draft's PM asked for.**
     *
     * Two constants were correct with a wrong stated reason, the second
     * predicted from the first. The instruction was to assume they were not the
     * only two. **They were not — the AREA constants beside them have the same
     * defect, in both files**, and the mechanism is now visible rather than
     * coincidental: *the corner patch only exists where three edges meet, so
     * the TRIPLE is the only term that can absorb it. A pair never has one.*
     *
     * That is predictive, not descriptive. Any inclusion–exclusion corner scheme
     * for an operation that CREATES geometry at a vertex hides that geometry in
     * its triple, and the pair stays honest.
     *
     * The check is not circular: it runs the SHIPPED per-edge terms over one
     * corner cube, adds the SHIPPED corner correction, and asks where it lands.
     *
     *     fillet   →  π/2      the sphere octant a rolling ball leaves
     *     chamfer  →  √3/2     the equilateral facet of side d√2
     *
     * ⚠ Had `TRIPLE_A` been the set-theoretic triple, the same sum would land on
     * the TRICYLINDER octant `3(2 − √2)` and the bare three-plane corner
     * `3√2/4` instead. Those are the values the naming implies and the code does
     * not produce.
     */
    it("⚠⚠⚠ both TRIPLE_A constants are two things as well, and both PAIR_A are not", () => {
      const S2 = Math.SQRT2;
      const S3 = Math.sqrt(3);

      // The tricylinder's octant surface, INTEGRATED from its own inequalities
      // rather than transcribed. On u = cos t, v = sin t the other two cylinders
      // give w ≤ min(cos t, sin t), and the element on a unit cylinder is dt dw.
      let triOctant = 0;
      const M = 200000;
      for (let i = 0; i < M; i++) {
        const t = ((i + 0.5) * Math.PI) / (2 * M);
        triOctant += 3 * Math.min(Math.cos(t), Math.sin(t)) * (Math.PI / (2 * M));
      }
      expect(triOctant, "the tricylinder octant is 3(2 − √2)").toBeCloseTo(3 * (2 - S2), 9);

      // ── the FILLET, at r = 1 over one corner cube ──────────────────────────
      // Three flat faces contribute 3; each edge contributes (π/2 − 2) over its
      // length 1 inside the cube, and gives up one end notch (1 − π/4).
      const filletRunning = 3 + 3 * (Math.PI / 2 - 2) - 3 * (1 - Math.PI / 4);
      const PAIR_A_F = 5 - (3 * Math.PI) / 2;
      const TRIPLE_A_F = 9 - (11 * Math.PI) / 4;
      expect(filletRunning + (3 * PAIR_A_F - TRIPLE_A_F),
        "the shipped fillet corner lands on the SPHERE octant").toBeCloseTo(Math.PI / 2, 12);

      const setTripleF = 3 + 3 * S2 - (9 * Math.PI) / 4;
      expect(filletRunning + (3 * PAIR_A_F - setTripleF),
        "the set-theoretic triple would land on the TRICYLINDER octant").toBeCloseTo(triOctant, 8);
      expect(setTripleF + (3 * (2 - S2) - Math.PI / 2),
        "TRIPLE_A = set triple + the sphere patch").toBeCloseTo(TRIPLE_A_F, 12);

      // ── the CHAMFER, at d = 1 over one corner cube ─────────────────────────
      // Face width at a right angle is d√2, so each edge contributes (√2 − 2);
      // its end notch is d²·sin(π/2)/2 = ½ at this end.
      const chamferRunning = 3 + 3 * (S2 - 2) - 3 * 0.5;
      const PAIR_A_C = 2 - S2;
      const TRIPLE_A_C = (3 - S3) / 2;
      expect(chamferRunning + (3 * PAIR_A_C - TRIPLE_A_C),
        "the shipped chamfer corner lands on the EQUILATERAL facet √3/2").toBeCloseTo(S3 / 2, 12);

      const setTripleC = 1.5 - (3 * S2) / 4;
      expect(chamferRunning + (3 * PAIR_A_C - setTripleC),
        "the set-theoretic triple would land on the bare three-plane corner").toBeCloseTo((3 * S2) / 4, 12);
      expect(setTripleC + ((3 * S2) / 4 - S3 / 2),
        "TRIPLE_A = set triple + the facet's area").toBeCloseTo(TRIPLE_A_C, 12);

      // ⚠ The controls. Both PAIR_A are genuine, so the defect is in the triple
      // and not in the scheme — the same shape of control as PAIR_V's quadrature.
      // A two-edge corner has no trihedral patch, so its correction must land on
      // the BICYLINDER octant (fillet) and on the two bare planes (chamfer).
      const filletPairRunning = 3 + 2 * (Math.PI / 2 - 2) - 2 * (1 - Math.PI / 4);
      expect(filletPairRunning + PAIR_A_F,
        "PAIR_A IS the pairwise term: it lands on the bicylinder octant").toBeCloseTo(2, 12);
      const chamferPairRunning = 3 + 2 * (S2 - 2) - 2 * 0.5;
      expect(chamferPairRunning + PAIR_A_C,
        "PAIR_A IS the pairwise term: it lands on the two bare planes").toBeCloseTo(S2, 12);

      // ⚠ And the two triples are NOT their set-theoretic counterparts, by a
      // margin no quadrature error could explain.
      expect(Math.abs(TRIPLE_A_F - setTripleF), "fillet triple is not the overlap")
        .toBeGreaterThan(0.18);
      expect(Math.abs(TRIPLE_A_C - setTripleC), "chamfer triple is not the overlap")
        .toBeGreaterThan(0.19);
    });

    /**
     * ⚠⚠⚠ **THE CORNER FACET, DERIVED — and the right angle falls out of it.**
     *
     * `d³/12` and `√3/2` were found by measuring a box, and the θ-form of the
     * facet plane was found by FITTING a curve through measured values. Neither
     * says why. This is the construction, stated once, from the chamfer itself:
     *
     * > At a convex vertex `V`, every chamfer face has a corner nearest `V`. For
     * > an edge `e` at `V` and a face `F` adjacent to `e`, that corner is
     * > **`V + d·ê + d·m̂`**, where `m̂` is the in-face unit perpendicular to `e`.
     *
     * Three edges × two faces = six points. They coincide in pairs, leaving
     * **four**, and those four are the corner facet.
     *
     * ⚠⚠ **Nothing here mentions 90°, √2, √3 or `d³/12`.** The equilateral facet
     * of side `d√2` and area `√3/2` is a CONSEQUENCE, checked below — which is
     * the only reason checking it is worth anything. A θ-form built so the right
     * angle falls out by construction would agree for no reason at all.
     *
     * ⛔ **And the construction's own switch is at θ = 90° exactly**, where the
     * two cap points cross at `η = sin(θ/2) − cos(θ/2)` and the quadrilateral
     * degenerates to the triangle.
     */
    it("⚠⚠⚠ the corner facet is DERIVED, and d√2 falls out at the right angle", () => {
      /** the four corner points in the local frame (ξ along bisector, η, ζ up) */
      const facetCorners = (theta: number, d = 1) => {
        const u = Math.sin(theta / 2);
        const v = Math.cos(theta / 2);
        const e1: readonly number[] = [v, -u, 0];      // the two cap edges
        const e2: readonly number[] = [v, u, 0];
        const Z: readonly number[] = [0, 0, 1];        // the upright edge
        const m1: readonly number[] = [u, v, 0];       // into the cap, ⊥ e1
        const m2: readonly number[] = [u, -v, 0];      // into the cap, ⊥ e2
        const add = (a: readonly number[], b: readonly number[]) =>
          [d * a[0] + d * b[0], d * a[1] + d * b[1], d * a[2] + d * b[2]] as const;
        return {
          rim1side: add(e1, Z), rim1cap: add(e1, m1),
          rim2side: add(e2, Z), rim2cap: add(e2, m2),
          upright1: add(Z, e1), upright2: add(Z, e2),   // must duplicate the sides
        };
      };
      const dist = (a: readonly number[], b: readonly number[]) =>
        Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

      // ── the six points collapse to four, at every angle ────────────────────
      for (const deg of [95, 110, 120, 135, 150]) {
        const P = facetCorners((deg * Math.PI) / 180);
        expect(dist(P.upright1, P.rim1side), `${deg}°: upright/side1 duplicates rim1/side1`)
          .toBeLessThan(1e-15);
        expect(dist(P.upright2, P.rim2side), `${deg}°: upright/side2 duplicates rim2/side2`)
          .toBeLessThan(1e-15);
        // ── and the four are coplanar, which nothing forced them to be ───────
        const [A, B, C, D] = [P.rim1side, P.rim2side, P.rim1cap, P.rim2cap];
        const sub = (a: readonly number[], b: readonly number[]) =>
          [a[0] - b[0], a[1] - b[1], a[2] - b[2]] as const;
        const [p, q, r] = [sub(B, A), sub(C, A), sub(D, A)];
        const det =
          p[0] * (q[1] * r[2] - q[2] * r[1]) -
          p[1] * (q[0] * r[2] - q[2] * r[0]) +
          p[2] * (q[0] * r[1] - q[1] * r[0]);
        expect(Math.abs(det), `${deg}°: the four corners are coplanar`).toBeLessThan(1e-14);
      }

      // ── THE RIGHT ANGLE, as a consequence ─────────────────────────────────
      const P = facetCorners(Math.PI / 2);
      expect(dist(P.rim1cap, P.rim2cap), "at 90° the two cap points coincide — a TRIANGLE")
        .toBeLessThan(1e-15);
      const tri = [P.rim1side, P.rim2side, P.rim1cap];
      for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) {
        expect(dist(tri[i], tri[j]), "equilateral, of side d√2").toBeCloseTo(Math.SQRT2, 12);
      }
      const cross = (a: readonly number[], b: readonly number[]) =>
        [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]] as const;
      const s1 = [tri[1][0] - tri[0][0], tri[1][1] - tri[0][1], tri[1][2] - tri[0][2]] as const;
      const s2 = [tri[2][0] - tri[0][0], tri[2][1] - tri[0][1], tri[2][2] - tri[0][2]] as const;
      const area = 0.5 * Math.hypot(...cross(s1, s2));
      // ⚠ This is the SAME √3/2 the shipped TRIPLE_A lands on, reached from a
      // construction that never mentions it. The two agreeing is the finding.
      expect(area, "the facet's area is √3/2 — derived, not measured off a box")
        .toBeCloseTo(Math.sqrt(3) / 2, 12);

      // ── the construction's own boundary ───────────────────────────────────
      const eta = (deg: number) =>
        Math.sin((deg * Math.PI) / 360) - Math.cos((deg * Math.PI) / 360);
      expect(eta(90), "the quad degenerates at exactly 90°").toBeCloseTo(0, 15);
      expect(eta(89)).toBeLessThan(0);          // self-crossing below
      expect(eta(91)).toBeGreaterThan(0);       // valid above
    });

    /**
     * ⚠⚠⚠ **THE FILLET'S CORNER PATCH, DERIVED — `2 − √2 − π/6` falls out.**
     *
     * That constant was ARRIVED AT, by subtracting the Steinmetz set-triple from
     * the shipped `TRIPLE_V`. A number reached by subtracting one constant from
     * another is not explained by either. This derives it instead, and **never
     * mentions `TRIPLE_V`**:
     *
     * > Inside one corner cube, three fillet cylinders alone leave the
     * > TRICYLINDER octant. A rolling ball of the same radius leaves the BALL
     * > octant. The corner patch is what the ball takes and the cylinders do not.
     * >
     * >     patch  =  tricylinder octant  −  ball octant
     *
     * ⚠ Both terms are classical and external: the tricylinder is integrated
     * below from its own inequalities, and the ball octant is `π/6`. Neither
     * owes anything to this repository. **Only after they are computed is the
     * result compared with `TRIPLE_V − setTriple` — and that comparison could
     * have failed**, which is what makes it a check rather than a restatement.
     *
     * ⛔ It also says WHAT the patch is, which the subtraction never did: *a
     * rolling ball does not stop where the three cylinders stop.* That is the
     * fillet's version of the chamfer's corner facet, and the reason neither
     * `TRIPLE_V` nor `TRIPLE_A` is a single set-theoretic term.
     */
    it("⚠⚠⚠ the fillet's corner patch is a BALL against a TRICYLINDER, derived", () => {
      // ── the tricylinder octant volume, INTEGRATED from its inequalities ────
      // {u²+v²≤1, v²+w²≤1, u²+w²≤1}: for fixed (u,v) in the quarter disc,
      // w runs to √(1 − max(u,v)²).
      const M = 4000;
      let tricyl = 0;
      for (let i = 0; i < M; i++) {
        const v = (i + 0.5) / M;
        const uMax = Math.min(v, Math.sqrt(1 - v * v));       // the u ≤ v half
        tricyl += 2 * Math.sqrt(1 - v * v) * uMax * (1 / M);  // ×2 for u ≥ v
      }
      expect(tricyl, "the tricylinder octant is 2 − √2").toBeCloseTo(2 - Math.SQRT2, 6);

      const ball = Math.PI / 6;                                // ⅛ of (4/3)πr³
      const patch = tricyl - ball;

      // ── and only NOW is the shipped decomposition consulted ───────────────
      const TRIPLE_V = 3 - (11 * Math.PI) / 12;
      const setTriple = 1 + Math.SQRT2 - (3 * Math.PI) / 4;
      expect(patch, "the derived patch IS TRIPLE_V minus the set-theoretic triple")
        .toBeCloseTo(TRIPLE_V - setTriple, 6);
      expect(patch, "and in closed form it is 2 − √2 − π/6")
        .toBeCloseTo(2 - Math.SQRT2 - Math.PI / 6, 6);

      // ⚠ Non-vacuity: the patch is not a rounding artefact of the integration.
      // It is 6.2% of the corner cube and larger than half of TRIPLE_V itself.
      expect(patch, "the patch is a real volume, not a residual").toBeGreaterThan(0.06);
      expect(patch / TRIPLE_V, "and it is the LARGER half of TRIPLE_V").toBeGreaterThan(0.5);

      /**
       * ⚠⚠ **The general-θ centre, stated so the box stops being the only case.**
       *
       * A constant-radius rolling ball at a prism vertex rests tangent to both
       * side faces and the cap, so its centre is `r` above the cap and
       * `r/sin(θ/2)` along the inward bisector — the same `1/sin(θ/2)` that
       * places the CHAMFER's `Q0`. At θ = 90° that is `(r√2, 0, r)`, and the
       * patch above is the θ = 90° case of it.
       */
      const centreXi = (theta: number, r = 1) => r / Math.sin(theta / 2);
      expect(centreXi(Math.PI / 2), "at 90° the ball centre sits at r√2 along the bisector")
        .toBeCloseTo(Math.SQRT2, 12);
      // the centre is equidistant from both side faces and the cap, by construction
      for (const deg of [70, 90, 120, 150]) {
        const th = (deg * Math.PI) / 180;
        const xi = centreXi(th);
        const distToSide = xi * Math.sin(th / 2);   // ⊥ distance to either side face
        expect(distToSide, `${deg}°: the ball is tangent to both side faces`)
          .toBeCloseTo(1, 12);
      }
    });

    /**
     * ⚠⚠⚠ **The corner facet's own AREA, from the same four points as its volume.**
     *
     * `Q1 = (v,−u,1)`, `Q2 = (v,u,1)`, `A = (u+v, u−v, 0)`, `B = (u+v, −(u−v), 0)`.
     * `Q1Q2` and `AB` both run along `η`, so the facet is a **trapezoid**:
     *
     *     parallel sides        2u   and   2(u − v)
     *     in-plane separation   √(u² + 1)      (Δξ = u, Δζ = −1)
     *     F_A(θ) = (2u − v)·√(u² + 1)
     *
     * ⚠ Nothing in that derivation mentions 90°, √2 or √3. At the right angle
     * the short side `2(u−v)` vanishes, the trapezoid degenerates to the
     * equilateral triangle, and `F_A` returns **√3/2** — a consequence, checked
     * below, not an input.
     */
    it("⚠⚠⚠ the facet's AREA is a trapezoid, and √3/2 falls out at the right angle", () => {
      const F = (theta: number, d = 1) => {
        const u = Math.sin(theta / 2);
        const v = Math.cos(theta / 2);
        return d * d * (2 * u - v) * Math.sqrt(u * u + 1);
      };
      // ── the right angle, as a consequence ─────────────────────────────────
      const u90 = Math.sin(Math.PI / 4);
      const v90 = Math.cos(Math.PI / 4);
      expect(u90 - v90, "at 90° the trapezoid's short side vanishes").toBeCloseTo(0, 15);
      expect(F(Math.PI / 2), "so the facet is the equilateral triangle, area √3/2")
        .toBeCloseTo(Math.sqrt(3) / 2, 12);

      // ── it scales as d², like every other area term here ──────────────────
      for (const deg of [100, 120, 150]) {
        const th = (deg * Math.PI) / 180;
        expect(F(th, 2.5) / F(th, 1), `${deg}°: F_A scales as d²`).toBeCloseTo(6.25, 12);
      }
      // ── and it grows with θ: a flatter corner has a wider facet ───────────
      const seq = [95, 110, 125, 140, 155].map((deg) => F((deg * Math.PI) / 180));
      for (let i = 1; i < seq.length; i++) {
        expect(seq[i], "the facet widens as the corner flattens").toBeGreaterThan(seq[i - 1]);
      }
    });

    /**
     * ⚠⚠⚠ **The corner AREA correction, derived face by face — the other half of
     * the lift.** Six pieces, and **not one of them mentions 90°**:
     *
     * 1. `+2`  — the upright takes a `d`-wide VERTICAL strip from each adjacent
     *    side face and the rim takes a `d`-wide HORIZONTAL one. In a prism those
     *    are perpendicular inside a side face, so they overlap in a `d×d` square
     *    that both terms remove. Two adjacent side faces per vertex.
     * 2. `+sinθ/2` — the upright removes the cap's corner triangle `½d²sinθ`, and
     *    every point of it is already inside the rim's `d`-band (its greatest
     *    distance to the nearer side face is `d·sinθ/2 < d`). Removed twice.
     * 3. `−2u` — on the plane `ξ = v` the binding lower bound is the FACET at
     *    `ζ = d`, not either rim, so the upright's chamfer face is cut flat.
     * 4. `−(u−v)(u+v−1/u)` — the facet cuts the cap along `AB` at `ξ = u+v`,
     *    past the offset corner `Q0` at `1/u`. A triangle, apex `Q0`, base `AB`.
     * 5. `−D4` — a rim strip's area is `√2 ×` its projection on the cap, and in
     *    `(a,b)` the facet projects to `a·cosθ + b ≥ sinθ`. Against the rim-only
     *    miter `b ≥ a` that is `√2/sinθ · ∫₀¹ [sinθ − a(1+cosθ)] da`.
     * 6. `+F_A` — the facet's own area.
     *
     * ⚠ At θ = 90° the sum is **exactly `2·PAIR_A − TRIPLE_A`**, the value
     * `chamferBoxEdges` already adds at a trihedral corner — checked below
     * against the shipped constants rather than against a number I typed.
     */
    it("⚠⚠⚠ the corner AREA correction is derived, and the box's value falls out", () => {
      const correction = (theta: number) => {
        const u = Math.sin(theta / 2);
        const v = Math.cos(theta / 2);
        const m = Math.sin(theta);
        const c = Math.cos(theta);
        const aStar = Math.abs(1 + c) > 1e-14 ? m / (1 + c) : Infinity;
        const hi = Math.min(1, aStar);
        const D4 = ((2 * Math.SQRT2) / m) * (m * hi - ((1 + c) * hi * hi) / 2);
        const FA = (2 * u - v) * Math.sqrt(u * u + 1);
        return 2 + m / 2 - 2 * u - (u - v) * (u + v - 1 / u) - D4 + FA;
      };

      // ── the right angle, against the SHIPPED constants ─────────────────────
      const PAIR_A = 2 - Math.SQRT2;
      const TRIPLE_A = (3 - Math.sqrt(3)) / 2;
      expect(correction(Math.PI / 2), "at 90° the derivation gives 2·PAIR_A − TRIPLE_A")
        .toBeCloseTo(2 * PAIR_A - TRIPLE_A, 12);

      // ── and it must vanish as the corner flattens ─────────────────────────
      // A correction to a CORNER cannot survive the corner going away. This is
      // the argument that caught a wrong face-width before any oracle did.
      const seq = [95, 110, 125, 140, 155, 170, 179].map((deg) =>
        correction((deg * Math.PI) / 180));
      for (let i = 1; i < seq.length; i++) {
        expect(seq[i], "the correction shrinks as the corner flattens")
          .toBeLessThan(seq[i - 1]);
      }
      expect(seq[seq.length - 1], "and goes to zero at a straight join")
        .toBeLessThan(1e-3);
      expect(seq[seq.length - 1], "from above — it never changes sign")
        .toBeGreaterThan(0);

      // ⚠ Non-vacuity: the correction is not negligible where corners are sharp.
      expect(correction((95 * Math.PI) / 180), "a sharp corner's correction is real")
        .toBeGreaterThan(0.4);
    });

    /**
     * ⚠⚠⚠ **The area correction in the TRIANGLE regime — and it is the same
     * construction, which is why 90° has to agree from both sides.**
     *
     * With the facet the plane through `Q0, Q1, Q2` (keeping `ξ + n·ζ ≥ 1/u`,
     * `n = 1/u − v`), four of the six pieces move and two do not:
     *
     * | piece | quad | triangle |
     * |---|---|---|
     * | side faces | `+2` | `+2` |
     * | cap triangle | `+sinθ/2` | `+sinθ/2` |
     * | upright face | `−2u` | `−2u` |
     * | cap past `Q0` | `−(u−v)(u+v−1/u)` | **`0`** |
     * | rim faces | `−D4(θ)` | **`−√2`** |
     * | facet | `(2u−v)√(u²+1)` | **`u·√((1/u−v)²+1)`** |
     *
     * ⚠ The upright piece staying `−2u` is **not luck**: `Q1` and `Q2` lie on the
     * facet in BOTH regimes and both sit at `ζ = d`, so the binding lower bound
     * on the plane `ξ = v` is `ζ ≥ d` either way.
     *
     * ⛔ The rim piece comes out **`√2` independent of θ**. On `a + ζ = 1` the
     * triangle facet becomes `b ≥ sinθ + a(1 − sinθ)`, whose excess over the
     * rim-only miter `b ≥ a` is exactly `sinθ(1 − a)` — and the `sinθ` cancels
     * against the projection's `√2/sinθ`.
     */
    it("⚠⚠⚠ the triangle regime's area correction, and both regimes meet at 90°", () => {
      const quad = (theta: number) => {
        const u = Math.sin(theta / 2), v = Math.cos(theta / 2);
        const m = Math.sin(theta), c = Math.cos(theta);
        const hi = Math.min(1, Math.abs(1 + c) > 1e-14 ? m / (1 + c) : Infinity);
        const D4 = ((2 * Math.SQRT2) / m) * (m * hi - ((1 + c) * hi * hi) / 2);
        return 2 + m / 2 - 2 * u - (u - v) * (u + v - 1 / u) - D4
          + (2 * u - v) * Math.sqrt(u * u + 1);
      };
      const triangle = (theta: number) => {
        const u = Math.sin(theta / 2), v = Math.cos(theta / 2), m = Math.sin(theta);
        return 2 + m / 2 - 2 * u - Math.SQRT2 + u * Math.sqrt((1 / u - v) ** 2 + 1);
      };

      // ⚠ The two are DIFFERENT formulas and must agree at exactly one angle.
      expect(triangle(Math.PI / 2), "both regimes give the same corner at 90°")
        .toBeCloseTo(quad(Math.PI / 2), 12);
      const PAIR_A = 2 - Math.SQRT2;
      const TRIPLE_A = (3 - Math.sqrt(3)) / 2;
      expect(triangle(Math.PI / 2), "and it is the box's own 2·PAIR_A − TRIPLE_A")
        .toBeCloseTo(2 * PAIR_A - TRIPLE_A, 12);
      // ── and they must DISAGREE everywhere else, or the split is fiction ────
      for (const deg of [70, 108, 120, 150]) {
        const th = (deg * Math.PI) / 180;
        expect(Math.abs(triangle(th) - quad(th)), `${deg}°: the regimes differ`)
          .toBeGreaterThan(1e-3);
      }

      // ⛔ The triangle regime stays well defined at sharp corners.
      for (const deg of [40, 55.7, 59, 69]) {
        const val = triangle((deg * Math.PI) / 180);
        expect(Number.isFinite(val), `${deg}° is still well defined`).toBe(true);
        expect(val, `${deg}° gives a real correction`).toBeGreaterThan(0);
      }
      // a sharper corner needs a bigger correction, in both regimes
      expect(triangle((60 * Math.PI) / 180))
        .toBeGreaterThan(triangle((120 * Math.PI) / 180));
    });

    it("⚠ two parallel edges share no vertex, so there is no facet at all", () => {
      const d = 3;
      const r = chamferBoxEdges({ kind: "box", length: 12, width: 9, height: 6 },
        ["+x+y", "-x-y"], d, tol());
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const removed = 12 * 9 * 6 - r.value.volume;
      // Two disjoint prisms along the height: no pair, no triple, no facet.
      expect(removed).toBeCloseTo(2 * ((d * d) / 2) * 6, 9);
    });
  });

  /**
   * ⚠⚠ **The general form, checked at the one angle the box can show.**
   *
   * `chamferBoxEdges` calls these with `ψ = π/2` rather than writing `d²/2` and
   * `d√2` inline, so an extrusion or a pyramid reuses the derivation instead of
   * repeating it. The identity below is what says the general form is right
   * where it can be checked at all.
   */
  it("⚠ the general dihedral form reduces to the box's numbers at a right angle", () => {
    const d = 3;
    expect(chamferCrossSection(d, Math.PI / 2)).toBeCloseTo((d * d) / 2, 15);
    // ⚠ 14 digits, not 15: `2d·sin(π/4)` and `d√2` are the same number by one
    // route and differ by ONE ULP by another. Asserting bit-equality between
    // two spellings of √2 is asserting an accident of the library.
    expect(chamferFaceWidth(d, Math.PI / 2)).toBeCloseTo(d * Math.SQRT2, 14);
    /**
     * ⚠ And at a straight angle a chamfer removes nothing: there is no edge.
     * Asserted as a MAGNITUDE rather than as closeness to zero, because
     * `Math.sin(Math.PI)` is 1.22e-16 and not 0 — the residue is the library's
     * π, not the formula's.
     */
    expect(Math.abs(chamferCrossSection(d, Math.PI))).toBeLessThan(1e-14);
  });

  /**
   * ⚠⚠⚠ **A chamfer removes MORE than a fillet of the same size, always.**
   *
   * Both cut the same setback into each face; the fillet then puts back a
   * quarter-disc where the chamfer puts back a triangle, and a quarter-disc of
   * radius `r` is larger than the triangle inside it — `π/4` against `1/2`.
   * **So this ordering is a property of the geometry rather than of either
   * implementation, and it holds for every selection.**
   *
   * ⚠ It is the cheapest possible cross-check between two derivations that
   * share no constants, and it would catch a sign error in either.
   */
  it("⚠⚠ removes strictly more material than the fillet of the same size", () => {
    for (const edges of [
      ["+x+y"], ["+x+y", "+y+z"], ["+x+y", "+y+z", "+x+z"],
      [...BOX_EDGES],
    ] as BoxEdgeId[][]) {
      const b = box(40, 30, 20);
      const ch = chamferBoxEdges(b, edges, 3, tol());
      const fi = filletBoxEdges(b, edges, 3, tol());
      expect(ch.ok && fi.ok).toBe(true);
      if (!ch.ok || !fi.ok) return;
      expect(ch.value.volume, `${edges.length} edges`).toBeLessThan(fi.value.volume);
      // ⚠ And by the ratio the geometry predicts, on the per-edge term: the
      // fillet keeps (1 − π/4)r² and the chamfer keeps d²/2 of each corner.
      if (edges.length === 1) {
        const removedCh = 24000 - ch.value.volume;
        const removedFi = 24000 - fi.value.volume;
        expect(removedCh / removedFi).toBeCloseTo(0.5 / (1 - Math.PI / 4), 9);
      }
    }
  });

  describe("⛔ what it refuses", () => {
    it("a distance that is not positive", () => {
      const r = chamferBoxEdges(box(10, 10, 10), ["+x+y"], 0, tol());
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.refusal.key).toBe("geometry.refuse.filletRadiusNotPositive");
    });

    it("no edge named at all", () => {
      const r = chamferBoxEdges(box(10, 10, 10), [], 2, tol());
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.refusal.key).toBe("geometry.refuse.filletEdgeNotSelected");
    });

    it("⚠ a setback wider than half a face it has to sit on", () => {
      const r = chamferBoxEdges(box(30, 2, 30), ["+x+y"], 5, tol());
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.refusal.key).toBe("geometry.refuse.filletRadiusTooLarge");
    });
  });
});

/**
 * ⚠⚠⚠ **REVOLVED RIMS — where "cross-section × edge length" stops being right.**
 *
 * A prism's chamfer is a cross-section swept along a straight edge. Revolve that
 * edge and the material near the axis sweeps LESS volume than the material far
 * from it, so the answer needs the triangle's CENTROID rather than its length:
 * Pappus, not multiplication. The gap is `−πd³/3` on a cylinder — 4% at
 * `R = 10, d = 2`, which is small enough to read as a meshing artefact and is
 * not one.
 */
describe("⚠⚠ chamfering a revolved rim — Pappus, not a prism", () => {
  const cyl = (radius: number, height: number) => ({ kind: "cylinder", radius, height }) as const;
  const cone = (radius: number, topRadius: number, height: number) =>
    ({ kind: "cone", radius, topRadius, height }) as const;

  /**
   * ⚠⚠ **A closed form written down by hand.**
   *
   * `edge.test.ts`'s label is deliberate and kept here — arithmetic that can be
   * derived on paper asserts without any other implementation at all, so the
   * closed form cannot rot into "the values we have always had".
   *
   *     removed = π·d²·(R − d/3)
   *
   * from `∫` of the frustum the chamfer leaves: `πR²d` less
   * `(πd/3)(R² + R(R−d) + (R−d)²)`.
   */
  it("⚠⚠ the cylinder's removed volume is π·d²·(R − d/3), derived not measured", () => {
    for (const [R, H, d] of [[10, 25, 2], [3, 40, 1], [7.5, 12, 2.5]] as const) {
      const r = chamferCylinderEdges(cyl(R, H), ["+z"], d, tol());
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const removed = Math.PI * R * R * H - r.value.volume;
      expect(removed, `R=${R} d=${d}`).toBeCloseTo(Math.PI * d * d * (R - d / 3), 10);
    }
  });

  /**
   * ⚠⚠⚠ **The mistake this whole helper exists to prevent, asserted as a
   * DIFFERENCE rather than described in a comment.**
   *
   * Treating a rim as a prism gives `½d²·2πR = πRd²`. It is wrong, it is wrong
   * in a direction that looks like slack tolerance, and at `R = 10, d = 4.5` it
   * is 15% out. Pinning the gap means a future edit that reverts to the prism
   * form fails here with the number, not merely somewhere.
   */
  it("⚠⚠ the prism answer is wrong by exactly π·d³/3, which is not rounding", () => {
    for (const [R, d] of [[10, 2], [10, 4.5], [3, 1]] as const) {
      const r = chamferCylinderEdges(cyl(R, 40), ["+z"], d, tol());
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const removed = Math.PI * R * R * 40 - r.value.volume;
      const prism = chamferCrossSection(d, Math.PI / 2) * 2 * Math.PI * R;
      expect(prism - removed, `R=${R} d=${d}`).toBeCloseTo((Math.PI * d ** 3) / 3, 10);
      // Non-vacuity: the gap must be big enough that no plausible tolerance
      // hides it. 4% at d=2; 15% at d=4.5.
      expect(Math.abs(prism / removed - 1)).toBeGreaterThan(0.03);
    }
  });

  /**
   * ⚠⚠ **A cone's two rims are NOT mirror images**, and a formula that treated
   * them alike would pass every cylinder case above. Measured at
   * `R₀=10, R₁=6, H=20, d=2`: 113.397 removed at the bottom, 67.330 at the top.
   */
  it("⚠⚠⚠ the acute and obtuse rims of one cone differ by 40%", () => {
    const c = cone(10, 6, 20);
    const V0 = ((Math.PI * 20) / 3) * (100 + 60 + 36);
    const lo = chamferConeEdges(c, ["-z"], 2, tol());
    const hi = chamferConeEdges(c, ["+z"], 2, tol());
    expect(lo.ok && hi.ok).toBe(true);
    if (!lo.ok || !hi.ok) return;
    const removedLo = V0 - lo.value.volume;
    const removedHi = V0 - hi.value.volume;
    // ⚠ Stated as a ratio, so the assertion survives a change of dimensions
    // and still says the thing it is here to say.
    expect(removedLo / removedHi).toBeGreaterThan(1.4);
  });

  /**
   * ⚠ A cylinder IS a cone with equal radii, and the two paths must agree —
   * a limit that owes nothing to either derivation.
   */
  it("⚠⚠ a cone with equal radii agrees with the cylinder, to the last bit", () => {
    for (const [R, H, d] of [[10, 25, 2], [4, 8, 1.5]] as const) {
      for (const rims of [["-z"], ["+z"], ["-z", "+z"]] as const) {
        const a = chamferCylinderEdges(cyl(R, H), rims, d, tol());
        const b = chamferConeEdges(cone(R, R, H), rims, d, tol());
        expect(a.ok && b.ok).toBe(true);
        if (!a.ok || !b.ok) return;
        expect(b.value.volume, `volume R=${R} ${rims}`).toBeCloseTo(a.value.volume, 9);
        expect(b.value.area, `area R=${R} ${rims}`).toBeCloseTo(a.value.area, 9);
      }
    }
  });

  describe("⛔ what a revolved chamfer refuses", () => {
    it("a setback wider than the cap it sits on", () => {
      const r = chamferCylinderEdges(cyl(5, 20), ["+z"], 6, tol());
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.filletRadiusTooLarge");
    });

    it("⚠ two rims eating past each other down a short cylinder", () => {
      const r = chamferCylinderEdges(cyl(20, 5), ["-z", "+z"], 3, tol());
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.filletWouldSelfIntersect");
      // ⚠⚠ And the WITNESS matters: one rim alone at the same setback must be
      // accepted, or this test would pass with the gate permanently shut.
      const one = chamferCylinderEdges(cyl(20, 5), ["+z"], 3, tol());
      expect(one.ok, "one rim at the same setback must still be allowed").toBe(true);
    });

    it("⚠⚠ the apex of a cone is not an edge — a different answer from 'too large'", () => {
      const r = chamferConeEdges(cone(10, 0, 20), ["+z"], 1, tol());
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.filletApexIsNotAnEdge");
      // The BOTTOM rim of the same cone is perfectly chamferable.
      expect(chamferConeEdges(cone(10, 0, 20), ["-z"], 1, tol()).ok).toBe(true);
    });

    it("no rim named at all", () => {
      const r = chamferCylinderEdges(cyl(10, 20), [], 1, tol());
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.filletEdgeNotSelected");
    });

    it("a distance that is not positive", () => {
      for (const d of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
        const r = chamferConeEdges(cone(10, 6, 20), ["-z"], d, tol());
        expect(r.ok, `d=${d}`).toBe(false);
        if (r.ok) return;
        expect(r.refusal.key).toBe("geometry.refuse.filletRadiusNotPositive");
      }
    });
  });
});

/**
 * ⚠⚠ **A revolved PROFILE — one family of edges, and no inclusion–exclusion at
 * all.**
 *
 * `filletRevolutionEdges` states the property this rests on: *"a revolution has
 * no ends in the swept direction, so every term carries the same 2πρ̄ Pappus
 * factor"* — no vertex blends, no end caps, so the corners simply add.
 */
describe("⚠⚠ chamfering the corners of a revolved profile", () => {
  const pt = (rho: number, z: number) => ({ rho: rho as Radial, z: z as Axial });
  const revolution = (section: readonly { rho: Radial; z: Axial }[]) =>
    ({ kind: "revolution", section }) as const;

  /**
   * ⚠ A shape that is NEITHER a cylinder nor a cone. A stepped profile has an
   * interior corner the primitives have no analogue for.
   */
  it("⚠⚠ a STEPPED profile — corners the two primitive families do not have", () => {
    // A spool: wide base, narrow waist, wide top. Corner 2 is the outer top of
    // the base flange, corner 5 the outer bottom of the upper flange.
    const body = revolution([
      pt(0, 0), pt(10, 0), pt(10, 3), pt(4, 3), pt(4, 12), pt(10, 12), pt(10, 15), pt(0, 15),
    ]);
    const r = chamferRevolutionEdges(body, ["r1", "r2"], 1, tol());
    expect(r.ok, r.ok ? "" : r.refusal.key).toBe(true);
    if (!r.ok) return;
    // ⚠ Non-vacuity, and it is the check that matters here: chamfering two
    // corners must have MOVED something. A refusal-shaped pass would satisfy
    // every assertion above it.
    const plain = chamferRevolutionEdges(body, ["r1"], 1e-12, tol());
    expect(plain.ok).toBe(true);
    if (!plain.ok) return;
    expect(r.value.volume).toBeLessThan(plain.value.volume);
    // Corner 1 is a right angle at ρ=10, so it removes π·d²·(R − d/3) exactly —
    // the cylinder's closed form, reached through the profile path.
    const one = chamferRevolutionEdges(body, ["r1"], 1, tol());
    expect(one.ok).toBe(true);
    if (!one.ok) return;
    expect(plain.value.volume - one.value.volume).toBeCloseTo(Math.PI * 1 * (10 - 1 / 3), 8);
  });

  it("⚠⚠ a CONCAVE corner is refused, not answered with a negative volume", () => {
    // The waist corners of the spool above are concave: r3 and r4.
    const body = revolution([
      pt(0, 0), pt(10, 0), pt(10, 3), pt(4, 3), pt(4, 12), pt(10, 12), pt(10, 15), pt(0, 15),
    ]);
    const r = chamferRevolutionEdges(body, ["r3"], 1, tol());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.key).toBe("geometry.refuse.filletConcaveEdgeUnsupported");
    // ⚠ The WITNESS: a convex corner on the same body must be accepted, or this
    // would pass with the gate permanently shut.
    expect(chamferRevolutionEdges(body, ["r1"], 1, tol()).ok).toBe(true);
  });

  it("⚠ a corner ON the axis sweeps a point, not an edge", () => {
    const cone = revolution([pt(0, 0), pt(10, 0), pt(0, 20)]);
    const r = chamferRevolutionEdges(cone, ["r2"], 1, tol());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.key).toBe("geometry.refuse.filletApexIsNotAnEdge");
    expect(chamferRevolutionEdges(cone, ["r1"], 1, tol()).ok).toBe(true);
  });

  it("⚠ two chamfers eating past each other along one profile segment", () => {
    // The segment from (5,0) to (5,3) is 3 long; 2 + 2 does not fit.
    const body = revolution([pt(0, 0), pt(5, 0), pt(5, 3), pt(0, 3)]);
    const r = chamferRevolutionEdges(body, ["r1", "r2"], 2, tol());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.key).toBe("geometry.refuse.filletWouldSelfIntersect");
    expect(chamferRevolutionEdges(body, ["r1"], 2, tol()).ok).toBe(true);
  });
});

/**
 * ⚠⚠ **An extrusion's UPRIGHT edges — the box's per-edge term at an angle that
 * is not 90°, and the rims refused.**
 *
 * Every box case in this file has `sin θ = 1` and `sin(θ/2) = √½`, so both terms
 * carrying θ are constants there: **a formula with the right angle hard-coded
 * passes every box case.** Profiles at other angles are what separate them.
 */
describe("⚠⚠ chamfering an extrusion's upright edges", () => {
  const extrusion = (loop: readonly { x: number; y: number }[], height: number) =>
    ({ kind: "extrusion", loop, height }) as const;

  it("⚠⚠ a square prism IS the box, to the last bit", () => {
    const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
    const a = chamferExtrusionEdges(extrusion(square, 7), ["v0", "v1", "v2", "v3"], 0.9, tol());
    const b = chamferBoxEdges(
      { kind: "box", length: 10, width: 10, height: 7 },
      ["-x-y", "+x-y", "+x+y", "-x+y"], 0.9, tol(),
    );
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.value.volume).toBeCloseTo(b.value.volume, 10);
    expect(a.value.area).toBeCloseTo(b.value.area, 10);
  });

  describe("⛔ what it refuses", () => {
    const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];

    /**
     * ⚠⚠⚠ **NO LONGER REFUSED.** This pairing was the last thing between this
     * kernel and a whole-solid chamfer, and the comment that guarded it named
     * the blocker exactly: *"a rim and an upright meet at a corner, and what
     * happens there is a third shape neither derivation covers."*
     *
     * That third shape is the corner facet. Derived — `CORNER_REGIME_LIMIT` —
     * so the pairing computes instead.
     */
    it("⚠⚠⚠ a rim and an upright together now COMPUTES, and agrees with the box", () => {
      const mixed = chamferExtrusionEdges(extrusion(square, 6), ["+z", "v0"], 1, tol());
      expect(mixed.ok, "the pairing that used to refuse").toBe(true);
      if (!mixed.ok) return;

      /**
       * ⚠⚠ **The check that matters: a square prism with EVERY edge chamfered
       * must equal the box with all twelve.** `chamferBoxEdges` was written from
       * a different derivation, so this compares the new corner terms against
       * numbers reached by another route.
       */
      const all = chamferExtrusionEdges(
        extrusion(square, 7), ["+z", "-z", "v0", "v1", "v2", "v3"], 0.9, tol(),
      );
      const box = chamferBoxEdges(
        { kind: "box", length: 10, width: 10, height: 7 },
        ["-x-y", "+x-y", "+x+y", "-x+y",
         "-x-z", "+x-z", "-y-z", "+y-z",
         "-x+z", "+x+z", "-y+z", "+y+z"], 0.9, tol(),
      );
      expect(all.ok && box.ok, "both build").toBe(true);
      if (!all.ok || !box.ok) return;
      expect(all.value.volume, "volume agrees with the box")
        .toBeCloseTo(box.value.volume, 10);
      expect(all.value.area, "and so does area").toBeCloseTo(box.value.area, 10);

      // ⚠ The witness: each family alone still works, and the corner term does
      // NOT fire for them — a correction that applied unconditionally would
      // break these two and pass the comparison above.
      const rimOnly = chamferExtrusionEdges(extrusion(square, 6), ["+z"], 1, tol());
      const upOnly = chamferExtrusionEdges(extrusion(square, 6), ["v0"], 1, tol());
      expect(rimOnly.ok && upOnly.ok).toBe(true);
      if (!rimOnly.ok || !upOnly.ok) return;
      // and the mixed answer is not merely the sum of the two, which is the
      // whole reason a corner term exists
      const base = 10 * 10 * 6;
      const sum = base - ((base - rimOnly.value.volume) + (base - upOnly.value.volume));
      expect(Math.abs(mixed.value.volume - sum), "the corner is a real term")
        .toBeGreaterThan(1e-6);
    });

    /**
     * ⛔ **The FILLET still refuses the same pairing, and lifting one does not
     * license lifting the other.** A rolling ball leaves a sphere patch where a
     * chamfer leaves a plane; that corner is derived only at the right angle,
     * where it is `2 − √2 − π/6`.
     */
    /**
     * ⚠⚠⚠ **`CORNER_REGIME_LIMIT` is PROVISIONAL, so a test has to be able to
     * see it.** Moving it to a different convention's threshold once left the
     * whole suite green — which is the good news (*"changing it switches
     * convention and nothing else moves"* is true) and the bad news, because a
     * constant no test can distinguish is one nobody notices going stale. **A
     * provisional value that announces itself in a comment and nowhere else
     * becomes a settled one by silence.**
     *
     * A pentagon's 108° sits just above a right angle: the derived limit puts
     * it in the QUAD regime, and a threshold placed above 108° would put it in
     * the TRIANGLE. So the corner term must match one and not the other.
     *
     * ⚠ The corner term is ISOLATED from three kernel calls rather than
     * transcribed — `mixed − rimOnly − uprightOnly + base` cancels every
     * per-edge term and leaves `Σ corner` exactly.
     */
    it("⚠⚠⚠ the regime constant is load-bearing — 108° lands in the QUAD branch", () => {
      const pent = [0, 1, 2, 3, 4].map((i) => {
        const a = Math.PI / 2 + (2 * Math.PI * i) / 5;
        return { x: 12 * Math.cos(a), y: 12 * Math.sin(a) };
      });
      const H = 9;
      const d = 0.8;
      const ups = ["v0", "v1", "v2", "v3", "v4"];
      const solid = { kind: "extrusion", loop: pent, height: H } as const;
      const mixed = chamferExtrusionEdges(solid, ["-z", ...ups], d, tol());
      const rimOnly = chamferExtrusionEdges(solid, ["-z"], d, tol());
      const upOnly = chamferExtrusionEdges(solid, ups, d, tol());
      expect(mixed.ok && rimOnly.ok && upOnly.ok).toBe(true);
      if (!mixed.ok || !rimOnly.ok || !upOnly.ok) return;

      const base = Math.abs(pent.reduce((acc, p, i) => {
        const q = pent[(i + 1) % pent.length];
        return acc + (p.x * q.y - q.x * p.y);
      }, 0)) / 2 * H;
      // every per-edge term cancels; what is left is Σ corner
      const perCorner =
        (mixed.value.volume - rimOnly.value.volume - upOnly.value.volume + base) /
        (5 * d ** 3);

      const theta = (108 * Math.PI) / 180;
      const u = Math.sin(theta / 2);
      const v = Math.cos(theta / 2);
      const m = Math.sin(theta);
      const facet = (quad: boolean) => {
        const al = quad ? u * u : 1 / u - v;
        const be = quad ? v * v : v;
        const K = quad ? u * u * m : (2 - m) * v;
        const star = (K - be * (2 - m)) / (al + be);
        const max = K / al;
        return (star ** 3 / 3 + ((2 - m) * star ** 2) / 2
          + ((K * (max ** 2 - star ** 2)) / 2 - (al * (max ** 3 - star ** 3)) / 3) / be)
          / (2 * m);
      };
      const corner = (quad: boolean) =>
        2 * ((m * (3 - m)) / 6) - (m * (2 - m)) / 4 - facet(quad);

      expect(perCorner, "108° is in the QUAD regime under the derived limit")
        .toBeCloseTo(corner(true), 10);
      // ⛔ and it is NOT the triangle answer, by a margin no rounding explains.
      // If this ever passes for BOTH, the two regimes have stopped differing and
      // CORNER_REGIME_LIMIT has become decorative.
      expect(Math.abs(corner(true) - corner(false)),
        "the two conventions genuinely disagree at 108°").toBeGreaterThan(1e-3);
      expect(Math.abs(perCorner - corner(false)),
        "and the kernel is not using the triangle branch").toBeGreaterThan(1e-3);

      // ⚠ And at 120° the two branches still differ, so the regime choice is
      // observable away from 108° too.
      const t120 = (120 * Math.PI) / 180;
      const m2 = Math.sin(t120);
      const u2 = Math.sin(t120 / 2);
      const v2 = Math.cos(t120 / 2);
      const f120 = (quad: boolean) => {
        const al = quad ? u2 * u2 : 1 / u2 - v2;
        const be = quad ? v2 * v2 : v2;
        const K = quad ? u2 * u2 * m2 : (2 - m2) * v2;
        const star = (K - be * (2 - m2)) / (al + be);
        const max = K / al;
        return (star ** 3 / 3 + ((2 - m2) * star ** 2) / 2
          + ((K * (max ** 2 - star ** 2)) / 2 - (al * (max ** 3 - star ** 3)) / 3) / be)
          / (2 * m2);
      };
      expect(f120(true), "at 120° the two branches still differ")
        .not.toBeCloseTo(f120(false), 3);
    });

    it("⛔ the FILLET's version of this pairing is still refused", () => {
      const r = filletExtrusionEdges(extrusion(square, 6), ["+z", "v0"], 1, tol());
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.filletSelectionInteracts");
      // the witness, so this cannot pass with the fillet permanently shut
      expect(filletExtrusionEdges(extrusion(square, 6), ["+z"], 1, tol()).ok).toBe(true);
      expect(filletExtrusionEdges(extrusion(square, 6), ["v0"], 1, tol()).ok).toBe(true);
    });

    it("⚠ a rim setback that eats a whole profile edge", () => {
      // The 3-long side cannot hold two 45° setbacks of 2.
      const thin = [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 20 }, { x: 0, y: 20 }];
      const r = chamferExtrusionEdges(extrusion(thin, 8), ["+z"], 2, tol());
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.filletRadiusTooLarge");
      expect(chamferExtrusionEdges(extrusion(thin, 8), ["+z"], 1, tol()).ok).toBe(true);
    });

    it("⚠ both rims eating past each other down a short prism", () => {
      const r = chamferExtrusionEdges(extrusion(square, 3), ["+z", "-z"], 2, tol());
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.filletWouldSelfIntersect");
      expect(chamferExtrusionEdges(extrusion(square, 3), ["+z"], 2, tol()).ok).toBe(true);
    });

    it("an edge index off the end of the profile", () => {
      const r = chamferExtrusionEdges(extrusion(square, 6), ["v9"], 1, tol());
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.filletEdgeNotFound");
    });

    it("⚠⚠ a reflex corner, which would ADD material", () => {
      const ell = [
        { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 },
        { x: 5, y: 10 }, { x: 5, y: 4 }, { x: 0, y: 4 },
      ];
      const r = chamferExtrusionEdges(extrusion(ell, 5), ["v4"], 1, tol());
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.filletConcaveEdgeUnsupported");
      expect(chamferExtrusionEdges(extrusion(ell, 5), ["v1"], 1, tol()).ok).toBe(true);
    });

    it("⚠ two corners eating past each other along one side", () => {
      const thin = [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 20 }, { x: 0, y: 20 }];
      const r = chamferExtrusionEdges(extrusion(thin, 5), ["v0", "v1"], 2, tol());
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.filletWouldSelfIntersect");
      expect(chamferExtrusionEdges(extrusion(thin, 5), ["v0"], 2, tol()).ok).toBe(true);
    });

    it("a tapered extrusion is a different solid", () => {
      const r = chamferExtrusionEdges(
        { kind: "extrusion", loop: square, height: 6, taper: 0.1 }, ["v0"], 1, tol(),
      );
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.filletSolidNotPrimitive");
    });
  });
});

/**
 * ⚠⚠⚠ **INVARIANCES — the axis no fixture can cover, because a fixture is one
 * position and one orientation.**
 *
 * An axis census over a case corpus on 2026-09-10 found two quantities with a
 * single value across the whole corpus. One was the prism height, and the
 * mutant it predicted — `* H` replaced by the literal `* 7` — **survived all
 * 1,760 tests**. The other was the profile's POSITION: every profile in the
 * corpus touched the origin.
 *
 * ⚠ A second fixture at a second position would only move the single value to
 * two. **A property says it for every position at once**, which is the right
 * shape of answer to "does the corpus vary this?" when the honest answer is
 * "it cannot".
 */
describe("⚠⚠ invariances the corpus cannot express", () => {
  const extrusion = (loop: readonly { x: number; y: number }[], height: number) =>
    ({ kind: "extrusion", loop, height }) as const;
  const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
  const penta = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 13, y: 8 }, { x: 5, y: 13 }, { x: -3, y: 8 }];

  it("⚠ an extrusion's chamfer does not depend on where the profile sits", () => {
    for (const loop of [square, penta]) {
      const here = chamferExtrusionEdges(extrusion(loop, 6), ["v1", "v2"], 1.2, tol());
      expect(here.ok).toBe(true);
      if (!here.ok) return;
      for (const [dx, dy] of [[1000, -3000], [-0.5, 0.25], [1e6, 1e6]] as const) {
        const moved = chamferExtrusionEdges(
          extrusion(loop.map((p) => ({ x: p.x + dx, y: p.y + dy })), 6), ["v1", "v2"], 1.2, tol(),
        );
        expect(moved.ok).toBe(true);
        if (!moved.ok) return;
        // ⚠ RELATIVE, because at 1e6 the shoelace sums lose absolute precision
        // that no amount of correctness recovers — the invariance is exact in
        // exact arithmetic and this states how far it survives in floating point.
        expect(Math.abs(moved.value.volume / here.value.volume - 1), `dx=${dx}`).toBeLessThan(1e-9);
        expect(Math.abs(moved.value.area / here.value.area - 1), `dx=${dx}`).toBeLessThan(1e-9);
      }
    }
  });

  it("⚠ nor on how the profile is turned", () => {
    for (const loop of [square, penta]) {
      const here = chamferExtrusionEdges(extrusion(loop, 6), ["v0", "v2"], 1.1, tol());
      expect(here.ok).toBe(true);
      if (!here.ok) return;
      for (const a of [0.3, 1.0, 2.5, -0.7]) {
        const c = Math.cos(a), s = Math.sin(a);
        const turned = chamferExtrusionEdges(
          extrusion(loop.map((p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c })), 6),
          ["v0", "v2"], 1.1, tol(),
        );
        expect(turned.ok).toBe(true);
        if (!turned.ok) return;
        expect(Math.abs(turned.value.volume / here.value.volume - 1), `a=${a}`).toBeLessThan(1e-12);
        expect(Math.abs(turned.value.area / here.value.area - 1), `a=${a}`).toBeLessThan(1e-12);
      }
    }
  });

  /**
   * ⚠⚠ A revolution may move ALONG its axis and not across it — sliding the
   * profile in `z` is the same solid, and changing `ρ` is a different one. Both
   * halves are asserted, because a function ignoring `ρ` would pass the first
   * on its own.
   */
  it("⚠⚠ a revolution slides along its axis and NOT across it", () => {
    const profile = [
      { rho: 0, z: 0 }, { rho: 10, z: 0 }, { rho: 10, z: 8 }, { rho: 4, z: 8 },
      { rho: 4, z: 20 }, { rho: 0, z: 20 },
    ] as never as readonly { rho: Radial; z: Axial }[];
    const here = chamferRevolutionEdges({ kind: "revolution", section: profile }, ["r1", "r2"], 1, tol());
    expect(here.ok).toBe(true);
    if (!here.ok) return;

    for (const dz of [50, -1234.5]) {
      const slid = chamferRevolutionEdges(
        { kind: "revolution", section: profile.map((p) => ({ rho: p.rho, z: (p.z + dz) as Axial })) },
        ["r1", "r2"], 1, tol(),
      );
      expect(slid.ok).toBe(true);
      if (!slid.ok) return;
      expect(Math.abs(slid.value.volume / here.value.volume - 1), `dz=${dz}`).toBeLessThan(1e-9);
      expect(Math.abs(slid.value.area / here.value.area - 1), `dz=${dz}`).toBeLessThan(1e-9);
    }

    // ⚠⚠ And the other half: pushing the profile OUT from the axis must change
    // the answer, or the test above would be satisfied by ignoring ρ entirely.
    const out = chamferRevolutionEdges(
      { kind: "revolution", section: profile.map((p) => ({ rho: (p.rho + 5) as Radial, z: p.z })) },
      ["r1", "r2"], 1, tol(),
    );
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.volume).toBeGreaterThan(here.value.volume * 1.5);
  });
});

/**
 * ⚠⚠⚠ **A prism's RIMS — derived from the inner parallel body, not carried over
 * from the box.**
 *
 *     removed = ½d²·P − (d³/3)·Σ cot(θᵢ/2)
 *     Δarea   = P·d·(√2 − 2) + d²·(1 − √2)·Σ cot(θᵢ/2)
 *
 * ⚠⚠ **`Σ cot(θ/2)` is the whole of the corner term, and a corpus of right
 * angles CANNOT SEE IT** — `cot(45°) = 1`, so the sum degenerates to the corner
 * COUNT and any formula that counted corners would pass.
 */
describe("⚠⚠ chamfering a prism's rims", () => {
  const extrusion = (loop: readonly { x: number; y: number }[], height: number) =>
    ({ kind: "extrusion", loop, height }) as const;

  /**
   * ⚠⚠⚠ **The box IS this, at `Σcot = 4`.** A square cap has four 45° half
   * angles, `cot(45°) = 1`, so the corner term is `−4d³/3` — exactly the four
   * `PAIR_V = d³/3` corrections `chamferBoxEdges` adds at its four top vertices.
   * That the two agree to the last bit is what says this generalises the box
   * rather than replacing it.
   */
  it("⚠⚠ a square prism's rim equals the box's four top edges, to the last bit", () => {
    const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 8 }, { x: 0, y: 8 }];
    const a = chamferExtrusionEdges(extrusion(square, 7), ["+z"], 1.5, tol());
    const b = chamferBoxEdges(
      { kind: "box", length: 10, width: 8, height: 7 },
      ["-x+z", "+x+z", "-y+z", "+y+z"], 1.5, tol(),
    );
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.value.volume).toBeCloseTo(b.value.volume, 10);
    expect(a.value.area).toBeCloseTo(b.value.area, 10);
  });

  /**
   * ⚠ The corner term is not decoration. Pinned as a DIFFERENCE with the
   * measured number, so an edit that drops `Σcot` fails with the size of its
   * error rather than merely somewhere.
   *
   * ⚠⚠ **The 11.6% is measured, and the first version of this test said 19%**
   * — a figure I estimated rather than took. It failed, which is the assertion
   * doing its job on its own author: a number in a test title is a claim like
   * any other.
   */
  it("⚠⚠ dropping the Σcot corner term is wrong by 11.6% on a 56° triangle", () => {
    const tri = [{ x: 0, y: 0 }, { x: 12, y: 0 }, { x: 6, y: 9 }];
    const r = chamferExtrusionEdges(extrusion(tri, 7), ["+z"], 1, tol());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const area2 = Math.abs(12 * 9) / 2;
    const perimeter = 12 + 2 * Math.hypot(6, 9);
    const removed = area2 * 7 - r.value.volume;
    const naive = (1 * 1 * perimeter) / 2;
    // ⚠ Measured 0.1158 at d = 1 on this profile. Bounded below rather than
    // pinned exactly, because the share depends on d and the point is that it
    // is far too large to be rounding.
    expect(naive / removed - 1, "the corner term's share").toBeGreaterThan(0.10);
    expect(naive / removed - 1, "and it is not enormous either").toBeLessThan(0.13);
  });
});
