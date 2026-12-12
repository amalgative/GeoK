import type { RefusalKey } from "../src/core/refusal";
import type { LostKey } from "../src/step/import";

/**
 * What each refusal SAYS, in canonical US English.
 *
 * ⚠⚠ **This file is not part of the kernel and must never be imported by it.**
 * The rule is explicit: a refusal carries a key and parameters, never a rendered
 * sentence, because *"the engine knows WHY; the surface knows how to say it"* —
 * and because a string sitting in a variable defeats Draft's i18n guards, which
 * detect unkeyed echoes by CALL FORM and cannot see that a string was
 * translated in another repository. `test/packaging.test.ts` keeps `src/` free
 * of anything like this; the directory it lives in is the enforcement.
 *
 * **It is here so that the last i18n condition can be met by whoever crosses
 * it.** That gate reads *"every public function refuses with a key, never a
 * sentence"*, and this package satisfies it — but a key with no string behind
 * it renders in Draft's interface as `geometry.refuse.collapsedEndSpan`, which
 * is a refusal a drafter cannot act on. Writing the catalogue is the kernel's
 * job because the kernel knows what the words mean; MERGING it into Draft's
 * `src/i18n/catalog.ts` is Draft's, because that is where its census, its
 * British overlay and its translator workflow live.
 *
 * **Shape follows Draft's catalogue exactly**: a flat map of key to text, with
 * `{name}` substitutions and US spelling as canonical (the ruling of
 * 2026-08-20; British is an overlay, not a fork).
 *
 * ⚠ **Every `{name}` here is checked against a refusal that actually happened.**
 * `test/i18n.test.ts` triggers each refusal for real and asserts the message
 * asks only for parameters it emitted — because a message calling for `{count}`
 * where the refusal supplies `n` renders the braces to the drafter, and no
 * amount of proofreading catches that reliably.
 */
