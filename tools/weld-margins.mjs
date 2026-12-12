/**
 * Both margins for a merge rule keyed on ulps — measured, not assumed.
 *
 * ⚠⚠ The two populations are classified from the CONTROL NET, which is exact,
 * and only then measured in distance. An earlier version classified them by
 * "edges the mesh uses a number of times other than two", which conflates a
 * genuine boundary of an open surface with an unmerged duplicate: a cylinder's
 * rim came out as a must-merge pair 1e14 ulps wide.
 *
 *   COINCIDENT — grid points the surface DEFINES as the same point: the two
 *     sides of a seam whose first and last control columns are bit-identical,
 *     and every point on a control row that has collapsed to one location.
 *   DISTINCT — every other pair. The closest of these is the ceiling any merge
 *     threshold must stay under.
 *
 * ⚠⚠ **THE TWO TABLES BELOW MEASURE DIFFERENT LAYERS AND ONE OF THEM CANNOT
 * MOVE.** The margins table samples `surfaceJetAt` — the SURFACE's own
 * evaluation — and reads 1.00 ulp at a pole because the surface genuinely does
 * evaluate that point twice, one representable step apart. **The exact fix in
 * `tessellateSurface` does not change that and was never going to:** it stops
 * the tessellator EMITTING both, it does not stop the surface evaluating both.
 *
 * ⚠ Verified 2026-09-06 by reverting the fix — the margins table came back
 * byte-identical while the invariant table went from 0 to 4, 2 and 6
 * non-manifold edges. **So a reading in the margins column carries no
 * information about the tessellator, and "it still says 1.00 ulp" is not a
 * regression.** Asking whether a number could have moved before reading meaning
 * into it is the lesson of two invalid mutants on the same day.
 */
import { nurbsCurve } from "../src/nurbs/curve.ts";
import { revolveSurface, extrudeSurface, tessellateSurface, surfaceJetAt, surfaceDomain } from "../src/nurbs/surface.ts";
import { tolerance } from "../src/core/tolerance.ts";
import { v3 } from "../src/core/vec.ts";

const unwrap = (r, w) => { if (!r.ok) throw new Error(`${w}: ${r.refusal.key}`); return r.value; };
const tol = (m, t) => unwrap(tolerance(m, t), "tolerance");
const s2 = Math.SQRT1_2;
const same = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z;

const halfCircle = (R, t) => unwrap(nurbsCurve({ degree: 2,
  controls: [v3(0,0,R), v3(R,0,R), v3(R,0,0), v3(R,0,-R), v3(0,0,-R)],
  weights: [1,s2,1,s2,1], knots: [0,0,0,0.5,0.5,1,1,1] }, t), "halfCircle");
/**
 * ⚠ In the XZ plane, so that revolving about Z sweeps a torus. An earlier
 * version built it in XY: revolved about Z that is a flat washer, whose
 * parameterisation folds two distinct classes onto the same point and reported
 * a closest-distinct margin of exactly zero.
 */
const fullCircle = (R, cx, t) => unwrap(nurbsCurve({ degree: 2,
  controls: [v3(cx+R,0,0), v3(cx+R,0,R), v3(cx,0,R), v3(cx-R,0,R), v3(cx-R,0,0),
             v3(cx-R,0,-R), v3(cx,0,-R), v3(cx+R,0,-R), v3(cx+R,0,0)],
  weights: [1,s2,1,s2,1,s2,1,s2,1], knots: [0,0,0,.25,.25,.5,.5,.75,.75,1,1,1] }, t), "fullCircle");
const line = (a, b, t) => unwrap(nurbsCurve({ degree: 1, controls: [a,b], knots: [0,0,1,1] }, t), "line");

const BODIES = [
  ["sphere r=5",      (t) => revolveSurface(halfCircle(5, t), t)],
  ["sphere r=0.05",   (t) => revolveSurface(halfCircle(0.05, t), t)],
  ["sphere r=5e5",    (t) => revolveSurface(halfCircle(5e5, t), t)],
  ["cone (apex)",     (t) => revolveSurface(line(v3(0,0,6), v3(4,0,0), t), t)],
  ["cylinder",        (t) => revolveSurface(line(v3(3,0,-4), v3(3,0,4), t), t)],
  ["torus R=6 r=2",   (t) => revolveSurface(fullCircle(2, 6, t), t)],
  ["extruded circle", (t) => extrudeSurface(fullCircle(2, 0, t), v3(0,4,0), t)],
];

