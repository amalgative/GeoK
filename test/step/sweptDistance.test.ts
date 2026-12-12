import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import { distanceToSwept } from "../../src/step/invert";
import { meshFace } from "../../src/step/face";
import { parseStepFile } from "../../src/step/parse";
import { readContext } from "../../src/step/context";
import { surfaceAt, type StepSurface } from "../../src/step/surface";
import { tolerance } from "../../src/core/tolerance";
import { v3 } from "../../src/core/vec";

/** `distanceToSwept`, passed through, with every call counted. */
const calls = vi.hoisted(() => ({ n: 0 }));
vi.mock("../../src/step/invert", async (original) => {
  const actual = await original<typeof import("../../src/step/invert")>();
  return {
    ...actual,
    distanceToSwept: (...args: Parameters<typeof actual.distanceToSwept>) => {
      calls.n++;
      return actual.distanceToSwept(...args);
    },
  };
});

/**
 * ⚠⚠⚠ **A swept surface's deviation, measured to the NEAREST point.**
 *
 * A surface of revolution or extrusion has no closed-form distance, so
 * `refineFace` measured the distance to `surfaceAt(interpolated u, v)`: one
 * particular surface point, which is an upper bound and on `SOT23.stp`
 * overstated it 1.8× (6.58e-3 where the truth is 3.65e-3). That body was
 * reported over 5e-3 when it met it. Measured 2026-09-23.
 */
describe("⚠⚠⚠ distance to a swept surface", () => {
  // A torus built as a revolution: circle of radius 3 centred 10 from the axis.
  const turned: StepSurface = {
    kind: "revolution",
    id: 1,
    curve: {
      kind: "circle",
      id: 2,
      placement: { origin: v3(10, 0, 0), x: v3(1, 0, 0), y: v3(0, 0, 1), z: v3(0, -1, 0) },
      radius: 3,
    },
    origin: v3(0, 0, 0),
    axis: v3(0, 0, 1),
  };

  it("⚠⚠ from a seed well off the nearest point, it finds the true distance", () => {
    // 0.2 outward from the profile point at t = 1, seeded at t = 0.7.
    const on = surfaceAt(turned, 0.4, 1);
    const radius = Math.hypot(on.x, on.y);
    const outward = v3(
      on.x + 0.2 * (Math.cos(1) * on.x) / radius,
      on.y + 0.2 * (Math.cos(1) * on.y) / radius,
      on.z + 0.2 * Math.sin(1),
    );
    expect(distanceToSwept(turned, outward, 0.7)).toBeCloseTo(0.2, 9);
  });

  it("⚠⚠ and never reports less than the truth, from any seed", () => {
    const on = surfaceAt(turned, 0.4, 1);
    const radius = Math.hypot(on.x, on.y);
    const outward = v3(
      on.x + 0.2 * (Math.cos(1) * on.x) / radius,
      on.y + 0.2 * (Math.cos(1) * on.y) / radius,
      on.z + 0.2 * Math.sin(1),
    );
    for (const seed of [-2, 0, 0.5, 1, 1.5, 3]) {
      expect(distanceToSwept(turned, outward, seed)).toBeGreaterThanOrEqual(0.2 - 1e-12);
    }
  });

  it("⚠⚠ refineFace actually uses it on a surface of revolution", () => {
    // ⚠ The wiring, which the two cases above cannot see. `h.step`'s face 32
    // is a SURFACE_OF_REVOLUTION, and at 5e-3 some of its samples fall between
    // the limit and twice it, which is where the walk runs.
    const file = parseStepFile(readFileSync(new URL("./fixtures/h.step", import.meta.url), "utf8"));
    if (!file.ok) throw new Error(file.refusal.key);
    const t = tolerance(1e-7, 5e-3);
    if (!t.ok) throw new Error("tolerance");
    const ctx = readContext(file.value, t.value);
    if (!ctx.ok) throw new Error(ctx.refusal.key);
    calls.n = 0;
    const meshed = meshFace(file.value, 32, ctx.value);
    expect(meshed.ok).toBe(true);
    expect(calls.n).toBeGreaterThan(0);
  });
});
