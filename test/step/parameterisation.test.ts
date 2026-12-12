import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { parseStepFile } from "../../src/step/parse";
import { readContext } from "../../src/step/context";
import { readFaceRings } from "../../src/step/face";
import { surfaceAt } from "../../src/step/surface";
import { instancesOf, recordNamed, refListAt } from "../../src/step/model";
import { tolerance } from "../../src/core/tolerance";
import { dist } from "../../src/core/vec";
import manifest from "./fixtures/manifest.json";

/**
 * ⚠⚠ **Does this reader agree with the file's writer about what `(u, v)` MEAN?**
 *
 * Every ring vertex of every face carries two independent answers to the same
 * question: the 3D point the EDGE tessellation produced, and the `(u, v)` the
 * file's own pcurve gave for it. Pushing the second through this package's
 * surface formulae must reproduce the first. When it does not, the disagreement
 * is between ISO 10303-42's parameterisation and this reader's reading of it —
 * and that is a class of bug no amount of refinement fixes and no mesh looks
 * obviously wrong for.
 *
 * **It has already earned its place twice.**
 *
 * - A **cone** disagreed by 1.26 units on a body 20 tall. Its 3D seam is a
 *   unit-speed line along the SLANT and its pcurve a unit-speed line along the
 *   AXIS, so the two parameters differ by `cos(semi_angle)` — 21.19 against 20.
 *   Everything else in the fixture set agreed to 1e-12, which is exactly how a
 *   wrong assumption survives: it is right about five surfaces out of six.
 * - The **correspondence solve** overshot at a sphere's pole, where the
 *   derivative nearly vanishes, and put a face's boundary 0.39 off in `v`.
 *
 * Both were found here and nowhere else.
 */

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

describe("the file's parameter space and this reader's agree", () => {
  const rows: string[] = [];

  for (const entry of manifest.fixtures) {
    it(`${entry.file} — ${entry.name}`, () => {
      const parsed = parseStepFile(fixture(entry.file));
      if (!parsed.ok) throw new Error(parsed.refusal.key);
      const t = tolerance(1e-7, 0.05);
      if (!t.ok) throw new Error("unreachable");
      const context = readContext(parsed.value, t.value);
      if (!context.ok) throw new Error(context.refusal.key);

      const worst = new Map<string, number>();
      let checked = 0;

      for (const shell of instancesOf(parsed.value, "CLOSED_SHELL")) {
        const record = recordNamed(shell, "CLOSED_SHELL")!;
        const faces = refListAt(shell, record, 1);
        if (!faces.ok) throw new Error(faces.refusal.key);

        for (const faceId of faces.value) {
          const face = readFaceRings(parsed.value, faceId, context.value);
          expect(face.ok, `face ${faceId} must read`).toBe(true);
          if (!face.ok) throw new Error("unreachable");

          for (const ring of face.value.rings) {
            for (let i = 0; i < ring.uv.length; i++) {
              const fromParameters = surfaceAt(face.value.surface, ring.uv[i].x, ring.uv[i].y);
              const error = dist(fromParameters, ring.xyz[i]);
              const kind = face.value.surface.kind;
              worst.set(kind, Math.max(worst.get(kind) ?? 0, error));
              checked++;
            }
          }
        }
      }

      /**
       * A file with faces must have produced ring vertices; a silent zero here
       * would make the assertion below pass for the wrong reason.
       *
       * ⚠⚠ An UNTRIMMED fixture is the one legitimate zero: its faces are
       * bounded by a degenerate vertex loop and meshed over the surface's own
       * domain, so there are no ring vertices to compare and nothing here can
       * be checked. **That zero is asserted rather than skipped** — a `toBe(0)`
       * says "this fixture is expected to contribute nothing", where a skip
       * would let a trimmed fixture quietly join the exempt set later.
       */
      if ("untrimmed" in entry && entry.untrimmed) {
        expect(checked, `${entry.name} is untrimmed and has no rings to check`).toBe(0);
      } else {
        expect(checked, `${entry.name} must have ring vertices to check`).toBeGreaterThan(
          entry.faces,
        );
      }

      rows.push(
        `  ${entry.file}  ${[...worst]
          .map(([k, v]) => `${k} ${v.toExponential(1)}`)
          .join("  ")}`,
      );

      for (const [kind, error] of worst) {
        // 1e-8 in millimetres on bodies tens of millimetres across. Measured,
        // then set with headroom: the worst is a cone at 7e-10, and everything
        // else lands between 0 and 5e-12. ⚠ Deliberately far tighter than the
        // 1e-7 the files themselves claim as their accuracy — this is not a
        // geometric tolerance but a test of whether two implementations mean
        // the same thing by `v`, and they either do or they do not.
        expect(error, `${entry.name}: ${kind}`).toBeLessThan(1e-8);
      }
    });
  }

  it("reports the agreement, by surface kind", () => {
    console.log(`surface parameterisation against the files' own pcurves:\n${rows.join("\n")}`);
    expect(rows.length).toBe(manifest.fixtures.length);
  });
});
