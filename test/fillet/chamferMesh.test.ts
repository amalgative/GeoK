import { describe, expect, it } from "vitest";

import { tolerance } from "../../src/core/tolerance";
import { v2 } from "../../src/core/vec";
import type { Mesh } from "../../src/mesh/mesh";
import {
  chamferMesh, edgesOfFace, facesOfEdge, taggedSolidMesh, type TaggedMesh,
} from "../../src/fillet/chamferMesh";
import { filletMesh } from "../../src/fillet/mesh";
import type { FilletSolid } from "../../src/fillet/solid";

const tol = (() => {
  const t = tolerance(1e-9, 1e-3);
  if (!t.ok) throw new Error("tolerance");
  return t.value;
})();

/** Signed volume by the divergence theorem: positive iff the mesh is closed and outward. */
function volumeOf(m: Mesh): number {
  let v = 0;
  for (const [a, b, c] of m.triangles) {
    const p = m.positions[a];
    const q = m.positions[b];
    const r = m.positions[c];
    v += p.x * (q.y * r.z - q.z * r.y) - p.y * (q.x * r.z - q.z * r.x) + p.z * (q.x * r.y - q.y * r.x);
  }
  return v / 6;
}

/**
 * ⚠⚠ **Closed AND consistently oriented, in one count**: every directed edge
 * must appear exactly once and its reverse exactly once. A crack leaves an edge
 * unpaired; a face wound the wrong way pairs an edge with ITSELF.
 */
function closedAndOriented(m: Mesh): boolean {
  const directed = new Map<string, number>();
  for (const [a, b, c] of m.triangles) {
    for (const [x, y] of [[a, b], [b, c], [c, a]]) directed.set(`${x}>${y}`, (directed.get(`${x}>${y}`) ?? 0) + 1);
  }
  for (const [k, n] of directed) {
    const [x, y] = k.split(">");
    if (n !== 1 || directed.get(`${y}>${x}`) !== 1) return false;
  }
  return true;
}

const boundsOf = (m: Mesh) => {
  const lo = { x: Infinity, y: Infinity, z: Infinity };
  const hi = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const p of m.positions) {
    for (const k of ["x", "y", "z"] as const) {
      lo[k] = Math.min(lo[k], p[k]);
      hi[k] = Math.max(hi[k], p[k]);
    }
  }
  return { lo, hi };
};

const ok = <T>(r: { ok: true; value: T } | { ok: false; refusal: { key: string } }): T => {
  if (!r.ok) throw new Error(r.refusal.key);
  return r.value;
};

const BOX: FilletSolid = { kind: "box", length: 10, width: 6, height: 4 };

describe("⚠⚠⚠ chamferMesh on a box — exact against closed forms derived by hand", () => {
  it("⚠⚠ one edge, two distances: removes ½·dBase·dOther·(edge length)", () => {
    // Edge +x+z runs along y (length 6). dBase = 1.5 on the top face, dOther = 0.5 down +x.
    const r = ok(chamferMesh(BOX, { base: "+z", edges: ["+x+z"] }, 1.5, 0.5, tol));
    expect(closedAndOriented(r.mesh)).toBe(true);
    expect(volumeOf(r.mesh)).toBeCloseTo(10 * 6 * 4 - 0.5 * 1.5 * 0.5 * 6, 10);
    expect(r.withinTolerance).toBe(true);
  });

  it("⚠⚠ the distances are measured on the RIGHT faces, perpendicular to the edge", () => {
    // ⚠ Swapping dBase and dOther changes nothing in the volume, so the volume
    // alone cannot see them swapped. The chamfer face's corners can: on the top
    // face they sit 1.5 in from x = 5, on the +x face 0.5 down from z = 4.
    const r = ok(chamferMesh(BOX, { base: "+z", edges: ["+x+z"] }, 1.5, 0.5, tol));
    const corners = new Set<string>();
    r.mesh.triangles.forEach((t, i) => {
      if (r.faceOf[i] === "chamfer:+x+z") for (const k of t) corners.add(JSON.stringify(r.mesh.positions[k]));
    });
    const pts = [...corners].map((s) => JSON.parse(s) as { x: number; z: number });
    expect(pts.length).toBe(4);
    for (const p of pts) {
      const onTop = Math.abs(p.z - 4) < 1e-12;
      expect(onTop || Math.abs(p.x - 5) < 1e-12).toBe(true);
      if (onTop) expect(5 - p.x).toBeCloseTo(1.5, 12);
      else expect(4 - p.z).toBeCloseTo(0.5, 12);
    }
  });

  it("⚠⚠ the whole top loop: the four edge prisms, less dBase²·dOther/3 at each corner", () => {
    // Two edge prisms at a right corner overlap in ∫₀^dO (dB(1 − h/dO))² dh = dB²·dO/3.
    const [dB, dO] = [1.2, 0.7];
    const r = ok(chamferMesh(BOX, { base: "+z", edges: "loop" }, dB, dO, tol));
    expect(closedAndOriented(r.mesh)).toBe(true);
    const removed = 0.5 * dB * dO * (2 * 10 + 2 * 6) - 4 * (dB * dB * dO) / 3;
    expect(volumeOf(r.mesh)).toBeCloseTo(10 * 6 * 4 - removed, 10);
    // The corner needs no rule: four chamfer faces, the top face kept.
    const faces = new Set(r.faceOf);
    for (const id of ["+x+z", "-x+z", "+y+z", "-y+z"]) expect(faces.has(`chamfer:${id}`)).toBe(true);
    expect(faces.has("+z")).toBe(true);
  });

  it("⚠ the edges' order does not change the body", () => {
    const a = ok(chamferMesh(BOX, { base: "+z", edges: ["+x+z", "+y+z"] }, 1, 0.5, tol));
    const b = ok(chamferMesh(BOX, { base: "+z", edges: ["+y+z", "+x+z"] }, 1, 0.5, tol));
    expect(volumeOf(a.mesh)).toBeCloseTo(volumeOf(b.mesh), 12);
  });
});

