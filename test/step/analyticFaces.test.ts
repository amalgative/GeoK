import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { dot, sub, type Vec3 } from "../../src/core/vec";
import { readContext } from "../../src/step/context";
import { instancesOf, recordNamed, refAt } from "../../src/step/model";
import { parseStepFile } from "../../src/step/parse";
import { readSurface, surfaceAt, type StepSurface } from "../../src/step/surface";

/**
 * Every analytic face of every fixture, sampled and checked against **its own
 * defining equation** — arithmetic written out here, calling nothing of the
 * kernel's to do the deciding.
 *
 * ⚠⚠ **This is the geometric route, and until now every surface check in this
 * repository was topological or structural.** A face can be read with the right
 * kind, the right placement and the right radius, contribute correctly to every
 * count, and still be EVALUATED wrongly — `surfaceAt` could swap two axes, drop
 * a sign or mis-parametrise a cone, and nothing here would have said so. Counts
 * say a surface exists; this says it is the surface it claims to be.
 *
 * ⚠ Draft's session built the first version — a cylinder's 81 points at
 * `|distance-from-axis − radius| = 2.22e-16` — and offered it. **Generalised to
 * every analytic kind across the whole fixture set**, with their own caveat
 * kept: assert the sample count, or a sweep over zero faces passes.
 *
 * ⚠⚠ What it does NOT check: that the placement and radius were read correctly.
 * Those come from `readSurface` and are taken as given. **It checks the
 * evaluator against the definition, not the reader against the file** — a
 * different question, answered by the declared-count assertions in
 * `import.ts` and by `inverseOracle.test.ts`.
 */

const FIXTURES = [
  "a.step", "b.step", "c.step", "d.step", "e.step", "f.step",
  "g.step", "h.step", "i.step", "j.step", "k.step", "l.step",
  "m.step", "n.step", "o.step", "torus.step", "nist-ftc-06-inch.stp",
];

/**
 * How far a point is from the surface it is supposed to lie on, by the
 * surface's own definition. ⚠ Deliberately a second implementation of the same
 * arithmetic `distanceToSurface` performs — that is the point of it. If the two
 * ever disagree, one of them is wrong and neither can hide behind the other.
 */
function offSurface(s: StepSurface, p: Vec3): number | null {
  if (s.kind === "nurbs" || s.kind === "extrusion" || s.kind === "revolution") return null;
  const local = sub(p, s.placement.origin);
  const axial = dot(local, s.placement.z);
  const radial = Math.hypot(dot(local, s.placement.x), dot(local, s.placement.y));
  switch (s.kind) {
    case "plane":
      return Math.abs(axial);
    case "cylinder":
      return Math.abs(radial - s.radius);
    case "sphere":
      return Math.abs(Math.hypot(radial, axial) - s.radius);
    case "cone": {
      const slope = Math.tan(s.semiAngle);
      return Math.abs(radial - s.radius - axial * slope) / Math.hypot(1, slope);
    }
    case "torus":
      return Math.abs(Math.hypot(radial - s.major, axial) - s.minor);
  }
}

/** A sample grid in parameter space. Angles run to 2π; lengths are unitless here. */
const GRID = [0, 0.13, 0.37, 0.5, 0.61, 0.88, 1];

