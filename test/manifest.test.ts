import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * ⚠⚠ **A green suite cannot see a test that no longer exists.**
 *
 * Draft's session lost fifteen tests to a `cat >` that clobbered a file of the
 * same name, and `git add -A` committed it. The suite was green before and
 * after, because the file that replaced it also passed. They found it only by
 * noticing a test count that went DOWN while they had added tests.
 *
 * ⚠ Nothing either of us built today would have caught that. The gate checks
 * for a COLLAPSE (`total < 400`), the workflow pins the skip count — a drop
 * from 731 to 716 passes both. A vanished file is invisible to every guard
 * here.
 *
 * So the file list is pinned. ⚠ Adding a test file fails this too, and that is
 * deliberate: the update is one line and it makes the set a decision rather
 * than a side effect. A floor (`>= 33`) would not do — adding two files while
 * deleting one still passes a floor.
 */

const root = new URL("..", import.meta.url).pathname;

function testFiles(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...testFiles(full, `${prefix}${entry}/`));
    else if (entry.endsWith(".test.ts")) out.push(`${prefix}${entry}`);
  }
  return out;
}

export const EXPECTED = [
  "deadFields.test.ts",
  "step/brepTopology.test.ts",
  "step/edgeOnSurface.test.ts",
  "step/analyticFaces.test.ts",
  "step/surfaceProbes.test.ts",
  "step/refineChart.test.ts",
  "step/closedSpline.test.ts",
  "step/closedBSplineSurface.test.ts",
  "step/nurbsInverseSeeds.test.ts",
  "step/lostPole.test.ts",
  "step/boundaryChordSlip.test.ts",
  "step/metMeansMet.test.ts",
  "step/metricSeed.test.ts",
  "step/surfaceGap.test.ts",
  "step/sweptDistance.test.ts",
  "step/crackedShell.test.ts",
  "step/edgeSense.test.ts",
  "step/reversedSense.test.ts",
  "step/meshQuality.test.ts",
  "silhouette.test.ts",
  "adapters/contract.test.ts",
  "adapters/draft.test.ts",
  "adapters/engine.oracle.test.ts",
  "area/tooLarge.test.ts",
  "area/boolean.test.ts",
  "area/frame.test.ts",
  "area/bulge.oracle.test.ts",
  "area/intersect.test.ts",
  "area/selfintersect.test.ts",
  "area/smallErrors.test.ts",
  "area/winding.test.ts",
  "core/tolerance.test.ts",
  "exports.test.ts",
  "fillet/importedTally.test.ts",
  "fillet/importedEdge.test.ts",
  "fillet/achievedRadius.test.ts",
  "fillet/chamfer.test.ts",
  "fillet/chamferMesh.test.ts",
  "fillet/edge.test.ts",
  "fillet/limit.test.ts",
  "fillet/mesh.test.ts",
  "fillet/orientation.test.ts",
  "fillet/siblings.test.ts",
  "fillet/smallErrors.test.ts",
  "fillet/pyramid.test.ts",
  "fillet/wedge.test.ts",
  "fillet/refusals.test.ts",
  "fillet/steiner.test.ts",
  "i18n.test.ts",
  "manifest.test.ts",
  "mesh/csg.test.ts",
  "mesh/defects.test.ts",
  "mesh/sew.test.ts",
  "mesh/delaunayFlips.test.ts",
  "mesh/curved.test.ts",
  "mesh/section.test.ts",
  "mesh/weldToSolid.test.ts",
  "mesh/draftCases.test.ts",
  "mesh/triangulate.test.ts",
  "mesh/holeBridgeTies.test.ts",
  "nurbs/adversarial.test.ts",
  "nurbs/adjoin.test.ts",
  "nurbs/basis.test.ts",
  "nurbs/bernstein.test.ts",
  "nurbs/bohm.test.ts",
  "nurbs/bezier.test.ts",
  "nurbs/brepBooleanProbe.test.ts",
  "nurbs/circle.test.ts",
  "nurbs/endpoint.test.ts",
  "nurbs/hairpin.test.ts",
  "nurbs/intersect3.test.ts",
  "nurbs/invariance.test.ts",
  "nurbs/length.test.ts",
  "nurbs/branchPoint.test.ts",
  "nurbs/branchPointCensus.test.ts",
  "nurbs/branchPointClassifier.test.ts",
  "nurbs/branchPointEnumeration.probe.test.ts",
  "nurbs/pairEnds.test.ts",
  "nurbs/shell.test.ts",
  "nurbs/shellAssembly.test.ts",
  "nurbs/solidSide.test.ts",
  "nurbs/closedShell.test.ts",
  "nurbs/sphereShell.test.ts",
  "nurbs/halfSpaceCut.test.ts",
  "nurbs/surface.test.ts",
  "nurbs/t5MutationGaps.test.ts",
  "nurbs/tangencyPlacement.test.ts",
  "nurbs/tessellate.test.ts",
  "nurbs/trimLoops.test.ts",
  "nurbs/trimmedMesh.test.ts",
  "nurbs/trimmedMeshTolerance.test.ts",
  "nurbs/weld.test.ts",
  "nurbs/traceCrossing.test.ts",
  "nurbs/twoBranchPoints.test.ts",
  "nurbs/trimmed.test.ts",
  "oracle/surface.oracle.test.ts",
  "oracle/length.oracle.test.ts",
  "oracle/nurbs.oracle.test.ts",
  "publicSurface.test.ts",
  "retiredRefusals.test.ts",
  "oneConsumer.test.ts",
  "packaging.test.ts",
  "refusals.test.ts",
  "step/context.test.ts",
  "step/import.oracle.test.ts",
  "scaleTriage.test.ts",
  "step/boundaryLimited.test.ts",
  "step/boundaryLimited.sweepCoarse.test.ts",
  "step/boundaryLimited.sweepFine.test.ts",
  "step/boundaryLimited.sweepMid.test.ts",
  "step/notFinite.test.ts",
  "step/fineTolerance.test.ts",
  "step/invariance.test.ts",
  "step/parameterisation.test.ts",
  "step/meshSize.test.ts",
  "step/nurbsInverse.test.ts",
  "step/outsideTolerance.test.ts",
  "step/parse.test.ts",
  "step/allOrNothing.test.ts",
  "step/band.test.ts",
  "step/capDirection.test.ts",
  "step/faceArea.test.ts",
  "step/impliedGeometry.test.ts",
  "step/faceTriangleCaps.test.ts",
  "step/cone.test.ts",
  "step/inverseOracle.test.ts",
  "step/invert.test.ts",
  "step/torusBand.test.ts",
  "step/units.test.ts",
  "step/scaleSurface.test.ts",
  "step/scaleAgreesWithDraft.test.ts",
  "step/unitTwins.test.ts",
  "step/watertight.test.ts",
  "surface.test.ts",
  "t2/invariance.oracle.test.ts",
  "t2/offset.oracle.test.ts",
  "toleranceDiscipline.test.ts",
];

describe("the suite knows which files it is made of", () => {
  it("⚠⚠ no test file has vanished, and none has appeared unnoticed", () => {
    const actual = testFiles(join(root, "test"));
    const gone = EXPECTED.filter((f) => !actual.includes(f));
    const added = actual.filter((f) => !EXPECTED.includes(f));
    expect(gone, `test files MISSING — deleted or renamed: ${gone.join(", ")}`).toEqual([]);
    expect(added, `test files added; add them to EXPECTED: ${added.join(", ")}`).toEqual([]);
  });
});