describe("⚠⚠ ids: kernel-owned, and a picker never matches geometry", () => {
  it("⚠ a box face and edge use the spellings edge.ts already uses", () => {
    expect(ok(facesOfEdge(BOX, "-x+z", tol)).sort()).toEqual(["+z", "-x"]);
    expect(ok(edgesOfFace(BOX, "+z", tol)).sort()).toEqual(["+x+z", "+y+z", "-x+z", "-y+z"]);
  });

  it("⚠⚠ every triangle carries its face and every feature edge its id", () => {
    const t: TaggedMesh = ok(taggedSolidMesh(BOX, tol));
    expect(t.faceOf.length).toBe(t.mesh.triangles.length);
    expect(new Set(t.faceOf)).toEqual(new Set(["-x", "+x", "-y", "+y", "-z", "+z"]));
    expect(t.edges.length).toBe(12);
    expect(new Set(t.edges.map((e) => e.id)).size).toBe(12);
    expect(closedAndOriented(t.mesh)).toBe(true);
  });
});

describe("⚠⚠ the other flat-faced kinds", () => {
  it("⚠⚠ each sits where filletMesh puts the same solid", () => {
    const kinds: FilletSolid[] = [
      BOX,
      { kind: "wedge", length: 8, width: 5, height: 3 },
      { kind: "pyramid", sides: 6, radius: 5, topRadius: 0, height: 7 },
      { kind: "extrusion", loop: [v2(0, 0), v2(6, 0), v2(7, 4), v2(1, 5)], height: 3 },
    ];
    for (const s of kinds) {
      const flat = boundsOf(ok(taggedSolidMesh(s, tol)).mesh);
      // ⚠ A fillet of radius r pulls an ACUTE corner in by r(1/sin(θ/2) − 1):
      // 0.046 at the wedge's 20.6° corner when r = 0.01, which first failed this
      // at a bound of 0.02. So r is tiny, and the bound is still a hundred r.
      const round = boundsOf(ok(filletMesh(s, 1e-4, tol)).mesh);
      for (const k of ["x", "y", "z"] as const) {
        expect(Math.abs(flat.lo[k] - round.lo[k]), `${s.kind} lo ${k}`).toBeLessThan(0.01);
        expect(Math.abs(flat.hi[k] - round.hi[k]), `${s.kind} hi ${k}`).toBeLessThan(0.01);
      }
    }
  });

  it("⚠ a wedge's right-angled base edge removes ½·dBase·dOther·width", () => {
    const wedge: FilletSolid = { kind: "wedge", length: 8, width: 5, height: 3 };
    const before = volumeOf(ok(taggedSolidMesh(wedge, tol)).mesh);
    expect(before).toBeCloseTo(0.5 * 8 * 3 * 5, 10);
    const r = ok(chamferMesh(wedge, { base: "-z", edges: ["-x|-z"] }, 0.6, 0.4, tol));
    expect(closedAndOriented(r.mesh)).toBe(true);
    expect(volumeOf(r.mesh)).toBeCloseTo(before - 0.5 * 0.6 * 0.4 * 5, 10);
  });

  it("⚠ a pyramid and a convex extrusion chamfer closed, and lose volume", () => {
    const pyr: FilletSolid = { kind: "pyramid", sides: 6, radius: 5, topRadius: 0, height: 7 };
    const p = ok(chamferMesh(pyr, { base: "base", edges: "loop" }, 0.5, 0.5, tol));
    expect(closedAndOriented(p.mesh)).toBe(true);
    expect(volumeOf(p.mesh)).toBeLessThan(volumeOf(ok(taggedSolidMesh(pyr, tol)).mesh));
    const ext: FilletSolid = { kind: "extrusion", loop: [v2(0, 0), v2(6, 0), v2(7, 4), v2(1, 5)], height: 3 };
    const e = ok(chamferMesh(ext, { base: "+z", edges: "loop" }, 0.4, 0.3, tol));
    expect(closedAndOriented(e.mesh)).toBe(true);
    expect(volumeOf(e.mesh)).toBeLessThan(volumeOf(ok(taggedSolidMesh(ext, tol)).mesh));
  });
});

