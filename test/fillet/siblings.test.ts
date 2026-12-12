import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { v2 } from "../../src/core/vec";
import { filletSolid } from "../../src/fillet/fillet";
import type { FilletSolid } from "../../src/fillet/solid";

const tol = () => {
  const t = tolerance(1e-9, 0.01);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
};

const N = Number.NaN;
const INF = Number.POSITIVE_INFINITY;

/**
 * ⚠⚠ **Every solid kind, against every check — because the last two defects
 * here were checks that reached one kind of five.**
 *
 * Both the finiteness check and the self-intersection check were written into
 * `filletExtrusion` alone, because an extrusion was the case in hand. What the
 * four siblings did instead, measured:
 *
 *     cylinder,   NaN radius        ok: true, volume NaN, area NaN
 *     cylinder,   Infinity height   ok: true, volume NaN, one non-finite vertex
 *     revolution, bow-tie section   ok: true, volume -102.53, 6,660 triangles
 *
 * ⚠ The fix moved both above the `switch` — and then the MUTATION PASS found
 * that the fix was untested in exactly the same way the bug was unfixed:
 * reverting the revolution branch killed nothing, because the only
 * `profileSelfIntersects` test used an extrusion. **A test written beside a
 * fix inherits the fix's blind spot**, which is why this file is a matrix
 * rather than a case.
 *
 * The rule: *for each guard, break it and watch a test fail.* The guard here is not
 * "extrusions are checked" — it is "every kind is checked", and only a matrix
 * can fail when one kind falls out.
 */
describe("⚠ every solid kind gets every check, not just the one in front of me", () => {
  /** One representative of each kind, valid, as the control. */
  const VALID: [string, FilletSolid, number][] = [
    ["box", { kind: "box", length: 10, width: 10, height: 10 }, 1],
    ["cylinder", { kind: "cylinder", radius: 10, height: 20 }, 1],
    ["cone", { kind: "cone", radius: 10, topRadius: 4, height: 20 }, 1],
    [
      "extrusion",
      { kind: "extrusion", loop: [v2(0, 0), v2(10, 0), v2(10, 10), v2(0, 10)], height: 5 },
      1,
    ],
    [
      "revolution",
      {
        kind: "revolution",
        section: [
          { rho: 2, z: 0 },
          { rho: 6, z: 0 },
          { rho: 6, z: 8 },
          { rho: 2, z: 8 },
        ],
      } as unknown as FilletSolid,
      0.5,
    ],
  ];

  it("the controls all build, so a refusal below means the defect and not the fixture", () => {
    for (const [name, solid, r] of VALID) {
      const res = filletSolid(solid, r, tol());
      expect(res.ok, `${name}: ${res.ok ? "" : res.refusal.key}`).toBe(true);
    }
  });

  /**
   * ⚠ One non-finite number per kind, in a field that kind actually has. A
   * shared fixture cannot do this — a box has no `section` and a revolution has
   * no `width` — which is part of why the check drifted to one kind.
   */
  const NOT_FINITE: [string, FilletSolid, number][] = [
    ["box length", { kind: "box", length: N, width: 10, height: 10 }, 1],
    ["box width", { kind: "box", length: 10, width: INF, height: 10 }, 1],
    ["cylinder radius", { kind: "cylinder", radius: N, height: 20 }, 1],
    ["cylinder height", { kind: "cylinder", radius: 10, height: INF }, 1],
    ["cone topRadius", { kind: "cone", radius: 10, topRadius: N, height: 20 }, 1],
    [
      "extrusion vertex",
      { kind: "extrusion", loop: [v2(0, 0), v2(N, 0), v2(10, 10), v2(0, 10)], height: 5 },
      1,
    ],
    [
      "revolution rho",
      {
        kind: "revolution",
        section: [
          { rho: 2, z: 0 },
          { rho: N, z: 0 },
          { rho: 6, z: 8 },
          { rho: 2, z: 8 },
        ],
      } as unknown as FilletSolid,
      0.5,
    ],
  ];

  for (const [name, solid, r] of NOT_FINITE) {
    it(`⚠ a non-finite ${name} is refused by name`, () => {
      const res = filletSolid(solid, r, tol());
      expect(res.ok, "a solid built from NaN returns a volume of NaN").toBe(false);
      if (res.ok) return;
      expect(res.refusal.key).toBe("geometry.refuse.filletSolidNotFinite");
      // ⚠ The FIELD, not just the kind. "This cylinder is invalid" is not
      // actionable; the caller cannot work out which number was bad.
      expect(res.refusal.params?.field).toBeTruthy();
    });
  }

  /**
   * ⚠⚠ The mutant that survived. Both kinds that carry an outline can cross
   * themselves, and only the extrusion had a test — so reverting the revolution
   * branch of `crossSection` killed nothing at all.
   */
  const CROSSES: [string, FilletSolid, number][] = [
    [
      "extrusion",
      { kind: "extrusion", loop: [v2(0, 0), v2(10, 10), v2(10, 0), v2(0, 10)], height: 5 },
      0.5,
    ],
    [
      "revolution",
      {
        kind: "revolution",
        section: [
          { rho: 2, z: 0 },
          { rho: 6, z: 8 },
          { rho: 6, z: 0 },
          { rho: 2, z: 8 },
        ],
      } as unknown as FilletSolid,
      0.5,
    ],
  ];

  for (const [name, solid, r] of CROSSES) {
    it(`⚠⚠ a ${name} whose outline crosses itself is refused`, () => {
      const res = filletSolid(solid, r, tol());
      // ⚠ Before the fix the revolution returned ok:true with a volume of
      // -102.53 — negative, for a solid.
      expect(res.ok, "a crossing outline has no consistent inside").toBe(false);
      if (res.ok) return;
      expect(res.refusal.key).toBe("geometry.refuse.profileSelfIntersects");
    });
  }
});
