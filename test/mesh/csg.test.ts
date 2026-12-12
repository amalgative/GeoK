import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { v3 } from "../../src/core/vec";
import { meshBoolean, type Mesh } from "../../src/mesh/csg";

const tol = () => {
  const t = tolerance(1e-9, 1e-6);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

/** An axis-aligned box, wound OUTWARD. Volume is exactly the product of sides. */
const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): Mesh => ({
  vertices: [
    v3(x0, y0, z0), v3(x1, y0, z0), v3(x1, y1, z0), v3(x0, y1, z0),
    v3(x0, y0, z1), v3(x1, y0, z1), v3(x1, y1, z1), v3(x0, y1, z1),
  ],
  triangles: [
    [0, 3, 2], [0, 2, 1], [4, 5, 6], [4, 6, 7],
    [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5],
    [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7],
  ],
});

const solid = (r: ReturnType<typeof meshBoolean>) => {
  if (!r.ok) throw new Error(`refused: ${r.refusal.key}`);
  if (r.value.kind !== "solid") throw new Error(`expected a solid, got ${r.value.kind}`);
  return r.value;
};

/**
 * ⚠⚠ **Ten outcomes, scoped deliberately, and nothing beyond them.**
 *
 * What Draft depends on is `manifold-3d` for MESH booleans, triangles in and
 * triangles out. Displacing that needs no B-rep. Draft's PM scoped this to the
 * ten geometric outcomes their own suite tests, and asked that it stop if it
 * grew past answering them.
 *
 * ⚠ Every expectation here is a closed form. Two unit boxes overlapping by half
 * give a union of 1.5, an intersection of 0.5 and a difference of 0.5, exactly,
 * with no oracle involved.
 */
