import { num, ok, refuse, type Result } from "../core/refusal";

/**
 * The lexer for a STEP physical file — ISO 10303-21 clause 5, the "exchange
 * structure" — T6.
 *
 * ⚠ **T6 is the tier that comes first and is INDEPENDENT**: reading STEP does
 * not require a B-rep kernel if you tessellate at the door. Draft's own
 * specification calls the same thing an *honest middle* and adds the sentence
 * that shapes this whole subsystem: *"CURVES are the part that always
 * survives"* — a STEP file's edges are things Draft can hold exactly, and T0
 * already holds them.
 *
 * **Hand-rolled rather than regex-driven.** A STEP assembly is megabytes of
 * ninety-character records; a scanner over `charCodeAt` visits each byte once
 * and can say WHERE it stopped, which is what a refusal needs. It is also
 * the only way to get the two rules that a regex tokeniser reliably gets wrong:
 * an apostrophe inside a string is doubled rather than escaped, and a real is
 * distinguished from an integer by the presence of a decimal point rather than
 * by its value — `2` and `2.` are different types in EXPRESS, and a reader that
 * conflates them cannot tell a degree from a coordinate.
 */

export type Token =
  /** `#123` — an entity instance name, in a reference or on the left of `=`. */
  | { readonly kind: "id"; readonly value: number; readonly at: number }
  /** A keyword: an entity name, a section marker, or a user-defined `!NAME`. */
  | { readonly kind: "keyword"; readonly value: string; readonly at: number }
  | { readonly kind: "string"; readonly value: string; readonly at: number }
  | { readonly kind: "integer"; readonly value: number; readonly at: number }
  | { readonly kind: "real"; readonly value: number; readonly at: number }
  /** `.T.`, `.MILLI.`, `.PCURVE_S1.` — the dots are not part of the value. */
  | { readonly kind: "enum"; readonly value: string; readonly at: number }
  | { readonly kind: "binary"; readonly value: string; readonly at: number }
  | { readonly kind: "punct"; readonly value: string; readonly at: number }
  | { readonly kind: "eof"; readonly value: ""; readonly at: number };

const isDigit = (c: number): boolean => c >= 48 && c <= 57;
const isUpper = (c: number): boolean => c >= 65 && c <= 90;
const isLower = (c: number): boolean => c >= 97 && c <= 122;
const isAlpha = (c: number): boolean => isUpper(c) || isLower(c);
/** Keywords may carry digits, underscores and — for the two markers — hyphens. */
const isKeywordTail = (c: number): boolean => isAlpha(c) || isDigit(c) || c === 95 || c === 45;

/** Where an offset falls, for a refusal a human has to act on. */
export function positionOf(text: string, at: number): { line: number; column: number } {
  let line = 1;
  let start = 0;
  for (let i = 0; i < at && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      start = i + 1;
    }
  }
  return { line, column: at - start + 1 };
}

/**
 * Decode the control directives ISO 10303-21 clause 6.3 puts inside a string.
 *
 * `''` is a literal apostrophe. `\X\41` is one byte of ISO 8859-1. `\X2\...\X0\`
 * is a run of UTF-16 code units in hex, which is how every non-Latin part name
 * arrives.
 *
 * ⚠ **An unrecognised directive is left as written, and that is not the same as
 * ignoring it.** The alternatives are refusing the file — a whole assembly lost
 * because a part name used `\S\` — or silently dropping characters from a name
 * someone will later search for. Leaving it visible and REPORTING it is the
 * lossy-degradation rule applied to text; `import.ts` collects what this
 * function could not decode.
 */
