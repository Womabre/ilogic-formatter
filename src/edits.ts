// Turns "replace the whole document" into the smallest edit that covers the
// lines that changed, so the cursor, selection and folded regions outside the
// change stay where they are.

import { lineEnding, linesOf } from "./written";

/** A change within one line: replace columns start..end of `line` (0-based) with `text`. */
export interface FixEdit {
    line: number;
    start: number;
    end: number;
    text: string;
}

export interface LineEdit {
    startLine: number;
    startCharacter: number;
    endLine: number;
    endCharacter: number;
    text: string;
}

/**
 * The edit that turns `before` into `after`, or null when they are equal.
 * Lines shared at the start and the end of the two texts are left out of the
 * edit. Both are texts as written, in either line ending; the edit's text is
 * in the line ending of `after`. A line that differs only in its line ending
 * counts as shared, and a byte order mark is not part of line 0.
 */
export function minimalLineEdit(before: string, after: string): LineEdit | null {
    if (before === after) return null;
    const eol = lineEnding(after);
    const a = linesOf(before);
    const b = linesOf(after);
    const shortest = Math.min(a.length, b.length);
    let prefix = 0;
    while (prefix < shortest && a[prefix] === b[prefix]) prefix++;
    // The same lines: only line endings (or the byte order mark) differ, which an edit by lines cannot change
    if (prefix === a.length && prefix === b.length) return null;
    let suffix = 0;
    while (suffix < shortest - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;

    const inserted = b.slice(prefix, b.length - suffix);
    if (suffix > 0) {
        // Whole lines, each with its line break, up to the first shared trailing line
        return {
            startLine: prefix, startCharacter: 0,
            endLine: a.length - suffix, endCharacter: 0,
            text: inserted.map((line) => line + eol).join(""),
        };
    }
    // The change reaches the end of the text, where there is no line break to anchor on
    const last = a.length - 1;
    if (prefix === 0) {
        return { startLine: 0, startCharacter: 0, endLine: last, endCharacter: a[last].length, text: inserted.join(eol) };
    }
    return {
        startLine: prefix - 1, startCharacter: a[prefix - 1].length,
        endLine: last, endCharacter: a[last].length,
        text: inserted.map((line) => eol + line).join(""),
    };
}
