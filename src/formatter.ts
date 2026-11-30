import { FixEdit } from "./edits";
import { LEGACY_SPELLINGS, VB_KEYWORDS } from "./keywords";
import { codeOnly, INITIAL_STATE, isDoubleQuote, isSingleQuote, LineState, ScannedLine, scanLines, Token, tokenizeLine } from "./tokenizer";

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
function normalizeLineUnicode(tokens: Token[]): Token[] {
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

const BLOCK_ENDERS = new Set(["end sub", "end function", "end property"]);

type StackEntry =
    | { kind: "block"; keyword: string }
    // A multi-line lambda: the body indents from `level`, the paren depth of
    // the enclosing statement is set aside until its End Sub/End Function.
    | { kind: "lambda"; level: number; outerLevel: number; savedParenDepth: number }
    | { kind: "select"; level: number };
type LineClass = "opener" | "lambda" | "closer" | "end-select" | "select" | "case" | "else" | "catch" | "finally" | "none";

/**
 * One statement as the classifier read it: what it does to the blocks around
 * it, with everything indentation and pairing need to act on that, so neither
 * reads the statement's text again.
 */
type Statement = {
    /** A directive (#If, #Else, ...): paired apart from the code blocks. */
    readonly directive: boolean;
    /** No statement at all: a comment-only line. */
    readonly empty: boolean;
} & (
    /** Opens a block of keyword `opens`: "sub", "if", "#if", "select", "lambda_sub", "lambda_function", ... */
    | { readonly does: "opener" | "lambda" | "select"; readonly opens: string }
    /**
     * Closes the innermost block of one of `closes` (End Sub closes a Sub lambda
     * or a Sub; the last keyword names the block in messages), `count` times
     * (Next j, i closes two loops). `name` is the statement in canonical casing.
     */
    | { readonly does: "closer" | "end-select"; readonly closes: readonly string[]; readonly count: number; readonly name: string }
    /** Starts a section of the block of keyword `within` it must sit directly in. */
    | { readonly does: MiddleKind; readonly within: string; readonly name: string }
    | { readonly does: "none" }
);

/** Next j, i closes both loops; an ordinary closer closes one block. */
function closingBlockCount(statement: string): number {
    const next = /^next\b(.*)$/.exec(statement);
    return next ? Math.max(1, next[1].split(",").filter((counter) => counter.trim() !== "").length) : 1;
}

export function format(text: string, options: FormatOptions = {}): string {
    const result = formatLines(text, { ...DEFAULT_OPTIONS, ...options }).out.flat();
    while (result.length > 0 && result[result.length - 1] === "") {
        result.pop();
    }
    // An empty or all-blank document stays empty
    return result.length > 0 ? result.join("\n") + "\n" : "";
}

/**
 * Formats lines `startLine`..`endLine` (0-based, inclusive) of `text`.
 * Indentation, open blocks and blank-line state come from the whole document,
 * so a selection inside a Sub keeps its context. Returns the replacement for
 * exactly those full lines, without a trailing newline; when the range reaches
 * the last line it ends the way `format` ends the file.
 */
export function formatRange(text: string, startLine: number, endLine: number, options: FormatOptions = {}): string {
    const lines = text.split(/\r?\n/);
    const last = lines.length - 1;
    const start = Math.max(0, Math.min(startLine, last));
    const end = Math.max(start, Math.min(endLine, last));
    const result = formatLines(text, { ...DEFAULT_OPTIONS, ...options }).out.slice(start, end + 1).flat();
    if (end === last) {
        while (result.length > 0 && result[result.length - 1] === "") {
            result.pop();
        }
        result.push("");
    }
    return result.join("\n");
}

/**
 * What pressing Enter changes, with the cursor now at the start of line `line`
 * (0-based, "\n" line endings): the line just finished gets its final indent
 * and casing, and the new line gets the indent the formatter would give the
 * next statement there. Lines inside a multi-line string are left alone, and
 * nothing changes for line 0.
 */
export function enterEdits(text: string, line: number, options: FormatOptions = {}): FixEdit[] {
    if (line < 1) return [];
    const lines = text.split("\n");
    const scanned = scanLines(text);
    const inString = (n: number) => scanned[n]?.startsInString ?? false;
    const edits: FixEdit[] = [];

    const prev = line - 1;
    if (lines[prev].trim() !== "" && !inString(prev)) {
        const formatted = formatRange(text, prev, prev, options).split("\n")[0];
        if (formatted.trim() !== "" && formatted !== lines[prev]) {
            edits.push({ line: prev, start: 0, end: lines[prev].length, text: formatted });
        }
    }

    if (!inString(line)) {
        // Probe with a placeholder statement when the new line is empty
        const current = lines[line] ?? "";
        const probeLines = [...lines];
        probeLines[line] = current.trim() === "" ? "x" : current;
        const probe = formatRange(probeLines.join("\n"), line, line, options).split("\n")[0];
        const indent = probe.match(/^\s*/)![0];
        const oldIndent = current.match(/^\s*/)![0];
        if (indent !== oldIndent) edits.push({ line, start: 0, end: oldIndent.length, text: indent });
    }
    return edits;
}

/** A block structure problem: a closer without an opener, or a block that never closes. */
export interface BlockProblem {
    /** 0-based line of the problem */
    line: number;
    message: string;
    /** 0-based line of the other end (the opener, or the line that exposed it) */
    relatedLine?: number;
}

/** A matched block: opener line, closer line, and the Else/Case/Catch lines in between. */
export interface BlockSpan {
    /** lowercase keyword of the opener: "sub", "if", "select", "lambda_sub", "#if", ... */
    keyword: string;
    start: number;
    end: number;
    /** The Else/Case/Catch/Finally lines, each starting a section, in order. */
    readonly middles: readonly BlockMiddle[];
}

/** The line that starts a section inside a block, and what that section holds. */
export interface BlockMiddle {
    readonly line: number;
    /** else: Else, ElseIf, #Else, #ElseIf · case: Case, Case Else · catch · finally */
    readonly kind: MiddleKind;
    /** The section this line starts holds no code: only comments or blank lines. */
    readonly empty: boolean;
}

export type MiddleKind = "else" | "case" | "catch" | "finally";

type OpenBlock = { keyword: string; line: number; middles: { line: number; kind: MiddleKind; empty: boolean }[] };

/**
 * The blocks of a rule and the problems with them: End If without If, End Sub
 * while an If is still open, Else outside an If, Case outside a Select Case,
 * blocks never closed. Uses the formatter's classification, so it sees the
 * code the way formatting does, on the text as written: lookalikes are not
 * normalized first, so the blocks are the ones the compiler sees and every
 * caller gets the same answer whatever its formatting options.
 */
export function analyzeBlocks(text: string): BlockAnalysis {
    // Folding, the outline, block warnings and the convention hints all ask
    // for the same document after every edit: analyse it once.
    const cached = analysisCache.find((entry) => entry.text === text);
    if (cached) return cached.analysis;
    const analysis = runBlockAnalysis(text);
    analysisCache.unshift({ text, analysis });
    analysisCache.length = Math.min(analysisCache.length, ANALYSIS_CACHE_SIZE);
    return analysis;
}

/** The result is shared between callers: read it, never change it. */
export interface BlockAnalysis {
    readonly problems: readonly BlockProblem[];
    readonly spans: readonly BlockSpan[];
}

// The last few analyses (several editors can be open side by side)
const ANALYSIS_CACHE_SIZE = 4;
const analysisCache: { text: string; analysis: BlockAnalysis }[] = [];

function runBlockAnalysis(text: string): BlockAnalysis {
    return pairBlocks(formatLines(text, { ...DEFAULT_OPTIONS, normalizeUnicode: false }).statements);
}

/**
 * Pairs the blocks of a rule from its statements, in the order they stand in
 * the text. Code blocks and directives (#If) are paired apart; each #If
 * branch starts from the code blocks open at its #If.
 */
function pairBlocks(statements: readonly PlacedStatement[]): BlockAnalysis {
    const checkers: Checkers = { code: new BlockChecker(), directives: new BlockChecker(), branchStarts: [] };
    for (const { statement, line } of statements) {
        // What it closes or starts a section of first, then the block it opens
        checkStatement(checkers, statement, line);
        if (statement.does === "opener" || statement.does === "lambda" || statement.does === "select") {
            if (statement.opens === "#if") checkers.branchStarts.push(checkers.code.snapshot());
            (statement.directive ? checkers.directives : checkers.code).open(statement.opens, line);
        }
    }
    const { code, directives } = checkers;
    const problems = [...code.finish(), ...directives.finish()].sort((a, b) => a.line - b.line);
    const spans = [...code.spans, ...directives.spans].sort((a, b) => a.start - b.start);
    return { problems, spans };
}

/**
 * Tracks open blocks the way the compiler pairs them. A closer pops back to
 * its matching opener and reports every block it skips, so one missing
 * End If gives one warning instead of a cascade.
 */
class BlockChecker {
    private stack: OpenBlock[] = [];
    private problems: BlockProblem[] = [];
    readonly spans: BlockSpan[] = [];

    open(keyword: string, line: number): void {
        this.stack.push({ keyword, line, middles: [] });
    }

    /**
     * "End If", "Next", ...: closes the innermost block of one of `keywords`
     * (End Sub closes a Sub lambda or a Sub, whichever is innermost). The last
     * keyword names the block in messages.
     */
    close(keywords: readonly string[], closer: string, line: number): void {
        const match = this.find(keywords);
        if (match < 0) {
            this.problems.push({ line, message: `${closer} has no matching ${blockName(keywords[keywords.length - 1])}` });
            return;
        }
        this.reportSkipped(match, closer, line);
        const open = this.stack[match];
        this.spans.push({ keyword: open.keyword, start: open.line, end: line, middles: open.middles });
        this.stack.length = match;
    }

    /** "Else", "Case", "Catch", ...: must sit directly inside one of `keywords`. Starts an empty section. */
    middle(keywords: readonly string[], kind: MiddleKind, statement: string, line: number): void {
        const match = this.find(keywords);
        if (match < 0) {
            this.problems.push({ line, message: `${statement} has no matching ${blockName(keywords[0])}` });
            return;
        }
        this.reportSkipped(match, statement, line);
        this.stack.length = match + 1;
        this.stack[match].middles.push({ line, kind, empty: true });
    }

    /** Code sits in the innermost open block: its current section (if it has started one) is not empty. */
    code(): void {
        const middles = this.stack[this.stack.length - 1]?.middles;
        const current = middles?.[middles.length - 1];
        if (current) current.empty = false;
    }

    /** The open blocks, to rewind to at #Else (each #If branch starts from the same state). */
    snapshot(): OpenBlock[] {
        return this.stack.map(copyOpenBlock);
    }

    restore(snapshot: OpenBlock[]): void {
        this.stack = snapshot.map(copyOpenBlock);
    }

    finish(): BlockProblem[] {
        for (const open of this.stack) {
            this.problems.push({ line: open.line, message: `${blockName(open.keyword)} is never closed` });
        }
        this.stack = [];
        return this.problems;
    }

    private find(keywords: readonly string[]): number {
        for (let k = this.stack.length - 1; k >= 0; k--) {
            if (keywords.includes(this.stack[k].keyword)) return k;
        }
        return -1;
    }

    private reportSkipped(match: number, statement: string, line: number): void {
        for (const open of this.stack.slice(match + 1)) {
            this.problems.push({
                line: open.line,
                message: `${blockName(open.keyword)} is not closed before the ${statement} on line ${line + 1}`,
                relatedLine: line,
            });
        }
    }
}

/** A deep copy: a section's emptiness found in one #If branch must not leak into another. */
function copyOpenBlock(open: OpenBlock): OpenBlock {
    return { ...open, middles: open.middles.map((middle) => ({ ...middle })) };
}

const BLOCK_NAMES: Record<string, string> = { select: "Select Case", lambda_sub: "Sub lambda", lambda_function: "Function lambda" };

function blockName(keyword: string): string {
    const directive = keyword.startsWith("#") ? "#" : "";
    const word = keyword.replace(/^#/, "");
    return directive + (BLOCK_NAMES[word] ?? VB_KEYWORDS[word] ?? word);
}

/** The statement as written in canonical casing, for messages ("end if" → "End If"). */
function statementName(statement: string): string {
    const s = stripAttributes(statement).trim();
    const directive = s.startsWith("#") ? "#" : "";
    const words = (s.match(/[a-z][a-z0-9_]*/g) ?? []).slice(0, 2);
    const first = words[0] ?? "";
    const shown = first === "end" || first === "select" || (first === "case" && words[1] === "else") ? words : [first];
    return directive + shown.map((w) => VB_KEYWORDS[w] ?? w).join(" ");
}

/** A statement and the 0-based line it stands on. */
interface PlacedStatement {
    readonly statement: Statement;
    readonly line: number;
}

interface Checkers {
    code: BlockChecker;
    directives: BlockChecker;
    /** Code-block state at each open #If, innermost last */
    branchStarts: OpenBlock[][];
}

/**
 * Runs the formatter over every line; entry i holds the output lines for input line i (0, 1 or 2).
 *
 * The lookaheads read the scanned lines (the text as written). The main loop
 * carries its own string state instead: with normalizeUnicode it formats the
 * normalized line, and a normalized lookalike can open or close a string, so
 * its view of where strings run can differ from the text as written.
 */
function formatLines(text: string, opts: Required<FormatOptions>): { out: string[][]; statements: PlacedStatement[] } {
    const scanned = scanLines(text);
    // Every statement in the order it stands in the text: what block analysis pairs
    const statements: PlacedStatement[] = [];
    const lines = scanned.map((l) => l.raw);
    const out: string[][] = lines.map(() => []);
    // Classification text per line, computed once (used by lookaheads)
    const textCache: (string | undefined)[] = [];
    const lineText = (j: number) => (textCache[j] ??= scanned[j].code === "" ? "" : classificationText(ownTokens(scanned[j])));
    // nextCode[j]: the first line at or after j that has code (lines.length when none),
    // filled back to front so a long run of comment lines is not rescanned per line
    const nextCode: number[] = new Array(lines.length + 1).fill(lines.length);
    for (let j = lines.length - 1; j >= 0; j--) nextCode[j] = lineText(j) !== "" ? j : nextCode[j + 1];
    let indentLevel = 0;
    let consecutiveBlanks = 0;
    let parenDepth = 0;
    let state: LineState = INITIAL_STATE;
    // The previous code line ended in "_", an operator or a comma, so this
    // line continues its statement
    let continuesStatement = false;
    // The previous code line closed an attribute ("<Attr> _"): the line after
    // it starts the real statement
    let afterAttribute = false;
    // The statement so far is a LINQ query ("From x In xs"): its clauses
    // (Where, Select, Order By, ...) continue it on the following lines
    // without any continuation character
    let inQuery = false;
    const indentChar = opts.useTabs ? "\t" : " ".repeat(opts.indentSize);
    const stack: StackEntry[] = [];
    // Conditional directives add visual indentation without becoming code
    // blocks. Alternative branches start from the same code/continuation state.
    const branches: {
        indentLevel: number;
        stack: StackEntry[];
        parenDepth: number;
        continuesStatement: boolean;
        afterAttribute: boolean;
    }[] = [];

    for (let i = 0; i < lines.length; i++) {
        const rawLine = lines[i];

        // ── Continuation of a multi-line string: emit verbatim ──────────────────
        // Trimming, re-indenting or dropping blank lines here would change the
        // string's value. A line that closes the string and has code after it
        // ("def" : Sub Foo(), also when a new string opens later on the line) is
        // still emitted verbatim, but that code is classified below, so its
        // blocks open and close.
        const verbatim = state.openString !== null;
        if (verbatim) {
            const tokenized = tokenizeLine(rawLine, state);
            if (codeOnly(tokenized.tokens.slice(1)).trim() === "") {
                state = tokenized.endState;
                out[i].push(rawLine);
                consecutiveBlanks = 0;
                parenDepth = Math.max(0, parenDepth + countNetParens(tokenized.tokens));
                if (!state.openString) {
                    const tail = codeOnly(tokenized.tokens).trim().toLowerCase();
                    continuesStatement = endsWithContinuation(tail);
                    afterAttribute = endsAttribute(tail);
                }
                continue;
            }
        }

        // ── Tokenize (and normalize lookalikes in code only) ─────────────────────
        // A line that ends inside a string keeps its trailing whitespace: it is
        // part of the string value.
        const lineStart = state;
        let tokenized = tokenizeLine(verbatim ? rawLine : rawLine.trimStart(), lineStart);
        if (opts.normalizeUnicode && !verbatim) {
            // Re-tokenize: a normalized lookalike (e.g. ″ → ") can open a string.
            const normalizedLine = normalizeLineUnicode(tokenized.tokens).map((t) => t.text).join("");
            tokenized = tokenizeLine(normalizedLine, lineStart);
        }
        state = tokenized.endState;
        const tokens = tokenized.tokens;
        const endsInString = state.openString !== null;

        // ── Blank lines ─────────────────────────────────────────────────────────
        if (tokens.every((t) => t.text.trim() === "")) {
            continuesStatement = false;
            inQuery = false;
            consecutiveBlanks++;
            if (consecutiveBlanks <= opts.maxBlankLines) {
                out[i].push("");
            }
            continue;
        }
        consecutiveBlanks = 0;

        // ── Split comment ────────────────────────────────────────────────────────
        const commentToken = tokens.find((t) => t.kind === "comment");
        let formattedComment = commentToken ? commentToken.text.trimEnd() : null;
        if (opts.normalizeComments && formattedComment !== null) {
            formattedComment = normalizeComment(formattedComment);
        }

        // A verbatim line's leading token is the string continued from above: not its code
        const codeTokens = (verbatim ? tokens.slice(1) : tokens).filter((t) => t.kind !== "comment");
        const casedTokens = opts.normalizeKeywords ? codeTokens.map(applyKeywordCasing) : codeTokens;
        let formattedCode = casedTokens.map((t) => t.text).join("");
        formattedCode = endsInString ? formattedCode : formattedCode.trimEnd();

        // ── Classify (strings blanked, so their words never match keywords) ──────
        const norm = classificationText(casedTokens);

        const emitLine = (level: number) => {
            if (verbatim) {
                out[i].push(rawLine);
                return;
            }
            const indent = indentChar.repeat(Math.max(0, level));
            const codePart = formattedCode.trimStart();
            if (codePart === "" && formattedComment !== null) out[i].push(indent + formattedComment);
            else if (formattedComment !== null) out[i].push(indent + codePart + " " + formattedComment);
            else out[i].push(indent + codePart);
        };

        if (/^#(?:if|elseif|else|end\s+if)\b/.test(norm)) {
            const directive = classify(norm);
            statements.push({ statement: directive, line: i });
            const c = directive.does;
            if (c === "opener") {
                emitLine(indentLevel + branches.length);
                branches.push({ indentLevel, stack: [...stack], parenDepth, continuesStatement, afterAttribute });
            } else if (c === "else") {
                const branch = branches[branches.length - 1];
                if (branch) {
                    indentLevel = branch.indentLevel;
                    stack.splice(0, stack.length, ...branch.stack);
                    parenDepth = branch.parenDepth;
                    continuesStatement = branch.continuesStatement;
                    afterAttribute = branch.afterAttribute;
                }
                emitLine(indentLevel + Math.max(0, branches.length - 1));
            } else {
                const branch = branches.pop();
                // Keep the last branch's code blocks: they may close after
                // #End If. Only the directive's visual indentation ends here.
                emitLine((branch?.indentLevel ?? indentLevel) + branches.length);
            }
            continue;
        }

        // Lookahead: the next line with code, for context-sensitive classification
        const nextNorm: string | null = nextCode[i + 1] < lines.length ? lineText(nextCode[i + 1]) : null;

        // A continuation line is never the start of a statement, so it can only
        // open a multi-line lambda (e.g. "If(a, b, c)" here is the If operator).
        // Lines that can only start a statement (End If, Next, Else, ...) never
        // continue one: they also reset a paren count left open by unbalanced
        // code, so one bad line cannot shift the rest of the file. A comment-only
        // line ends a pending "_" or operator continuation, like a blank line.
        // On a verbatim line, the code after the closing quote continues the
        // statement the string belongs to, unless a ":" ends that statement first
        // ("y" And a.t = 1 stays inside the LINQ query; "def" : End If does not).
        const continuesString = verbatim && !norm.startsWith(":");
        const startsStatement = !continuesString && STATEMENT_ONLY.test(norm);
        if (startsStatement) parenDepth = 0;
        const isContinuation: boolean = continuesString || (!startsStatement &&
            (parenDepth > 0 || (norm !== "" && continuesStatement && !afterAttribute) || (inQuery && QUERY_CLAUSE.test(norm))));
        // A comment-only line leaves the query state as it is
        if (norm !== "") inQuery = (isContinuation && inQuery) || QUERY_START.test(norm);
        // A line can hold several statements separated by ":", e.g.
        // "Try : x = 1 : Catch : End Try". The line is drawn at the indent of its
        // first statement; every statement then updates the block state.
        const parts = isContinuation ? [norm] : splitStatements(norm);
        const head = parts[0] ?? "";
        // An If whose header continues on the next lines ("If a _" / "OrElse b Then x")
        // is single-line or a block depending on what follows its Then, so it
        // is classified on the whole statement.
        const headStatement = /^if\b/.test(head) && (endsWithContinuation(head) || countNetParens(casedTokens) > 0)
            ? joinContinuation(head, lineText, i + 1, lines.length)
            : head;
        const first: Statement = isContinuation
            ? describe(isLambdaOpener(norm) ? "lambda" : "none", norm)
            // What it does is decided on the whole statement; which block it opens, on its own line
            : describe(classifyLine(headStatement, nextNorm, innermostBlock(stack)), head);

        // ── Pre-line dedent ──────────────────────────────────────────────────────
        const preDedent = (st: Statement): (StackEntry & { kind: "lambda" }) | null => {
            statements.push({ statement: st, line: i });
            switch (st.does) {
                case "closer": {
                    const top = stack.length > 0 ? stack[stack.length - 1] : null;
                    if (top?.kind === "lambda") {
                        stack.pop();
                        indentLevel = top.level - 1;
                        return top;
                    }
                    for (let k = 0; k < st.count; k++) {
                        indentLevel = Math.max(0, indentLevel - 1);
                        for (let j = stack.length - 1; j >= 0; j--) {
                            if (stack[j].kind === "block") { stack.splice(j, 1); break; }
                        }
                    }
                    break;
                }
                case "end-select": {
                    const sel = findTopmostSelect(stack);
                    if (sel) {
                        indentLevel = sel.level;
                        stack.splice(stack.lastIndexOf(sel), 1);
                    } else {
                        indentLevel = Math.max(0, indentLevel - 1);
                    }
                    break;
                }
                case "case": {
                    // Always snap to selectLevel + 1
                    const sel = findTopmostSelect(stack);
                    if (sel) {
                        indentLevel = sel.level + 1;
                    } else {
                        indentLevel = Math.max(0, indentLevel - 1);
                    }
                    break;
                }
                case "else":
                case "catch":
                case "finally":
                    indentLevel = Math.max(0, indentLevel - 1);
                    break;
            }
            return null;
        };
        const closedLambda = preDedent(first);

        // ── Emit line ────────────────────────────────────────────────────────────
        const continuationExtra = isContinuation ? 1 : 0;
        // A label on its own line ("retry:") stands one level left of the code
        // it marks, as Visual Studio draws it, so it is easy to find.
        const labelOutdent = !isContinuation && isLabel(norm) ? 1 : 0;
        emitLine(indentLevel + continuationExtra + branches.length - labelOutdent);

        // ── Track open parentheses for continuation-line indentation ─────────────
        if (closedLambda) {
            // Back in the enclosing statement, e.g. the ")" in "End Sub)"
            parenDepth = closedLambda.savedParenDepth;
            indentLevel = closedLambda.outerLevel;
        }
        parenDepth = Math.max(0, parenDepth + countNetParens(casedTokens));
        continuesStatement = norm !== "" && endsWithContinuation(norm);
        afterAttribute = norm !== "" && endsAttribute(norm);

        // ── Post-line indent ─────────────────────────────────────────────────────
        const postIndent = (st: Statement, extra: number) => {
            switch (st.does) {
                case "opener":
                    stack.push({ kind: "block", keyword: st.opens });
                    indentLevel++;
                    break;
                case "lambda":
                    // The body indents one level past where the header was drawn
                    // (including any continuation indent); its parens start fresh.
                    stack.push({
                        kind: "lambda",
                        level: indentLevel + extra + 1,
                        outerLevel: indentLevel,
                        savedParenDepth: parenDepth,
                    });
                    indentLevel += extra + 1;
                    parenDepth = 0;
                    continuesStatement = false;
                    break;
                case "select":
                    // Push with the current indent level so Case can snap back to level+1
                    stack.push({ kind: "select", level: indentLevel });
                    indentLevel++; // move to Case level; case body will be +1 more
                    break;
                case "case":
                    // Body of this case indents one more
                    indentLevel++;
                    break;
                case "else":
                case "catch":
                case "finally":
                    indentLevel++;
                    break;
            }
        };
        postIndent(first, continuationExtra);

        // The other statements on the line ("... : Catch : End Try")
        for (const text of parts.slice(1)) {
            const statement = classify(text, nextNorm, innermostBlock(stack));
            const lambda = preDedent(statement);
            if (lambda) indentLevel = lambda.outerLevel;
            postIndent(statement, 0);
        }

        // ── Blank line after End Sub / End Function / End Property ───────────────
        const lastStatement = parts[parts.length - 1] ?? "";
        if (opts.blankLineAfterBlock && BLOCK_ENDERS.has(lastStatement) && !closedLambda) {
            const nextLine = lines[i + 1];
            if (nextLine !== undefined && nextLine.trim() !== "") {
                out[i].push("");
            }
        }
    }

    return { out, statements };
}

/** Reports what a statement does to the open blocks: it closes some, starts a section, or is code in the section around it. */
function checkStatement(checkers: Checkers, st: Statement, line: number): void {
    if (st.empty) return;
    const checker = st.directive ? checkers.directives : checkers.code;
    // Every statement is code in the section around it, except the Else/Case/Catch
    // that starts a section of its own block. A directive is code in the section
    // of the code block around it; a closer, in the section the closed block sat in.
    const markCode = () => {
        checkers.code.code();
        if (!st.directive) checkers.directives.code();
    };
    switch (st.does) {
        case "closer":
        case "end-select":
            if (st.directive && st.closes.includes("#if")) checkers.branchStarts.pop();
            for (let k = 0; k < st.count; k++) checker.close(st.closes, st.name, line);
            return markCode();
        case "else":
            // #Else / #ElseIf: the code in this branch starts from the state at #If
            if (st.directive) {
                const start = checkers.branchStarts[checkers.branchStarts.length - 1];
                if (start) checkers.code.restore(start);
                checkers.code.code();
            }
            return checker.middle([st.within], st.does, st.name, line);
        case "case":
        case "catch":
        case "finally":
            return checker.middle([st.within], st.does, st.name, line);
    }
    // Openers mark the section they open in, before postIndent opens their block
    markCode();
}

// ── Classifier ───────────────────────────────────────────────────────────────

// Modifiers that can appear before a block keyword,
// e.g. "Public Shared Function", "Protected Overrides Sub", "MustInherit Class"
const MODIFIERS = new Set([
    "public", "private", "protected", "friend", "shared", "static",
    "overrides", "overridable", "mustoverride", "notoverridable", "overloads",
    "mustinherit", "notinheritable", "shadows", "partial", "default",
    "readonly", "writeonly", "withevents", "async", "iterator",
    "widening", "narrowing",
]);
/**
 * Every kind of block, by the keyword that opens it, with the statement that
 * closes it. `opens` says how the opener is recognised: "keyword" when the
 * statement's keyword is enough (after the checks in classifyLine for members
 * without a body), "rule" when classifyLine has a rule of its own for it
 * (single-line If, Select Case, a Custom Event and its accessors).
 */
const BLOCKS: readonly { keyword: string; closer: string; opens: "keyword" | "rule" }[] = [
    { keyword: "if", closer: "end if", opens: "rule" },
    { keyword: "select", closer: "end select", opens: "rule" },
    { keyword: "for", closer: "next", opens: "keyword" },
    { keyword: "do", closer: "loop", opens: "keyword" },
    { keyword: "while", closer: "end while", opens: "keyword" },
    { keyword: "sub", closer: "end sub", opens: "keyword" },
    { keyword: "function", closer: "end function", opens: "keyword" },
    { keyword: "property", closer: "end property", opens: "keyword" },
    { keyword: "get", closer: "end get", opens: "keyword" },
    { keyword: "set", closer: "end set", opens: "keyword" },
    { keyword: "operator", closer: "end operator", opens: "keyword" },
    { keyword: "with", closer: "end with", opens: "keyword" },
    { keyword: "using", closer: "end using", opens: "keyword" },
    { keyword: "synclock", closer: "end synclock", opens: "keyword" },
    { keyword: "try", closer: "end try", opens: "keyword" },
    { keyword: "class", closer: "end class", opens: "keyword" },
    { keyword: "interface", closer: "end interface", opens: "keyword" },
    { keyword: "structure", closer: "end structure", opens: "keyword" },
    { keyword: "enum", closer: "end enum", opens: "keyword" },
    { keyword: "module", closer: "end module", opens: "keyword" },
    { keyword: "namespace", closer: "end namespace", opens: "keyword" },
    { keyword: "event", closer: "end event", opens: "rule" },
    { keyword: "addhandler", closer: "end addhandler", opens: "rule" },
    { keyword: "removehandler", closer: "end removehandler", opens: "rule" },
    { keyword: "raiseevent", closer: "end raiseevent", opens: "rule" },
];
const BLOCK_OPENERS = new Set(BLOCKS.filter((b) => b.opens === "keyword").map((b) => b.keyword));
/** "end if", "end sub", ...: the two-word closers. Next and Loop are closers of one word. */
const END_CLOSERS = new Set(BLOCKS.map((b) => b.closer).filter((closer) => closer.startsWith("end ")));
const EVENT_ACCESSORS = new Set(["addhandler", "removehandler", "raiseevent"]);
// "Custom Event X As EventHandler", after any modifiers
const CUSTOM_EVENT = /^(?:[a-z]+\s+)*custom\s+event\b/;
// Members that have no body when declared MustOverride or inside an Interface
const MEMBER_KEYWORDS = new Set(["sub", "function", "property"]);

/**
 * Length of the attribute blocks at the start of a statement ("<A(x)> <B> "),
 * or 0. A block left open at the end of the line (a multi-line attribute)
 * is not counted, so that line still reads as an attribute line.
 */
function attributePrefixLength(text: string): number {
    let k = 0;
    while (text[k] === "<") {
        let depth = 0;
        let end = -1;
        for (let j = k + 1; j < text.length; j++) {
            const ch = text[j];
            if (ch === "(") depth++;
            else if (ch === ")") depth--;
            else if (ch === ">" && depth <= 0) { end = j; break; }
        }
        if (end < 0) return k;
        k = end + 1;
        while (text[k] === " " || text[k] === "\t") k++;
    }
    return k;
}

/** The statement without its leading attributes: "<Obsolete> Public Sub X()" → "Public Sub X()". */
function stripAttributes(text: string): string {
    return text.slice(attributePrefixLength(text));
}

/** The statement's keyword: its first word that isn't a modifier (e.g. "class" for "MustInherit Class A"). */
function blockKeyword(statement: string): string {
    const norm = stripAttributes(statement);
    if (norm.startsWith("#")) {
        const word = norm.match(/[a-z][a-z0-9_]*/)?.[0] ?? "";
        return "#" + word;
    }
    if (CUSTOM_EVENT.test(norm)) return "event";
    const words = norm.match(/[a-z][a-z0-9_]*/g) ?? [];
    return words.find((w) => !MODIFIERS.has(w)) ?? words[0] ?? "";
}

function innermostBlock(stack: StackEntry[]): string | null {
    for (let i = stack.length - 1; i >= 0; i--) {
        const entry = stack[i];
        if (entry.kind === "block") return entry.keyword;
    }
    return null;
}

/** Classifies a statement and reads off what indentation and pairing need to act on it. */
function classify(statement: string, nextNorm: string | null = null, container: string | null = null): Statement {
    return describe(classifyLine(statement, nextNorm, container), statement);
}

/** The statement value for a statement already known to do `does`. */
function describe(does: LineClass, statement: string): Statement {
    const s = stripAttributes(statement).trim();
    const directive = s.startsWith("#");
    const base = { directive, empty: s === "" };
    const prefix = directive ? "#" : "";
    switch (does) {
        case "opener":
            return { ...base, does, opens: blockKeyword(statement) };
        case "lambda":
            return { ...base, does, opens: "lambda_" + (lambdaKeyword(statement) ?? "sub") };
        case "select":
            return { ...base, does, opens: "select" };
        case "end-select":
            return { ...base, does, closes: ["select"], count: 1, name: statementName(statement) };
        case "closer": {
            const words = s.match(/[a-z][a-z0-9_]*/g) ?? [];
            const name = statementName(statement);
            if (words[0] === "next") return { ...base, does, closes: ["for"], count: closingBlockCount(s), name };
            if (words[0] === "loop") return { ...base, does, closes: ["do"], count: 1, name };
            // End Sub / End Function close a lambda of that kind too
            const keyword = prefix + (words[1] ?? "");
            const closes = keyword === "sub" || keyword === "function" ? ["lambda_" + keyword, keyword] : [keyword];
            return { ...base, does, closes, count: 1, name };
        }
        case "case":
            return { ...base, does, within: "select", name: statementName(statement) };
        case "else":
            return { ...base, does, within: prefix + "if", name: statementName(statement) };
        case "catch":
        case "finally":
            return { ...base, does, within: "try", name: statementName(statement) };
        case "none":
            return { ...base, does };
    }
}

/**
 * `container` is the keyword of the innermost open block (e.g. "interface"),
 * or null at file level. Needed because a member signature inside an
 * Interface looks exactly like the first line of a Sub/Function block.
 */
function classifyLine(statement: string, nextNorm: string | null = null, container: string | null = null): LineClass {
    // Attributes in front of a declaration don't change what it is
    const norm = stripAttributes(statement);
    // `norm` has every string literal blanked to "", so words inside strings
    // (e.g. "Do you want..." → "do") can never be read as keywords.
    // Extract identifier tokens, stripping parens/operators (e.g. "Set(value" → "set")
    const words: string[] = norm.match(/[a-z][a-z0-9_]*/g) ?? [];
    const first = words[0] ?? "";
    const two = words.slice(0, 2).join(" ");

    if (two === "end select") return "end-select";
    if (END_CLOSERS.has(two)) return "closer";

    if (first === "next" || first === "loop") return "closer"; // "Next i" etc.
    if (two === "select case" || first === "select") return "select";
    if (first === "case") return "case";
    if (first === "else" || first === "elseif") return "else";
    if (first === "catch") return "catch";
    if (first === "finally") return "finally";
    if (first === "if") {
        return hasSingleLineBody(norm) ? "none" : "opener";
    }

    const effectiveKeyword = blockKeyword(norm);

    // A Custom Event has a body; an ordinary Event declaration does not.
    // Its accessors look like AddHandler/RemoveHandler/RaiseEvent statements,
    // and are blocks only directly inside the event.
    if (effectiveKeyword === "event") return CUSTOM_EVENT.test(norm) ? "opener" : "none";
    if (container === "event" && EVENT_ACCESSORS.has(first)) return "opener";

    // "Sub(" / "Function(" with no name is a lambda, not a declaration
    if (isLambdaOpener(norm)) return "lambda";
    if (MEMBER_KEYWORDS.has(effectiveKeyword) && new RegExp("\\b" + effectiveKeyword + "\\s*\\(").test(norm)) return "none";

    if (BLOCK_OPENERS.has(effectiveKeyword)) {
        // Declarations without a body: MustOverride members, and member
        // signatures inside an Interface (nested types there still have a body).
        if (MEMBER_KEYWORDS.has(effectiveKeyword)) {
            if (container === "interface") return "none";
            if (words.slice(0, words.indexOf(effectiveKeyword)).includes("mustoverride")) return "none";
        }
        // Get/Set open a block only as property accessors ("Set(value As T)"),
        // not in a VBA-style assignment ("Set oTable = ...").
        if ((effectiveKeyword === "get" || effectiveKeyword === "set") &&
            !/^(?:(?:public|private|protected|friend)\s+)*(?:get|set)\s*(?:\(|$)/.test(norm)) return "none";
        // Auto-properties are single-line and have no Get/Set/End Property block.
        // Only treat Property as a block opener when the next non-blank line
        // is Get, Set, or End Property.
        if (effectiveKeyword === "property") {
            const nextKeyword = nextNorm ? blockKeyword(nextNorm) : "";
            const isBlockProperty = nextKeyword === "get" || nextKeyword === "set" || /^end\s+property\b/.test(nextNorm ?? "");
            if (!isBlockProperty) return "none";
        }
        return "opener";
    }
    return "none";
}

// ── Helpers ──────────────────────────────────────────────────────────────────

// Line endings after which VB continues the statement on the next line:
// explicit " _", and the implicit-continuation tokens (comma, open bracket,
// member-access dot, assignment/arithmetic/comparison/concatenation operators,
// logical keywords). A trailing ">" is left out: it also closes a multi-line
// attribute ("<A(1)," / "B(2)>"), where the next line starts the declaration.
const CONTINUATION_END = /(?:(?:^|\s)_|[,({=&+\-*\/\\^.<]|\b(?:andalso|orelse|and|or|xor|not|is|isnot|like|mod))$/;

// LINQ: a query starts at "From x In" / "Aggregate x In"; the lines after it
// that begin with a query clause belong to the same statement. A clause word
// used as a name ("take = 5", "group.Add(x)") is not a clause.
const QUERY_START = /\b(?:from|aggregate)\s+[a-z_][\w]*(?:\s+as\s+[^\s,]+)?\s+in\b/;
const QUERY_CLAUSE = /^(?:where|select|order\s+by|group|join|let|skip|take|distinct|aggregate|from|into|on)\b(?!\s*(?:[.=(]|[-+*\/&^]=))/;

const LEGACY_WORDS = new RegExp("\\b(?:" + Object.keys(LEGACY_SPELLINGS).join("|") + "|wend)\\b", "g");

/**
 * The text the classifier reads: code only, strings blanked to "", lowercase,
 * escaped identifiers ("[Property]", "[Date]") replaced by a plain name so
 * they are never taken for keywords, and the one-word closers ("EndIf",
 * "Wend") spelled out, so blocks pair the same way whether or not keyword
 * casing has rewritten them.
 */
function classificationText(tokens: readonly Token[]): string {
    return codeOnly(tokens).replace(/\[[^\]]*\]/g, "name").trim().toLowerCase()
        .replace(LEGACY_WORDS, (word) => (word === "wend" ? "end while" : LEGACY_SPELLINGS[word].toLowerCase()));
}

/** A line's own tokens: without the string continued from the line above. */
function ownTokens(line: ScannedLine): readonly Token[] {
    return line.startsInString ? line.tokens.slice(1) : line.tokens;
}

/**
 * Joins a statement that continues onto the next lines (" _", trailing
 * operator or comma, open parenthesis) into one line of classification text.
 * Stops at a blank or comment-only line, and after 30 lines.
 */
function joinContinuation(first: string, lineText: (j: number) => string, from: number, count: number): string {
    let joined = first;
    let depth = netParens(first);
    let continues = endsWithContinuation(first);
    for (let j = from; j < count && j < from + 30 && (continues || depth > 0); j++) {
        const next = lineText(j);
        if (next === "") break;
        joined += " " + next;
        depth += netParens(next);
        continues = endsWithContinuation(next);
    }
    return joined;
}

function netParens(text: string): number {
    let depth = 0;
    for (const ch of text) {
        if (ch === "(") depth++;
        else if (ch === ")") depth--;
    }
    return depth;
}

/**
 * Splits a line (strings blanked, comment removed) into its ":"-separated
 * statements. Colons inside parentheses (named arguments ":="), in date
 * literals (#12:00#) and in directives are not separators. An If statement
 * takes the rest of the line: "If x Then a : b" is one single-line If.
 */
function splitStatements(norm: string): string[] {
    if (norm.startsWith("#")) return norm === "" ? [] : [norm];
    const statements: string[] = [];
    let depth = 0;
    let inDate = false;
    let start = 0;
    // Not inside leading attributes: "<Assembly: AssemblyTitle(...)>" is one statement
    for (let k = attributePrefixLength(norm); k < norm.length; k++) {
        const ch = norm[k];
        // "#" opens a date literal unless it is a type character ("x#")
        if (ch === "#" && (inDate || !/\w/.test(norm[k - 1] ?? ""))) inDate = !inDate;
        else if (inDate) continue;
        else if (ch === "(") depth++;
        else if (ch === ")") depth--;
        else if (ch === ":" && depth <= 0 && norm[k + 1] !== "=") {
            const statement = norm.slice(start, k).trim();
            if (/^if\b/.test(statement)) break;
            statements.push(statement);
            start = k + 1;
        }
    }
    statements.push(norm.slice(start).trim());
    return statements.filter((st) => st !== "");
}

// Keywords that can only begin a statement, never continue one
const STATEMENT_ONLY = new RegExp("^(?:" + [
    "end\\s+(?:" + [...END_CLOSERS].map((closer) => closer.slice(4)).join("|") + ")\\b",
    "(?:next|loop|else|elseif|case|catch|finally|dim|for|return|try|do|while|using|throw|exit)\\b",
    "select\\s+case\\b",
    "if\\b.*\\bthen\\b", // an If statement; the If() operator never has Then
].join("|") + ")");

/** A line label alone on its line: a name or line number, then ":". Keywords ("Else:") are statements. */
function isLabel(norm: string): boolean {
    const m = /^([a-z_]\w*|\d+):$/.exec(norm);
    return m !== null && !(m[1] in VB_KEYWORDS);
}

function endsWithContinuation(norm: string): boolean {
    return CONTINUATION_END.test(norm.trimEnd());
}

/** The line closes an attribute ("<Attr()>" or "<Attr()> _"), so the next line starts the statement. */
function endsAttribute(norm: string): boolean {
    return /^<.*>\s*(_)?$/.test(norm.trim()) || /[^<>=]>\s*_$/.test(norm.trim());
}

/**
 * The line opens a multi-line lambda: a `Sub(...)` or `Function(...)` whose
 * parameter list (and optional "As Type") ends the line, so the body follows.
 */
/** "sub" or "function" for the lambda a line opens, or null. */
function lambdaKeyword(norm: string): string | null {
    if (!isLambdaOpener(norm)) return null;
    const headers = [...norm.matchAll(/\b(sub|function)\s*\(/g)];
    return headers.length > 0 ? headers[headers.length - 1][1] : null;
}

function isLambdaOpener(norm: string): boolean {
    const header = /\b(?:sub|function)\s*\(/g;
    let m: RegExpExecArray | null;
    while ((m = header.exec(norm)) !== null) {
        let depth = 0;
        let close = -1;
        for (let k = m.index + m[0].length - 1; k < norm.length; k++) {
            if (norm[k] === "(") depth++;
            else if (norm[k] === ")" && --depth === 0) { close = k; break; }
        }
        if (close < 0) return false;
        const rest = norm.slice(close + 1);
        if (/^\s*(?:as\s+[a-z_][\w.]*(?:\s*\(\s*of\b[^)]*\))?)?\s*(?:_)?\s*$/.test(rest)) return true;
    }
    return false;
}

function findTopmostSelect(stack: StackEntry[]): (StackEntry & { kind: "select" }) | null {
    for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].kind === "select") return stack[i] as StackEntry & { kind: "select" };
    }
    return null;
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

function countNetParens(tokens: Token[]): number {
    let depth = 0;
    for (const t of tokens) {
        if (t.kind !== "code") continue;
        for (const ch of t.text) {
            if (ch === "(") depth++;
            else if (ch === ")") depth--;
        }
    }
    return depth;
}

function hasSingleLineBody(norm: string): boolean {
    const match = norm.match(/\bthen\s+(.+)/i);
    return match !== null && match[1].trim() !== "";
}
