# Amalgative Geometry Kernel

A geometry kernel in pure TypeScript: NURBS curves and surfaces, 2D area
booleans, STEP import, analytic fillets and chamfers, and triangle meshing. It
has no runtime dependencies, no WASM and no native code, and every call is
synchronous. It is the kernel underneath Amalgative Draft, and it is usable on
its own.

Three rules shape the whole API:

- **Refuse, never approximate silently.** An operation that cannot give a
  correct answer returns a refusal with a stable key and parameters
  (`geometry.refuse.*`) instead of a plausible wrong number. The English text
  for every key lives in `i18n/`, outside `src/`.
- **Tolerances are explicit.** Every operation takes a `Tolerance` (a modelling
  tolerance and a tessellation tolerance) from the caller; nothing in `src/`
  decides for itself what "the same point" means.
- **Claims are checked against an independent implementation** where one
  exists, and against closed forms and exact identities where it does not.

## What it provides

- **NURBS curves** — validation, evaluation and derivatives, arc length and its
  inversion, Bézier extraction, and tessellation to a stated chord tolerance.
- **NURBS and analytic surfaces** — evaluation with first and second
  derivatives, extrusion and revolution, trimmed surfaces, trimming loops,
  surface–surface crossings, half-space cuts and trimmed-face meshing.
- **2D area booleans** — union, subtract and intersect over loops of lines and
  arcs, with arcs kept exact rather than tessellated, plus bulge (polyline arc)
  conversion and self-intersection checks.
- **STEP import** — an ISO 10303-21 reader that honours the file's own units
  and uncertainty, recovers edge curves exactly, derives missing trimming
  curves, and meshes solids and open shells with a report of what was
  approximated and by how much.
- **Fillets and chamfers** — analytic fillets on boxes, cylinders, cones,
  pyramids, wedges, extrusions and revolutions, chamfers on selected edges,
  fillets on edges of imported solids, and meshes of the results. Volumes and
  areas are closed forms, not sums over triangles.
- **Meshing** — constrained triangulation, sewing, shell defect reports, mesh
  booleans, plane sections and silhouettes.
- **Adapters** for Draft's `Curve`, `Span` and solid types, in `src/adapters/`.

```
i18n/           what each refusal and loss SAYS, in English
src/core/       refusals, the tolerance model, vectors
src/nurbs/      curves, surfaces, trimming, crossings, shells
src/area/       2D area booleans over lines and arcs
src/mesh/       triangulation, sewing, sections, silhouettes, mesh booleans
src/step/       reading a STEP physical file, and turning one into meshes
src/fillet/     analytic fillets and chamfers, and their meshes
src/adapters/   the seam with Amalgative Draft
```

The public entry point is `src/index.ts`; the package ships TypeScript source.

## Installing

```bash
npm install "git+https://github.com/amalgative/GeoK.git"
```

## Building and testing

Node 22 or later.

```bash
npm install
npm test               # tsc --noEmit, then the whole vitest suite
npx tsc --noEmit       # typecheck only
npm run gate           # clone HEAD into a temp dir, npm ci, tsc, vitest, npm pack
```

Some tests compare this kernel with Amalgative Draft's own geometry code. They
skip unless `DRAFT_ROOT` points at a checkout of Draft.

The curve and surface oracle answers from `geomdl` and `scipy` are committed in
`test/oracle/*.golden.json`, so the suite needs no Python. To regenerate or
check them:

```bash
python3 -m venv tools/.venv && tools/.venv/bin/pip install geomdl scipy
npm run oracle:check            # or oracle:generate
npm run oracle:surfaces:check   # or oracle:surfaces
```

`npm run mutate` runs the mutation pass: it breaks each guard in turn and
checks that the predicted test fails.

## Licence

Apache-2.0. See [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).
