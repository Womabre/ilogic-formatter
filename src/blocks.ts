// Block analysis: the blocks of a rule and the problems with them, paired from
// the statements the statement walk read.

import { VB_KEYWORDS } from "./keywords";
import { MiddleKind, PlacedStatement, RuleWalk, Statement, walkRule } from "./walk";

export type { MiddleKind };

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
    readonly kind: MiddleKind;
    /** The section this line starts holds no code: only comments or blank lines. */
    readonly empty: boolean;
}

type OpenBlock = { keyword: string; line: number; middles: { line: number; kind: MiddleKind; empty: boolean }[] };

/**
 * The blocks of a rule and the problems with them: End If without If, End Sub
 * while an If is still open, Else outside an If, Case outside a Select Case,
 * blocks never closed. Reads the statement walk, so it sees the code the way
 * formatting does, on the text as written: lookalikes are not normalized
 * first, so the blocks are the ones the compiler sees and every caller gets
 * the same answer whatever its formatting options.
 */
export function analyzeBlocks(text: string): BlockAnalysis {
    // Folding, the outline, block warnings and the convention hints all ask
    // for the same document after every edit: pair it once per walk.
    const walk = walkRule(text, "as written");
    let analysis = analyses.get(walk);
    if (!analysis) analyses.set(walk, (analysis = pairBlocks(walk.statements)));
    return analysis;
}

/** The result is shared between callers: read it, never change it. */
export interface BlockAnalysis {
    readonly problems: readonly BlockProblem[];
    readonly spans: readonly BlockSpan[];
}

const analyses = new WeakMap<RuleWalk, BlockAnalysis>();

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
            (statement.amongDirectives ? checkers.directives : checkers.code).open(statement.opens, line);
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

interface Checkers {
    code: BlockChecker;
    directives: BlockChecker;
    /** Code-block state at each open #If, innermost last */
    branchStarts: OpenBlock[][];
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