export const REFUSAL_STRINGS: Record<RefusalKey, string> = {
  // ── The tolerance model ───────────────────────────────────────────────────
  "geometry.refuse.toleranceNotPositive":
    "A {field} tolerance has to be greater than zero — {value} was asked for.",
  "geometry.refuse.toleranceNotFinite":
    "A {field} tolerance has to be a number — {value} was asked for.",

  // ── A curve that cannot be built (T0) ─────────────────────────────────────
  "geometry.refuse.degreeNotAnInteger": "A curve's degree has to be a whole number, not {degree}.",
  "geometry.refuse.degreeBelowOne": "A curve's degree has to be at least 1, not {degree}.",
  "geometry.refuse.tooFewControlPoints":
    "A degree-{degree} curve needs at least {needed} control points, and this one has {count}.",
  "geometry.refuse.knotCountMismatch":
    "This curve should have {expected} knots for its {count} control points at degree {degree}, and it has {found}.",
  "geometry.refuse.knotsNotNonDecreasing":
    "This curve's knots go backward at position {index}, and they may only ever increase.",
  "geometry.refuse.emptyDomain": "This curve's knots leave it no length to be drawn over.",
  "geometry.refuse.collapsedStartSpan":
    "This curve's first span is empty, so it would start somewhere other than its first control point.",
  "geometry.refuse.collapsedEndSpan":
    "This curve's last span is empty, so it would stop short of its last control point.",
  "geometry.refuse.weightCountMismatch":
    "This curve has {found} weights for {expected} control points, and it needs one each.",
  "geometry.refuse.controlNetNotRectangular":
    "This surface's control points do not form a grid — one row has {found} where the others have {expected}.",
  "geometry.refuse.weightNotPositive":
    "Control point {index} has a weight of {value}, and a weight has to be greater than zero.",
  "geometry.refuse.coordinateNotFinite": "Control point {index} is not at a real position.",
  "geometry.refuse.knotNotFinite": "Knot {index} is not a number.",
  "geometry.refuse.parameterOutsideDomain":
    "This curve is only defined between {lo} and {hi}, and {value} is outside that.",

  // ── Numbers that would not settle ─────────────────────────────────────────
  "geometry.refuse.lengthDidNotConverge":
    "This curve's length could not be measured to the precision asked for.",
  "geometry.refuse.parameterSearchDidNotConverge":
    "A point {distance} along this curve could not be found to the precision asked for.",
  /**
   * ⚠ Says the point is not on the surface rather than that a solver failed —
   * which is what a drafter can act on, and is what the residual actually
   * measures.
   */
  "geometry.refuse.surfaceInversionDidNotConverge":
    "A point on one of this file's curved faces could not be placed on that face — it sits {residual} away from it. Draft has left the face out rather than guessing where the point belongs.",
  "geometry.refuse.tessellationDidNotConverge":
    "The curve between {lo} and {hi} could not be drawn to within {tolerance} of " +
    "its true shape. ⚠ The parameters say WHERE, because a curve that will not " +
    "flatten usually will not flatten in one place rather than everywhere.",
  "geometry.refuse.distanceOutsideCurve":
    "This curve is {total} long, so there is no point {distance} along it.",

  // ── Reading a STEP file (T6) ──────────────────────────────────────────────
  "geometry.refuse.stepNotAPart21File": "This is not a STEP file.",
  "geometry.refuse.stepUnterminatedString":
    "This STEP file has a piece of text that is never closed, at line {line}.",
  "geometry.refuse.stepUnterminatedComment":
    "This STEP file has a comment that is never closed, at line {line}.",
  "geometry.refuse.stepUnexpectedCharacter":
    "This STEP file has a stray \"{character}\" at line {line}.",
  "geometry.refuse.stepUnexpectedToken":
    "This STEP file has {found} at line {line}, where {expected} was needed.",
  "geometry.refuse.stepMissingSection": "This STEP file has no {section} section.",
  "geometry.refuse.stepDuplicateInstance":
    "This STEP file gives the name #{id} to two different things, at line {line}.",
  "geometry.refuse.stepUnresolvedReference":
    "This STEP file refers to #{id}, which it does not contain.",
  "geometry.refuse.stepTruncated": "This STEP file stops before its end, at line {line}.",
  "geometry.refuse.stepNoUnitContext": "This STEP file never says what units its numbers are in.",
  "geometry.refuse.stepUnknownUnit": "This STEP file measures length in {unit}, which is not a length.",
  "geometry.refuse.stepUnsupportedCurve": "Draft cannot read a {entity} curve.",
  "geometry.refuse.stepDegenerateGeometry":
    "Something in this STEP file has no size: {what}.",
  "geometry.refuse.stepPointNotOnCurve":
    "An edge in this STEP file has an end that is {distance} away from its own curve.",
  "geometry.refuse.stepUnsupportedSurface": "Draft cannot read a {entity} surface.",
  "geometry.refuse.stepNoParameterCurve":
    "A face in this STEP file does not say where its edges run across its surface.",
  /**
   * ⚠ Names both numbers, because the drafter's question is "by how much" and
   * a deviation without the tolerance it was measured against is the defect
   * that produced a page of meaningless figures on 2026-09-06.
   */
  /**
   * ⚠ Names both numbers and the remedy. "Too complex" without a figure leaves a
   * drafter with nothing to change; the tolerance is the knob they have.
   */
  "geometry.refuse.stepMeshTooLarge":
    "A face in this STEP file would need {triangles} triangles at the accuracy you asked for, and Draft builds at most {limit}. Asking for a coarser tolerance will read it.",
  /* ⚠ Names both numbers so the sentence distinguishes its two causes: a count
     at or near the budget is a face that ran out of triangles and wants a larger
     budget, while a count far below it is a face the mesher could not build and
     wants a different file. The old sentence described only the second.
     ⚠⚠ "AGAINST a budget of", not "of a budget" — the cap is SOFT, checked at the
     top of each round, so the final round overshoots it and the count can exceed
     the budget. Measured: 198,137 triangles against a 100,000 budget. "Of a"
     implies a containment that is not true and reads as a contradiction. */
  "geometry.refuse.stepFaceOutsideTolerance":
    "A face in this STEP file could not be built to the accuracy you asked for — it is out by {deviation} where {tolerance} was requested, after {triangles} triangles against a budget of {budget}. It has been left out rather than shown at the wrong shape.",
  "geometry.refuse.stepParameterCurveDisagrees":
    "A face in this STEP file disagrees with itself about where an edge is, by {residual}.",
  "geometry.refuse.stepFaceNotClosed": "A face in this STEP file has no boundary.",
  "geometry.refuse.stepEdgeNotManifold":
    "Edge #{id} is used by {uses} faces. A solid's edge is shared by exactly two — one is an open boundary and three or more is a join no solid can have — so this edge is reported rather than built into the body.",
  "geometry.refuse.stepUnsupportedTopology": "Draft cannot read a {entity} in a solid.",

  // ── Meshing a face (T6) ───────────────────────────────────────────────────
  "geometry.refuse.polygonTooSmall":
    "A face in this STEP file is bounded by {vertices} points, which is not enough to fill in.",
  "geometry.refuse.polygonTooManyVertices":
    "This face needs {vertices} boundary points at the tolerance you asked for, and this triangulator will not attempt more than {limit}. Ask for a coarser tessellation tolerance.",
  "geometry.refuse.polygonHoleNotInside":
    "A face in this STEP file has a hole that is not inside it.",
  "geometry.refuse.polygonNotSimple": "A face in this STEP file has a boundary that crosses itself.",

  // ── The seam with Draft ───────────────────────────────────────────────────
  // ── Fillets on parametric primitives (T3) ─────────────────────────────────
  "geometry.refuse.filletRadiusNotPositive":
    "A fillet radius has to be greater than zero — {radius} was asked for.",
  "geometry.refuse.filletRadiusTooLarge":
    "A fillet radius of {radius} does not fit on this solid; the most it will take is {limit}. Above that the rounding from one side meets the rounding from the other and there is no solid left.",
  "geometry.refuse.filletEdgeNotSelected":
    "No edge was named, so there is nothing to round. Select the edge or edges you want filleted and ask again.",
  "geometry.refuse.filletEdgeNotFound":
    "This solid has no edge called {edge}. A box's edges are named by the two faces that meet there, like \"+x+y\" or \"-y-z\".",
  "geometry.refuse.filletEdgeNotStraight":
    "This edge is a {kind}, and rounding a curved edge of an imported solid is not done yet — only straight ones. The straight edges of the same solid can be rounded.",
  "geometry.refuse.filletFaceNotRetained":
    "Edge {edge} borders face {face}, which this drawing's file could not be read for. Rounding an edge against a face that is not there would give you a solid that is confidently the wrong shape, so it is refused instead.",
  "geometry.refuse.filletFaceNotPlanar":
    "This edge lies between a {kinds} — and rounding an edge of an imported solid is only done between flat faces so far. Its flat edges can still be rounded.",
  "geometry.refuse.filletEndNotSquare":
    "This edge meets the face at its end at a slant rather than square — {cosine} where a square end would be 1. The rounding would run out onto that face in a shape this does not work out yet, so it is refused rather than given a number that looks right.",
  "geometry.refuse.filletEdgeTangent":
    "The two faces meet smoothly here, at {dihedral} radians, so there is no corner to round. An edge where the surface does not change direction is a seam in the model rather than a feature of the shape.",
  "geometry.refuse.filletConcaveEdgeUnsupported":
    "Corner {corner} of this profile turns inward, and rounding an inward corner adds material rather than removing it — a different construction, and one this does not do yet. The outward corners of the same profile can be rounded on their own.",
  "geometry.refuse.filletSelectionInteracts":
    "Edge {edge} and edge {other} meet, so their roundings would run into each other at the corner they share — and what happens at that corner is a third shape, not the sum of the two. Round either one on its own, or round the rim and leave the upright edges sharp.",
  "geometry.refuse.filletApexIsNotAnEdge":
    "The top of this cone is a point, not an edge, so there is no corner there for a fillet to round. Rounding a cone's tip is a different operation from filleting an edge, and this is not it — the base rim can still be filleted on its own.",
  "geometry.refuse.filletWouldSelfIntersect":
    "A radius of {radius} on both of these edges leaves nothing between them: they face each other across {gap}, and two roundings of {radius} need more than that. Use a smaller radius, or round only one of them.",
  "geometry.refuse.filletSolidHasNoEdge":
    "A {kind} has no edge to round, so there is nothing here for a fillet to do. This is not a gap that a later version closes — a sphere and a torus are smooth all the way round, and rounding an edge they do not have is not a shape that exists.",
  "geometry.refuse.filletSolidNotPrimitive":
    "This is a {kind}, and fillets are only exact on a solid whose parameters are known — a box, a cylinder, an extrusion or a revolution. Filleting anything else means filleting its mesh, which is a different and much harder thing, and this will not pretend otherwise.",
  "geometry.refuse.filletSolidIsMesh":
    "This solid is the result of a {kind}, so it is triangles now — the box and cylinder it was made from are gone, and there are no parameters left to round exactly. Filleting a mesh is a different and much harder problem, and this will not pretend to do it.",
  "geometry.refuse.filletSolidUnknownKind":
    "This solid is a {kind}, which this geometry library has never heard of. That is not a fillet it cannot do yet — it means the drawing holds a kind of solid the library was not built against, and the two have drifted apart. Report it rather than working around it.",
  "geometry.refuse.filletSolidDegenerate":
    "This {kind} has a dimension that is zero or negative, so there is no surface to round.",

  "geometry.refuse.areaBooleanOpenResult":
    "The {op} produced boundary pieces that do not close into loops. ⚠ This is " +
    "a refusal rather than a partial answer on purpose: returning the loops " +
    "that did close would be a watertight-looking area missing a wall, which " +
    "is the one result worse than no result.",
  "geometry.refuse.crossingStepUnbounded":
    "The search for a crossing broke down here, with the two surfaces {gap} apart: " +
    "the linearized step became unbounded because the Jacobian lost rank at this " +
    "point. ⚠ The cause is deliberately NOT named, because it cannot be told apart " +
    "from local information — surfaces that never meet, a degenerate " +
    "parameterization such as a pole of a sphere, and surfaces that coincide all " +
    "produce the same rank-deficient system. ⚠⚠ Tangency is NOT among the causes: " +
    "tangent surfaces do meet, and the search converges on the point where they " +
    "touch rather than refusing it.",
  "geometry.refuse.crossingHasNoDirection":
    "The two surfaces meet at this point but no curve leaves it — their normals " +
    "align, so the direction an intersection curve would run in is not defined " +
    "here. ⚠ This is a tangential contact, and the two surfaces are {gap} apart " +
    "at it. The point is real and can be found; what cannot be produced is a " +
    "curve through it, so nothing is returned rather than a curve of one point.",
  "geometry.refuse.crossingSurfaceHasNoNormal":
    "Surface {surface} of the two has no normal at this point — a pole, an apex, " +
    "or another place where a whole row of its parameterization collapses to " +
    "one point. The two surfaces are {gap} apart here. ⚠⚠ This is NOT the two " +
    "surfaces being tangent: they may cross perfectly squarely, and often " +
    "several branches of the intersection meet at exactly this point — a plane " +
    "through a cone's apex meets it in four rays. What is missing is a " +
    "direction, because a direction is built from both normals and one of them " +
    "does not exist. ⚠ Seeding the march a little away from the collapsed row " +
    "will trace each branch; resolving the point where they meet is a separate " +
    "question this does not answer.",
  "geometry.refuse.crossingNotPlaceable":
    "This curve was traced, but not one of its {points} points can be placed to " +
    "the accuracy asked for. Even where the two surfaces meet least nearly " +
    "edge-on, anything within {band} of the curve — measured across it — would " +
    "have been accepted as lying on both, against a tessellation tolerance of " +
    "{tolerance}; at the worst point it is {widest}. ⚠⚠ Refused rather than " +
    "returned, because the shape would have looked right. " +
    "Measured on a cylinder tangent to a plane " +
    "along a whole line: the returned points sat 3.5e-6 off the true line while " +
    "reporting gaps of 3.3e-12, and the traced length came out 10.000000 " +
    "against a true 10 — so no length or area check could see it. ⚠ Asking for " +
    "a COARSER tessellation tolerance is what makes this deliverable; the two " +
    "surfaces meeting less nearly edge-on is what makes it accurate.",
  "geometry.refuse.sectionPlaneDegenerate":
    "This cutting plane has a normal of ({normal}), which has no direction. ⚠ A " +
    "plane needs one before there is a side to keep or a frame to report the " +
    "section in.",
  "geometry.refuse.sectionDidNotClose":
    "A section loop ran to {points} point(s) of {segments} without closing. ⚠⚠ " +
    "The section of a closed solid is always a set of CLOSED loops, so an open " +
    "chain means the body was not closed or a crossing segment was lost. " +
    "Refused rather than returned: a footprint with a gap in it is one every " +
    "consumer would read as a boundary.",
  "geometry.refuse.trimRemovedEverything":
    "Trimming at offset {offset} left nothing of this body. ⚠ Refused rather " +
    "than returned as an empty solid: a body that has been entirely cut away " +
    "and a body that was never there are different situations, and only one of " +
    "them is the drafter's mistake.",
  "geometry.refuse.meshNotClosed":
    "Operand {operand} is not a closed body — {reason}. ⚠ A boolean needs an " +
    "inside and an outside, and a mesh whose edges are not each used exactly " +
    "twice has neither. Refused rather than repaired: which edge is missing is " +
    "a question about the model, and guessing produces a body with a hole where " +
    "a wall was.",
  "geometry.refuse.pairingHasNoCurves":
    "Pairing was given {curves} curve(s) to join, or one of them holds no " +
    "points. ⚠ Refused rather than returning an empty vertex set: no vertices " +
    "is a legitimate answer when curves genuinely share none, so it must not " +
    "also be what a caller gets for handing over nothing.",
  /* ⚠ Names the SEAM specifically. "This trim is invalid" would send the reader
     looking at their trim loop, and the loop is fine — it is the surface that is
     closed there, so the domain bound it walks is not a boundary at all. */
  "geometry.refuse.branchPointNotFound":
    "After {steps} steps the search for a branch point is still {residual} from " +
    "solving. ⚠ There may be no branch point near this guess — most points on " +
    "an intersection curve are ordinary, and the surfaces' normals align only " +
    "where the curve stops being a single smooth strand.",
  "geometry.refuse.branchPointDegenerate":
    "The search for a branch point broke down after {steps} step(s): the " +
    "surfaces' normals could not be formed here, or the linear system lost " +
    "rank. ⚠ The commonest cause is a guess sitting on a pole or an apex, where " +
    "one of the surfaces has no normal at all — which is a different situation " +
    "from two surfaces being tangent, and is not one this can solve.",
  "geometry.refuse.shellHasNoFaces":
    "A shell needs faces and this one has none, though it carries {vertices} " +
    "vertices. ⚠ Refused rather than treated as an empty solid: points with no " +
    "faces between them enclose nothing, and an empty volume is a legitimate " +
    "answer elsewhere, so it could not be told apart from a real one.",
  "geometry.refuse.shellFaceDegenerate":
    "Face {face} has {corners} corner(s), or repeats one. ⚠ A face needs three " +
    "distinct corners before it has an area or a direction to face, and every " +
    "later check — which way an edge is walked, which side is outside — reads " +
    "one of those two.",
  "geometry.refuse.shellVertexOutOfRange":
    "Face {face} names vertex {index}, but there are only {vertices}. ⚠ Checked " +
    "before anything is walked, because an out-of-range index would otherwise " +
    "surface as an undefined coordinate several steps later, wearing the name " +
    "of whichever test happened to touch it first.",
  "geometry.refuse.shellEdgeNotShared":
    "The edge between vertices {from} and {to} is used {uses} time(s) — by " +
    "face(s) {faces} — where a closed shell uses every edge exactly twice. ⚠⚠ " +
    "Used once means a hole: this is a sheet rather than the boundary of " +
    "something, and it encloses nothing. Used more than twice means several " +
    "faces meet along one edge, which has no inside.",
  "geometry.refuse.shellFacesDisagree":
    "Faces {faces} both walk the edge between vertices {from} and {to} in the " +
    "SAME direction, where the two faces sharing an edge must walk it " +
    "oppositely. ⚠⚠ They disagree about which side is outside. Refused rather " +
    "than corrected: flipping one face fixes this edge and breaks its " +
    "neighbors, and choosing which face was right is a decision about the " +
    "caller's model that this package cannot make.",
  "geometry.refuse.crossingTraceTruncated":
    "The march ran out of its budget of {budget} points after {points}, so this " +
    "curve is a piece of the real one rather than the whole of it. ⚠⚠ Refused " +
    "rather than returned: a truncated curve is indistinguishable from a curve " +
    "that genuinely ends there, and everything downstream would treat a half-" +
    "traced circle as an open edge. Ask for a coarser tessellation tolerance, " +
    "or raise the budget.",
  "geometry.refuse.crossingTraceStalled":
    "The march along this intersection curve went nowhere — {points} point(s), " +
    "spanning less than the tessellation tolerance, from a start {gap} from the " +
    "surfaces. ⚠ Refused rather than returned: a curve with no extent is the " +
    "shape of an answer without being one, and everything downstream would " +
    "treat it as a curve that had been found. ⚠⚠ The commonest cause is a " +
    "tangential contact whose normals are ALMOST but not exactly aligned, so " +
    "the direction test passes and the march sets off along numerical noise.",
  "geometry.refuse.crossingDidNotConverge":
    "After {steps} steps the two surfaces are still {gap} apart at this guess. ⚠ " +
    "Either they do not meet near it, or they meet somewhere the search could not " +
    "reach from here — start it closer to where you expect them to cross.",
  "geometry.refuse.trimOutsideDomain":
    "This {loop} trim loop reaches ({u}, {v}), which is outside the surface it is " +
    "meant to trim. ⚠ Refused rather than clamped: a trim outside the domain " +
    "describes a region of a surface that does not exist, and every point of it " +
    "would still evaluate to something — so nothing further would fail, it would " +
    "simply be measuring the wrong geometry.",
  "geometry.refuse.loftSectionsIncompatible":
    "These two sections cannot be lofted as they stand: their {what} differs — " +
    "{first} against {second}. ⚠ Refused rather than reconciled, because making " +
    "them match changes the curves, and a caller who did not ask for that would " +
    "get back a surface whose parameterization is not the one it handed in.",
  "geometry.refuse.revolveProfileCrossesAxis":
    "Control point {index} of this profile is at radius {radius}, on the far side of " +
    "the axis it is being revolved about. ⚠ Refused rather than revolved: the surface " +
    "would pass through itself, and every measurement taken from it afterwards would " +
    "be about a shape nobody asked for. Move the profile clear of the axis.",
  "geometry.refuse.surfaceHasNoExtent":
    "This surface's control points all sit within {extent} of one another, so it " +
    "has no size in any direction and is a point rather than a surface. ⚠ Refused " +
    "rather than built: it would mesh to triangles of no area and report that the " +
    "tolerance was met, which is true and useless. A collapsed EDGE is fine — the " +
    "pole of a sphere is one — so check whether the points that made this were all " +
    "the same.",
  "geometry.refuse.surfaceNormalUndefined":
    "This surface has no direction at ({u}, {v}) — the two directions across it " +
    "are parallel there, so there is no normal to give. ⚠ At the pole of a sphere " +
    "or a revolution a whole edge of the surface collapses to a single point, and " +
    "every direction is equally the normal. Ask somewhere else, or say which " +
    "direction you want and it can be supplied.",
  "geometry.refuse.filletSolidNotFinite":
    "This {kind}'s {field} is not a real number. ⚠ Refused rather than built: a " +
    "measurement taken from it comes back as \"not a number\", which reads as an " +
    "answer and is not one.",
  "geometry.refuse.filletMeshTooLarge":
    "Drawing this fillet at the tolerance you asked for needs about {triangles} triangles, " +
    "and this kernel will not build more than {limit}. ⚠ Refused rather than " +
    "attempted: at this size the mesh exhausts memory and the whole program stops, " +
    "which is a failure nothing can report. Ask for a coarser tessellation tolerance.",
  "geometry.refuse.areaCoordinateNotFinite":
    "Edge {index} of the {operand} outline is not at a real position — one of its " +
    "numbers is not finite. ⚠ Checked before anything else: a value that is not a " +
    "number loses every comparison it takes part in, so left unchecked it is " +
    "reported as a different fault entirely.",
  "geometry.refuse.areaFrameNotFinite":
    "The shared frame given for this area operation, ({x}, {y}), is not a real " +
    "position. ⚠ Refused rather than used: a frame is subtracted from every " +
    "coordinate of both outlines, so one number that is not finite empties the " +
    "whole result instead of spoiling one edge. Leave the frame out to let the " +
    "operation choose its own, or pass the corner of everything being combined.",
  "geometry.refuse.profileSelfIntersects":
    "This extrusion's {vertices}-point profile crosses itself, so it has no " +
    "consistent inside and no volume to compute. ⚠ Refused for the profile, not " +
    "the radius: no fillet radius will make this work, and a smaller one will not " +
    "help. Redraw the profile so its outline does not cross.",
  "geometry.refuse.areaLoopSelfIntersects":
    "The {operand} area's boundary crosses itself at {crossings} place(s) — the first " +
    "at {at}. ⚠ Refused rather than measured: a boundary that crosses itself encloses " +
    "one area under the even-odd rule your hatch is drawn with, and a different one " +
    "under the signed rule this operation measures with, and nothing in the boundary " +
    "says which was meant. Split it into separate closed loops that do not overlap.",
  "geometry.refuse.areaFeatureBelowTolerance":
    "An edge of the {operand} area is {length} long, which is below the {needed} " +
    "this operation can resolve. ⚠ Refused rather than attempted: at this size the " +
    "boundary fragments into pieces that enclose nothing, and the result comes back " +
    "looking like a valid answer with no area in it. The shapes are probably fine " +
    "and the tolerance is probably too coarse for them.",
  "geometry.refuse.areaLoopTooLargeToMeasure":
    "Edge {index} of this {which} loop puts it about {extent} across, which is " +
    "too large for its area to be worked out — the arithmetic squares that " +
    "distance and the result stops being a representable number. ⚠ Every " +
    "coordinate here IS a real number, so this is not a corrupt drawing and " +
    "nothing needs repairing; the shape is simply larger than doubles can " +
    "measure. ⚠⚠ Refused rather than answered because the alternatives are an " +
    "area of Infinity, and a self-intersection test that reports crossings a " +
    "square does not have.",
  "geometry.refuse.sewBudgetNotUsable":
    "Sewing needs a distance to work within, and {budget} is not one. A budget of zero is allowed and means joining only what is already identical; anything else has to be a finite distance that is not negative.",
  "geometry.refuse.sewChainWiderThanBudget":
    "Sewing within {budget} would have joined two points {width} apart. Joining spreads: two points close enough to join, each close enough to a third, pull the whole run together, and vertices {vertices} ended up in one group that is wider than you asked for. Nothing was moved. A smaller budget will stop the run.",
  "geometry.refuse.sewCollapsesTriangle":
    "Sewing within {budget} would have flattened {triangles} triangles by joining two of their own corners, which removes surface rather than closing a gap. That is a feature of the model smaller than the budget. Nothing was moved.",
  "geometry.refuse.areaLoopNotClosed":
    "A boundary of the {operand} area does not close: it ends {gap} away from where it started. A closed area is what this needs, and joining the ends is a decision about the drawing rather than something to assume.",

  "geometry.refuse.silhouetteDirectionDegenerate":
    "An outline needs a direction to look from, and {direction} does not point anywhere.",
  "geometry.refuse.silhouetteDidNotConverge":
    "The outline of this shape did not settle to a stable area after {scanlines} passes, with {difference} still changing between them. A shape with very thin slivers in this view can do that; a different viewing angle usually resolves it.",

  // ── Which side of a cut is solid ──────────────────────────────────────────
  "geometry.refuse.cutSideTangent":
    "The cutting surface touches this face rather than crossing it — at point {index} along the cut the two surfaces face the same way to within {sine}. A cut that grazes a face does not divide it into a kept part and a removed part, so there is no side to keep. Moving the cutting surface so that it passes through the face will give it one.",
  "geometry.refuse.cutRegionStraddles":
    "This cut does not separate the face into a kept part and a removed part: {agreed} points along it put the same piece on one side of the cutting surface, and point {index} of {samples} puts it on the other. The piece is on both sides at once, which usually means the cutting surface meets this face along more than one curve and only one of them was traced.",
  "geometry.refuse.cutRegionsNotOpposed":
    "The two pieces of this cut were not found on opposite sides of it. Each piece has to run along the cut once, and the two have to run along it in opposite directions — so these two pieces did not come from this cut.",
  "geometry.refuse.cutPickOnBoundary":
    "The point given to say which piece to keep, at {u}, {v}, lies on the edge between the two pieces rather than inside either of them. A point on the boundary belongs to both, so it cannot choose; pick a point clearly inside the piece you want.",

  "geometry.refuse.notPlanarXY":
    "This curve leaves the drawing plane by {z}, and a drawing is flat.",
  "geometry.refuse.tangentUndefined":
    "This curve has a point where it does not head in any direction, so a block placed there would have no rotation.",
};

