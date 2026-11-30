// Lookalike characters: Unicode characters that read like ASCII ones but are
// compile errors in VB.NET / iLogic code. Formatting replaces them in code.

import { isDoubleQuote, isSingleQuote, Token } from "./tokenizer";

/**
 * Unicode characters that are visually similar to ASCII equivalents
 * but will cause compile errors in VB.NET / iLogic code.
 * Applied to code tokens only: string literals and comments keep their text.
 * Curly quote delimiters and comment markers are handled by the tokenizer.
 *
 * Each entry: [unicode char, replacement, description]
 */
const UNICODE_REPLACEMENTS: [string, string, string][] = [
    // Dashes → hyphen-minus
    ["–", "-", "en dash"],
    ["—", "-", "em dash"],
    ["−", "-", "minus sign"],
    // Quote lookalikes VB does not treat as delimiters. Primes (′ ″) are not
    // listed: they are inch/foot marks, never paired quotes, and turning one
    // into " or ' opens a string or comment that swallows the rest of the line
    // or file. Left as written, the compiler points at them instead.
    ["„", "\"", "double low-9 quotation mark"],
    // Spaces → regular space
    [" ", " ", "non-breaking space"],
    [" ", " ", "narrow no-break space"],
    [" ", " ", "thin space"],
    ["​", "", "zero-width space"],
    ["﻿", "", "zero-width no-break space / BOM"],
    // Math / operators
    ["×", "*", "multiplication sign"],
    ["÷", "/", "division sign"],
    ["∕", "/", "division slash"],
    ["≠", "<>", "not equal to"],
    ["≤", "<=", "less-than or equal to"],
    ["≥", ">=", "greater-than or equal to"],
    ["²", "^2", "superscript two"],
    ["³", "^3", "superscript three"],
];

// Build a single regex from all replacements for efficiency
const UNICODE_REGEX = new RegExp(
    UNICODE_REPLACEMENTS.map(([ch]) => ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"),
    "g"
);
const UNICODE_MAP = new Map(UNICODE_REPLACEMENTS.map(([ch, rep]) => [ch, rep]));

function normalizeUnicode(text: string): string {
    return text.replace(UNICODE_REGEX, (ch) => UNICODE_MAP.get(ch) ?? ch);
}

/**
 * Replaces lookalikes in code tokens, and turns curly/fullwidth string
 * delimiters and comment markers into ASCII. VB already reads those as
 * delimiters, so this changes appearance only, never meaning. String content
 * (including doubled-quote escapes) and comment text are left alone.
 */
export function normalizeLookalikes(tokens: readonly Token[]): Token[] {
    return tokens.map((t) => {
        if (t.kind === "code") return { ...t, text: normalizeUnicode(t.text) };
        if (t.kind === "comment") {
            // The leading run of markers (' or ''' doc comments); the text after stays as written.
            let n = 0;
            while (isSingleQuote(t.text[n])) n++;
            return { ...t, text: "'".repeat(n) + t.text.slice(n) };
        }
        let text = t.text;
        const open = text[0] === "$" ? 1 : 0;
        if (isDoubleQuote(text[open])) text = text.slice(0, open) + '"' + text.slice(open + 1);
        const last = text.length - 1;
        if (last > open && isDoubleQuote(text[last])) {
            text = text.slice(0, last) + '"';
        }
        return { ...t, text };
    });
}
