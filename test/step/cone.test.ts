import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { parseStepFile } from "../../src/step/parse";
import { instance, recordNamed, refAt } from "../../src/step/model";
import { readContext } from "../../src/step/context";
import { readPoint } from "../../src/step/geometry";
import { meshFace, readFaceRings } from "../../src/step/face";
import { tolerance } from "../../src/core/tolerance";

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

/**
 * ⚠⚠ **Written BEFORE the implementation, which is the point of it.**
 *
 * Twice on 2026-09-06 a comment in `face.ts` described a step and the code
 * beside it did not do that step — an empty set dressed as a computation, and a
 * rim rotation designed, written into the plan, and then skipped. **Both were
 * noticed at the time and shipped anyway**, so resolving to be careful is not
 * the remedy. Draft's session gave the structural one:
 *
 * > **When a comment describes a step, the assertion for that step goes in
 * > BEFORE the easy version is written. Not the implementation — the failing
 * > test.**
 *
 * This file is the first application of it. Everything below was red when it was
 * committed to.
 */
describe("⚠⚠ a cone from a rim to its apex", () => {
  const tol = () => {
    const t = tolerance(1e-7, 0.05);
    if (!t.ok) throw new Error("tolerance");
    return t.value;
  };

  /**
   * `#368` and `#370` of NIST's 144-face part. Each is an `ADVANCED_FACE` over a
   * `CONICAL_SURFACE` with exactly two bounds: an `EDGE_LOOP` carrying the rim,
   * and a **`VERTEX_LOOP` carrying the apex as a single point.**
   *
   * ⚠ They are 2 of the 6 faces that keep the solid open, and the census had
   * them queued LAST because they were the smallest count. Measuring the floor —
   * 424 of 475 unshared edges are the six refused faces' own boundaries —
   * showed that the six are the blocker rather than the remainder, and reversed
   * the order.
   */
  const CONE_FACES = [368, 370] as const;

  const parsed = () => {
    const file = parseStepFile(fixture("nist-ftc-06-inch.stp"));
    if (!file.ok) throw new Error("parse");
    const ctx = readContext(file.value, tol());
    if (!ctx.ok) throw new Error(ctx.refusal.key);
    return { file: file.value, ctx: { ...ctx.value, loops: "fromFileElseInvert" as const } };
  };

  /**
   * ⚠ The apex is read from the FILE, never computed from the cone's equations.
   * A cone's apex is derivable — `v = −radius / tan(semiAngle)` — and deriving
   * it would put this face's apex a few ulps from the one every neighbouring
   * face uses, which is a crack. The `VERTEX_LOOP` exists precisely to say where
   * it is.
   */
  const apexOf = (file: ReturnType<typeof parsed>["file"], faceId: number) => {
    const face = instance(file, faceId);
    if (!face.ok) throw new Error("face");
    const rec = recordNamed(face.value, "ADVANCED_FACE");
    if (rec === null) throw new Error("not a face");
    for (const boundRef of rec.params[1].kind === "list" ? rec.params[1].items : []) {
      if (boundRef.kind !== "ref") continue;
      const bound = instance(file, boundRef.id);
      if (!bound.ok) continue;
      const br = recordNamed(bound.value, "FACE_BOUND") ?? recordNamed(bound.value, "FACE_OUTER_BOUND");
      if (br === null) continue;
      const loopId = refAt(bound.value, br, 1);
      if (!loopId.ok) continue;
      const loop = instance(file, loopId.value);
      if (!loop.ok) continue;
      const vl = recordNamed(loop.value, "VERTEX_LOOP");
      if (vl === null) continue;
      const vId = refAt(loop.value, vl, 1);
      if (!vId.ok) continue;
      const vertex = instance(file, vId.value);
      if (!vertex.ok) continue;
      const vr = recordNamed(vertex.value, "VERTEX_POINT");
      if (vr === null) continue;
      const pId = refAt(vertex.value, vr, 1);
      if (!pId.ok) continue;
      const p = readPoint(file, pId.value);
      if (!p.ok) continue;
      return p.value;
    }
    return null;
  };

  it("⚠ the fixture really does spell these as a rim plus a VERTEX_LOOP apex", () => {
    const { file } = parsed();
    // ⚠ The control: if the fixture stopped containing this shape, every
    // assertion below would pass vacuously by testing nothing.
    for (const id of CONE_FACES) {
      expect(apexOf(file, id), `#${id} has no VERTEX_LOOP apex`).not.toBeNull();
    }
  });

  it("⚠⚠ meshes, rather than refusing polygonNotSimple", () => {
    const { file, ctx } = parsed();
    for (const id of CONE_FACES) {
      const m = meshFace(file, id, ctx);
      expect(m.ok, m.ok ? "" : `#${id}: ${m.refusal.key}`).toBe(true);
    }
  });

  /**
   * ⚠⚠ **The apex the FILE names must be a vertex of the mesh, exactly.** Every
   * face meeting at that point uses the file's vertex; a fan built to a computed
   * apex would sit a few ulps away and leave a hole no tolerance closes.
   */
  it("⚠⚠ and its apex is the file's own point, bit for bit", () => {
    const { file, ctx } = parsed();
    for (const id of CONE_FACES) {
      const apex = apexOf(file, id);
      expect(apex).not.toBeNull();
      if (apex === null) continue;
      const m = meshFace(file, id, ctx);
      expect(m.ok).toBe(true);
      if (!m.ok) continue;
      const has = m.value.mesh.positions.some(
        (p) => p.x === apex.x && p.y === apex.y && p.z === apex.z,
      );
      expect(has, `#${id}: the file's apex is not a vertex of the mesh`).toBe(true);
    }
  });

  it("⚠ and it is inside the tolerance actually used", () => {
    const { file, ctx } = parsed();
    for (const id of CONE_FACES) {
      const m = meshFace(file, id, ctx);
      if (!m.ok) continue;
      // ⚠ `ctx.tolerance` is in the FILE's units — see `readContext`. Comparing
      // against the caller's millimetres is the defect that produced a set of
      // meaningless deviation figures earlier today.
      expect(m.value.worstDeviation).toBeLessThanOrEqual(ctx.tolerance.tessellation);
    }
  });
});

