import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { importStep } from "../../src/step/import";
import { tolerance } from "../../src/core/tolerance";

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const tol = () => {
  const t = tolerance(1e-7, 0.05);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/**
 * ⚠⚠⚠ **Every one of this repository's 557 fixture edges is `.T.`**, because
 * every fixture was written by one generator or by hand and that generator
 * appears never to emit the reversed form. So the `same_sense = .F.` branch of the reader was
 * unreachable by any test here — and **two defects lived in that hole in one
 * day**: `edgeRange` taking the complementary arc, and then the endpoint
 * substitution swapping an edge's two ends, which I introduced while fixing the
 * first and shipped.
 *
 * This closes the hole without needing a foreign file, by **re-encoding an
 * existing fixture**. These two spellings are the same traversal of the same
 * arc:
 *
 *     ORIENTED_EDGE(…, e, .T.)  over  EDGE_CURVE('', v1, v2, c, .T.)
 *     ORIENTED_EDGE(…, e, .F.)  over  EDGE_CURVE('', v2, v1, c, .F.)
 *
 * ⚠ Both flips are needed. Reversing the `EDGE_CURVE` alone reverses the
 * loop's direction; reversing the `ORIENTED_EDGE` alone contradicts the vertex
 * order. Together they cancel, and the file describes the identical solid in
 * the spelling no fixture uses.
 */
function reversedSense(src: string): string {
  const flipped = new Set<string>();
  const out = src.replace(
    /#(\d+)(\s*=\s*)EDGE_CURVE\('([^']*)',#(\d+),#(\d+),#(\d+),\.T\.\)/g,
    (_m, id: string, eq: string, name: string, v1: string, v2: string, curve: string) => {
      flipped.add(id);
      return `#${id}${eq}EDGE_CURVE('${name}',#${v2},#${v1},#${curve},.F.)`;
    },
  );
  return out.replace(
    /ORIENTED_EDGE\('([^']*)',(\*|#\d+),(\*|#\d+),#(\d+),\.([TF])\.\)/g,
    (m: string, name: string, a: string, b: string, edge: string, o: string) =>
      flipped.has(edge)
        ? `ORIENTED_EDGE('${name}',${a},${b},#${edge},.${o === "T" ? "F" : "T"}.)`
        : m,
  );
}

/** What a body IS, independent of the order its vertices happen to be listed in. */
function shape(r: ReturnType<typeof importStep>): Record<string, number> {
  if (!r.ok) return { refused: 1 };
  let triangles = 0;
  let volume = 0;
  for (const s of r.value.solids) {
    triangles += s.mesh.triangles.length;
    for (const [a, b, c] of s.mesh.triangles) {
      const p = s.mesh.positions[a]!;
      const q = s.mesh.positions[b]!;
      const w = s.mesh.positions[c]!;
      volume +=
        (p.x * (q.y * w.z - q.z * w.y) - p.y * (q.x * w.z - q.z * w.x) + p.z * (q.x * w.y - q.y * w.x)) / 6;
    }
  }
  return {
    meshed: r.value.report.facesMeshed,
    refused: r.value.report.facesRefused,
    cracked: r.value.report.closedShellsWithCracks,
    triangles,
    volume: Math.round(volume * 1e6) / 1e6,
    deviation: Math.round(r.value.report.worstSurfaceDeviation * 1e6) / 1e6,
  };
}