describe("meshBoolean — the ten outcomes", () => {
  const A = box(0, 0, 0, 1, 1, 1);
  const B = box(0.5, 0, 0, 1.5, 1, 1);
  const DISJOINT = box(5, 5, 5, 6, 6, 6);
  const ENCLOSING = box(-1, -1, -1, 2, 2, 2);

  describe("overlapping bodies, where the volumes are exact", () => {
    it("unions to 1 + 1 − 0.5", () => {
      expect(solid(meshBoolean(A, B, "union", tol())).volume).toBeCloseTo(1.5, 9);
    });

    it("intersects to the overlap alone", () => {
      expect(solid(meshBoolean(A, B, "intersect", tol())).volume).toBeCloseTo(0.5, 9);
    });

    it("subtracts to what is left", () => {
      expect(solid(meshBoolean(A, B, "subtract", tol())).volume).toBeCloseTo(0.5, 9);
    });

    /**
     * ⚠⚠ Winding is not decoration. A signed volume comes out NEGATIVE for a
     * body wound inside out, and an inside-out result is a perfectly valid
     * closed surface — `shell.test.ts` found exactly that on a hand-written
     * tetrahedron. So the sign is the only thing that catches it, and every
     * result above is asserted positive rather than absolute.
     */
    it("keeps every result wound OUTWARD", () => {
      for (const op of ["union", "intersect", "subtract"] as const) {
        expect(solid(meshBoolean(A, B, op, tol())).volume, op).toBeGreaterThan(0);
      }
    });
  });

  describe("bodies that do not touch", () => {
    it("unions disjoint solids into one body, which is not an error", () => {
      expect(solid(meshBoolean(A, DISJOINT, "union", tol())).volume).toBeCloseTo(2, 9);
    });

    /**
     * ⚠ `noop` and `empty` are different answers and the distinction is
     * load-bearing. Nothing happened is not the same as your part vanished, and
     * Draft separates them for the same reason.
     */
    /**
     * ⚠⚠ **A non-finite coordinate refused, because it used to be ANSWERED.**
     *
     * Until 2026-09-06 a NaN or Infinity in one vertex returned `empty` for
     * `union` and `intersect` — telling the drafter their part vanished — and
     * `meshNotClosed` for `subtract`, on a mesh that is closed. NaN loses every
     * comparison silently, so nothing downstream objected.
     *
     * ⚠ `silhouette` already refused the same mesh with this key. The two
     * disagreed, and it was found by enumerating both refusal surfaces for an
     * adoption comparison rather than by anything failing.
     */
    it("⚠⚠ refuses a non-finite coordinate rather than reporting an empty result", () => {
      const bad: Mesh = {
        vertices: [v3(Number.NaN, 0, 0), ...A.vertices.slice(1)],
        triangles: A.triangles,
      };
      for (const op of ["union", "subtract", "intersect"] as const) {
        const r = meshBoolean(bad, A, op, tol());
        expect(r.ok, op).toBe(false);
        if (r.ok) continue;
        expect(r.refusal.key, op).toBe("geometry.refuse.coordinateNotFinite");
      }
      const inf: Mesh = {
        vertices: [v3(Number.POSITIVE_INFINITY, 0, 0), ...A.vertices.slice(1)],
        triangles: A.triangles,
      };
      const r = meshBoolean(inf, A, "union", tol());
      expect(r.ok).toBe(false);
    });

    it("reports a NO-OP for operations on bodies that do not overlap", () => {
      for (const op of ["subtract", "intersect"] as const) {
        const r = meshBoolean(A, DISJOINT, op, tol());
        expect(r.ok, op).toBe(true);
        if (!r.ok) continue;
        expect(r.value.kind, op).toBe("noop");
      }
    });
  });

  describe("enclosure", () => {
    it("reports EMPTY when a subtraction removes everything", () => {
      const r = meshBoolean(A, ENCLOSING, "subtract", tol());
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.kind).toBe("empty");
    });

    it("intersects to the whole of the enclosed body", () => {
      expect(solid(meshBoolean(A, ENCLOSING, "intersect", tol())).volume).toBeCloseTo(1, 9);
    });
  });

  /**
   * ⚠⚠ **Two cases added because mutants survived, not because they were
   * planned** — both were guards whose teeth were unproven.
   */
  describe("cases the first pass never reached", () => {
    /**
     * ⚠ Subtracting a body from itself. Every other empty result here comes
     * back with no triangles at all; this one produces geometry whose volume
     * has collapsed, which is the only path that reaches the volume threshold.
     * Removing that threshold survived the whole file until this existed.
     */
    it("reports EMPTY for a body subtracted from itself", () => {
      const r = meshBoolean(A, A, "subtract", tol());
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.kind).toBe("empty");
    });

    it("intersects a body with itself to its own volume", () => {
      expect(solid(meshBoolean(A, A, "intersect", tol())).volume).toBeCloseTo(1, 9);
    });

    /**
     * ⚠⚠ **At 1e7, which is where a flat 1e-9 stops being expressible.** This
     * repository measured that boundary at about 4.5e6: past it the spacing
     * between doubles exceeds the tolerance, and a plane epsilon that does not
     * scale is asking the arithmetic for something it cannot give. Making the
     * epsilon absolute survived every test until these three existed.
     *
     * ⚠ A site plan spanning ten kilometres in millimetres is exactly here, so
     * this is a real drawing rather than a stress case.
     */
    it("is exact at 1e7, where an unscaled plane epsilon would not be", () => {
      const S = 1e7;
      const bigA = box(S, S, S, S + 1, S + 1, S + 1);
      const bigB = box(S + 0.5, S, S, S + 1.5, S + 1, S + 1);
      expect(solid(meshBoolean(bigA, bigB, "union", tol())).volume).toBeCloseTo(1.5, 6);
      expect(solid(meshBoolean(bigA, bigB, "intersect", tol())).volume).toBeCloseTo(0.5, 6);
      expect(solid(meshBoolean(bigA, bigB, "subtract", tol())).volume).toBeCloseTo(0.5, 6);
    });
  });

  /**
   * ⚠⚠ **Degenerate contact — the classic way a BSP boolean goes wrong**, and
   * the cases that establish `meshBooleanNotClosed` had no reachable trigger.
   * Coplanar faces are where clipping usually produces a surface with a hole;
   * these all come back closed and exact.
   */
  describe("bodies that touch without overlapping", () => {
    it("handles face-to-face, edge-to-edge and corner-to-corner contact", () => {
      const pairs = [
        ["face", box(0, 0, 0, 1, 1, 1), box(1, 0, 0, 2, 1, 1)],
        ["edge", box(0, 0, 0, 1, 1, 1), box(1, 1, 0, 2, 2, 1)],
        ["corner", box(0, 0, 0, 1, 1, 1), box(1, 1, 1, 2, 2, 2)],
      ] as const;
      for (const [name, x, y] of pairs) {
        expect(solid(meshBoolean(x, y, "union", tol())).volume, name).toBeCloseTo(2, 9);
      }
    });

    it("subtracts a body it only touches, leaving the original volume", () => {
      const r = meshBoolean(box(0, 0, 0, 1, 1, 1), box(1, 0, 0, 2, 1, 1), "subtract", tol());
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      // ⚠ Either answer is correct here — nothing was removed, so a `noop` and
      // a solid of volume 1 say the same thing. Asserting both alternatives
      // rather than pinning whichever the BSP happens to produce.
      if (r.value.kind === "solid") expect(r.value.volume).toBeCloseTo(1, 9);
      else expect(r.value.kind).toBe("noop");
    });
  });

  /**
   * ⚠⚠ **A REAL LIMITATION, found by the rotated sweep Draft asked for, and it
   * corrects something I reported as untestable.**
   *
   * Two 10-cubes overlapping by 5, rotated through 40 orientations, intersected
   * — the exact answer is 500 every time:
   *
   *     at the origin        0 / 40 wrong    worst relative error 5.7e-16
   *     shifted to 1e7      39 / 40 REFUSED
   *
   * ⚠ It **refuses**, which is the right failure — no wrong volume is ever
   * returned. But the boolean is unusable on rotated bodies at survey
   * coordinates, and that is a limitation a caller must know about.
   *
   * ⚠⚠ The cause is the exact-equality weld. Split points computed on two
   * adjacent polygons agree bit-for-bit at the origin and do **not** at 1e7, so
   * every split edge becomes a T-junction, and the vector-area check catches
   * it. Draft avoids this by subtracting the origin *before* building the mesh;
   * doing it afterwards does not recover the lost bits — measured, 39/40 still
   * fail with the centroid subtracted, because the damage is in the inputs.
   *
   * ⚠ **So the precondition is: give this boolean geometry in a local frame.**
   * That is exactly what Draft's own comment prescribes for `manifold` and for
   * the same class of reason, one precision wider.
   *
   * ⚠⚠ And it corrects my own report. I told Draft the closed-surface check
   * "has never fired" and listed it as a guard with unproven teeth. **It fires
   * 39 times out of 40 here.** The fixture that could not reach it was the
   * axis-aligned one — the fifth instance of that shape in two days.
   */
  describe("rotated bodies, and where this boolean stops working", () => {
    const rotate = (p: { x: number; y: number; z: number }, a: number) => {
      let { x, y, z } = p;
      [x, y] = [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
      const b = a * 0.61;
      [y, z] = [y * Math.cos(b) - z * Math.sin(b), y * Math.sin(b) + z * Math.cos(b)];
      return { x, y, z };
    };
    const turned = (m: Mesh, a: number, shift: number): Mesh => ({
      vertices: m.vertices.map((p) => {
        const q = rotate(p, a);
        return v3(q.x + shift, q.y + shift * 0.7, q.z + shift * 0.3);
      }),
      triangles: m.triangles,
    });

    it("⚠ is exact through 40 orientations at ordinary coordinates", () => {
      let worst = 0;
      for (let i = 0; i < 40; i++) {
        const a = ((i * Math.PI) / 40) * 0.997;
        const r = meshBoolean(
          turned(box(-5, -5, 0, 5, 5, 10), a, 0),
          turned(box(0, -5, 0, 10, 5, 10), a, 0),
          "intersect",
          tol(),
        );
        worst = Math.max(worst, Math.abs(solid(r).volume - 500) / 500);
      }
      expect(worst, "the control must be exact before the next test means anything").toBeLessThan(1e-9);
    });

    it("⚠⚠ REFUSES rather than answering wrongly once the frame is at 1e7", () => {
      let refused = 0;
      let wrongVolume = 0;
      for (let i = 0; i < 40; i++) {
        const a = ((i * Math.PI) / 40) * 0.997;
        const r = meshBoolean(
          turned(box(-5, -5, 0, 5, 5, 10), a, 1e7),
          turned(box(0, -5, 0, 10, 5, 10), a, 1e7),
          "intersect",
          tol(),
        );
        if (!r.ok) refused++;
        else if (r.value.kind === "solid" && Math.abs(r.value.volume - 500) / 500 > 1e-6) {
          wrongVolume++;
        }
      }
      // ⚠ The number that matters is the second one. A boolean that refuses is
      // usable with a caveat; one that answers wrongly is not usable at all.
      expect(wrongVolume, "no wrong volume may ever be returned").toBe(0);
      expect(refused, "and the limitation is real, not hypothetical").toBeGreaterThan(30);
    });
  });

  describe("what it refuses", () => {
    it("refuses a body that is not closed, naming which operand", () => {
      const open: Mesh = { vertices: A.vertices, triangles: A.triangles.slice(0, 10) };
      for (const [x, y] of [[A, open], [open, A]] as const) {
        const r = meshBoolean(x, y, "subtract", tol());
        expect(r.ok).toBe(false);
        if (r.ok) continue;
        expect(r.refusal.key).toBe("geometry.refuse.meshNotClosed");
      }
    });

    it("refuses a mesh with no triangles at all", () => {
      const r = meshBoolean(A, { vertices: [], triangles: [] }, "union", tol());
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.refusal.key).toBe("geometry.refuse.meshNotClosed");
    });
  });

  /**
   * ⚠⚠ **The output is checked by VECTOR AREA, not by `shell()`, and this
   * records why.**
   *
   * BSP clipping splits a polygon against a plane, putting a new vertex partway
   * along an edge that the neighbouring unsplit polygon does not have — a
   * T-junction. The surface is watertight and encloses exactly the right
   * volume, but its edges are not each used twice, so `shell()` refuses it.
   * Measured: with `shell()` as the output check, all three overlapping cases
   * returned `meshBooleanNotClosed` **while computing the correct volume**.
   *
   * `∮ n dA = 0` holds for any closed surface whatever its vertices are called,
   * which is why it is the right instrument here and `shell()` is the right one
   * for the inputs.
   */
  it("produces surfaces that are closed by vector area, T-junctions and all", () => {
    for (const op of ["union", "intersect", "subtract"] as const) {
      const mesh = solid(meshBoolean(A, B, op, tol())).mesh;
      let sx = 0, sy = 0, sz = 0, scale = 0;
      for (const [ia, ib, ic] of mesh.triangles) {
        const pa = mesh.vertices[ia];
        const pb = mesh.vertices[ib];
        const pc = mesh.vertices[ic];
        const ux = pb.x - pa.x, uy = pb.y - pa.y, uz = pb.z - pa.z;
        const vx = pc.x - pa.x, vy = pc.y - pa.y, vz = pc.z - pa.z;
        const nx = uy * vz - uz * vy;
        const ny = uz * vx - ux * vz;
        const nz = ux * vy - uy * vx;
        sx += nx / 2; sy += ny / 2; sz += nz / 2;
        scale += Math.hypot(nx, ny, nz) / 2;
      }
      expect(Math.hypot(sx, sy, sz) / scale, op).toBeLessThan(1e-12);
    }
  });
});

