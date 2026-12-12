import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { meshBoolean, weldMesh, weldToSolidMesh } from "../../src/mesh/csg";
import { silhouette } from "../../src/mesh/silhouette";
import { shell } from "../../src/nurbs/shell";
import { importStep } from "../../src/step/import";
import { tolerance } from "../../src/core/tolerance";
import { v3, type Vec3 } from "../../src/core/vec";

const tol = () => {
  const t = tolerance(1e-7, 0.05);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

const dir = new URL("../step/fixtures/", import.meta.url);

/**
 * ⚠ Imported ONCE. Re-importing per test cost 88 s on the first version of this
 * file, all of it re-parsing the same 24 solids.
 */
let cached: { id: string; sd: { mesh: { positions: readonly Vec3[]; triangles: readonly (readonly [number, number, number])[] } } }[] | null = null;
const corpus = () => (cached ??= buildCorpus());
/**
 * ⚠⚠ **The extension filter is asserted, not trusted.** This corpus is every
 * `.step` file in the directory — and on 2026-09-06 a `.stp` arrived
 * (`nist-ftc-06-inch.stp`, from NIST) and was **silently invisible to every test
 * here**, because nothing checked that `.step` was the whole of it.
 *
 * ⚠ It is excluded on purpose — that file meshes nothing, so it would add a
 * second empty-mesh member and no coverage — but *on purpose* and *by accident*
 * look identical from inside a passing suite. This is the difference, written
 * down: any new extension in this directory fails here until somebody says
 * which it is.
 */
/**
 * ⚠ `units/` holds INCH twins of `h.step` and `i.step` — the same geometry with
 * one entity changed, so sweeping them here would mesh the same solids twice
 * and report the duplicates as coverage. They are accounted for by
 * `test/step/unitTwins.test.ts`, which is what this list is asking.
 *
 * ⚠⚠ Dropping them beside the originals instead cost 84 seconds against a
 * 30-second ceiling, because the two they duplicate are the most expensive in
 * the corpus.
 */
const declaredNonStep = ["nist-ftc-06-inch.stp", "PROVENANCE.md", "manifest.json", "units"];
const buildCorpus = () => {
  const unexpected = readdirSync(dir).filter(
    (f) => !f.endsWith(".step") && !declaredNonStep.includes(f),
  );
  if (unexpected.length > 0) {
    throw new Error(`fixtures/ gained files no test accounts for: ${unexpected.join(", ")}`);
  }
  return readdirSync(dir)
    .filter((f) => f.endsWith(".step"))
    .sort()
    .flatMap((name) => {
      const r = importStep(readFileSync(new URL(name, dir), "utf8"), tol());
      if (!r.ok) return [];
      return r.value.solids.map((sd, k) => ({ id: `${name}#${k}`, sd }));
    });
};

/**
 * ⚠⚠ **The crossing between this package's two mesh shapes, and the reason it
 * is a WELD and not a field rename.**
 *
 * Every producer here — `importStep`, `tessellateSurface`, the fillet mesher —
 * builds a mesh face by face, so a cube corner arrives as three indices at one
 * position. Every operation requires each edge to be used exactly twice, which
 * per-face output never is. Until 2026-09-06 nothing in this package crossed
 * that seam, and a consumer's only option was to hand-write the rename — which
 * compiles, and then refuses on almost everything.
 */
describe("⚠⚠ weldToSolidMesh — a produced mesh made operable", () => {
  it("welds a cube's 24 per-face corners down to 8", () => {
    const r = importStep(readFileSync(new URL("a.step", dir), "utf8"), tol());
    if (!r.ok) throw new Error(r.refusal.key);
    const m = r.value.solids[0].mesh;
    expect(m.positions.length).toBe(24);
    expect(weldToSolidMesh(m).vertices.length).toBe(8);
    // ⚠ Triangles are not lost — 12 of them, a cube. Only names change.
    expect(weldToSolidMesh(m).triangles.length).toBe(m.triangles.length);
  });

  /**
   * ⚠⚠ **This is the measurement that chose the design.** With `meshBoolean`
   * NOT welding — which is how it was until today — a bare field rename got
   * **2 of 24** solids through and the other 22 refused `meshNotClosed`: a key
   * naming a GRAPH property, an edge used once, about bodies that enclose their
   * volume perfectly.
   *
   * ⚠ Now every entry point welds, so both paths reach 22. The two that refuse
   * are the two that should: `cracked-shell.step` is a shell with a face
   * removed, and `h.step#1` is declared open by the file itself.
   */
  /**
   * ⚠ `subtract` against a far-away unit cube, not a self-union. Both operand
   * guards run identically, and `boxesTouch` then returns `noop` before the BSP
   * — which is the whole cost. The self-union version of this test took **88
   * seconds**; this one measures the same acceptance in under one.
   */
  const FAR: { vertices: readonly Vec3[]; triangles: readonly (readonly [number, number, number])[] } = {
    vertices: [v3(1e4, 1e4, 1e4), v3(1e4 + 1, 1e4, 1e4), v3(1e4, 1e4 + 1, 1e4), v3(1e4, 1e4, 1e4 + 1)],
    triangles: [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]],
  };
  const accepts = (m: { vertices: readonly Vec3[]; triangles: readonly (readonly [number, number, number])[] }) =>
    meshBoolean(m, FAR, "subtract", tol()).ok;

  it("⚠⚠ every solid in the STEP corpus that should be operable, is", () => {
    /**
     * ⚠⚠ **These numbers moved on 2026-09-06 when `a-inch.step` joined the
     * corpus, and that is the exact pin working rather than failing.** A
     * population change is now something a person has to state: 24 solids
     * became 25, and every count below had to be re-derived and re-justified
     * instead of sliding under a lower bound.
     */
    const rows = corpus();
    expect(rows.length).toBe(26);
    const refused = rows.filter(({ sd }) => !accepts(weldToSolidMesh(sd.mesh)));
    expect(refused.map((r) => r.id).sort()).toEqual(["cracked-shell.step#0", "h.step#1"]);
  });

  it("⚠ and a bare field rename now reaches the same 22, because the entry points weld", () => {
    const bare = (sd: { mesh: { positions: readonly Vec3[]; triangles: readonly (readonly [number, number, number])[] } }) => ({
      vertices: sd.mesh.positions,
      triangles: sd.mesh.triangles,
    });
    const refused = corpus().filter(({ sd }) => !accepts(bare(sd)));
    expect(refused.map((r) => r.id).sort()).toEqual(["cracked-shell.step#0", "h.step#1"]);
  });

  /**
   * ⚠⚠ **A weld that silently did nothing would pass every test above**, since
   * 22 of 24 also pass unwelded now. This is the non-vacuity control: the weld
   * must actually merge, on the solids where merging is the point.
   */
  it("⚠⚠ the weld is not a no-op — 25 of 26 solids lose vertices to it", () => {
    const shrunk = corpus().filter(
      ({ sd }) => weldToSolidMesh(sd.mesh).vertices.length < sd.mesh.positions.length,
    );
    expect(shrunk.length).toBe(25);
    // ⚠ The one it does not shrink is NAMED, not counted: a 34-vertex open
    // shell with nothing to merge and nothing unreferenced.
    const same = corpus()
      .filter(({ sd }) => weldToSolidMesh(sd.mesh).vertices.length === sd.mesh.positions.length)
      .map((r) => r.id)
      .sort();
    /**
     * ⚠⚠ `a-no-pcurve.step#0` left this list later the same day. It joined as a
     * solid with six faces and ZERO triangles — every face refusing
     * `stepNoParameterCurve` — and it now **meshes in full**, because the
     * derivation reads its trimming loops by inverting the surface. **The
     * fixture did not change; the reader did.**
     */
    expect(same).toEqual(["h.step#1"]);
  });

  /**
   * ⚠⚠ **A LIVE WRONG ANSWER, and neither of the two things that hid it was a
   * missing test — both were a count nobody questioned.**
   *
   * `shell()` set `V = vertices.length`. Euler's formula is about the graph the
   * faces form, and a position no face mentions is not in that graph. Measured
   * before the fix:
   *
   *     torus.step   V=3364 stored  E=9747  F=6498   χ=115   genus **−56.5**
   *     d.step#0     V=2112 stored                   χ=159   genus **−78.5**
   *
   * ⚠ A torus has genus 1. `shell()` returned minus fifty-six and a half, with
   * no refusal, from a function whose own comment PROVES the genus is always a
   * whole number — a proof that is correct and whose premise was not.
   *
   * ⚠ It survived because every fixture with orphans is a curved import, and
   * every fixture whose genus anyone asserted is a box or a sphere with none.
   */
  it("⚠⚠ a torus imports as genus 1, not −56.5", () => {
    const r = importStep(readFileSync(new URL("torus.step", dir), "utf8"), tol());
    if (!r.ok) throw new Error(r.refusal.key);
    const m = weldToSolidMesh(r.value.solids[0].mesh);
    // 3364 stored, 115 of them referenced by no triangle.
    expect(r.value.solids[0].mesh.positions.length).toBe(3364);
    expect(m.vertices.length).toBe(3249);
    const s = shell(m.vertices, m.triangles.map((x) => ({ loop: [...x] })));
    expect(s.ok).toBe(true);
    if (!s.ok) return;
    expect(s.value.euler).toBe(0);
    expect(s.value.genus).toBe(1);
    expect(s.value.unreferenced).toBe(0);
  });

  it("⚠ and shell() reports the slack rather than hiding or refusing it", () => {
    const r = importStep(readFileSync(new URL("torus.step", dir), "utf8"), tol());
    if (!r.ok) throw new Error(r.refusal.key);
    // The raw import, unwelded: the orphans are still there and now VISIBLE.
    const raw = r.value.solids[0].mesh;
    const s = shell(raw.positions, raw.triangles.map((x) => ({ loop: [...x] })));
    expect(s.ok).toBe(true);
    if (!s.ok) return;
    expect(s.value.unreferenced).toBe(115);
    // ⚠ And the genus is right anyway, because V no longer counts them.
    expect(s.value.genus).toBe(1);
  });

  /**
   * ⚠⚠ **The non-vacuity control for the orphan count.** 272 of 10,337
   * positions across the corpus were referenced by no triangle — 2.63% — and
   * 280 since 2026-09-24: the 8 positions the pole fix adds (the second
   * spelling of a pole, see `stored` below) are orphans too, because a triangle
   * with both spellings as corners has two coincident corners and is dropped.
   * The weld removes them like the rest. A test
   * asserting "no orphans after welding" proves nothing unless there were
   * orphans before it.
   */
  it("⚠⚠ 280 orphan positions exist before the weld, and none after", () => {
    let before = 0;
    let stored = 0;
    let after = 0;
    for (const { sd } of corpus()) {
      const used = new Set<number>();
      for (const [a, b, c] of sd.mesh.triangles) { used.add(a); used.add(b); used.add(c); }
      before += sd.mesh.positions.length - used.size;
      stored += sd.mesh.positions.length;
      const w = weldToSolidMesh(sd.mesh);
      const u2 = new Set<number>();
      for (const [a, b, c] of w.triangles) { u2.add(a); u2.add(b); u2.add(c); }
      after += w.vertices.length - u2.size;
    }
    // ⚠ 10,385 until 2026-09-23: `h.step`'s surface of revolution refines
    // less once its deviation is measured to the nearest point (10,296), and
    // one more once a triangle's worst point is found rather than sampled
    // (10,297), fewer once curved faces are seeded in the metric (10,256),
    // and fewer still once surfaces of revolution are too (8,875). Then 8,883:
    // a pole now keeps BOTH its parameter spellings in the ring (`atPole`,
    // `face.ts`), which is one more position at an identical 3D point where a
    // face's boundary passes through a pole; the weld merges them again.
    // ⚠⚠ 8,289 since 2026-09-24, when B-spline and swept triangles began to be
    // measured to the NEAREST surface point: `e.step` 782 → 200 positions
    // (1,352 → 188 triangles, reported 1.0τ and found at 0.51τ by an
    // independent nearest-point check; the old figure read its developable
    // patch's tangential parameter slip as distance) and `h.step` 899 → 887.
    // The orphans are the pole's, and stay 280.
    expect(stored).toBe(8289);
    expect(before).toBe(280);
    expect(after).toBe(0);
  });

  it("⚠ welding twice changes nothing — it is idempotent", () => {
    for (const { id, sd } of corpus()) {
      const once = weldToSolidMesh(sd.mesh);
      const twice = weldMesh(once);
      expect(twice.vertices.length, id).toBe(once.vertices.length);
      expect(twice.triangles.length, id).toBe(once.triangles.length);
    }
  });

  it("⚠ silhouette agreed all along, which is why the asymmetry was worth closing", () => {
    // silhouette has welded since it was written; it accepted the raw rename
    // on the same 22 while the other three refused it.
    const refused = corpus().filter(
      ({ sd }) => !silhouette({ vertices: sd.mesh.positions, triangles: sd.mesh.triangles }, v3(0, 0, 1), tol()).ok,
    );
    expect(refused.map((r) => r.id).sort()).toEqual(["cracked-shell.step#0", "h.step#1"]);
  });
});

