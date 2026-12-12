import { num, ok, refuse, type Result } from "../core/refusal";
import { decodeStepString, positionOf, tokenize, type Token } from "./token";

/**
 * The parser for a STEP physical file — ISO 10303-21 — T6.
 *
 * This layer knows the FILE FORMAT and nothing about geometry. It produces an
 * instance graph of typed records; `geometry.ts` is where a `CIRCLE` becomes a
 * circle. The split is the same one Draft makes between its DXF reader and its
 * entities, and it exists because the two fail differently: a malformed file is
 * a refusal about bytes, and an unsupported surface is a refusal about geometry,
 * and a reader that mixes them cannot tell a corrupt file from an ambitious one.
 */

/** A value in a parameter list. */
export type StepValue =
  | { readonly kind: "ref"; readonly id: number }
  | { readonly kind: "integer"; readonly value: number }
  | { readonly kind: "real"; readonly value: number }
  | { readonly kind: "string"; readonly value: string }
  | { readonly kind: "enum"; readonly value: string }
  | { readonly kind: "binary"; readonly value: string }
  /** `$` — the attribute is not set. Distinct from a value that happens to be zero. */
  | { readonly kind: "unset" }
  /** `*` — the attribute is redeclared and derived by a supertype. */
  | { readonly kind: "derived" }
  | { readonly kind: "list"; readonly items: readonly StepValue[] }
  /** `LENGTH_MEASURE(1.E-07)` — a typed value, not an entity instance. */
  | { readonly kind: "typed"; readonly name: string; readonly items: readonly StepValue[] };

/** One `NAME(...)` — an instance has one of these, or several if it is complex. */
export interface StepRecord {
  readonly name: string;
  readonly params: readonly StepValue[];
}

/**
 * An entity instance.
 *
 * `records` is a list because of the COMPLEX instance, which every real STEP
 * file uses for units and representation contexts:
 *
 *     #114 = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );
 *
 * ⚠ That is one instance with three records, not three instances. A reader that
 * models an instance as a single name silently keeps whichever it saw first, and
 * the unit block is exactly where that loses the file's scale.
 */
export interface StepInstance {
  readonly id: number;
  readonly records: readonly StepRecord[];
  /** Byte offset of the `#`, so a later refusal about this entity can locate it. */
  readonly at: number;
}

export interface StepFile {
  /** The records of the HEADER section, in order. */
  readonly header: readonly StepRecord[];
  readonly instances: ReadonlyMap<number, StepInstance>;
  /**
   * Control directives inside strings that this reader left as written.
   * The lossy-degradation rule: what was approximated, and where.
   */
  readonly undecodedStringEscapes: readonly { readonly id: number; readonly escape: string }[];
}

/**
 * Read a STEP physical file.
 *
 * ⚠ **Every reference is resolved before returning**, and an unresolved one is a
 * refusal rather than a `null` handed downstream. A dangling `#417` in a
 * 200,000-entity assembly is a corrupt file, and the alternative — discovering
 * it four layers later while building a face — produces a message about geometry
 * for a problem about bytes.
 */
