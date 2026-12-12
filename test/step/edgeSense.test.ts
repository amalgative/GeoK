import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { importStep } from "../../src/step/import";
import { tolerance } from "../../src/core/tolerance";

const dir = new URL("./fixtures/", import.meta.url);
const fixture = (name: string): string => readFileSync(new URL(name, dir), "utf8");
const tol = () => {
  const t = tolerance(1e-7, 0.05);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/**
 * `EDGE_CURVE`'s fourth field decides WHICH ARC of a periodic curve the edge
 * is, not merely which way it is traversed. `edgeRange` added a period whenever
 * `t1 <= t0`, which is right for an edge running WITH its curve and takes the
 * complementary arc when it runs against it.
 *
 * ⚠⚠ Measured against an independent implementation over 1,125 edges of
 * three foreign files: circles with `.F.` were wrong **47 of 49**, at a length ratio
 * of ~3.0 — a 270° arc where the edge is 90°. **17 of those 47 were on faces
 * that meshed successfully**, so the reader was building real geometry on
 * boundaries three times too long and reporting success.
 *
 * ⚠ That comparison is the evidence for the fix and it cannot live in this
 * suite: it needs another kernel and three files this repository does not
 * contain. What
 * CAN live here is the reason the defect survived, and a guard that the branch
 * is reachable at all.
 */
describe("⚠⚠⚠ same_sense picks the arc, and no fixture ever exercised it", () => {
  it("⚠⚠⚠ NOT ONE fixture edge is `.F.` — the hole the defect lived in", () => {
    /**
     * Every fixture here was written by one generator or by hand, and that
     * generator appears never to emit `.F.`. So the `.F.` branch of `edgeRange` had been
     * taken zero times by the entire suite while 374 of 1,125 edges in real
     * foreign files take it.
     *
     * ⚠ This assertion pins a GAP, not a desired property. The day a fixture
     * arrives carrying `.F.`, this fails — and that failure is the signal to
     * come back and write the real test, because a fixture would finally be
     * able to carry one.
     */
    let total = 0;
    let reversed = 0;
    for (const name of readdirSync(dir)) {
      if (!/\.ste?p$/i.test(name)) continue;
      for (const m of fixture(name).matchAll(/EDGE_CURVE\('[^']*',#\d+,#\d+,#\d+,\.([TF])\.\)/g)) {
        total += 1;
        if (m[1] === "F") reversed += 1;
      }
    }
    expect(total, "no EDGE_CURVEs were found at all — the scan broke").toBeGreaterThan(500);
    expect(reversed, `${reversed} fixture edges are now .F. — write the real test`).toBe(0);
  });

  it("⚠⚠ the branch is reachable, and taking it changes the answer", () => {
    /**
     * A characterisation, and labelled as one. Flipping a single `.T.` circle
     * edge to `.F.` describes a DIFFERENT solid — the complementary arc no
     * longer meets its neighbours — so the right outcome is not "it still
     * meshes". What is pinned is that the flag is consulted at all: the two
     * readings differ, and the `.T.` reading is untouched by the fix.
     */
    const base = fixture("nist-ftc-06-inch.stp");
    const ent = new Map<string, string>();
    for (const m of base.matchAll(/#(\d+)\s*=\s*([^;]*);/g)) ent.set(m[1]!, m[2]!.trim());
    let target: string | null = null;
    for (const [id, body] of ent) {
      const m = /^EDGE_CURVE\('',#(\d+),#(\d+),#(\d+),\.T\.\)$/.exec(body);
      if (m && (ent.get(m[3]!) ?? "").startsWith("CIRCLE")) {
        target = id;
        break;
      }
    }
    expect(target, "no .T. circle edge in the NIST fixture").not.toBeNull();
    const re = new RegExp(`#${target}\\s*=\\s*EDGE_CURVE\\('',#\\d+,#\\d+,#\\d+,\\.T\\.\\)`);
    const hit = re.exec(base);
    expect(hit, "could not locate the entity text").not.toBeNull();
    const flipped = base.replace(hit![0], hit![0].replace(",.T.)", ",.F.)"));
    expect(flipped).not.toBe(base);

    const asIs = importStep(base, tol());
    /**
     * ⚠ `deliver`, because the flipped file refuses a face and the default
     * withholds the whole body — so the mesh, which is the only place the arc
     * choice is observable, would be empty. My first version of this test read
     * 0 triangles and I mistook it for a wrong expectation.
     */
    const other = importStep(flipped, tol(), { partialBodies: "deliver" });
    expect(asIs.ok && other.ok).toBe(true);
    if (!asIs.ok || !other.ok) return;

    // The untouched reading, pinned so the fix cannot disturb it.
    expect(asIs.value.report.facesMeshed).toBe(144);
    expect(asIs.value.report.facesRefused).toBe(0);

    // ⚠ The flipped file is a different solid and refuses one face. What
    // matters is that it is READ differently at all.
    expect(other.value.report.facesRefused).toBeGreaterThan(0);
    const a = asIs.value.solids[0]?.mesh.triangles.length ?? 0;
    const b = other.value.solids[0]?.mesh.triangles.length ?? 0;
    // ⚠ 23,940 until 2026-09-23: 200 triangles with two coincident corners, on
    // six torus band faces, are now dropped (23,740). Then 28 more, once a
    // triangle's worst point was found rather than sampled (23,768). Then
    // 19,896, once curved faces were seeded in the metric (`metricSeed.ts`).
    // Then 19,888: the four stepped bands `#283/#295/#297/#299` lost the
    // backwards triangle over their shoulder cut and two with it (`meshBand`).
    // Then 19,872: sphere faces #351, #360 and #361 keep their pole's two
    // parameter spellings (`atPole`), so the rings differ and refine differently.
    expect(a).toBe(19_872);
    /**
     * ⚠⚠ The EXACT count, because the weaker assertion `b !== a` does not
     * discriminate: the old rule also read the flipped file differently, it
     * just read it wrongly. Reverting the fix gives **19,797** here; the
     * descending arc gives **19,793** (re-measured 2026-09-23 after metric
     * seeding; each earlier change moved both by the same amount, and the gap
     * of 4 is what discriminates). After the stepped-band fix (`meshBand`),
     * which dropped 8 in `a` and 6 here: **19,787**, and the old rule
     * **19,791** — re-measured 2026-09-23 by restoring it, still 4 apart.
     * After the pole fix: **19,771**, and the old rule **19,775**, re-measured
     * 2026-09-24 the same way, still 4 apart. A
     * mutant survived the weaker form and
     * this is what killed it.
     *
     * ⚠ A characterisation, so it is brittle on purpose: any change to the
     * tessellator moves it. That failure means *come and read this comment*,
     * not *something is broken*. The evidence for the rule itself is the
     * comparison against another kernel, which this suite cannot run.
     */
    expect(b, "19,775 means the old period rule is back").toBe(19_771);
  });
});
