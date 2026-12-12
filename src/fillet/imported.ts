import { num, ok, refuse, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import { dot, sub, type Vec3 } from "../core/vec";
import type { ImportedSolid } from "../step/import";
import type { StepSurface } from "../step/surface";

/**
 * A fillet on a selected edge of an **imported** solid — the actual ask:
 * *pick an edge on any solid, including one from STEP, which today cannot be
 * filleted at all.*
 *
 * ## ⚠⚠ It returns the CHANGE, not a total, and that is not a shortcut
 *
 * `filletBoxEdges` and its siblings return the whole solid's volume and area
 * because a primitive's are closed forms. **A B-rep's are not retained**: the
 * mesh gives an approximation and the exact figure would need an integral over
 * every face. So this returns what it can compute exactly — how much material
 * the fillet removes and how the surface area changes — and a caller that wants
 * a total adds it to one it already had.
 *
 * ⚠ Reporting an approximate total beside an exact change would be the worse
 * shape: the two would be quoted together and only one of them would be true.
 *
 * ## ⚠ What v1 does, and what it refuses
 *
 * A straight edge between two PLANES, whose ends are capped by planes
 * perpendicular to it. That is every edge of a box, and it is the case whose
 * arithmetic is already closed and already checked — so a disagreement localises to the retention rather than to the fillet.
 */

export interface FilletedImportedEdge {
  readonly edge: number;
  readonly radius: number;
  /** ⚠ Material removed. Positive; subtract it from a volume you already have. */
  readonly volumeRemoved: number;
  /** ⚠ Signed: rounding a convex edge REDUCES area, so this is normally negative. */
  readonly areaChange: number;
  /** The interior angle between the two faces, radians. */
  readonly dihedral: number;
  /** The edge's length. */
  readonly length: number;
}

const unit = (v: Vec3): Vec3 => {
  const l = Math.hypot(v.x, v.y, v.z);
  return { x: v.x / l, y: v.y / l, z: v.z / l };
};

export function filletImportedEdge(
  solid: ImportedSolid,
  edgeId: number,
  radius: number,
  tol: Tolerance,
): Result<FilletedImportedEdge> {
  if (!Number.isFinite(radius) || radius <= 0) {
    return refuse("geometry.refuse.filletRadiusNotPositive", { radius: num(radius) });
  }
  const edge = solid.edges.find((e) => e.id === edgeId);
  if (edge === undefined) {
    return refuse("geometry.refuse.filletEdgeNotFound", { edge: String(edgeId) });
  }
  const byId = new Map(solid.faces.map((f) => [f.id, f.surface]));
  const a = byId.get(edge.faces[0]);
  const b = byId.get(edge.faces[1]);
  if (a === undefined || b === undefined) {
    // ⚠ One of its faces refused, so the solid is incomplete THERE. Filleting
    // across a face the reader could not read would be a confident wrong number.
    return refuse("geometry.refuse.filletFaceNotRetained", {
      edge: String(edgeId),
      face: String(a === undefined ? edge.faces[0] : edge.faces[1]),
    });
  }
  /**
   * ⚠⚠ **A RIM: a circle where a flat cap meets a cylinder or a cone.**
   *
   * On a real machined part this is the majority case — `nist-ftc-06` carries 71
   * planes against 58 cylinders, 6 tori, 5 spheres and 4 cones — so
   * plane-against-plane alone would refuse most of the edges a drafter clicks.
   *
   * ⚠ Handled BEFORE the plane–plane branch, and checked against
   * `filletConeEdges`, which is closed form and already verified. Draft's
   * PM's inversion applied to their own suggestion: **a cylinder's rim is the
   * symmetric case — a right dihedral all the way round — so the CONE is
   * checked first**, where the dihedral varies with the half angle and a factor
   * that vanishes at π/2 has nowhere to hide.
   */
  const rim = asRim(solid, edge, a, b, tol);
  if (rim !== null) {
    if (!rim.ok) return rim.why;
    return rimFillet(rim.value, radius, edgeId);
  }
  /**
   * ⚠ Checked BEFORE planarity: an edge that is both curved and against a
   * curved face is described better by its CURVE. "This edge is a circle" sends
   * a drafter somewhere more useful than "these faces are not flat", and both
   * are true.
   *
   * ⚠⚠ It is also what makes this key reachable at all. With planarity first,
   * the only way to reach it was a curved edge between two PLANES — and two
   * distinct planes meet in a LINE, so nothing could.
   */
  /**
   * ⚠⚠ **Tangency is checked BEFORE anything else declines the edge**, because
   * it is the more specific and more useful fact, and because the corpus says it
   * is the common one: 72 of the 91 edges this path used to call "not planar"
   * are a plane tangent to a cylinder — the flat side of a rounded-corner
   * extrusion, where the two surfaces meet smoothly.
   *
   * ⚠ The tally is what found this, one commit after it was written: it listed
   * `filletEdgeTangent` as having no witness in the corpus, and the corpus had
   * seventy-two.
   */
  {
    const mid: Vec3 = {
      x: (edge.from.x + edge.to.x) / 2,
      y: (edge.from.y + edge.to.y) / 2,
      z: (edge.from.z + edge.to.z) / 2,
    };
    const na = normalAtPoint(a, mid);
    const nb = normalAtPoint(b, mid);
    if (na !== null && nb !== null) {
      const between = Math.abs(dot(na, nb));
      if (Math.abs(between - 1) <= tol.modelling) {
        return refuse("geometry.refuse.filletEdgeTangent", {
          dihedral: num(Math.acos(Math.max(-1, Math.min(1, dot(na, nb))))),
        });
      }
    }
  }

  if (edge.curve.kind !== "line") {
    return refuse("geometry.refuse.filletEdgeNotStraight", { kind: edge.curve.kind });
  }
  if (a.kind !== "plane" || b.kind !== "plane") {
    return refuse("geometry.refuse.filletFaceNotPlanar", {
      kinds: `${a.kind}, ${b.kind}`,
    });
  }

  /**
   * ⚠⚠ **The dihedral, from the two plane normals — and the SIGN has to come
   * from the solid rather than from the normals.**
   *
   * Two planes meeting at 90° give the same pair of normals whether the material
   * is inside the corner or outside it, so `acos(n₁·n₂)` alone cannot tell a
   * convex edge from a concave one. The face normals are oriented outward by the
   * reader, and for a CONVEX edge the outward normals turn away from each other:
   * the interior angle is `π − acos(n₁·n₂)`.
   */
  const n1 = unit(a.placement.z);
  const n2 = unit(b.placement.z);
  const between = Math.acos(Math.max(-1, Math.min(1, dot(n1, n2))));
  const theta = Math.PI - between;

  if (theta <= tol.modelling || Math.abs(theta - Math.PI) <= tol.modelling) {
    // ⚠ Tangent faces: no dihedral for a ball to roll into. The same fact
    // `filletApexIsNotAnEdge` names, arriving at a fifth geometry.
    return refuse("geometry.refuse.filletEdgeTangent", { dihedral: num(theta) });
  }
  if (theta > Math.PI) {
    return refuse("geometry.refuse.filletConcaveEdgeUnsupported", { corner: num(edgeId) });
  }

  /**
   * ⚠⚠ **The length comes from the edge's VERTICES, not from its curve.**
   *
   * A STEP `LINE` is `origin + direction·t` with a unit direction, so evaluating
   * it over `t ∈ [0, 1]` gives 1 whatever the edge measures. The curve carries
   * the edge's SHAPE; its vertices carry its EXTENT. The first run of the
   * box free-oracle reported length 1 for all twelve edges of a 30×20×10 box.
   */
  const length = Math.hypot(
    edge.to.x - edge.from.x,
    edge.to.y - edge.from.y,
    edge.to.z - edge.from.z,
  );
  if (!(length > 0)) {
    return refuse("geometry.refuse.filletSolidDegenerate", { field: "edge", value: num(length) });
  }

  /**
   * ⚠⚠ **Does the fillet end SQUARE?**
   *
   * The area term below subtracts a corner notch at each end, and that notch is
   * a quarter disc only when the face capping the end is perpendicular to the
   * edge. Every edge of a box satisfies it, which is why no fixture in this
   * corpus can witness the failure — and an oblique prism or a wedge breaks it.
   *
   * ⚠ Tested rather than assumed, from what is already retained: the faces
   * meeting at each end vertex are those of every edge that shares it, and the
   * condition is `|d · n| = 1` against each capping face's own stated normal.
   * **A characterisation would be a claim about every solid anyone will ever
   * import; this is a fact about the one in front of us.**
   */
  const direction = unit({
    x: edge.to.x - edge.from.x,
    y: edge.to.y - edge.from.y,
    z: edge.to.z - edge.from.z,
  });
  for (const vertex of edge.ends) {
    for (const other of solid.edges) {
      if (other.id === edge.id || !other.ends.includes(vertex)) continue;
      for (const faceId of other.faces) {
        if (faceId === edge.faces[0] || faceId === edge.faces[1]) continue;
        const capping = byId.get(faceId);
        if (capping === undefined || capping.kind !== "plane") continue;
        const cosine = Math.abs(dot(direction, unit(capping.placement.z)));
        if (Math.abs(cosine - 1) > tol.modelling) {
          return refuse("geometry.refuse.filletEndNotSquare", { cosine: num(cosine) });
        }
      }
    }
  }

  const phi = Math.PI - theta;
  const t = radius / Math.tan(theta / 2);
  /**
   * ⚠ The same plan-section as an extrusion's vertical edge: a kite minus a
   * circular sector. Identical arithmetic, reached from a B-rep's normals rather
   * than from a profile's corners — which is what makes the agreement between
   * the two a test of the RETENTION and not of the formula.
   */
  const section = t * radius - 0.5 * radius * radius * phi;

  return ok({
    edge: edgeId,
    radius,
    volumeRemoved: section * length,
    areaChange: (radius * phi - 2 * t) * length - 2 * section,
    dihedral: theta,
    length,
  });
}

/**
 * A surface's outward normal at a point ON it, per kind.
 *
 * ⚠⚠ **Needed to tell TANGENT from merely non-planar, and the corpus says that
 * distinction is the common case rather than an edge case.** 72 of the 91 edges
 * this path used to decline as "faces not planar" are a plane meeting a cylinder
 * along a straight line — which is a plane TANGENT to that cylinder, the flat
 * side of a rounded-corner extrusion. There is no corner there at all.
 *
 * ⚠ A drafter clicking one was told "these faces are not flat" when the true
 * answer is "these faces meet smoothly, there is nothing here to round". The
 * second sends them somewhere; the first sounds like a limitation.
 */
function normalAtPoint(surface: StepSurface, p: Vec3): Vec3 | null {
  if (surface.kind === "nurbs" || surface.kind === "extrusion" || surface.kind === "revolution") {
    return null;
  }
  const place = surface.placement;
  const local = sub(p, place.origin);
  const axis = unit(place.z);
  const axial = dot(local, axis);
  const radial: Vec3 = {
    x: local.x - axial * axis.x,
    y: local.y - axial * axis.y,
    z: local.z - axial * axis.z,
  };
  const rho = Math.hypot(radial.x, radial.y, radial.z);
  switch (surface.kind) {
    case "plane":
      return axis;
    case "cylinder":
      return rho === 0 ? null : unit(radial);
    case "sphere":
      return unit(local);
    case "cone": {
      if (rho === 0) return null;
      // ⚠ Perpendicular to the ruling, in the (radial, axial) half-plane.
      const slope = Math.tan(surface.semiAngle);
      const rHat = unit(radial);
      const n: Vec3 = {
        x: rHat.x - slope * axis.x,
        y: rHat.y - slope * axis.y,
        z: rHat.z - slope * axis.z,
      };
      return unit(n);
    }
    case "torus": {
      if (rho === 0) return null;
      const rHat = unit(radial);
      // From the tube's centre circle out to the point.
      const centre: Vec3 = {
        x: place.origin.x + surface.major * rHat.x,
        y: place.origin.y + surface.major * rHat.y,
        z: place.origin.z + surface.major * rHat.z,
      };
      return unit(sub(p, centre));
    }
  }
}

/**
 * The `(ρ, z)` picture at a rim, in the curved face's own frame.
 *
 * ⚠⚠ **The side's direction is taken from the OTHER edge on the same curved
 * face, not guessed from a normal.** A plane's retained `placement.z` says which
 * way the surface is oriented and not which side the material is on, and a
 * cone's axis points whichever way the file wrote it — `d.step`'s points at
 * `−z`. So the direction along the side is the one that leads to the face's
 * other rim, which is a fact about this solid rather than a convention.
 *
 * ⚠ Returns `null` when the edge is not a rim at all, so the caller can fall
 * through to the plane–plane branch.
 */
interface Rim {
  readonly rho: number;
  readonly theta: number;
  readonly capInward: readonly [number, number];
  readonly sideAlong: readonly [number, number];
}

function asRim(
  solid: ImportedSolid,
  edge: ImportedSolid["edges"][number],
  a: { kind: string },
  b: { kind: string },
  tol: Tolerance,
): { ok: true; value: Rim } | { ok: false; why: Result<never> } | null {
  const curved = a.kind === "cylinder" || a.kind === "cone" ? a : b;
  const flat = curved === a ? b : a;
  if (flat.kind !== "plane") return null;
  if (curved.kind !== "cylinder" && curved.kind !== "cone") return null;
  if (edge.curve.kind !== "circle") return null;

  const side = curved as unknown as {
    placement: { origin: Vec3; z: Vec3 };
    radius: number;
    semiAngle?: number;
  };
  const cap = flat as unknown as { placement: { z: Vec3 } };
  const axis = unit(side.placement.z);

  // ⚠ A rim only makes sense when the cap is square to the axis; anything else
  // is a plane cutting the side obliquely, which is a different shape.
  /**
   * ⚠ `tol.modelling`, not a constant. A bare epsilon here would mean one
   * thing on a 2 mm fillet and another on a survey grid, and the repository's
   * own discipline test caught it — this line read `1e-9` when it was written.
   */
  if (Math.abs(Math.abs(dot(unit(cap.placement.z), axis)) - 1) > tol.modelling) {
    return {
      ok: false,
      why: refuse("geometry.refuse.filletEndNotSquare", {
        cosine: num(Math.abs(dot(unit(cap.placement.z), axis))),
      }),
    };
  }

  const along = (p: Vec3): number =>
    (p.x - side.placement.origin.x) * axis.x +
    (p.y - side.placement.origin.y) * axis.y +
    (p.z - side.placement.origin.z) * axis.z;

  const here = along(edge.from);
  /**
   * ⚠⚠ Where does the material go from here? To the face's OTHER rim. Without a
   * second rim the extent is unknown and every sign below would be a guess.
   */
  let other: number | null = null;
  for (const e of solid.edges) {
    if (e.id === edge.id) continue;
    if (!e.faces.includes(curved === a ? edge.faces[0] : edge.faces[1])) continue;
    if (e.curve.kind !== "circle") continue;
    other = along(e.from);
  }
  if (other === null) {
    return { ok: false, why: refuse("geometry.refuse.filletFaceNotRetained", {
      edge: String(edge.id), face: String(curved === a ? edge.faces[0] : edge.faces[1]),
    }) };
  }

  const slope = side.semiAngle === undefined ? 0 : Math.tan(side.semiAngle);
  const towards = other > here ? 1 : -1;
  const raw: [number, number] = [slope * towards, towards];
  const len = Math.hypot(raw[0], raw[1]);
  const sideAlong: [number, number] = [raw[0] / len, raw[1] / len];
  const capInward: [number, number] = [-1, 0];
  const theta = Math.acos(
    Math.max(-1, Math.min(1, capInward[0] * sideAlong[0] + capInward[1] * sideAlong[1])),
  );
  return { ok: true, value: { rho: edge.curve.radius, theta, capInward, sideAlong } };
}

/**
 * A rim's fillet — the kite-minus-sector of `filletConeEdges`, revolved by
 * Pappus, reached from a B-rep's retained surfaces instead of from a frustum's
 * two radii.
 */
function rimFillet(rim: Rim, radius: number, edgeId: number): Result<FilletedImportedEdge> {
  const { theta } = rim;
  const phi = Math.PI - theta;
  const t = radius / Math.tan(theta / 2);
  if (t > rim.rho) {
    return refuse("geometry.refuse.filletRadiusTooLarge", {
      radius: num(radius), limit: num(rim.rho),
    });
  }
  const u1 = rim.capInward;
  const u2 = rim.sideAlong;
  const bn = Math.hypot(u1[0] + u2[0], u1[1] + u2[1]);
  const b: [number, number] = [(u1[0] + u2[0]) / bn, (u1[1] + u2[1]) / bn];
  const reach = radius / Math.sin(theta / 2);
  const cx = rim.rho + reach * b[0];
  const t1 = rim.rho + t * u1[0];
  const t2 = rim.rho + t * u2[0];

  const kite = t * radius;
  const sector = 0.5 * radius * radius * phi;
  const kiteRho = (2 * rim.rho + t1 + t2 + 2 * cx) / 6;
  const sectorRho = cx - ((4 * radius * Math.sin(phi / 2)) / (3 * phi)) * b[0];
  const removed = kite - sector;
  const rho = (kite * kiteRho - sector * sectorRho) / removed;
  const arcRho = cx - ((2 * radius * Math.sin(phi / 2)) / phi) * b[0];

  return ok({
    edge: edgeId,
    radius,
    volumeRemoved: removed * 2 * Math.PI * rho,
    areaChange:
      -Math.PI * (rim.rho + t1) * t -
      Math.PI * (rim.rho + t2) * t +
      radius * phi * 2 * Math.PI * arcRho,
    dihedral: theta,
    length: 2 * Math.PI * rim.rho,
  });
}
