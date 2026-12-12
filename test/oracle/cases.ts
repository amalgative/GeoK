/**
 * The oracle case list.
 *
 * What is wanted is not a suite but a **deliberately adversarial** one:
 * tangential, degenerate, near-coincident, high-degree, tiny and huge. The
 * reason fits in one line — the failure mode is not "it doesn't work", it is
 * *"it works on everything we thought to try"*. Every case below is here because it is a
 * way this code could be wrong while a suite of pleasant cubics stayed green.
 *
 * Shared by `tools/oracle/generate.mjs`, which feeds them to geomdl, and by
 * `test/oracle/nurbs.oracle.test.ts`, which compares. One list, so a case cannot
 * be tested against a golden that was generated for a different curve.
 */

export interface OracleCase {
  readonly name: string;
  /** What this case is FOR — printed on failure, so a red test says why it matters. */
  readonly why: string;
  readonly degree: number;
  readonly controls: readonly (readonly [number, number, number])[];
  readonly knots: readonly number[];
  readonly weights?: readonly number[];
  readonly params: readonly number[];
  /**
   * ⚠⚠ **A per-case relative agreement bound, ONLY where 1e-12 is below what
   * double precision can deliver for the curve — never because a case was
   * inconvenient.** Set one and you owe the exact-arithmetic measurement that
   * justifies it, in `why`. A genuine algorithmic error — a span index off by
   * one, the wrong basis derivative — is an O(1) relative error, not an O(1e-11)
   * one, so a bound in this range still catches every defect the 1e-12 would.
   */
  readonly agreement?: number;
}

const R2 = Math.SQRT1_2;

/**
 * Parameters worth asking about, for a given knot vector.
 *
 * Both domain ends (where `findSpan`'s clamps are the only thing standing
 * between an evaluation and the end of an array), every distinct interior knot
 * (where the basis functions lose a derivative and a wrong span index is at its
 * least visible), and points either side of each — because a value AT a knot
 * and a value a whisker below it take different branches of the binary search
 * and must still agree to within the curve's continuity.
 */
function paramsFor(degree: number, knots: readonly number[], controlCount: number): number[] {
  const lo = knots[degree];
  const hi = knots[controlCount];
  const out = new Set<number>([lo, hi]);
  const span = hi - lo;
  for (const k of knots) {
    if (k <= lo || k >= hi) continue;
    out.add(k);
    out.add(k - span * 1e-7);
    out.add(k + span * 1e-7);
  }
  // Interior samples on a deliberately non-round grid: a curve evaluated only
  // at halves and quarters hides an off-by-one in a span search behind the
  // symmetry of its own knot vector.
  for (const f of [0.03, 0.17, 0.31, 0.5, 0.618, 0.79, 0.93]) out.add(lo + span * f);
  return [...out].filter((u) => u >= lo && u <= hi).sort((a, b) => a - b);
}

function withParams(c: Omit<OracleCase, "params">): OracleCase {
  return { ...c, params: paramsFor(c.degree, c.knots, c.controls.length) };
}

/** A rational quadratic circle of radius `r` about `c`, in the XY plane. */
function circle(r: number, cx: number, cy: number): Omit<OracleCase, "name" | "why" | "params"> {
  const p = (x: number, y: number): [number, number, number] => [cx + x * r, cy + y * r, 0];
  return {
    degree: 2,
    controls: [
      p(1, 0), p(1, 1), p(0, 1), p(-1, 1), p(-1, 0), p(-1, -1), p(0, -1), p(1, -1), p(1, 0),
    ],
    knots: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
    weights: [1, R2, 1, R2, 1, R2, 1, R2, 1],
  };
}