/**
 * ⚠⚠ **How accurate is a subtraction, as a function of how small the feature is?**
 *
 * Nothing in this repository measured that until 2026-09-06, and it surfaced
 * from a mutation sweep of the surface Draft consumes — not from a failure. The
 * numbers below are **pinned as measured**, with no rounding and no headroom: a
 * tolerance with slack is a decision not to see, and a regression should be what
 * moves them rather than a margin someone chose.
 *
 * ⚠ Every coordinate here is exactly representable or comes from `Math.sqrt`,
 * which IEEE 754 requires to be correctly rounded. **`Math.cos` and `Math.sin`
 * are NOT specified**, and an earlier version of this fixture used them: it
 * reported 3.0e-11 error on the 12 mm hole, **all of which was the fixture's own
 * trig rounding.** With exact coordinates the boolean is exact. The 12-gon is
 * used because its vertices are `1`, `√3/2`, `1/2` and `0`, and its area is
 * exactly `3r²`.
 *
 * ⚠⚠ **What this does NOT cover.** It is `subtract`, on axis-aligned boxes and
 * one prism, at a single tolerance. **It says nothing about `intersect`,
 * `union`, curved operands, rotated bodies, or any other tolerance.** A green
 * result here read as "booleans are accurate" would be worse than not measuring
 * at all.
 *
 * ⚠ **And one limit found by mutating against it rather than assumed.** It
 * catches a volume bias — a factor of `1 + 1e-9` on the result fails it — but
 * **NOT a change to the coplanar epsilon**: `64` can become `4096` with this
 * green. That is not a hole in the pin, it is what the expression says. `eps` is
 * `max(tol.modelling, extent · EPSILON · 64)`, and at the tolerances used here
 * the second term is ~4.3e-11 against a `tol.modelling` of 1e-9, so **the
 * mutated term never governs.** It would need a `tol.modelling` finer than
 * `extent · EPSILON · 64` to bite, which is a different fixture and a different
 * question.
 */