export function parseStepFile(text: string): Result<StepFile> {
  const lexed = tokenize(text);
  if (!lexed.ok) return lexed;
  const tokens = lexed.value;

  let i = 0;
  const peek = (): Token => tokens[i];
  const at = (): number => tokens[i].at;

  const unexpected = <T>(expected: string): Result<T> => {
    const token = tokens[i];
    const p = positionOf(text, token.at);
    return refuse("geometry.refuse.stepUnexpectedToken", {
      expected,
      found: token.kind === "eof" ? "end of file" : String(token.value),
      line: num(p.line),
      column: num(p.column),
    });
  };

  const takePunct = (value: string): boolean => {
    const token = tokens[i];
    if (token.kind === "punct" && token.value === value) {
      i++;
      return true;
    }
    return false;
  };

  const takeKeyword = (value: string): boolean => {
    const token = tokens[i];
    if (token.kind === "keyword" && token.value === value) {
      i++;
      return true;
    }
    return false;
  };

  const undecoded: { id: number; escape: string }[] = [];
  let currentId = 0;

  /** One value, or a list, or a typed value. */
  const parseValue = (): Result<StepValue> => {
    const token = peek();
    switch (token.kind) {
      case "id":
        i++;
        return ok({ kind: "ref", id: token.value });
      case "integer":
        i++;
        return ok({ kind: "integer", value: token.value });
      case "real":
        i++;
        return ok({ kind: "real", value: token.value });
      case "string": {
        i++;
        const decoded = decodeStepString(token.value);
        for (const escape of decoded.undecoded) undecoded.push({ id: currentId, escape });
        return ok({ kind: "string", value: decoded.value });
      }
      case "enum":
        i++;
        return ok({ kind: "enum", value: token.value });
      case "binary":
        i++;
        return ok({ kind: "binary", value: token.value });
      case "keyword": {
        // A keyword inside a parameter list is a TYPED value — `LENGTH_MEASURE(
        // 1.E-07)` — and must be followed by its own parenthesis.
        i++;
        if (!takePunct("(")) return unexpected("( after a typed parameter");
        const items = parseValueList();
        if (!items.ok) return items;
        return ok({ kind: "typed", name: token.value, items: items.value });
      }
      case "punct":
        if (token.value === "$") {
          i++;
          return ok({ kind: "unset" });
        }
        if (token.value === "*") {
          i++;
          return ok({ kind: "derived" });
        }
        if (token.value === "(") {
          i++;
          const items = parseValueList();
          if (!items.ok) return items;
          return ok({ kind: "list", items: items.value });
        }
        return unexpected("a value");
      default:
        return unexpected("a value");
    }
  };

  /** Values up to and including the closing `)`. Handles the empty list. */
  const parseValueList = (): Result<StepValue[]> => {
    const items: StepValue[] = [];
    if (takePunct(")")) return ok(items);
    for (;;) {
      const value = parseValue();
      if (!value.ok) return value;
      items.push(value.value);
      if (takePunct(",")) continue;
      if (takePunct(")")) return ok(items);
      return unexpected(", or )");
    }
  };

  const parseRecord = (): Result<StepRecord> => {
    const token = peek();
    if (token.kind !== "keyword") return unexpected("an entity name");
    i++;
    if (!takePunct("(")) return unexpected("( after an entity name");
    const params = parseValueList();
    if (!params.ok) return params;
    return ok({ name: token.value, params: params.value });
  };

  /** A simple record, or the parenthesised list of records of a complex one. */
  const parseRecords = (): Result<StepRecord[]> => {
    if (takePunct("(")) {
      const records: StepRecord[] = [];
      while (peek().kind === "keyword") {
        const record = parseRecord();
        if (!record.ok) return record;
        records.push(record.value);
      }
      if (!takePunct(")")) return unexpected(") to close a complex entity instance");
      if (records.length === 0) return unexpected("at least one record in a complex instance");
      return ok(records);
    }
    const record = parseRecord();
    if (!record.ok) return record;
    return ok([record.value]);
  };

  // ── ISO-10303-21; ────────────────────────────────────────────────────────
  if (!takeKeyword("ISO-10303-21") || !takePunct(";")) {
    const p = positionOf(text, 0);
    return refuse("geometry.refuse.stepNotAPart21File", {
      found: text.slice(0, 32).trim(),
      line: num(p.line),
    });
  }

  // ── HEADER; ... ENDSEC; ──────────────────────────────────────────────────
  if (!takeKeyword("HEADER") || !takePunct(";")) {
    return refuse("geometry.refuse.stepMissingSection", { section: "HEADER", offset: num(at()) });
  }
  const header: StepRecord[] = [];
  while (peek().kind === "keyword" && peek().value !== "ENDSEC") {
    const record = parseRecord();
    if (!record.ok) return record;
    if (!takePunct(";")) return unexpected("; after a header record");
    header.push(record.value);
  }
  if (!takeKeyword("ENDSEC") || !takePunct(";")) {
    return refuse("geometry.refuse.stepMissingSection", {
      section: "ENDSEC after HEADER",
      offset: num(at()),
    });
  }

  // ── DATA; ... ENDSEC; — one section or several ───────────────────────────
  const instances = new Map<number, StepInstance>();
  let sawData = false;
  while (peek().kind === "keyword" && peek().value === "DATA") {
    sawData = true;
    i++;
    // A DATA section may carry its own parameters, which name the schema
    // governing it. Nothing here uses them; skipping is not the same as
    // failing to parse them, so they are parsed and discarded.
    if (takePunct("(")) {
      const params = parseValueList();
      if (!params.ok) return params;
    }
    if (!takePunct(";")) return unexpected("; after DATA");

    while (peek().kind === "id") {
      const idToken = peek();
      if (idToken.kind !== "id") return unexpected("#id");
      i++;
      currentId = idToken.value;
      if (!takePunct("=")) return unexpected("= after an entity instance name");
      const records = parseRecords();
      if (!records.ok) return records;
      if (!takePunct(";")) return unexpected("; after an entity instance");

      if (instances.has(idToken.value)) {
        const p = positionOf(text, idToken.at);
        return refuse("geometry.refuse.stepDuplicateInstance", {
          id: num(idToken.value),
          line: num(p.line),
        });
      }
      instances.set(idToken.value, {
        id: idToken.value,
        records: records.value,
        at: idToken.at,
      });
    }

    if (!takeKeyword("ENDSEC") || !takePunct(";")) {
      return refuse("geometry.refuse.stepMissingSection", {
        section: "ENDSEC after DATA",
        offset: num(at()),
      });
    }
  }
  if (!sawData) {
    return refuse("geometry.refuse.stepMissingSection", { section: "DATA", offset: num(at()) });
  }

  // ── END-ISO-10303-21; ────────────────────────────────────────────────────
  if (!takeKeyword("END-ISO-10303-21") || !takePunct(";")) {
    const p = positionOf(text, at());
    return refuse("geometry.refuse.stepTruncated", { line: num(p.line) });
  }

  const dangling = firstUnresolved(instances);
  if (dangling !== null) {
    const p = positionOf(text, instances.get(dangling.from)?.at ?? 0);
    return refuse("geometry.refuse.stepUnresolvedReference", {
      id: num(dangling.to),
      from: num(dangling.from),
      line: num(p.line),
    });
  }

  return ok({ header, instances, undecodedStringEscapes: undecoded });
}

/** The first reference that names an instance the file does not contain. */
function firstUnresolved(
  instances: ReadonlyMap<number, StepInstance>,
): { from: number; to: number } | null {
  const walk = (value: StepValue): number | null => {
    switch (value.kind) {
      case "ref":
        return instances.has(value.id) ? null : value.id;
      case "list":
      case "typed":
        for (const item of value.items) {
          const bad = walk(item);
          if (bad !== null) return bad;
        }
        return null;
      default:
        return null;
    }
  };
  for (const instance of instances.values()) {
    for (const record of instance.records) {
      for (const param of record.params) {
        const bad = walk(param);
        if (bad !== null) return { from: instance.id, to: bad };
      }
    }
  }
  return null;
}