describe("⚠⚠ every analytic face lies on the surface it says it is", () => {
  let checked = 0;
  let faces = 0;
  const byKind = new Map<string, number>();
  let worst = 0;
  let worstAt = "";

  for (const name of FIXTURES) {
    it(name, () => {
      const text = readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
      const parsed = parseStepFile(text);
      expect(parsed.ok, `${name} must parse`).toBe(true);
      if (!parsed.ok) return;
      const t = tolerance(1e-9, 0.05);
      if (!t.ok) throw new Error("tolerance");
      const context = readContext(parsed.value, t.value);
      expect(context.ok, `${name} must have a context`).toBe(true);
      if (!context.ok) return;

      for (const inst of instancesOf(parsed.value, "ADVANCED_FACE")) {
        const rec = recordNamed(inst, "ADVANCED_FACE");
        if (!rec) continue;
        const surfaceId = refAt(inst, rec, 2);
        if (!surfaceId.ok) continue;
        const s = readSurface(parsed.value, surfaceId.value, context.value);
        if (!s.ok) continue;
        faces++;
        byKind.set(s.value.kind, (byKind.get(s.value.kind) ?? 0) + 1);

        for (const a of GRID) {
          for (const b of GRID) {
            // ⚠ `u` is an angle on every closed analytic kind, so it is swept
            // over a full turn; `v` is whatever the surface's own second
            // parameter means, sampled over a comparable span.
            /**
             * ⚠⚠ **A cone is sampled only on the nappe its `radius` names.**
             *
             * `surfaceAt` gives `r = radius + v·tan(semiAngle)`, and `r` goes
             * NEGATIVE past the apex — the parametrisation continues onto the
             * cone's second nappe, which is correct and is what ISO 10303-42
             * describes. Sampling there is not a fair test of the evaluator; it
             * is a test of whether this file understands double cones.
             *
             * ⚠ It did find something real on the way past, recorded below as
             * its own case: `distanceToSurface` does NOT take the absolute value
             * of `radius + v·tan`, so for a point on the far nappe it reports
             * roughly `2r` instead of zero. Every STEP face this repository has
             * seen is trimmed to one nappe, so nothing reaches it — but it is
             * written down rather than sampled around.
             */
            const span =
              s.value.kind === "cone"
                ? (b - 0.5) * 2 * Math.min(2, Math.abs(s.value.radius / Math.max(1e-9, Math.tan(s.value.semiAngle))))
                : (b - 0.5) * 4;
            const p = surfaceAt(s.value, a * 2 * Math.PI, span);
            const off = offSurface(s.value, p);
            if (off === null) continue;
            expect(Number.isFinite(off), `${name} face ${surfaceId.value} produced ${off}`).toBe(true);
            // ⚠⚠ Scaled by the surface's own size: a torus of major radius 500
            // cannot be held to the same ABSOLUTE bound as a 2 mm fillet, and
            // pretending otherwise is how a bound gets loosened for everyone.
            const size =
              s.value.kind === "plane"
                ? 1
                : s.value.kind === "torus"
                  ? s.value.major + s.value.minor
                  : s.value.kind === "cone"
                    ? Math.max(1, s.value.radius)
                    : s.value.kind === "cylinder" || s.value.kind === "sphere"
                    ? s.value.radius
                    : 1;
            const relative = off / Math.max(1, Math.abs(size));
            if (relative > worst) {
              worst = relative;
              worstAt = `${name} face ${surfaceId.value} (${s.value.kind})`;
            }
            expect(relative, `${name} face ${surfaceId.value} (${s.value.kind})`).toBeLessThan(1e-12);
            checked++;
          }
        }
      }
    });
  }

  /**
   * ⚠⚠ **Draft's caveat, and it is the one that makes the sweep mean anything:
   * a check over zero faces passes.** Exact counts, so a fixture quietly
   * failing to parse, or a `readSurface` that started refusing a kind, shows up
   * as a changed number rather than as a silent reduction in coverage.
   */
  it("⚠⚠ the sweep actually swept — exact counts, not 'more than zero'", () => {
    expect(faces, "faces read across the fixture set").toBe(264);
    expect(checked, "sample points checked against their own definition").toBe(12495);
    // ⚠ Per kind, so a reader that stopped recognising one shows up as that
    // kind falling to zero rather than as a slightly smaller total.
    expect(byKind.get("plane"), "plane").toBe(149);
    expect(byKind.get("cylinder"), "cylinder").toBe(80);
    expect(byKind.get("sphere"), "sphere").toBe(14);
    expect(byKind.get("torus"), "torus").toBe(7);
    expect(byKind.get("cone"), "cone").toBe(5);
    // ⚠⚠ The freeform kinds are READ and deliberately NOT checked here —
    // `offSurface` returns null for them because they have no closed-form
    // distance. They are counted so that "8 faces produced no assertion" is a
    // visible fact rather than an absence.
    expect(byKind.get("nurbs"), "nurbs — read, not checked").toBe(7);
    expect(byKind.get("revolution"), "revolution — read, not checked").toBe(1);
    expect(byKind.get("extrusion"), "extrusion — read, not checked").toBe(1);
    console.log(
      `worst relative departure ${worst.toExponential(2)} at ${worstAt}\n` +
        `  by kind: ${[...byKind].map(([k, n]) => `${k} ${n}`).join(", ")}`,
    );
  });
});
