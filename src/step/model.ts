import { num, ok, refuse, type Result } from "../core/refusal";
import type { StepFile, StepInstance, StepRecord, StepValue } from "./parse";

/**
 * Typed access to the instance graph — T6.
 *
 * Every accessor here returns a `Result`. That is heavier than throwing and it
 * is the point: a STEP file from a supplier is arbitrary input, "the third
 * parameter of this ADVANCED_FACE is not a reference" is a fact about the file
 * rather than a bug in the caller, and a caller gets a reason. The
 * reason names the entity id, so a refusal can be traced to a line.
 */

/** The record of `instance` with this name, if it has one. Complex-aware. */
export function recordNamed(instance: StepInstance, name: string): StepRecord | null {
  for (const record of instance.records) if (record.name === name) return record;
  return null;
}

/** Does this instance carry a record of that name? */
export const isA = (instance: StepInstance, name: string): boolean =>
  recordNamed(instance, name) !== null;

/** The single record of a simple instance — the name a caller dispatches on. */
export const nameOf = (instance: StepInstance): string => instance.records[0].name;

export function instance(file: StepFile, id: number): Result<StepInstance> {
  const found = file.instances.get(id);
  // `parseStepFile` resolves every reference before returning, so this can only
  // fail for an id a caller invented. Reporting rather than asserting keeps the
  // failure a value, which is what the rest of this layer is.
  if (found === undefined) {
    return refuse("geometry.refuse.stepUnresolvedReference", { id: num(id), from: num(0) });
  }
  return ok(found);
}

/** Every instance carrying a record with this name, in file order. */
export function instancesOf(file: StepFile, name: string): StepInstance[] {
  const out: StepInstance[] = [];
  for (const found of file.instances.values()) if (isA(found, name)) out.push(found);
  return out;
}

interface Site {
  /** The entity this parameter belongs to, for the refusal. */
  readonly id: number;
  readonly entity: string;
  readonly index: number;
}

const wrong = <T>(site: Site, expected: string, found: StepValue | undefined): Result<T> =>
  refuse("geometry.refuse.stepUnexpectedToken", {
    expected,
    found: found === undefined ? "nothing" : found.kind,
    entity: site.entity,
    id: num(site.id),
    parameter: num(site.index),
  });

/** Parameter `index` of `record`, or a refusal naming what was there instead. */
export function param(
  instance: StepInstance,
  record: StepRecord,
  index: number,
): Result<StepValue> {
  const value = record.params[index];
  if (value === undefined) {
    return wrong({ id: instance.id, entity: record.name, index }, "a parameter", undefined);
  }
  return ok(value);
}

const site = (i: StepInstance, r: StepRecord, index: number): Site => ({
  id: i.id,
  entity: r.name,
  index,
});

export function refAt(i: StepInstance, r: StepRecord, index: number): Result<number> {
  const value = param(i, r, index);
  if (!value.ok) return value;
  if (value.value.kind !== "ref") return wrong(site(i, r, index), "a reference", value.value);
  return ok(value.value.id);
}

/**
 * A number, from either an integer or a real parameter.
 *
 * ⚠ The two are kept distinct by the lexer on purpose — a B-spline's degree is
 * an INTEGER and its knots are REALs — so this accessor exists for the places
 * that genuinely do not care, and `integerAt` for the places that do.
 */
/**
 * ⚠⚠ **A number that overflowed a double is not a number the file can mean.**
 * Part 21 has no limit on a REAL's exponent, so `1.E400` lexes to Infinity.
 * Measured 2026-09-23: an axis origin at `1.E400` made the swept inverse call
 * `reduce` on an empty array and THROW out of `importStep`, and a unit factor
 * of `1.E400` gave non-finite positions with a NaN deviation. Refused here,
 * once, so that no reader downstream sees one.
 */
const finite = (at: Site, v: StepValue & { readonly value: number }): Result<number> =>
  Number.isFinite(v.value) ? ok(v.value) : wrong(at, "a finite number", v);

export function numberAt(i: StepInstance, r: StepRecord, index: number): Result<number> {
  const value = param(i, r, index);
  if (!value.ok) return value;
  const v = value.value;
  if (v.kind === "real" || v.kind === "integer") return finite(site(i, r, index), v);
  // A measure arrives wrapped: `LENGTH_MEASURE(1.E-07)`. Unwrapping one level
  // here is not laxity — it is the shape STEP writes a measure in, every time.
  if (v.kind === "typed" && v.items.length === 1) {
    const inner = v.items[0];
    if (inner.kind === "real" || inner.kind === "integer") return finite(site(i, r, index), inner);
  }
  return wrong(site(i, r, index), "a number", v);
}

export function integerAt(i: StepInstance, r: StepRecord, index: number): Result<number> {
  const value = param(i, r, index);
  if (!value.ok) return value;
  if (value.value.kind !== "integer") return wrong(site(i, r, index), "an integer", value.value);
  return ok(value.value.value);
}

export function stringAt(i: StepInstance, r: StepRecord, index: number): Result<string> {
  const value = param(i, r, index);
  if (!value.ok) return value;
  if (value.value.kind !== "string") return wrong(site(i, r, index), "a string", value.value);
  return ok(value.value.value);
}

export function enumAt(i: StepInstance, r: StepRecord, index: number): Result<string> {
  const value = param(i, r, index);
  if (!value.ok) return value;
  if (value.value.kind !== "enum") return wrong(site(i, r, index), "an enumeration", value.value);
  return ok(value.value.value);
}

/** `.T.` / `.F.`, which Part 21 spells as an enumeration. */
export function booleanAt(i: StepInstance, r: StepRecord, index: number): Result<boolean> {
  const value = enumAt(i, r, index);
  if (!value.ok) return value;
  if (value.value === "T") return ok(true);
  if (value.value === "F") return ok(false);
  return wrong(site(i, r, index), ".T. or .F.", { kind: "enum", value: value.value });
}

export function listAt(i: StepInstance, r: StepRecord, index: number): Result<readonly StepValue[]> {
  const value = param(i, r, index);
  if (!value.ok) return value;
  if (value.value.kind !== "list") return wrong(site(i, r, index), "a list", value.value);
  return ok(value.value.items);
}

/** A list of references — an edge loop's edges, a shell's faces. */
export function refListAt(i: StepInstance, r: StepRecord, index: number): Result<number[]> {
  const items = listAt(i, r, index);
  if (!items.ok) return items;
  const out: number[] = [];
  for (const item of items.value) {
    if (item.kind !== "ref") return wrong(site(i, r, index), "a list of references", item);
    out.push(item.id);
  }
  return ok(out);
}

/** A list of numbers — a point's coordinates, a spline's knots or weights. */
export function numberListAt(i: StepInstance, r: StepRecord, index: number): Result<number[]> {
  const items = listAt(i, r, index);
  if (!items.ok) return items;
  const out: number[] = [];
  for (const item of items.value) {
    if (item.kind !== "real" && item.kind !== "integer") {
      return wrong(site(i, r, index), "a list of numbers", item);
    }
    const checked = finite(site(i, r, index), item);
    if (!checked.ok) return checked;
    out.push(checked.value);
  }
  return ok(out);
}

/** A list of integers — a knot vector's multiplicities. */
export function integerListAt(i: StepInstance, r: StepRecord, index: number): Result<number[]> {
  const items = listAt(i, r, index);
  if (!items.ok) return items;
  const out: number[] = [];
  for (const item of items.value) {
    if (item.kind !== "integer") return wrong(site(i, r, index), "a list of integers", item);
    out.push(item.value);
  }
  return ok(out);
}