function margins(s, n) {
  const d = surfaceDomain(s);
  const nu = s.controls.length, nv = s.controls[0].length;

  // ── exact structural classification, from the control net alone ───────────
  const closedU = s.controls[0].every((p, j) => same(p, s.controls[nu-1][j]));
  const closedV = s.controls.every((row) => same(row[0], row[nv-1]));
  const degenV = [];   // v-parameter positions where the whole u-line collapses
  for (const [j, at] of [[0, d.v[0]], [nv-1, d.v[1]]]) {
    if (s.controls.every((row) => same(row[j], s.controls[0][j]))) degenV.push(at);
  }

  const us = [], vs = [];
  for (let i = 0; i <= n; i++) us.push(d.u[0] + ((d.u[1]-d.u[0]) * i) / n);
  for (let j = 0; j <= n; j++) vs.push(d.v[0] + ((d.v[1]-d.v[0]) * j) / n);

  const pts = [], cls = [];
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) {
    pts.push(surfaceJetAt(s, us[i], vs[j]).point);
    // class id: points the SURFACE says are the same point
    let ci = i, cj = j;
    if (closedU && i === n) ci = 0;
    if (closedV && j === n) cj = 0;
    if (degenV.includes(vs[j])) ci = -1;        // whole u-line is one point
    cls.push(`${ci},${cj}`);
  }

  let ext = 0;
  for (const p of pts) ext = Math.max(ext, Math.abs(p.x), Math.abs(p.y), Math.abs(p.z));
  const ulp = Math.pow(2, Math.ceil(Math.log2(ext))) * Math.pow(2, -52);

  // coincident: worst separation WITHIN a class
  const groups = new Map();
  pts.forEach((p, i) => { let g = groups.get(cls[i]); if (!g) { g = []; groups.set(cls[i], g); } g.push(p); });
  let worstSame = 0;
  for (const g of groups.values()) for (let a = 0; a < g.length; a++) for (let b = a+1; b < g.length; b++) {
    const dd = Math.hypot(g[a].x-g[b].x, g[a].y-g[b].y, g[a].z-g[b].z);
    if (dd > worstSame) worstSame = dd;
  }

  // distinct: closest separation ACROSS classes, one representative per class
  const reps = [...groups.entries()].map(([k, g]) => [k, g[0]]);
  let closest = Infinity;
  const cell = Math.max(ext / 128, Number.MIN_VALUE);
  const grid = new Map();
  reps.forEach(([, p], i) => { const k = `${Math.floor(p.x/cell)},${Math.floor(p.y/cell)},${Math.floor(p.z/cell)}`;
    let g = grid.get(k); if (!g) { g = []; grid.set(k, g); } g.push(i); });
  reps.forEach(([, p], i) => {
    const bx = Math.floor(p.x/cell), by = Math.floor(p.y/cell), bz = Math.floor(p.z/cell);
    for (let dx=-1; dx<=1; dx++) for (let dy=-1; dy<=1; dy++) for (let dz=-1; dz<=1; dz++) {
      const g = grid.get(`${bx+dx},${by+dy},${bz+dz}`); if (!g) continue;
      for (const j of g) { if (j <= i) continue; const q = reps[j][1];
        const dd = Math.hypot(p.x-q.x, p.y-q.y, p.z-q.z);
        if (dd < closest) closest = dd; } } });
  return { ext, ulp, worstSame, closest, closedU, closedV, degen: degenV.length, classes: groups.size };
}

console.log("BOTH MARGINS — classification from the control net, measurement in distance\n");
console.log("  ulp is of the body's EXTENT. A rule keyed to each coordinate's own value");
console.log("  misbehaves at the origin, where ulp(0) is denormal-tiny.\n");
console.log("  MAX_GRID is 128, so 128 is the finest the tessellator can produce.\n");
console.log("  body              grid   struct   coincident (ulps)   closest distinct (ulps)         gap");
for (const [name, build] of BODIES) {
  for (const n of [32, 128, 256]) {
    const t = tol(1e-9, 1e-3);
    const s = unwrap(build(t), "build");
    const r = margins(s, n);
    const st = `${r.closedU?"U":"-"}${r.closedV?"V":"-"}${r.degen?`d${r.degen}`:"--"}`;
    const co = r.worstSame / r.ulp, di = r.closest / r.ulp;
    console.log(`  ${name.padEnd(17)} ${String(n).padStart(4)}   ${st.padEnd(6)} ${co.toFixed(2).padStart(17)} ${di.toExponential(3).padStart(23)} ${(di/Math.max(co,1e-30)).toExponential(1).padStart(11)}`);
  }
}

console.log("\n\nTHE INVARIANT THE MEASUREMENT BECAME");
console.log("  The ulp margins above justified a merge THRESHOLD. It was rejected: the whole");
console.log("  bound rests on MAX_GRID, and a constant is something a later session raises.");
console.log("  tessellateSurface now emits ONE vertex per collapsed control row, which is");
console.log("  bit-exact and has nothing to size. The table is now a regression guard.\n");
console.log("  body              verts   tris   after an EXACT weld: over-used   boundary   verdict");
for (const [name, build] of BODIES) {
  const t = tol(1e-9, 1e-3);
  const m = unwrap(tessellateSurface(unwrap(build(t), "build"), t), "tess");
  const key = new Map(), rm = [];
  m.positions.forEach((p, i) => { const k = `${p.x},${p.y},${p.z}`;
    let q = key.get(k); if (q === undefined) { q = key.size; key.set(k, q); } rm[i] = q; });
  const use = new Map();
  for (const [a,b,c] of m.triangles) { const P=rm[a],Q=rm[b],R=rm[c];
    if (P===Q||Q===R||R===P) continue;
    for (const [x,y] of [[P,Q],[Q,R],[R,P]]) { const k = x<y?`${x},${y}`:`${y},${x}`;
      use.set(k, (use.get(k) ?? 0) + 1); } }
  let over = 0, bound = 0;
  for (const u of use.values()) { if (u > 2) over++; else if (u === 1) bound++; }
  const verdict = over > 0 ? "⚠ NON-MANIFOLD" : bound > 0 ? "open (genuine boundary)" : "closed";
  console.log(`  ${name.padEnd(17)} ${String(m.positions.length).padStart(6)} ${String(m.triangles.length).padStart(6)} ${String(over).padStart(29)} ${String(bound).padStart(10)}   ${verdict}`);
}
console.log("\n  ⚠ over-used must be 0 everywhere. A boundary is NOT a defect: a cylinder and");
console.log("    a cone have no caps, and their rims are real edges used once.");
