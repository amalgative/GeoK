/**
 * Does `closed` agree with the mesh, on every fixture?
 *
 * ⚠ `closed` is read from the STEP entity — `recordNamed(shell, "CLOSED_SHELL")`
 * — and is NEVER derived from the triangles. It reports what the FILE claims.
 * `import.ts` then uses it to decide whether a volume is meaningful, so a file
 * that declares a closed shell while our mesher produces cracks is a false
 * assertion of a safety property. That happened: the untrimmed torus imported
 * with 114 edges used once and `closed: true`.
 *
 * ⚠⚠ `test/step/watertight.test.ts` already gates BOTH directions — a closed
 * solid must have no unshared edge, and an open shell must HAVE a boundary
 * (`degree.size > 0`), so a watertight mesh reported open fails too. The gate
 * was never the gap. **The corpus was.** This tool prints the same agreement as
 * a table, so the corpus's coverage is visible rather than inferred from a
 * green suite.
 */
import { readFileSync } from "node:fs";
import { importStep } from "../src/step/import.ts";
import { tolerance } from "../src/core/tolerance.ts";
const FIXTURES = new URL("../test/step/fixtures/", import.meta.url);
const m = JSON.parse(readFileSync(new URL("manifest.json", FIXTURES),"utf8"));
const t = tolerance(1e-7, 0.05); if(!t.ok) throw new Error();
console.log("DOES `closed` AGREE WITH THE MESH?  (closed is read from CLOSED_SHELL, never derived)\n");
console.log("  fixture           solid  closed  edges-once  edges->2   agreement");
let disagree = 0, checked = 0;
for (const e of m.fixtures) {
  const src = readFileSync(new URL(e.file, FIXTURES),"utf8");
  const r = importStep(src, t.value);
  if (!r.ok) { console.log(`  ${e.name.padEnd(17)} REFUSED ${r.refusal.key}`); continue; }
  for (const s of r.value.solids) {
    const use = new Map();
    for (const [a,b,c] of s.mesh.triangles) for (const [x,y] of [[a,b],[b,c],[c,a]]) {
      const p=s.mesh.positions[x], q=s.mesh.positions[y];
      const k=[`${p.x},${p.y},${p.z}`,`${q.x},${q.y},${q.z}`].sort().join("|");
      use.set(k,(use.get(k)??0)+1); }
    let once=0, many=0; for(const n of use.values()){ if(n===1)once++; else if(n>2)many++; }
    const watertight = once===0 && many===0;
    checked++;
    const ok = s.closed === watertight;
    if (!ok) disagree++;
    console.log(`  ${e.name.padEnd(17)} #${String(s.id).padEnd(5)} ${String(s.closed).padEnd(7)} ${String(once).padStart(10)} ${String(many).padStart(9)}   ${ok ? "agree" : (s.closed ? "⚠⚠ SAYS CLOSED, IS NOT" : "⚠ IS WATERTIGHT, SAYS OPEN")}`);
  }
}
console.log(`\n  ${checked} bodies checked, ${disagree} disagreement(s)`);
