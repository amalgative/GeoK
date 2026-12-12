import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * The conditions this package has to keep meeting for the question "may it
 * enter Draft?" to stay answerable.
 *
 * All three are cheap to honour from the start and expensive to retrofit, which
 * is why the rules say so about the synchronous one specifically. They are tested
 * rather than documented because each has a plausible, locally-reasonable way
 * of being broken: a `Promise` because some future oracle helper was convenient,
 * a dependency because a matrix library would save an afternoon, a WASM blob
 * because it is faster.
 */

const root = new URL("..", import.meta.url).pathname;

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (entry.endsWith(".ts")) out.push(path);
  }
  return out;
}

const files = sourceFiles(join(root, "src")).map((path) => ({
  path: path.slice(root.length),
  code: readFileSync(path, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\/\/[^\n]*/g, " "),
}));

describe("what this package may and may not be", () => {
  it("has no runtime dependencies", () => {
    // The first condition, and the load-bearing half of the size argument: a
    // kernel that arrived with a dependency tree would have given it away.
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(manifest.dependencies ?? {}).toEqual({});
  });

  it("keeps the oracle in devDependencies, where it can never ship", () => {
    // "The oracle is a test dependency only. It must never ship." The
    // geomdl and scipy oracle is a Python virtualenv under tools/, so the check
    // that matters is that no source file reaches for it.
    for (const { path, code } of files) {
      expect(code, `${path} imports the oracle`).not.toMatch(/geomdl|scipy/);
    }
  });

  it("is synchronous throughout", () => {
    // ⚠ "Draft's recompute pass runs inside the mutation and cannot
    // await — see `Drawing.propagate` and `spec.md` §17.2. Nothing here may
    // return a promise. This is not negotiable and it is cheap to honour if
    // honoured from the start."
    for (const { path, code } of files) {
      expect(code, `${path} is async`).not.toMatch(/\basync\b|\bawait\b|\bPromise\b/);
    }
  });

  it("is pure TypeScript, with no WASM and no native binding", () => {
    for (const { path, code } of files) {
      expect(code, `${path} loads a binary`).not.toMatch(/WebAssembly|\.wasm|require\(|node:/);
    }
  });

  it("imports nothing outside its own src tree", () => {
    for (const { path, code } of files) {
      for (const match of code.matchAll(/from\s+["']([^"']+)["']/g)) {
        const specifier = match[1];
        expect(
          specifier.startsWith("."),
          `${path} imports "${specifier}" — no dependency Draft would inherit is allowed`,
        ).toBe(true);
        expect(specifier.includes("../../"), `${path} reaches outside src`).toBe(false);
      }
    }
  });

  it("⚠⚠ ships no oracle — checked against what npm would ACTUALLY pack", () => {
    /**
     * *"No oracle may ever ship."* Every other test in this file polices
     * `src/`, and `src/` was never the exposure.
     *
     * ⚠ With no `files` field, `npm pack` produced a **344 KB** tarball
     * containing **37** oracle, fixture and tool files — `tools/oracle/
     * nurbs_oracle.py`, every STEP fixture, and the mutation harness. Found by
     * packing a build for Draft's integration spike and looking inside it,
     * which is the first time anyone had. The rule was written, the guard was
     * written, and the guard was pointed at the wrong tree.
     *
     * So this asks npm what it would send, rather than asking the source what
     * it imports. `--dry-run --json` reports the exact file list without
     * writing anything.
     */
    const listed = execFileSync("npm", ["pack", "--dry-run", "--json"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const files: string[] = JSON.parse(listed)[0].files.map((f: { path: string }) => f.path);

    expect(files.length, "npm reported no files at all — the check read nothing").toBeGreaterThan(10);
    const forbidden = files.filter(
      (f) => /^(tools|test)\//.test(f) || /oracle|\.step$|golden|fixtures/.test(f),
    );
    expect(forbidden, `these would ship: ${forbidden.slice(0, 8).join(", ")}`).toEqual([]);

    // ⚠ And a positive control for the same query: the thing that SHOULD ship
    // is in the list, so an empty `forbidden` cannot come from an empty scan.
    expect(files).toContain("src/index.ts");
    expect(files.some((f) => f.startsWith("i18n/"))).toBe(true);
  });

  it("scans the files it claims to", () => {
    expect(files.length).toBeGreaterThan(5);
    expect(files.some((f) => f.path.endsWith("index.ts"))).toBe(true);
  });
});

describe("⚠⚠ the licence", () => {
  /**
   * The package is Apache-2.0, and the licence travels with it: `LICENSE` and
   * `NOTICE` must be in what npm would actually pack, and `package.json` must
   * declare the same licence the files carry.
   */
  const pkg = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { license?: string; private?: boolean; files?: string[] };

  it("⚠⚠ package.json declares Apache-2.0", () => {
    expect(pkg.license).toBe("Apache-2.0");
  });

  it("⚠⚠ LICENSE and NOTICE ship — checked against what npm would ACTUALLY pack", () => {
    const listed = execFileSync("npm", ["pack", "--dry-run", "--json"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const packed: string[] = JSON.parse(listed)[0].files.map((f: { path: string }) => f.path);
    expect(packed).toContain("LICENSE");
    expect(packed).toContain("NOTICE");
    expect(readFileSync(join(root, "LICENSE"), "utf8")).toMatch(/Apache License\s+Version 2\.0/);
  });

  it("⚠ and is still private — installed from git, never published to a registry", () => {
    // `private: true` stops an accidental `npm publish`; it says nothing about
    // the licence, which is a separate claim.
    expect(pkg.private).toBe(true);
  });
});