describe("⚠ how accurate a subtraction is, as the feature shrinks", () => {
  const SQ3_2 = Math.sqrt(3) / 2;
  /** A regular 12-gon's unit vertices — exact, unlike `cos`/`sin` at these angles. */
  const UNIT: readonly (readonly [number, number])[] = [
    [1, 0], [SQ3_2, 0.5], [0.5, SQ3_2], [0, 1], [-0.5, SQ3_2], [-SQ3_2, 0.5],
    [-1, 0], [-SQ3_2, -0.5], [-0.5, -SQ3_2], [0, -1], [0.5, -SQ3_2], [SQ3_2, -0.5],
  ];

  const signedVolume = (m: Mesh): number => {
    let v = 0;
    for (const [a, b, c] of m.triangles) {
      const p = m.vertices[a], q = m.vertices[b], w = m.vertices[c];
      v += (p.x * (q.y * w.z - w.y * q.z) - q.x * (p.y * w.z - w.y * p.z) + w.x * (p.y * q.z - q.y * p.z)) / 6;
    }
    return v;
  };
  const outward = (m: Mesh): Mesh =>
    signedVolume(m) < 0 ? { vertices: m.vertices, triangles: m.triangles.map(([a, b, c]) => [a, c, b] as const) } : m;

  const brick = (cx: number, cy: number, cz: number, L: number, W: number, H: number): Mesh =>
    outward({
      vertices: [
        v3(cx - L / 2, cy - W / 2, cz - H / 2), v3(cx + L / 2, cy - W / 2, cz - H / 2),
        v3(cx + L / 2, cy + W / 2, cz - H / 2), v3(cx - L / 2, cy + W / 2, cz - H / 2),
        v3(cx - L / 2, cy - W / 2, cz + H / 2), v3(cx + L / 2, cy - W / 2, cz + H / 2),
        v3(cx + L / 2, cy + W / 2, cz + H / 2), v3(cx - L / 2, cy + W / 2, cz + H / 2),
      ],
      triangles: [
        [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4],
        [2, 3, 7], [2, 7, 6], [1, 2, 6], [1, 6, 5], [0, 4, 7], [0, 7, 3],
      ],
    });

  /** A 12-sided drill along Y. Its cross-section is exactly `3r²`. */
  const drill = (cx: number, cz: number, r: number, length: number): Mesh => {
    const vertices = [-1, 1].flatMap((s) =>
      UNIT.map(([ux, uz]) => v3(cx + r * ux, (s * length) / 2, cz + r * uz)),
    );
    const n = UNIT.length;
    const triangles: (readonly [number, number, number])[] = [];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      triangles.push([i, j, n + j], [i, n + j, n + i]);
    }
    for (let i = 1; i < n - 1; i++) triangles.push([0, i + 1, i], [n, n + i, n + i + 1]);
    return outward({ vertices, triangles });
  };

  const removedBy = (body: Mesh, cutter: Mesh): number => {
    const total = Math.abs(signedVolume(body));
    const r = meshBoolean(body, cutter, "subtract", tol());
    if (!r.ok) throw new Error(r.refusal.key);
    if (r.value.kind === "noop") return 0;
    if (r.value.kind === "empty") return total;
    return total - Math.abs(r.value.volume);
  };

  const WALL: [number, number, number] = [3000, 200, 200];
  const WALL_VOLUME = WALL[0] * WALL[1] * WALL[2];

  /**
   * Measured 2026-09-06. Exact from 1e-4 down to 1e-7; the first error appears
   * at 1e-8, where the cut is 77 µm across a 3 m body. Below this range it keeps
   * degrading — 1.6e-3 at a ratio of 1e-13 and 61% at 1e-15 — but that is
   * recorded here rather than pinned, because no feature a drafter cuts goes
   * there.
   */
  it.each([
    [1e-4, 0],
    [1e-5, 0],
    [1e-6, 0],
    [1e-7, 0],
    [1e-8, 5.21540642154742354e-8],
  ])("a cut %p of the body's volume is within %p of exact", (ratio, worst) => {
    const cut = ratio * WALL_VOLUME;
    const side = Math.sqrt(cut / WALL[1]);
    const removed = removedBy(brick(0, 0, 0, ...WALL), brick(0, 0, 0, side, WALL[1] * 2, side));
    expect(Math.abs(removed - cut) / cut).toBeLessThanOrEqual(worst);
  });

  /**
   * ⚠⚠ **The three that make this a guard rather than a curiosity.** They are
   * what the pinned range above brackets: real features, all exact, and all five
   * orders of magnitude above where the error starts.
   */
  it("⚠⚠ is exact on the features a drafter actually cuts", () => {
    // A 12 mm hole through a 3 m × 200 × 200 wall.
    expect(removedBy(brick(0, 0, 0, ...WALL), drill(0, 0, 6, 400))).toBe(3 * 6 * 6 * 200);
    // A 2 mm chamfer along the full length of the same member's top edge.
    expect(removedBy(brick(0, 0, 0, ...WALL), brick(0, 100, 100, 3200, 2, 2))).toBe(3000);
    // A 12 mm hole through 0.5 mm sheet — the thinnest body of the three.
    expect(removedBy(brick(0, 0, 0, 2000, 0.5, 1000), drill(0, 0, 6, 2))).toBe(3 * 6 * 6 * 0.5);
  });
});