/**
 * ⚠⚠ **The invariant the proof in `shell()` establishes, asserted where the
 * proof is made — because that proof was true and its premise was not.**
 *
 * `shell()` argues that `genus` is always a whole number: the winding check
 * requires every edge walked once in each direction, a winding with that
 * property IS an orientation, and every closed orientable surface has
 * `χ = 2 − 2g`, which is even. The argument is sound. It is about the graph's
 * own `V`, and for weeks the line beneath it passed `vertices.length` instead —
 * so a torus came back at **genus −56.5** and nothing objected.
 *
 * ⚠⚠ **A non-integer genus is a SELF-REFUTING output**: the function could have
 * detected its own wrongness from its own result, and did not. Draft's session
 * named that, and it is the sharper form of the whole incident — *a correct
 * proof beside the code is more dangerous than no comment, because it moves the
 * reader from "is this line right" to "is the reasoning sound", and the
 * reasoning was.*
 *
 * ⚠ **Asserted here rather than refused at runtime, deliberately.** `shell()`
 * once carried exactly such a guard — a `shellNotOrientable` refusal on an odd
 * Euler characteristic — and this repository DELETED it under the rule that
 * removes refusals nobody can trigger. That decision was right and is not
 * quietly reversed here: the thing that failed was never an unorientable
 * surface, it was this function's own arithmetic disagreeing with its own
 * proof, and **the place to catch a function contradicting itself is a test
 * over every input the suite has, not a refusal the caller has to read.**
 */