/**
 * What each LOSS says — "what was approximated and by how much".
 *
 * ⚠ **These are not refusals and must not read like them.** A refusal means the
 * operation did not happen; a loss means it did, and something did not survive
 * it. The rule is explicit that tessellating a B-rep on the way in *"is not the
 * same thing as supporting the format, and the message must not pretend it
 * is"* — so each of these states plainly what is now missing, in a form a
 * drafter can act on rather than a reassurance.
 */
export const LOST_STRINGS: Record<LostKey, string> = {
  "step.lost.parametricHistory":
    "This body arrived as a surface description, so how it was built is not in the file. You can measure it and cut against it; you cannot go back and change a dimension.",
  "step.lost.exactSurfaces":
    "Curved faces were approximated by flat triangles to the tolerance you asked for. Edges are exact; the faces between them are not.",
  "step.lost.openShellHasNoVolume":
    "Part of this file is a surface rather than a solid — it has no inside. It can be seen and measured, but it has no volume and cannot be cut from.",
  "step.lost.refusedFaces":
    "Some faces used geometry this reader will not guess at, and were left out rather than approximated. The report names each one.",
  "step.lost.closedShellHasCracks":
    "This file describes a solid, but the surface built from it does not close — there are gaps between its faces. Its volume and anything measured from its inside will be wrong rather than merely approximate. The shape is still safe to look at and to measure across.",
  /**
   * ⚠⚠ **Says the file is fine and this reader is not**, because that is what
   * is true and it is the opposite of what a drafter will assume. A file that
   * opens, reports its units, and produces nothing reads as a broken file.
   *
   * ⚠ No apology and no "unsupported format": the format IS supported and this
   * file is conformant. What is missing is optional data this reader depends on
   * — so the sentence names that, and names the consequence a drafter can act
   * on: re-export from the CAD system that wrote it, with parametric curves on.
   */
  /**
   * ⚠ Says the part is INCOMPLETE rather than damaged, and gives the count,
   * because "some faces are missing" without a number is unactionable. No
   * apology: the file is fine and this reader is not.
   */
  "step.lost.incompleteBodyWithheld":
    "Some faces of this part could not be built, so the part has not been added — showing it with pieces missing would look like a different shape. The report says how many faces were built and how many were not.",
  "step.lost.nothingMeshed":
    "This file was read correctly but none of its faces could be built, so the body has no shape yet. The file is not damaged — it leaves out optional parameter curves that this reader needs. Re-exporting it from the program that made it, with parametric curves included, will usually fix it.",
  /**
   * ⚠ Says the geometry is IN the file and was not brought in, because the
   * alternative a drafter assumes — "the file had nothing else" — is the one
   * that is false. No count: a loss carries no parameters.
   */
  "step.lost.looseGeometry":
    "This file also contains curves, points or surfaces that are not part of any solid or surface body — a wireframe or construction geometry — and this reader does not bring those in yet. They are missing from what was imported.",
};