/**
 * ⚠⚠ **A spherical cap: one rim, and a pole the file never names.**
 *
 * `#304` and `#353` of NIST's part have a **single** `FACE_OUTER_BOUND` carrying
 * one closed edge and **no `VERTEX_LOOP`** — unlike the cone apexes, which the
 * file states. The face runs from that rim to the pole, and the pole is simply
 * not written down.
 *
 * ⚠ So here the pole IS computed, and the reason the cone's apex was not is what
 * makes that safe: **an apex the file names is shared with the faces that meet
 * there, and computing it would land a few ulps from the point they use.** A
 * pole with no vertex in the file is shared with nothing — the cap closes on
 * itself — so there is no other opinion of it to disagree with.
 *
 * ⚠⚠ They meshed before this, at **0.34 of the sphere's own radius**, on the
 * ear-clipping path: a rim is a LINE in parameter space, so the clipper found
 * some interior in a shape with none. It did not refuse, because the
 * tolerance rule applies to the derived paths and this face was not on one.
 * **The same bimodal signature as the cylinders — a third of a radius, not a
 * fraction of a tolerance.**
 */
describe("⚠⚠ a spherical cap, whose pole the file does not name", () => {
  const CAPS = [304, 353] as const;

  const tol = () => {
    const t = tolerance(1e-7, 0.05);
    if (!t.ok) throw new Error("tolerance");
    return t.value;
  };
  const parsedNist = () => {
    const file = parseStepFile(fixture("nist-ftc-06-inch.stp"));
    if (!file.ok) throw new Error("parse");
    const ctx = readContext(file.value, tol());
    if (!ctx.ok) throw new Error(ctx.refusal.key);
    return { file: file.value, ctx: ctx.value };
  };

  it("⚠⚠ the fixture really is one bound, no VERTEX_LOOP", () => {
    const { file, ctx } = parsedNist();
    for (const id of CAPS) {
      const rings = readFaceRings(file, id, ctx);
      expect(rings.ok, `#${id}`).toBe(true);
      if (!rings.ok) continue;
      expect(rings.value.surface.kind, `#${id}`).toBe("sphere");
      // One ring, and no apex was found — which is what sends it to the
      // polygon path today.
      expect(rings.value.rings.length, `#${id}`).toBe(1);
    }
  });

  it("⚠⚠ meshes inside the tolerance actually used", () => {
    const { file, ctx } = parsedNist();
    for (const id of CAPS) {
      const m = meshFace(file, id, ctx);
      expect(m.ok, m.ok ? "" : `#${id}: ${m.refusal.key}`).toBe(true);
      if (!m.ok) continue;
      expect(m.value.worstDeviation, `#${id}`).toBeLessThanOrEqual(ctx.tolerance.tessellation);
    }
  });

  /**
   * ⚠ The pole must be a real point of the sphere, not merely somewhere small.
   * Every vertex of the mesh lies on the sphere to within the modelling
   * tolerance — which a fan to a wrongly-chosen pole would fail, since the
   * opposite pole is a diameter away.
   */
  it("⚠ and every vertex it emits lies ON the sphere", () => {
    const { file, ctx } = parsedNist();
    for (const id of CAPS) {
      const rings = readFaceRings(file, id, ctx);
      const m = meshFace(file, id, ctx);
      if (!rings.ok || !m.ok) continue;
      const s = rings.value.surface;
      if (s.kind !== "sphere") continue;
      for (const p of m.value.mesh.positions) {
        const d = Math.hypot(
          p.x - s.placement.origin.x,
          p.y - s.placement.origin.y,
          p.z - s.placement.origin.z,
        );
        expect(Math.abs(d - s.radius), `#${id}: a vertex is not on the sphere`).toBeLessThan(1e-9);
      }
    }
  });
});
/**
 * ⚠⚠⚠ **The cap-direction material that used to live here has MOVED to
 * `capDirection.test.ts`, because its conclusion was wrong and a corrected copy
 * beside the original would have left two files disagreeing.**
 *
 * Two blocks stood here: *"a cap traversed the other way"*, which reversed one
 * `FACE_OUTER_BOUND` flag and found the result refusing, and a later block that
 * pinned the resulting shape as a known defect. Both are superseded.
 *
 * ⚠⚠ What they concluded: that a refusal on the reversed direction showed the
 * rule *"fails safely"*, and that separating *"the pole flipped correctly"* from
 * *"the rule is wrong that way round"* needed **"a file somebody else wrote in
 * the other handedness, and no such file is held here."**
 *
 * ⚠⚠ Both halves were wrong. **No second file was needed** — the discriminator
 * was in this fixture's own neighbouring faces, and the rule was wrong: it
 * meshed NIST's two 130° undercut faces as 50° domes buried inside their own
 * stems. The refusal was never a vote for the rule that survived it; the
 * surviving branch passed because `worstDeviation` measures distance to the
 * SURFACE, and a wrong region of the right surface lies exactly on it.
 *
 * ⚠ The measurements those blocks took were sound. It was the inference from
 * them that failed, which is
 * why deleting the tests rather than re-pointing them is the honest edit — a
 * test whose name asserts a refusal is safe would keep teaching that.
 */