describe("⚠⚠ genus is a whole number, over every body the suite can build", () => {
  it("holds for all 26 STEP solids — welded and raw", () => {
    let checked = 0;
    for (const { id, sd } of corpus()) {
      for (const [how, m] of [
        ["welded", weldToSolidMesh(sd.mesh)],
        ["raw", { vertices: sd.mesh.positions, triangles: sd.mesh.triangles }],
      ] as const) {
        const s = shell(m.vertices, m.triangles.map((x) => ({ loop: [...x] })));
        if (!s.ok) continue;
        checked++;
        expect(Number.isInteger(s.value.genus), `${id} ${how}: genus ${s.value.genus}`).toBe(true);
        // χ = 2 − 2g is the identity the proof rests on. Assert it, not just
        // integrality — an even χ from the wrong V is still the wrong answer.
        expect(s.value.euler, `${id} ${how}`).toBe(2 - 2 * s.value.genus);
      }
    }
    /**
     * ⚠⚠ Non-vacuity: `continue` on a refusal means an all-refusing corpus
     * would pass this silently, so the count is pinned.
     *
     * ⚠ **26, not 52, and the shortfall is the weld's whole justification**:
     * 24 of 26 solids build a shell once welded, and only **2** do so raw —
     * `torus.step#0` and `d.step#0`, the two that were already index-manifold.
     * The other 21 refuse `shellEdgeNotShared` unwelded. That asymmetry, seen
     * from a second direction, is why `weldToSolidMesh` exists.
     */
    expect(checked).toBe(26);
  });

  it("⚠ and the torus is the one that says which V is meant", () => {
    const r = importStep(readFileSync(new URL("torus.step", dir), "utf8"), tol());
    if (!r.ok) throw new Error(r.refusal.key);
    const raw = r.value.solids[0].mesh;
    const s = shell(raw.positions, raw.triangles.map((x) => ({ loop: [...x] })));
    expect(s.ok).toBe(true);
    if (!s.ok) return;
    // 115 positions in the array that no triangle names. Counting them into V
    // is what produced −56.5; the count is reported, and χ ignores them.
    expect(s.value.unreferenced).toBe(115);
    expect(s.value.genus).toBe(1);
    expect(s.value.euler).toBe(0);
  });
});