describe("⚠⚠ refused, by name", () => {
  const key = (r: { ok: boolean; refusal?: { key: string } }) => (r.ok ? "ok" : r.refusal?.key);
  it("each refusal", () => {
    expect(key(chamferMesh(BOX, { base: "+z", edges: ["+x+z"] }, 0, 1, tol))).toBe("geometry.refuse.filletRadiusNotPositive");
    expect(key(chamferMesh(BOX, { base: "+q", edges: ["+x+z"] }, 1, 1, tol))).toBe("geometry.refuse.filletEdgeNotFound");
    // ⚠ A real edge, but not on the base face: another call, not this one.
    expect(key(chamferMesh(BOX, { base: "+z", edges: ["+x-z"] }, 1, 1, tol))).toBe("geometry.refuse.filletEdgeNotFound");
    expect(key(chamferMesh(BOX, { base: "+z", edges: [] }, 1, 1, tol))).toBe("geometry.refuse.filletEdgeNotSelected");
    // ⚠ A setback past the whole +x face (height 4) erases it.
    expect(key(chamferMesh(BOX, { base: "+z", edges: ["+x+z"] }, 1, 5, tol))).toBe("geometry.refuse.filletWouldSelfIntersect");
    const L: FilletSolid = { kind: "extrusion", loop: [v2(0, 0), v2(4, 0), v2(4, 1), v2(1, 1), v2(1, 4), v2(0, 4)], height: 2 };
    expect(key(chamferMesh(L, { base: "+z", edges: "loop" }, 0.2, 0.2, tol))).toBe("geometry.refuse.filletConcaveEdgeUnsupported");
    expect(key(chamferMesh({ kind: "sphere", radius: 2 } as never, { base: "+z", edges: "loop" }, 0.2, 0.2, tol)))
      .toBe("geometry.refuse.filletSolidNotPrimitive");
  });
});

/**
 * ⚠⚠⚠ **Solids of revolution, exact through Pappus.** A body revolved with N
 * sectors has every horizontal slice a regular N-gon of the true radius, so its
 * volume is EXACTLY `N·sin(2π/N)/(2π)` of the true solid's. Dividing by that
 * factor leaves the true volume, which Pappus gives in closed form for a
 * corner cut: `2π·ρ̄·A` for the removed triangle.
 */
