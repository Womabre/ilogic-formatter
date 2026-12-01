import { FixEdit } from "./edits";
import { VB_KEYWORDS } from "./keywords";
import { isSingleQuote, scanLines, Token } from "./tokenizer";
import { walkRule } from "./walk";
import { bomOf, lineEnding, linesOf } from "./written";

// Block analysis is its own module (blocks.ts). It stays offered here because scripts/diff-refs.ts
// loads it from this file in every commit it compares
export { analyzeBlocks } from "./blocks";
export type { BlockAnalysis, BlockMiddle, BlockProblem, BlockSpan, MiddleKind } from "./blocks";

export interface FormatOptions {
    indentSize?: number;
    useTabs?: boolean;
    maxBlankLines?: number;
    blankLineAfterBlock?: boolean;
    normalizeKeywords?: boolean;
    normalizeComments?: boolean;
    normalizeUnicode?: boolean;
}

export const DEFAULT_OPTIONS: Required<FormatOptions> = {
    indentSize: 4,
    useTabs: false,
    maxBlankLines: 1,
    blankLineAfterBlock: true,
    normalizeKeywords: true,
    normalizeComments: true,
    normalizeUnicode: true,
};

/**
 * Formats a rule. Takes the text as written and answers the same way: a byte
 * order mark stays, and the result is in the text's own line ending (the one
 * most of its lines end in).
 */
export function format(text: string, options: FormatOptions = {}): string {
    const result = formatLines(text, { ...DEFAULT_OPTIONS, ...options }).flat();
    while (result.length > 0 && result[result.length - 1] === "") {
        result.pop();
    }
    const eol = lineEnding(text);
    // An empty or all-blank document stays empty
    return bomOf(text) + (result.length > 0 ? result.join(eol) + eol : "");
}

/**
 * Formats lines `startLine`..`endLine` (0-based, inclusive) of `text`.
 * Indentation, open blocks and blank-line state come from the whole document,
 * so a selection inside a Sub keeps its context. Returns the replacement for
 * exactly those full lines, without a trailing newline; when the range reaches
 * the last line it ends the way `format` ends the file. Like `format` it
 * answers in the text's own line ending. A byte order mark is not part of
 * line 0, so it is never in the replacement.
 */
export function formatRange(text: string, startLine: number, endLine: number, options: FormatOptions = {}): string {
    const last = linesOf(text).length - 1;
    const start = Math.max(0, Math.min(startLine, last));
    const end = Math.max(start, Math.min(endLine, last));
    const result = formatLines(text, { ...DEFAULT_OPTIONS, ...options }).slice(start, end + 1).flat();
    if (end === last) {
        while (result.length > 0 && result[result.length - 1] === "") {
            result.pop();
        }
        result.push("");
    }
    return result.join(lineEnding(text));
}

/**
 * What pressing Enter changes, with the cursor now at the start of line `line`
 * (0-based, either line ending): the line just finished gets its final indent
 * and casing, and the new line gets the indent the formatter would give the
 * next statement there. Lines inside a multi-line string are left alone, and
 * nothing changes for line 0.
 */
export function enterEdits(text: string, line: number, options: FormatOptions = {}): FixEdit[] {
    if (line < 1) return [];
    const eol = lineEnding(text);
    const lines = linesOf(text);
    const scanned = scanLines(text);
    const inString = (n: number) => scanned[n]?.startsInString ?? false;
    const edits: FixEdit[] = [];

    const prev = line - 1;
    if (lines[prev].trim() !== "" && !inString(prev)) {
        const formatted = formatRange(text, prev, prev, options).split(eol)[0];
        if (formatted.trim() !== "" && formatted !== lines[prev]) {
            edits.push({ line: prev, start: 0, end: lines[prev].length, text: formatted });
        }
    }

    if (!inString(line)) {
        // Probe with a placeholder statement when the new line is empty
        const current = lines[line] ?? "";
        const probeLines = [...lines];
        probeLines[line] = current.trim() === "" ? "x" : current;
        const probe = formatRange(probeLines.join(eol), line, line, options).split(eol)[0];
        const indent = probe.match(/^\s*/)![0];
        const oldIndent = current.match(/^\s*/)![0];
        if (indent !== oldIndent) edits.push({ line, start: 0, end: oldIndent.length, text: indent });
    }
    return edits;
}

/**
 * Draws every line of a rule from the statement walk; entry i holds the output
 * lines for input line i (0, 1 or 2). The walk says where each line stands;
 * the options say how that is written: the indent unit, keyword casing, the
 * comment marker, how many blank lines stay, and a blank line after a member.
 */
function formatLines(text: string, opts: Required<FormatOptions>): string[][] {
    const raw = scanLines(text);
    const indentChar = opts.useTabs ? "\t" : " ".repeat(opts.indentSize);
    let consecutiveBlanks = 0;
    return walkRule(text, opts.normalizeUnicode ? "normalized" : "as written").lines.map((line, i) => {
        if (line.kind === "blank") {
            consecutiveBlanks++;
            return consecutiveBlanks <= opts.maxBlankLines ? [""] : [];
        }
        consecutiveBlanks = 0;
        const out: string[] = [];
        if (line.kind === "verbatim") {
            // Trimming or re-indenting here would change the string's value
            out.push(raw[i].raw);
        } else {
            const cased = opts.normalizeKeywords ? line.code.map(applyKeywordCasing) : line.code;
            const joined = cased.map((t) => t.text).join("");
            const code = (line.endsInString ? joined : joined.trimEnd()).trimStart();
            const comment = line.comment !== null && opts.normalizeComments ? normalizeComment(line.comment) : line.comment;
            const indent = indentChar.repeat(line.level);
            if (code === "" && comment !== null) out.push(indent + comment);
            else if (comment !== null) out.push(indent + code + " " + comment);
            else out.push(indent + code);
        }
        // Blank line after End Sub / End Function / End Property, unless one follows already
        if (opts.blankLineAfterBlock && line.endsMember) {
            const next = raw[i + 1];
            if (next !== undefined && next.raw.trim() !== "") out.push("");
        }
        return out;
    });
}

function normalizeComment(comment: string): string {
    // Only apostrophe comments; REM comments are left as written.
    if (!isSingleQuote(comment[0]) || comment.length <= 1) return comment;
    const after = comment.slice(1);
    if (["!", "#", "'", "=", "-"].includes(after[0])) return comment;
    if (after.startsWith(" ")) return comment;
    return comment[0] + " " + after;
}

function applyKeywordCasing(token: Token): Token {
    if (token.kind !== "code") return token;
    // Escaped identifiers ("[property]") are names, not keywords: left as written
    const text = token.text.replace(/\[[^\]]*\]|\b([A-Za-z][A-Za-z0-9_]*)\b/g, (match, word) => {
        return word ? VB_KEYWORDS[word.toLowerCase()] ?? match : match;
    });
    return { ...token, text };
}
