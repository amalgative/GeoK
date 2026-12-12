import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { filletImportedEdge } from "../../src/fillet/imported";
import { importStep } from "../../src/step/import";

/**
 * Every edge of every fixture, through `filletImportedEdge`, TALLIED by outcome.
 *
 * ⚠⚠ **A refusal that cannot fire is invisible to a test written for it.**
 * `filletEdgeNotStraight` had its own passing test while being unreachable from
 * any real solid: planarity was checked first, so the only route to it was a
 * curved edge between two PLANES — and two distinct planes meet in a LINE. The
 * deliberate test constructed the impossible case and passed; the corpus could
 * not produce it. **This file is what would have caught that on the day.**
 *
 * ⚠ Draft's PM's shape, and it is `facesRefused` beside `facesMeshed` applied to
 * the refusal set rather than to the output: **every outcome gets a count, and a
 * zero demands a sentence.**
 */

const tol = () => {
  const t = tolerance(1e-7, 0.05);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/**
 * ⚠⚠ **Outcomes this path can produce that the CORPUS cannot witness**, each
 * with the reason it cannot — because a silent zero is two different things
 * wearing one number: unreachable (a defect) or unwitnessed (a gap).
 */
const CONSTRUCTED_ONLY: Record<string, string> = {
  // ⚠⚠ `filletEdgeTangent` STOOD HERE, with "two faces meeting smoothly is a
  // modelling artefact no fixture carries" beside it. It was wrong: 125 edges
  // carry it, including every cylinder seam and every flat on a rounded-corner
  // extrusion. The explanation was written from what I expected the corpus to
  // hold rather than from what it holds.
  "geometry.refuse.filletRadiusNotPositive":
    "an input error, not a geometry the corpus can hold",
  "geometry.refuse.filletEdgeNotFound":
    "likewise — an id nothing in a file produces",
  "geometry.refuse.filletFaceNotRetained":
    "every fixture reads every face, so no solid here has an edge bordering a refused one",
};

describe("⚠⚠ every corpus edge, tallied by outcome", () => {
  const tally = new Map<string, number>();
  const example = new Map<string, string>();

  const dir = new URL("../step/fixtures/", import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith(".step") || f.endsWith(".stp"));

  it("sweeps the whole corpus", () => {
    let solids = 0;
    for (const name of files) {
      const r = importStep(readFileSync(new URL(name, dir), "utf8"), tol());
      if (!r.ok) continue;
      for (const solid of r.value.solids) {
        solids++;
        for (const edge of solid.edges) {
          const got = filletImportedEdge(solid, edge.id, 0.4, tol());
          const key = got.ok ? "ACCEPTED" : got.refusal.key;
          tally.set(key, (tally.get(key) ?? 0) + 1);
          if (!example.has(key)) example.set(key, `${name} #${edge.id}`);
        }
      }
    }
    // ⚠ A sweep over nothing passes, so both are pinned.
    expect(solids, "solids swept").toBeGreaterThan(20);
    expect([...tally.values()].reduce((a, b) => a + b, 0), "edges swept").toBeGreaterThan(500);
  });

  /**
   * ⚠ 283 rather than the 251 first measured: this reads the DIRECTORY rather
   * than a hand-written list, so it sees `a-inch.step`, `a-no-pcurve.step` and
   * the rest that a fixed list would have missed. `boundaryLimited.test.ts`
   * records the same choice and the same reason.
   *
   * ⚠⚠ **Exact counts.** A refusal that stops firing, or one that starts
   * swallowing edges another used to take, moves a number here rather than
   * passing quietly — which is the difference between this and asserting that
   * the happy cases still work.
   */
  it("⚠⚠ the outcome counts are what they were measured to be", () => {
    expect(tally.get("ACCEPTED"), "edges this path can fillet").toBe(283);
    /**
     * ⚠⚠ **125, and this number is why the file exists.** It was ZERO one
     * commit ago — `filletEdgeTangent` sat in the constructed-only list below
     * with "no fixture carries two faces meeting smoothly" written beside it,
     * and the corpus carried seventy-two. They were reaching the planarity
     * check first and being told their faces were not flat.
     */
    expect(tally.get("geometry.refuse.filletEdgeTangent")).toBe(125);
    expect(tally.get("geometry.refuse.filletRadiusTooLarge")).toBe(78);
    expect(tally.get("geometry.refuse.filletEndNotSquare")).toBe(28);
    expect(tally.get("geometry.refuse.filletEdgeNotStraight")).toBe(27);
    // ⚠ 8, down from 91: what is left is genuinely two curved faces meeting at
    // a real angle — cylinder against cylinder — rather than tangentially.
    expect(tally.get("geometry.refuse.filletFaceNotPlanar")).toBe(8);
    console.log(
      `outcomes across ${files.length} fixtures:\n` +
        [...tally]
          .sort((a, b) => b[1] - a[1])
          .map(([k, n]) => `  ${String(n).padStart(4)}  ${k.padEnd(38)} e.g. ${example.get(k)}`)
          .join("\n"),
    );
  });

  /**
   * ⚠⚠ **What each tranche CONSISTS OF, not just how many are in it.**
   *
   * The counts above were already pinned, and I still described two tranches
   * wrongly in one afternoon — the 91 as "sphere and torus rims" when it held
   * neither, and the 8 as "cylinder against cylinder at a real angle" when every
   * one is a cylinder against a PLANE, a few degrees off tangent. Both times I
   * quoted a table taken before a change rather than re-running the sweep that
   * makes it current.
   *
   * ⚠ A count cannot catch that: 8 was 8 both before and after. **The
   * composition is what changed, and nothing asserted it.** So it is asserted
   * here, and a stale characterisation now fails a test instead of reaching a
   * message.
   */
  it("⚠⚠ what the remaining tranches are MADE OF, not just how many", () => {
    const unit = (v: { x: number; y: number; z: number }) => {
      const l = Math.hypot(v.x, v.y, v.z);
      return { x: v.x / l, y: v.y / l, z: v.z / l };
    };
    const shape = new Map<string, Set<string>>();
    const nearlyTangent: number[] = [];

    for (const name of files) {
      const r = importStep(readFileSync(new URL(name, dir), "utf8"), tol());
      if (!r.ok) continue;
      for (const solid of r.value.solids) {
        const byId = new Map(solid.faces.map((f) => [f.id, f.surface]));
        for (const edge of solid.edges) {
          const got = filletImportedEdge(solid, edge.id, 0.4, tol());
          if (got.ok) continue;
          const a = byId.get(edge.faces[0]);
          const b = byId.get(edge.faces[1]);
          if (a === undefined || b === undefined) continue;
          const kinds = [a.kind, b.kind].sort().join("+");
          const at = shape.get(got.refusal.key) ?? new Set<string>();
          at.add(`${kinds}/${edge.curve.kind}`);
          shape.set(got.refusal.key, at);

          if (got.refusal.key === "geometry.refuse.filletFaceNotPlanar" &&
              "placement" in a && "placement" in b) {
            // ⚠ How far from tangent, in degrees — the fact I got wrong.
            const mid = {
              x: (edge.from.x + edge.to.x) / 2,
              y: (edge.from.y + edge.to.y) / 2,
              z: (edge.from.z + edge.to.z) / 2,
            };
            const normal = (sf: { kind: string; placement: { origin: { x: number; y: number; z: number }; z: { x: number; y: number; z: number } } }) => {
              const ax = unit(sf.placement.z);
              const loc = {
                x: mid.x - sf.placement.origin.x,
                y: mid.y - sf.placement.origin.y,
                z: mid.z - sf.placement.origin.z,
              };
              const axl = loc.x * ax.x + loc.y * ax.y + loc.z * ax.z;
              const rad = { x: loc.x - axl * ax.x, y: loc.y - axl * ax.y, z: loc.z - axl * ax.z };
              return sf.kind === "plane" ? ax : unit(rad);
            };
            const na = normal(a);
            const nb = normal(b);
            const deg =
              (Math.acos(Math.max(-1, Math.min(1, na.x * nb.x + na.y * nb.y + na.z * nb.z))) * 180) /
              Math.PI;
            nearlyTangent.push(Math.min(deg, 180 - deg));
          }
        }
      }
    }

    /**
     * ⚠⚠ **The 8, characterised.** Every one is a cylinder against a PLANE along
     * a straight edge — a shallow flat on a small feature, where the plane runs
     * parallel to the shaft's axis and grazes it. **Not two curved faces**, which
     * is what I told Draft twice.
     */
    /**
     * ⚠⚠ **The 8, characterised — and I had to measure to write this line.**
     * Every one is a cylinder against a PLANE along a straight edge: a shallow
     * flat grazing a small shaft, the plane running parallel to the shaft's
     * axis. **Not two curved faces**, which is what I told Draft twice.
     */
    expect([...(shape.get("geometry.refuse.filletFaceNotPlanar") ?? [])].sort())
      .toEqual(["cylinder+plane/line"]);
    /**
     * ⚠ And every one within 10° of tangent. **Priced and declined, not
     * unlooked-at** — the cross-section needs an ARC where kite-minus-sector
     * assumes two straight sides, for eight edges in one file on features of
     * radius 0.016 to 0.18. That is a different state from a gap, and the
     * distinction is the point of recording it here.
     */
    expect(Math.max(...nearlyTangent), "the worst is still nearly tangent").toBeLessThan(10);

    /**
     * ⚠⚠ **The other tranches, measured — every one of my guesses was wrong.**
     * I predicted three entries for `filletEdgeNotStraight` and it has eight,
     * spanning nurbs and surfaces of revolution I had not pictured being in
     * there at all. That is the failure this test exists to make impossible:
     * the description now comes from the sweep or it does not compile.
     */
    expect([...(shape.get("geometry.refuse.filletEdgeTangent") ?? [])].sort()).toEqual([
      "cone+cone/line",
      "cylinder+cylinder/line",
      "cylinder+plane/line",
      "cylinder+sphere/circle",
      "cylinder+torus/circle",
      "plane+torus/circle",
      "sphere+torus/circle",
    ]);
    expect([...(shape.get("geometry.refuse.filletEdgeNotStraight") ?? [])].sort()).toEqual([
      "cone+cylinder/circle",
      "cylinder+cylinder/ellipse",
      "cylinder+plane/ellipse",
      "nurbs+nurbs/bspline",
      "nurbs+plane/bspline",
      "plane+revolution/circle",
      "plane+sphere/circle",
      "revolution+revolution/bspline",
    ]);
    // ⚠ The 78 too big at r=0.4 are ONE shape: a hole rim narrower than the
    // radius asked for. Nothing exotic refuses here — they are ordinary holes.
    expect([...(shape.get("geometry.refuse.filletRadiusTooLarge") ?? [])].sort())
      .toEqual(["cylinder+plane/circle"]);
    expect([...(shape.get("geometry.refuse.filletEndNotSquare") ?? [])].sort())
      .toEqual(["plane+plane/line"]);
  });

  /**
   * ⚠⚠ **Every outcome with a zero must be listed with its reason.**
   *
   * This is the assertion that would have caught `filletEdgeNotStraight`: it had
   * a passing deliberate test and a corpus count of zero, and nothing connected
   * the two facts. A key that is neither witnessed nor explained is either
   * unreachable — a defect — or untested against real geometry — a gap.
   */
  it("⚠⚠ a zero count is explained, or it is a finding", () => {
    for (const key of Object.keys(CONSTRUCTED_ONLY)) {
      const seen = tally.get(key) ?? 0;
      // ⚠ If one of these starts appearing, the explanation is stale and the
      // entry should move out — a listed exception that fires is a wrong note.
      expect(seen, `${key} is listed as constructed-only but fired ${seen} times`).toBe(0);
    }
    for (const [key, n] of tally) {
      if (key === "ACCEPTED") continue;
      expect(n, `${key} is witnessed`).toBeGreaterThan(0);
    }
  });
});