export function decodeStepString(raw: string): { value: string; undecoded: string[] } {
  const undecoded: string[] = [];
  let out = "";
  let i = 0;
  while (i < raw.length) {
    const c = raw[i];
    if (c === "'" && raw[i + 1] === "'") {
      out += "'";
      i += 2;
      continue;
    }
    if (c !== "\\") {
      out += c;
      i++;
      continue;
    }
    // \X2\<hex units>\X0\
    const x2 = /^\\X2\\((?:[0-9A-Fa-f]{4})*)\\X0\\/.exec(raw.slice(i));
    if (x2) {
      for (let k = 0; k < x2[1].length; k += 4) {
        out += String.fromCharCode(Number.parseInt(x2[1].slice(k, k + 4), 16));
      }
      i += x2[0].length;
      continue;
    }
    // \X4\<hex code points>\X0\
    const x4 = /^\\X4\\((?:[0-9A-Fa-f]{8})*)\\X0\\/.exec(raw.slice(i));
    if (x4) {
      for (let k = 0; k < x4[1].length; k += 8) {
        out += String.fromCodePoint(Number.parseInt(x4[1].slice(k, k + 8), 16));
      }
      i += x4[0].length;
      continue;
    }
    // \X\<one hex byte>
    const x1 = /^\\X\\([0-9A-Fa-f]{2})/.exec(raw.slice(i));
    if (x1) {
      out += String.fromCharCode(Number.parseInt(x1[1], 16));
      i += x1[0].length;
      continue;
    }
    const other = /^\\[A-Za-z]?[A-Za-z0-9]*\\/.exec(raw.slice(i));
    if (other) {
      undecoded.push(other[0]);
      out += other[0];
      i += other[0].length;
      continue;
    }
    out += c;
    i++;
  }
  return { value: out, undecoded };
}

/**
 * Every token in `text`, or the first thing that is not one.
 *
 * The whole file at once rather than a pull lexer: a STEP file is read entirely
 * or not at all — there is no streaming consumer for one — and an array the
 * parser can look ahead in costs a few megabytes on a file already in memory.
 */