export const ORACLE_CASES: readonly OracleCase[] = [
  withParams({
    name: "degree1-polyline",
    why: "The lower boundary of the basis recursion. Its second derivative is identically zero, and the k > p rows of dersBasisFuns are the only thing that makes that true without a branch.",
    degree: 1,
    controls: [[0, 0, 0], [3, 1, 0], [5, -2, 0], [9, 0, 0]],
    knots: [0, 0, 1, 2, 3, 3],
  }),
  withParams({
    name: "cubic-bezier",
    why: "Exactly degree + 1 control points — a Bezier, the case where the knot vector has no interior span at all and every basis function is non-zero everywhere.",
    degree: 3,
    controls: [[0, 0, 0], [1, 4, 0], [5, 4, 0], [6, 0, 0]],
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
  }),
  withParams({
    name: "cubic-clamped-nonuniform",
    why: "The ordinary case, with a deliberately irregular knot spacing. A uniform vector makes half the knot differences equal and hides an index slip inside its own symmetry.",
    degree: 3,
    controls: [[0, 0, 0], [1, 2, 0], [3, -1, 0], [4, 3, 0], [7, 1, 0], [9, 0, 0]],
    knots: [0, 0, 0, 0, 1.3, 4.1, 6, 6, 6, 6],
  }),
  withParams({
    name: "circle-rational-quadratic",
    why: "The exact circle T0 names in its done-when, and the reason evaluation is homogeneous rather than branched on weights. Its second derivative is where the quotient rule's factor-of-two on the cross term shows up or does not.",
    ...circle(1, 0, 0),
  }),
  withParams({
    name: "circle-tiny",
    why: "The adversarial list asks for tiny. Radius 1e-6: absolute error budgets that look generous at unit scale are meaningless here, which is what makes it a test of the RELATIVE comparison rather than of the maths.",
    ...circle(1e-6, 0, 0),
  }),
  withParams({
    name: "circle-huge-offset",
    why: "The adversarial list asks for huge. A radius of 1e4 about a centre at 6e6 is a state-plane site plan, where doubles carry ~1e-10 relative precision and the cancellation in a derivative is at its worst.",
    ...circle(1e4, 6.1e6, 2.7e6),
  }),
  withParams({
    name: "unclamped-uniform-cubic",
    why: "A knot vector that neither starts nor ends at its domain, so the curve does not touch its first or last control point. Every clamped-only assumption in a span search fails here.",
    degree: 3,
    controls: [[0, 0, 0], [1, 2, 0], [3, 1, 1], [4, 3, 0], [6, 2, 2], [7, 0, 0]],
    knots: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  }),
  withParams({
    name: "repeated-interior-knot-c0",
    why: "An interior knot at multiplicity = degree, which is a genuine corner: the curve is continuous and its tangent is not. The adversarial list's 'degenerate'. The one-sided derivatives either side of the kink are what the near-knot parameters are for.",
    degree: 3,
    controls: [[0, 0, 0], [1, 3, 0], [2, 3, 0], [3, 0, 0], [4, -3, 0], [5, -3, 0], [6, 0, 0]],
    knots: [0, 0, 0, 0, 1, 1, 1, 2, 2, 2, 2],
  }),
  withParams({
    name: "high-degree-7",
    why: "The adversarial list asks for high-degree. Degree 7 runs the derivative triangle deep enough that the falling factorial p!/(p-k)! is a large number rather than a small one, and a dropped factor stops being subtle.",
    degree: 7,
    controls: [
      [0, 0, 0], [1, 5, 1], [2, -3, 2], [3, 6, -1], [4, -4, 0],
      [5, 5, 3], [6, -2, 1], [7, 3, 0], [8, 0, -2], [9, 1, 0],
    ],
    knots: [0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 3, 3, 3, 3, 3, 3, 3],
  }),
  withParams({
    name: "near-coincident-controls",
    why: "The adversarial list asks for near-coincident. Two control points 1e-11 apart: the segment between them is below any sane modelling tolerance and the basis functions do not know that, so the derivative there is small, real, and easy to compute as noise.",
    degree: 3,
    controls: [[0, 0, 0], [2, 3, 0], [4, 1, 0], [4 + 1e-11, 1 + 1e-11, 0], [7, 2, 0], [9, 0, 0]],
    knots: [0, 0, 0, 0, 0.4, 0.7, 1, 1, 1, 1],
  }),
  withParams({
    name: "extreme-weights",
    why: "Weights spanning six orders of magnitude. The denominator w(u) swings by the same factor, which is where a quotient-rule second derivative loses its significant figures if the terms are grouped carelessly.",
    degree: 3,
    controls: [[0, 0, 0], [1, 4, 0], [3, -2, 0], [5, 4, 0], [7, 0, 0]],
    knots: [0, 0, 0, 0, 1, 2, 2, 2, 2],
    weights: [1e-3, 1, 1e3, 1, 1e-3],
  }),
  withParams({
    name: "spatial-helix-cubic",
    why: "Genuinely three-dimensional control points. Every planar case would pass with a z term dropped anywhere in the homogeneous accumulation, and this is the one that would not.",
    degree: 3,
    controls: [
      [1, 0, 0], [1, 1.5, 0.5], [-1, 1.5, 1], [-1, 0, 1.5],
      [-1, -1.5, 2], [1, -1.5, 2.5], [1, 0, 3],
    ],
    knots: [0, 0, 0, 0, 0.25, 0.5, 0.75, 1, 1, 1, 1],
  }),
  withParams({
    name: "symmetric-s-cubic",
    why: "⚠ A span whose midpoint lands EXACTLY on its own chord's midpoint, by symmetry. A flatness test that probes the midpoint reads zero deviation and emits the whole span as one chord — whose true deviation is 0.249. Found in Draft's `sampleBSplineWithin` on 2026-09-03 and kept here because it is the sharpest case against a sampled split criterion.",
    degree: 3,
    controls: [
      [0, 0, 0], [1, 6, 0], [2, -6, 0], [3, 6, 0], [4, -6, 0], [5, 0, 0],
    ],
    knots: [0, 0, 0, 0, 1, 2, 3, 3, 3, 3],
  }),
  withParams({
    name: "quarter-circle-offset-domain",
    why: "A rational quadratic whose knot domain is [2, 5] rather than [0, 1] — what a STEP or DXF file actually states. The oracle normalises to [0,1] and the harness maps back, so this case is also the test of that map.",
    degree: 2,
    controls: [[1, 0, 0], [1, 1, 0], [0, 1, 0]],
    knots: [2, 2, 2, 5, 5, 5],
    weights: [1, R2, 1],
  }),

  /**
   * ⚠⚠ **The four below are REAL curves, lifted from a working drawing set** —
   * three real drawings, two architectural and one template.
   * Control points and knots verbatim from the DXF group codes; nothing
   * normalised, nothing rounded.
   *
   * ⚠⚠ **All 10,194 splines in those three files are degree 3 and non-rational.**
   * Scanned twice from raw group codes — Draft's session and this one, separate
   * parsers, same total. Degree-3 freeform was the case this list was missing
   * and it is not an edge case in this corpus, it is the ENTIRE corpus.
   *
   * Two things that scan reports which no case here can cover, recorded so the
   * gap is visible rather than assumed closed:
   *
   *   ⚠ **0 of 10,194 are rational.** Weights are exercised by the constructed
   *     circles above and by STEP conics, and by nothing a person has drawn.
   *   ⚠ **0 of 10,194 leave the XY plane**, and the largest coordinate anywhere
   *     is ~115 — they live in block definitions, so real spline data never
   *     reaches the third coordinate NOR a survey-grid magnitude. `loopArea`'s
   *     origin-distance defect could not have been found here.
   */
  withParams({
    name: "real-cubic-largest-net",
    why: "The largest real degree-3 control net in a working drawing set \u2014 98 control points, 95 interior knot spans. Every spline in all three of its DXFs is degree 3 and non-rational (10,194 of them, scanned from raw group codes), so this is not a constructed case: it is the shape the corpus is actually made of. A span search that is off by one anywhere in a net this long has 95 chances to show it. \u26a0\u26a0 **Agreement is 5e-11 here, not 1e-12, and the exact arithmetic says why.** Recomputed in rational arithmetic with `fractions.Fraction` \u2014 no rounding at any step \u2014 geomdl sits 7.30e-12 from the exact second derivative and this kernel sits 7.83e-12, on a quantity whose scale is 1.80. **Neither is right; both are at the double-precision floor for a 98-point net**, and the 1.2e-11 they differ by is just two independent errors of that size added. A 1e-12 bound on this curve is not a correctness claim, it is a measurement of how many control points fit before doubles run out.",
    agreement: 5e-11,
    degree: 3,
    controls: [[0.138194443744221, 0.0820000005499937, 0.0], [0.1382851622537898, 0.0819910052159929, 0.0], [0.1384673871225646, 0.0819729364275432, 0.0], [0.1387482525544053, 0.0818259440798924, 0.0], [0.1390357435691336, 0.081588740399962, 0.0], [0.1393299664227678, 0.08125086830901, 0.0], [0.1396303886912401, 0.0808131713688987, 0.0], [0.1399365824578294, 0.0802738897418578, 0.0], [0.1402393555031056, 0.0796503505635186, 0.0], [0.1405378070444037, 0.078951733918055, 0.0], [0.1408311457058753, 0.0781872322186449, 0.0], [0.1411276589701179, 0.0773366692864858, 0.0], [0.1414268799579115, 0.0764006016391225, 0.0], [0.1417283599069732, 0.0753798163334673, 0.0], [0.1420316088391363, 0.0742754356798381, 0.0], [0.1423361543276169, 0.0730888241648531, 0.0], [0.1426414899603633, 0.0718216517072676, 0.0], [0.1429471224515497, 0.0704758359362447, 0.0], [0.1432525608681526, 0.0690535629410255, 0.0], [0.1435572975062503, 0.0675572657847946, 0.0], [0.1438788447192425, 0.0658966139821806, 0.0], [0.1442163847171676, 0.0640594017176331, 0.0], [0.1445688195887929, 0.0620341337836483, 0.0], [0.144917378595122, 0.0599242690942891, 0.0], [0.1452528660646627, 0.0577893640768644, 0.0], [0.1455749829982369, 0.0556418928359682, 0.0], [0.1458835691571998, 0.053493267913656, 0.0], [0.1461865938648298, 0.0512920647078829, 0.0], [0.1464835912097373, 0.0490433765742576, 0.0], [0.1467741349813734, 0.0467523225875322, 0.0], [0.1470578197904401, 0.0444240404948465, 0.0], [0.1473438051168958, 0.0419829667011903, 0.0], [0.1476325391145131, 0.039413468009417, 0.0], [0.1479394085622727, 0.0366993785873077, 0.0], [0.1482541837340042, 0.0339106965656034, 0.0], [0.1485772021988498, 0.0310503976862919, 0.0], [0.1488891684312322, 0.0282874634633896, 0.0], [0.1491884893981829, 0.0256367570263013, 0.0], [0.1494737183013462, 0.0231107738593372, 0.0], [0.1497630058705128, 0.0205488087413602, 0.0], [0.1500559464441127, 0.0179545094924711, 0.0], [0.1503521111329544, 0.0153317040187315, 0.0], [0.1506689019809025, 0.0125261729098726, 0.0], [0.1510062824369271, 0.0095383607062784, 0.0], [0.1513639462546497, 0.0063709204871946, 0.0], [0.1517232276856785, 0.0031890754567645, 0.0], [0.1520744097415367, 7.90535059249e-05, 0.0], [0.15241666869792, -0.0029520318263312, 0.0], [0.1527493572527411, -0.0058983347802597, 0.0], [0.1530807601032708, -0.0088332016813793, 0.0], [0.1534102312262604, -0.0117510206237694, 0.0], [0.1537371547335544, -0.0146462652672937, 0.0], [0.154060928889781, -0.0175135814134822, 0.0], [0.1543915449898084, -0.0204415352514702, 0.0], [0.1547279932558673, -0.0234211222793853, 0.0], [0.1550691144695475, -0.0264420646354974, 0.0], [0.1554036345635288, -0.0294046356866743, 0.0], [0.1557309635790718, -0.0323033177473715, 0.0], [0.1560504368710098, -0.0351330263356028, 0.0], [0.1563618335217773, -0.0378891245457528, 0.0], [0.1566643169596003, -0.0405738157847972, 0.0], [0.1569633303200308, -0.0431999390109479, 0.0], [0.1572722219245467, -0.0457785535631181, 0.0], [0.1575870233020225, -0.0482992730279697, 0.0], [0.1579079128675849, -0.0507566892231642, 0.0], [0.158234006635615, -0.0531454850731625, 0.0], [0.158566689274994, -0.0554738715283784, 0.0], [0.1588968785374786, -0.0576790259347303, 0.0], [0.1592235349945744, -0.05976153218707, 0.0], [0.1595457329787419, -0.0617229144822942, 0.0], [0.1598713403481602, -0.0636125217093358, 0.0], [0.1601997693620034, -0.0654260171810561, 0.0], [0.1605303955658793, -0.0671592911968318, 0.0], [0.1608625921582515, -0.0688085184069587, 0.0], [0.161186471046862, -0.0703267871173845, 0.0], [0.1615013653449485, -0.0717195822309814, 0.0], [0.1618067422380532, -0.0729929571646383, 0.0], [0.1621113639119909, -0.0741859044064457, 0.0], [0.1624147340381064, -0.0752967505830423, 0.0], [0.1627163680928298, -0.0763240930187416, 0.0], [0.1630157842241005, -0.0772667914410973, 0.0], [0.1633125177839912, -0.0781240467200127, 0.0], [0.1636061245996472, -0.0788952701956889, 0.0], [0.1638961615099305, -0.0795801993131999, 0.0], [0.1641822070951666, -0.0801788690564047, 0.0], [0.1644638852829311, -0.0806915492443279, 0.0], [0.164757107070426, -0.0811439485104542, 0.0], [0.1650605928356089, -0.0815187491534071, 0.0], [0.1653726578615941, -0.0817979090849098, 0.0], [0.165677027470448, -0.0819634564053776, 0.0], [0.1659649385637582, -0.0820168063187508, 0.0], [0.1662451507429552, -0.0819688060677359, 0.0], [0.1665260442710098, -0.0818267780914444, 0.0], [0.1668134763467056, -0.0815895963801538, 0.0], [0.1671079088467977, -0.081246553441342, 0.0], [0.1673380972755412, -0.0809263395441172, 0.0], [0.1674712423316352, -0.0806876876736055, 0.0], [0.1675028418629862, -0.0806310480394698, 0.0]],
    knots: [0.0, 0.0, 0.0, 0.0, 0.0101442794427356, 0.0203766574104536, 0.0306921942974678, 0.0410856702774257, 0.0515515869600794, 0.0620841877033011, 0.0726774662881461, 0.0824360368836711, 0.0922354138493952, 0.1020705095170897, 0.1119361028063757, 0.121826914417712, 0.1317375376799097, 0.141662521649575, 0.1515963463632229, 0.1615334964452763, 0.1714684130290792, 0.1813955445305637, 0.1913093912092056, 0.2029688791460573, 0.2145934693753599, 0.2261745141970376, 0.2377035216798704, 0.2483215651952989, 0.2588816574642175, 0.2693776596829782, 0.2798037488071345, 0.2901542730749409, 0.3004239147511258, 0.3106075740293552, 0.3217448913110232, 0.3329727444741516, 0.3443026716620057, 0.3557278104620081, 0.3672408765685895, 0.3768969154166115, 0.3866040655991541, 0.3963575480051606, 0.4061524153103166, 0.4159835986043098, 0.4258459045123048, 0.4375018888866567, 0.4491849272248148, 0.4608860722310343, 0.4725962943659086, 0.4834358038841815, 0.4942681150509991, 0.5050860614235688, 0.5158825199584663, 0.5266504855253265, 0.5373830319898945, 0.5480734059517149, 0.559776077089428, 0.5714112078686308, 0.5829705765198541, 0.5944462988850275, 0.605830893634554, 0.617117238144738, 0.6282986372498418, 0.6394471486590652, 0.6506996917203338, 0.6620527189445224, 0.6732941172230885, 0.684618742902199, 0.6960192594876493, 0.7074880145403054, 0.7181576832792528, 0.7288724758332654, 0.7396256914635413, 0.7504104535562454, 0.7612198092733253, 0.7720466826537848, 0.7828838987788594, 0.7928210732252421, 0.8027553600920663, 0.8126812304234269, 0.8225931642613364, 0.8324857211910339, 0.8423534663826123, 0.852191137493865, 0.861993479473034, 0.8717553996486483, 0.8814719619628769, 0.8911383344857735, 0.9007498427847062, 0.9120009955566857, 0.923162709195745, 0.9342283205228417, 0.9451915685875896, 0.9553358472089462, 0.9655682251766641, 0.9758837620636782, 0.9862772380436361, 0.9967431547262899, 1.0, 1.0, 1.0, 1.0],
  }),
  withParams({
    name: "real-cubic-tiny-extent",
    why: "A real cubic 0.007555 units across sitting 8.703 from its own block origin \u2014 a ratio of 1152. Differences between control points are near the last bits of the coordinates that carry them, which is where a basis evaluation that subtracts before it scales loses everything. Drawn by a person, not constructed to be hard.",
    degree: 3,
    controls: [[8.697726829385365, -1.155229565294121, 0.0], [8.702043835580742, -1.150588783633338, 0.0], [8.70015514537089, -1.152963137041297, 0.0], [8.70339290001856, -1.14767480445198, 0.0]],
    knots: [0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0],
  }),
  withParams({
    name: "real-cubic-repeated-knots",
    why: "A real cubic with 20 repeated interior knot values, so the curve drops to C1 (or lower) at those parameters. 270 of the 10,194 real splines have them. A basis routine that assumes distinct interior knots divides by a zero span here, and `paramsFor` probes each knot from both sides.",
    degree: 3,
    controls: [[8.438436644773438, -0.4977495217317483, 0.0], [8.479340278475766, -0.4977495217317483, 0.0], [8.519920136712688, -0.5592668600170329, 0.0], [8.52013598702205, -0.6200287222172847, 0.0], [8.52035183733141, -0.6805747341077222, 0.0], [8.481121043530484, -0.9740232302419826, 0.0], [8.452143139443695, -1.106231544976253, 0.0], [8.423219197934932, -1.238331934555844, 0.0], [8.403414932013664, -1.39557888522404, 0.0], [8.407624013053, -1.471234418798303, 0.0], [8.411833094094154, -1.546674102063661, 0.0], [8.413937634615184, -1.584124130809414, 0.0], [8.413937634615184, -1.584124130809414, 0.0], [8.413937634615184, -1.584124130809414, 0.0], [8.500223795945649, -1.517966010864256, 0.0], [8.500223795945649, -1.517966010864256, 0.0], [8.527097159511404, -1.452887142468625, 0.0], [8.554941849473371, -1.389427151395921, 0.0], [8.589639786767737, -1.32823358857513, 0.0], [8.623258472515309, -1.268658903079085, 0.0], [8.660600576105471, -1.20746534025875, 0.0], [8.700802696300787, -1.151775960338, 0.0], [8.700802696300787, -1.151775960338, 0.0], [8.85589114387175, -0.9372207524256737, 0.0], [8.93181649033385, -0.8648029734977171, 0.0], [8.958527966166448, -0.8395484872539782, 0.0], [8.97822430693349, -0.8202298845294534, 0.0], [9.04686470543992, -0.7657276813124554, 0.0], [9.115343216214105, -0.7109017026305083, 0.0], [9.255484029833942, -0.6246695038776126, 0.0], [9.417749500203618, -0.5463158414304417, 0.0], [9.417749500203618, -0.5463158414304417, 0.0], [9.512777599080882, -0.4987208481261405, 0.0], [9.584925565122367, -0.4987208481261405, 0.0]],
    knots: [0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 2.0, 2.0, 2.0, 3.0, 3.0, 3.0, 4.0, 4.0, 4.0, 5.0, 5.0, 5.0, 6.0, 6.0, 6.0, 7.0, 7.0, 7.0, 8.0, 8.0, 8.0, 9.0, 9.0, 9.0, 10.0, 10.0, 10.0, 11.0, 11.0, 11.0, 11.0],
  }),
  withParams({
    name: "real-cubic-closed",
    why: "One of only 12 closed splines among the 10,194 \u2014 the DXF closed flag is set, so first and last control points are expected to meet. The endpoint clamp and the wrap are the same arithmetic here, and a curve that closes hides an endpoint error by returning to where it should be anyway.",
    degree: 3,
    controls: [[-1.965926024225618, -10.23659172313, 0.0], [-1.965926024225618, -10.13125677196194, 0.0], [-2.051456709471958, -10.04567212413803, 0.0], [-2.157115436104968, -10.04567212413803, 0.0], [-2.262504349850596, -10.04567212413803, 0.0], [-2.348035035097845, -10.13125677196194, 0.0], [-2.348035035097845, -10.23659172313, 0.0], [-2.348035035097845, -10.34225044976301, 0.0], [-2.262504349850596, -10.42761924727756, 0.0], [-2.157115436104968, -10.42761924727756, 0.0], [-2.051456709471958, -10.42761924727756, 0.0], [-1.965926024225618, -10.34225044976301, 0.0], [-1.965926024225618, -10.23659172313, 0.0]],
    knots: [0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 2.0, 2.0, 2.0, 3.0, 3.0, 3.0, 4.0, 4.0, 4.0, 4.0],
  }),
];