describe("⚠⚠⚠ the same solid, spelled with reversed edge senses", () => {
  /** `.F.` on an EDGE_CURVE specifically — `ORIENTED_EDGE` uses the token too. */
  const reversedEdges = (src: string): number =>
    (src.match(/EDGE_CURVE\('[^']*',#\d+,#\d+,#\d+,\.F\.\)/g) ?? []).length;

  it("⚠ the re-encoding actually produces `.F.` EDGE_CURVEs — else this tests nothing", () => {
    /**
     * ⚠⚠ Counting `,\.F\.\)` alone is wrong and my first version did it: a
     * box already carries eighteen, all of them `ORIENTED_EDGE` orientations
     * and `ADVANCED_FACE` senses, which are different fields entirely. The
     * claim "no fixture edge is `.F.`" is about `EDGE_CURVE`'s FOURTH
     * argument, and only a pattern anchored on `EDGE_CURVE` can say so.
     */
    const src = fixture("a.step");
    expect(reversedEdges(src), "a.step already had a reversed EDGE_CURVE").toBe(0);
    expect(reversedEdges(reversedSense(src))).toBeGreaterThan(10);
  });

  it("⚠⚠ a box reads identically either way", () => {
    // Planes and lines: no periodic curve, so no arc to choose wrongly.
    const src = fixture("a.step");
    expect(shape(importStep(reversedSense(src), tol()))).toEqual(shape(importStep(src, tol())));
  });

  it("⚠⚠ a curved solid reads identically either way", () => {
    // ⚠ `g.step` has circles, so this one WOULD have failed before the
    // `edgeRange` fix: the reversed spelling took the complementary arc.
    const src = fixture("g.step");
    expect(shape(importStep(reversedSense(src), tol()))).toEqual(shape(importStep(src, tol())));
  });

  it("⚠⚠⚠ and `c.step` too — the defect this test was written to find", () => {
    /**
     * This case was a **known-wrong pin** when the test landed: `c.step` came
     * back with deviation 1.835 against a 0.05 tolerance and a shell that
     * stopped closing. It is now an equality, which is what a pin is for.
     *
     * **The cause.** `edgeRange` returns the interval an edge covers, and the
     * two spellings placed the same arc a period apart — a quarter circle
     * written `.T.` came out `[4.7124, 6.2832]` and the identical quarter
     * written `.F.` came out `[-1.5708, 0]`. Same length, same 3D points.
     * `parametersAlong` seeds its correspondence solve from those values, and
     * a `Line2d` pcurve maps its parameter affinely onto `(u, v)` — so a 2π
     * shift in `s` became a 2π shift in `v`, driving it to **−5π/2**, outside
     * a sphere's domain. `surfaceScaleAt` then read `1` instead of `√3`, the
     * ring was scaled wrongly, and refinement never converged.
     *
     * ⚠⚠ Invisible to a comparison against another kernel that scores arc
     * LENGTH: both branches
     * measure π/2 exactly. **A metric invariant under the defect cannot see
     * it, at any sample size** — 1,125 edges said nothing about this.
     *
     * ⚠ And invisible to every fixture assertion, because the as-is spelling
     * is the one that works and is the only one any fixture uses.
     */
    const src = fixture("c.step");
    const encoded = reversedSense(src);
    expect(reversedEdges(encoded), "the re-encoding stopped firing on c.step").toBeGreaterThan(30);
    expect(shape(importStep(encoded, tol()))).toEqual(shape(importStep(src, tol())));
  });

  /**
   * ⚠⚠⚠ **A reversed B-SPLINE edge, which is the case the three above cannot
   * reach.** Found 2026-09-23 by `Ring.surfaceGap`, not by this file.
   *
   * On a line or a B-spline `edgeRange` returned `[t(start), t(end)]` for a
   * `.F.` edge, which DESCENDS, so its samples ran in the edge's direction
   * where `readOrientedEdge` expects the curve's; and the endpoint
   * substitution then swapped the two ends back. **On a two-point line the two
   * errors cancel exactly**, and `a.step`, `g.step` and `c.step` have no other
   * kind of non-periodic edge, so they passed with the defect in place. A
   * B-spline is sampled densely, so there the ends came back reversed around
   * an interior run.
   *
   * ⚠ Mutation-checked when written, with the non-periodic branch put back to
   * `[t0, t1]` for `.F.`: all five cases fail, but not for the same reason.
   * The three above differ ONLY in `deviation` (30, 60, 26), because
   * `Ring.surfaceGap` reads the swapped pairing; their triangles and volume
   * are identical, since the errors cancel on a line. **These two lose faces:
   * `e.step` meshes 2 of 6, `h.step` 3 of 5, and both bodies are withheld.**
   * So the old defect refused faces; it did not deliver wrong ones.
   */
  it.each(["e.step", "h.step"])(
    "⚠⚠⚠ and a solid with B-spline edges, `%s`",
    (name) => {
      const src = fixture(name);
      const encoded = reversedSense(src);
      // ⚠ Non-vacuity on the kind that matters: at least one reversed edge
      // must be a B-spline, or this is the line case again.
      const splines = new Set(
        [...src.matchAll(/#(\d+)\s*=\s*B_SPLINE_CURVE_WITH_KNOTS/g)].map((m) => m[1]),
      );
      // ⚠ An edge names a SURFACE_CURVE, which wraps the B-spline; matching
      // the edge's own reference against the spline ids counted zero.
      const wrapped = new Map(
        [...src.matchAll(/#(\d+)\s*=\s*(?:SURFACE_CURVE|SEAM_CURVE)\('[^']*',#(\d+)/g)].map(
          (m) => [m[1], m[2]] as const,
        ),
      );
      const reversedSplines = [
        ...encoded.matchAll(/EDGE_CURVE\('[^']*',#\d+,#\d+,#(\d+),\.F\.\)/g),
      ].filter((m) => splines.has(wrapped.get(m[1]) ?? m[1])).length;
      expect(reversedSplines, `no B-spline edge of ${name} was reversed`).toBeGreaterThan(0);
      expect(shape(importStep(encoded, tol()))).toEqual(shape(importStep(src, tol())));
    },
  );

  /**
   * ⚠⚠⚠ **A pcurve whose parameter is OFFSET from its 3D curve's.**
   *
   * Every 2D B-spline pcurve in `c.step` gets its knot vector shifted by −2π:
   * the same `(u, v)` curve, reached over a parameter range a full turn away.
   * STEP permits it, since a pcurve need not share the 3D curve's
   * parameterisation, and `linkrods.step` does exactly this: a circle
   * over `[2π, 2π + 0.21]` with a pcurve over `[−0.21, 0.21]`.
   *
   * `parametersAlong` seeded each solve from the 3D parameter, and Newton from
   * outside a pcurve's domain can settle off its end on a point that maps to
   * the right place. At the parent commit this re-encoding loses **8 of 26
   * faces** to `polygonNotSimple`; with the seed clamped into the domain and a
   * genuinely wrong answer restarted, it reads identically.
   */
  it("⚠⚠⚠ and a solid whose pcurves are parameterised a full turn away", () => {
    const src = fixture("c.step");
    const entity = new Map<string, string>();
    for (const m of src.matchAll(/#(\d+)\s*=\s*([^;]*);/g)) entity.set(m[1], m[2]);
    const pcurves = new Set<string>();
    for (const body of entity.values()) {
      const m = body.match(/^DEFINITIONAL_REPRESENTATION\('[^']*',\(#(\d+)\)/);
      if (m && entity.get(m[1])?.startsWith("B_SPLINE_CURVE_WITH_KNOTS")) pcurves.add(m[1]);
    }
    let shifted = 0;
    const encoded = src.replace(
      /#(\d+)(\s*=\s*B_SPLINE_CURVE_WITH_KNOTS\([^;]*?\),)\(([^()]*)\)(,\.[A-Z_]+\.\));/gs,
      (m: string, id: string, head: string, knots: string, tail: string) => {
        if (!pcurves.has(id)) return m;
        shifted++;
        const moved = knots.split(",").map((k) => String(Number(k) - 2 * Math.PI));
        return `#${id}${head}(${moved.join(",")})${tail};`;
      },
    );
    expect(shifted, "the re-encoding found no B-spline pcurve").toBe(32);
    // ⚠ Volume to 1e-6 relative, everything else exact. Shifting a knot
    // vector by 2π is not exact in floating point, so the pcurve evaluates a
    // hair differently: measured 5788.1335 against 5788.1346, 2e-7 relative,
    // with the same triangle count and deviation to six places. The parent
    // commit fails by 8 faces, not by a digit.
    // ⚠ Triangles within one split, too, since 2026-09-23: a triangle near
    // the limit is now measured more sharply, and the re-encoding's rounding
    // can put one on the other side of it (measured 544 against 542).
    const { volume: va, triangles: ta, ...a } = shape(importStep(encoded, tol()));
    const { volume: vb, triangles: tb, ...b } = shape(importStep(src, tol()));
    expect(a).toEqual(b);
    expect(Math.abs(va - vb) / vb).toBeLessThan(1e-6);
    expect(Math.abs(ta - tb)).toBeLessThanOrEqual(2);
  });
});