export function tokenize(text: string): Result<Token[]> {
  const out: Token[] = [];
  let i = 0;
  const n = text.length;

  while (i < n) {
    const c = text.charCodeAt(i);

    // Whitespace, including the CR of a CRLF file.
    if (c === 32 || c === 9 || c === 10 || c === 13) {
      i++;
      continue;
    }

    // Comments: /* ... */, and they may span lines.
    if (c === 47 && text.charCodeAt(i + 1) === 42) {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) {
        return refuse("geometry.refuse.stepUnterminatedComment", offsetParams(text, i));
      }
      i = end + 2;
      continue;
    }

    // #123 — an instance name. A bare `#` with no digits is malformed rather
    // than a zero-valued name, and saying so beats importing entity zero.
    if (c === 35) {
      let j = i + 1;
      while (j < n && isDigit(text.charCodeAt(j))) j++;
      if (j === i + 1) {
        return refuse("geometry.refuse.stepUnexpectedCharacter", {
          ...offsetParams(text, i),
          character: "#",
        });
      }
      out.push({ kind: "id", value: Number(text.slice(i + 1, j)), at: i });
      i = j;
      continue;
    }

    /**
     * `'string'`, with `''` as the escape for one apostrophe.
     *
     * ⚠⚠⚠ **An apostrophe is not always a terminator.** Part 21's `\S\` page
     * directive takes the NEXT CODE POINT as its argument, and that set
     * includes the apostrophe — so in `'abc\S\'def'` the middle apostrophe is
     * DATA, and the string runs to the end. Scanning forward for the next `'`
     * ends the string early, and every token after it is shifted by one
     * quote: the failure is a refusal for the WHOLE FILE, not a mangled name.
     *
     * ⚠ `decodeStepString` cannot save this. It is careful about unknown
     * directives and reports them through `undecodedStringEscapes` precisely
     * so that a part name never costs an assembly — but it never sees this
     * string, because the file is already lost one layer down, here.
     *
     * ⚠⚠ `\\` has to be consumed BEFORE testing for `\S\`, or the literal
     * text `a\S\b` — spelled `'a\\S\\b'` — is misread as a directive and
     * swallows the character after it.
     *
     * Reported by Draft's PM, who hit it building an IFC importer on this
     * tokeniser; `\S\` is part 21's, so the defect was never IFC-specific.
     * The grammar is ifcopenshell's transcription:
     * `PAGE : \S\ LATIN_CODEPOINT` and
     * `LATIN_CODEPOINT : SPACE | DIGIT | LOWER | UPPER | SPECIAL | REVERSE_SOLIDUS | APOSTROPHE`,
     * with `SPECIAL` itself including `''` — which is why the argument is
     * taken as two characters when it is a doubled apostrophe and one
     * otherwise.
     */
    if (c === 39) {
      let j = i + 1;
      for (;;) {
        if (j >= text.length) {
          return refuse("geometry.refuse.stepUnterminatedString", offsetParams(text, i));
        }
        const ch = text.charCodeAt(j);
        // `\\` — an escaped reverse solidus. Two characters, neither special.
        if (ch === 92 && text.charCodeAt(j + 1) === 92) {
          j += 2;
          continue;
        }
        // `\S\x` — the page directive and the one code point it argues over.
        if (ch === 92 && text.charCodeAt(j + 1) === 83 && text.charCodeAt(j + 2) === 92) {
          const arg = j + 3;
          // `''` is a single LATIN_CODEPOINT, so it argues as one character.
          j = arg + (text.charCodeAt(arg) === 39 && text.charCodeAt(arg + 1) === 39 ? 2 : 1);
          continue;
        }
        if (ch === 39) {
          // `''` — an escaped apostrophe, not the end.
          if (text.charCodeAt(j + 1) === 39) {
            j += 2;
            continue;
          }
          out.push({ kind: "string", value: text.slice(i + 1, j), at: i });
          i = j + 1;
          break;
        }
        j += 1;
      }
      continue;
    }

    // "0F3A" — a binary literal. Rare, and cheaper to lex than to explain away.
    if (c === 34) {
      const k = text.indexOf('"', i + 1);
      if (k < 0) return refuse("geometry.refuse.stepUnterminatedString", offsetParams(text, i));
      out.push({ kind: "binary", value: text.slice(i + 1, k), at: i });
      i = k + 1;
      continue;
    }

    // .ENUM. — but a lone `.` is not one, and `1.E-07` reaches the number path
    // below because it starts with a digit.
    if (c === 46 && isAlpha(text.charCodeAt(i + 1))) {
      const k = text.indexOf(".", i + 1);
      if (k < 0) {
        return refuse("geometry.refuse.stepUnexpectedCharacter", {
          ...offsetParams(text, i),
          character: ".",
        });
      }
      out.push({ kind: "enum", value: text.slice(i + 1, k), at: i });
      i = k + 1;
      continue;
    }

    // A number. The sign belongs to the literal here rather than to an operator,
    // because Part 21 has no arithmetic.
    if (isDigit(c) || ((c === 43 || c === 45) && isDigit(text.charCodeAt(i + 1)))) {
      let j = i;
      if (c === 43 || c === 45) j++;
      while (j < n && isDigit(text.charCodeAt(j))) j++;
      let real = false;
      if (text.charCodeAt(j) === 46) {
        // ⚠ The decimal point is the TYPE, not a formatting detail: EXPRESS
        // distinguishes INTEGER from REAL and STEP writes `2` for a degree and
        // `2.` for a coordinate. A reader that returns one number kind cannot
        // tell them apart, and the first place that bites is a B-spline whose
        // degree arrives as a length.
        real = true;
        j++;
        while (j < n && isDigit(text.charCodeAt(j))) j++;
      }
      const e = text.charCodeAt(j);
      if (e === 69 || e === 101) {
        let k = j + 1;
        const sign = text.charCodeAt(k);
        if (sign === 43 || sign === 45) k++;
        if (isDigit(text.charCodeAt(k))) {
          real = true;
          while (k < n && isDigit(text.charCodeAt(k))) k++;
          j = k;
        }
      }
      const value = Number(text.slice(i, j));
      out.push({ kind: real ? "real" : "integer", value, at: i });
      i = j;
      continue;
    }

    // A keyword, or a user-defined `!KEYWORD`.
    if (isAlpha(c) || c === 33) {
      let j = c === 33 ? i + 1 : i;
      while (j < n && isKeywordTail(text.charCodeAt(j))) j++;
      out.push({ kind: "keyword", value: text.slice(i, j).toUpperCase(), at: i });
      i = j;
      continue;
    }

    if (c === 40 || c === 41 || c === 44 || c === 59 || c === 61 || c === 36 || c === 42) {
      out.push({ kind: "punct", value: text[i], at: i });
      i++;
      continue;
    }

    return refuse("geometry.refuse.stepUnexpectedCharacter", {
      ...offsetParams(text, i),
      character: text[i],
    });
  }

  out.push({ kind: "eof", value: "", at: n });
  return ok(out);
}

function offsetParams(text: string, at: number): Record<string, string> {
  const p = positionOf(text, at);
  return { line: num(p.line), column: num(p.column) };
}
