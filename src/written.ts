// What the text as written carries besides its lines: a byte order mark and a
// line ending. Every entry point takes the text as written and answers in it,
// so no caller strips, converts or restores either one.

export const BOM = "﻿";

export type LineEnding = "\r\n" | "\n";

/**
 * The line ending a text is written in: CRLF when more of its line breaks are
 * CRLF than a bare LF, otherwise LF (also for a text of one line).
 */
export function lineEnding(text: string): LineEnding {
    let crlf = 0;
    let lf = 0;
    for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) {
        if (i > 0 && text[i - 1] === "\r") crlf++;
        else lf++;
    }
    return crlf > lf ? "\r\n" : "\n";
}

/** The byte order mark a text starts with, or "". */
export function bomOf(text: string): string {
    return text.startsWith(BOM) ? BOM : "";
}

/**
 * The lines of a text, without their line endings. A byte order mark is not
 * part of the first line: line 0 starts after it, and so do its columns.
 */
export function linesOf(text: string): string[] {
    return (text.startsWith(BOM) ? text.slice(1) : text).split(/\r?\n/);
}
