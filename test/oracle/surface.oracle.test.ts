import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { v3, type Vec3 } from "../../src/core/vec";
import { nurbsSurface, surfaceJetAt } from "../../src/nurbs/surface";
import { SURFACE_ORACLE_CASES, surfaceOf } from "./surfaceCases";
import golden from "./surface.golden.json";

/**
 * NURBS **surface** evaluation against geomdl.
 *
 * ⚠⚠ **The leg that was missing.** Every surface claim in this repository was
 * checked against arithmetic: analytic closed forms, the STEP corpus, each
 * surface's own defining equation. All independent of the implementation and
 * none of them a second implementation of the ALGORITHM. The 2e-16 figure
 * quoted around this repo is a curve figure, and I said so unprompted when
 * Draft asked — this file is what makes that answer stop being true.
 *
 * ⚠ The golden is committed and geomdl does not run in the suite, for the reason
 * `nurbs.oracle.test.ts` gives: a suite that regenerates its own expectations
 * cannot fail. `npm run oracle:surfaces:check` is the other half.
 */

const AGREEMENT = 1e-12;

const norm = (v: Vec3): number => Math.hypot(v.x, v.y, v.z);
const scaleOf = (values: readonly Vec3[]): number =>
  values.reduce((m, v) => Math.max(m, norm(v)), 0);
const relative = (error: number, scale: number): number => (scale === 0 ? error : error / scale);
const asVec = (a: number[]): Vec3 => v3(a[0], a[1], a[2]);
const dist = (a: Vec3, b: Vec3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

interface Sample {
  u: number;
  v: number;
  point: number[];
  du: number[];
  dv: number[];
  duu: number[];
  duv: number[];
  dvv: number[];
}
const CASES = (golden as { oracle: string; cases: { name: string; samples: Sample[] }[] }).cases;

describe("NURBS surface evaluation against geomdl", () => {
  /**
   * ⚠ Provenance, asserted rather than assumed. A golden regenerated from
   * anything but geomdl would turn this into a comparison of the kernel with
   * itself, which is the failure an oracle exists to prevent.
   */
  it("⚠ the golden says which oracle produced it", () => {
    expect((golden as { oracle: string }).oracle).toBe("geomdl");
    expect(CASES.length).toBe(SURFACE_ORACLE_CASES.length);
    for (const [i, c] of CASES.entries()) {
      expect(c.name, "case order must match the list geomdl was given").toBe(
        SURFACE_ORACLE_CASES[i].name,
      );
    }
  });

  const worstOverall: { name: string; point: number; first: number; second: number }[] = [];

  for (const [i, input] of SURFACE_ORACLE_CASES.entries()) {
    it(`${input.name} — ${input.why}`, () => {
      const t = tolerance(1e-9, 1e-6);
      expect(t.ok).toBe(true);
      if (!t.ok) return;
      const built = nurbsSurface(surfaceOf(input), t.value);
      expect(built.ok, built.ok ? "" : built.refusal.key).toBe(true);
      if (!built.ok) return;

      const expected = CASES[i];
      expect(expected.samples.length, "sample count").toBe(input.params.length);

      const oPoint = expected.samples.map((s) => asVec(s.point));
      const oDu = expected.samples.map((s) => asVec(s.du));
      const oDv = expected.samples.map((s) => asVec(s.dv));
      const oDuu = expected.samples.map((s) => asVec(s.duu));
      const oDuv = expected.samples.map((s) => asVec(s.duv));
      const oDvv = expected.samples.map((s) => asVec(s.dvv));
      const sPoint = scaleOf(oPoint);
      const sFirst = Math.max(scaleOf(oDu), scaleOf(oDv));
      const sSecond = Math.max(scaleOf(oDuu), scaleOf(oDuv), scaleOf(oDvv));

      let wPoint = 0;
      let wFirst = 0;
      let wSecond = 0;
      expected.samples.forEach((s, k) => {
        // ⚠ The parameters come from the GOLDEN, not from the case list, so a
        // case list edited without regenerating cannot silently test the new
        // surface at the old points.
        const jet = surfaceJetAt(built.value, s.u, s.v);
        expect(s.u, "parameter order").toBe(input.params[k][0]);
        wPoint = Math.max(wPoint, relative(dist(jet.point, oPoint[k]), sPoint));
        wFirst = Math.max(
          wFirst,
          relative(dist(jet.du, oDu[k]), sFirst),
          relative(dist(jet.dv, oDv[k]), sFirst),
        );
        wSecond = Math.max(
          wSecond,
          relative(dist(jet.duu, oDuu[k]), sSecond),
          relative(dist(jet.duv, oDuv[k]), sSecond),
          relative(dist(jet.dvv, oDvv[k]), sSecond),
        );
      });

      worstOverall.push({ name: input.name, point: wPoint, first: wFirst, second: wSecond });
      expect(wPoint, `${input.name}: point`).toBeLessThan(AGREEMENT);
      expect(wFirst, `${input.name}: first partials`).toBeLessThan(AGREEMENT);
      expect(wSecond, `${input.name}: second partials`).toBeLessThan(AGREEMENT);
    });
  }

  it("reports the divergence, by case", () => {
    const rows = worstOverall
      .slice()
      .sort((a, b) => b.second - a.second)
      .map(
        (r) =>
          `  ${r.name.padEnd(28)} point ${r.point.toExponential(1)}  d1 ${r.first.toExponential(1)}  d2 ${r.second.toExponential(1)}`,
      );
    console.log(`worst relative divergence from geomdl, by surface case:\n${rows.join("\n")}`);
    expect(worstOverall.length).toBe(SURFACE_ORACLE_CASES.length);
  });
});