describe("⚠⚠⚠ chamferMesh on cylinders, cones and revolutions", () => {
  const sectorsOf = (r: TaggedMesh, rim: string): number => r.edges.filter((e) => e.id === rim).length;
  const polygonFactor = (n: number): number => (n * Math.sin((2 * Math.PI) / n)) / (2 * Math.PI);
  /** The volume a corner cut removes: the triangle (c, a, b) swept round the axis. */
  const pappus = (c: [number, number], a: [number, number], b: [number, number]): number => {
    const area = 0.5 * Math.abs((a[0] - c[0]) * (b[1] - c[1]) - (a[1] - c[1]) * (b[0] - c[0]));
    return 2 * Math.PI * ((c[0] + a[0] + b[0]) / 3) * area;
  };

  it("⚠⚠ a cylinder's top rim: dBase in across the top, dOther down the side", () => {
    const cyl: FilletSolid = { kind: "cylinder", radius: 3, height: 5 };
    const r = ok(chamferMesh(cyl, { base: "+z", edges: ["+z"] }, 0.8, 0.5, tol));
    expect(closedAndOriented(r.mesh)).toBe(true);
    const n = sectorsOf(r, "+z|chamfer:+z");
    expect(n).toBeGreaterThan(8);
    const exact = Math.PI * 9 * 5 - pappus([3, 5], [3 - 0.8, 5], [3, 5 - 0.5]);
    expect(volumeOf(r.mesh) / polygonFactor(n)).toBeCloseTo(exact, 9);
    expect(r.withinTolerance).toBe(true);
  });

  it("⚠⚠ a cone's base rim: dOther runs up the SLANT, not the axis", () => {
    const cone: FilletSolid = { kind: "cone", radius: 4, topRadius: 0, height: 6 };
    const r = ok(chamferMesh(cone, { base: "-z", edges: "loop" }, 0.5, 0.8, tol));
    expect(closedAndOriented(r.mesh)).toBe(true);
    const slant = Math.hypot(4, 6);
    const b: [number, number] = [4 - (0.8 * 4) / slant, (0.8 * 6) / slant];
    const exact = (Math.PI * 16 * 6) / 3 - pappus([4, 0], [3.5, 0], b);
    const n = sectorsOf(r, "-z|chamfer:-z");
    expect(volumeOf(r.mesh) / polygonFactor(n)).toBeCloseTo(exact, 9);
  });

  it("⚠⚠ a stepped revolution: a convex rim is cut, a concave one refused", () => {
    // A shaft: radius 3 for z in [0, 2], radius 2 for z in [2, 5].
    const shaft: FilletSolid = {
      kind: "revolution",
      section: [[0, 0], [3, 0], [3, 2], [2, 2], [2, 5], [0, 5]].map(([rho, z]) => ({ rho, z })) as never,
    };
    expect(ok(facesOfEdge(shaft, "r4", tol)).sort()).toEqual(["s3", "s4"]);
    const r = ok(chamferMesh(shaft, { base: "s4", edges: ["r4"] }, 0.3, 0.4, tol));
    expect(closedAndOriented(r.mesh)).toBe(true);
    const n = sectorsOf(r, "chamfer:r4|s4");
    const exact = Math.PI * (9 * 2 + 4 * 3) - pappus([2, 5], [2 - 0.3, 5], [2, 5 - 0.4]);
    expect(volumeOf(r.mesh) / polygonFactor(n)).toBeCloseTo(exact, 9);
    // ⚠ r3 is the shoulder's INSIDE corner: a chamfer there adds material.
    const inside = chamferMesh(shaft, { base: "s2", edges: ["r3"] }, 0.2, 0.2, tol);
    expect(inside.ok ? "ok" : inside.refusal.key).toBe("geometry.refuse.filletConcaveEdgeUnsupported");
  });

  it("⚠⚠ ids and lookups: a rim is ONE edge, however many segments draw it", () => {
    const cyl: FilletSolid = { kind: "cylinder", radius: 3, height: 5 };
    expect(ok(facesOfEdge(cyl, "+z", tol)).sort()).toEqual(["+z", "side"]);
    expect(ok(edgesOfFace(cyl, "side", tol)).sort()).toEqual(["+z", "-z"]);
    const t = ok(taggedSolidMesh(cyl, tol));
    expect(closedAndOriented(t.mesh)).toBe(true);
    expect(new Set(t.faceOf)).toEqual(new Set(["-z", "side", "+z"]));
    expect(new Set(t.edges.map((e) => e.id))).toEqual(new Set(["-z", "+z"]));
    // The same ids at a coarser tolerance: more or fewer segments, one name.
    const coarse = tolerance(1e-9, 1e-1);
    if (!coarse.ok) throw new Error("tolerance");
    expect(new Set(ok(taggedSolidMesh(cyl, coarse.value)).edges.map((e) => e.id))).toEqual(new Set(["-z", "+z"]));
  });

  it("⚠ a cut past the whole face is refused", () => {
    const cyl: FilletSolid = { kind: "cylinder", radius: 3, height: 5 };
    // Both rims of the side, 3 each along a side only 5 tall.
    const r = chamferMesh(cyl, { base: "side", edges: "loop" }, 3, 0.5, tol);
    expect(r.ok ? "ok" : r.refusal.key).toBe("geometry.refuse.filletWouldSelfIntersect");
  });
});
