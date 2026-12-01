// Line endings and the byte order mark: every entry point takes the text as
// written and answers in it, so no caller converts before or restores after.
import { describe, expect, test } from "bun:test";
import { analyzeBlocks } from "../src/blocks";
import { LineEdit, minimalLineEdit } from "../src/edits";
import { enterEdits, format, formatRange } from "../src/formatter";
import { lint } from "../src/lint";
import { logExceptionEdits, optionStrictEdits } from "../src/quickFixes";
import { foldingRanges, outline } from "../src/structure";
import { scanLines } from "../src/tokenizer";
import { BOM, bomOf, lineEnding, linesOf } from "../src/written";
import { generate } from "./generate";

const crlf = (text: string) => text.replace(/\n/g, "\r\n");
const messy = "sub main()\nif x then\ny = 1\nend if\nend sub\n";
const clean = "Sub main()\n    If x Then\n        y = 1\n    End If\nEnd Sub\n";

/** Applies an edit the way an editor does, in a text of either line ending without a byte order mark. */
function apply(text: string, edit: LineEdit): string {
    const starts = [0];
    for (const newline of text.matchAll(/\r?\n/g)) starts.push(newline.index! + newline[0].length);
    const offset = (line: number, character: number) => starts[line] + character;
    return text.slice(0, offset(edit.startLine, edit.startCharacter)) + edit.text + text.slice(offset(edit.endLine, edit.endCharacter));
}

describe("the text as written", () => {
    test("its line ending is the one most lines end in; LF when even or when there is none", () => {
        expect(lineEnding("a\r\nb\r\nc\n")).toBe("\r\n");
        expect(lineEnding("a\r\nb\nc\n")).toBe("\n");
        expect(lineEnding("a\r\nb\n")).toBe("\n");
        expect(lineEnding("a")).toBe("\n");
        expect(lineEnding("a\r\n")).toBe("\r\n");
    });

    test("a byte order mark is not part of line 0", () => {
        expect(bomOf(BOM + "a")).toBe(BOM);
        expect(bomOf("a" + BOM)).toBe("");
        expect(linesOf(BOM + "a\r\nb\n")).toEqual(["a", "b", ""]);
        expect(scanLines(BOM + "Sub Main()\r\nEnd Sub")[0].raw).toBe("Sub Main()");
    });
});

describe("format answers in the text as written", () => {
    test("CRLF stays CRLF, LF stays LF", () => {
        expect(format(crlf(messy))).toBe(crlf(clean));
        expect(format(messy)).toBe(clean);
    });

    test("a text of mixed line endings comes out in the one most lines end in", () => {
        expect(format("sub main()\r\nif x then\r\ny = 1\nend if\r\nend sub\n")).toBe(crlf(clean));
        expect(format("sub main()\nif x then\ny = 1\r\nend if\nend sub\n")).toBe(clean);
    });

    test("the byte order mark stays, with lookalike normalization on or off", () => {
        expect(format(BOM + crlf(messy))).toBe(BOM + crlf(clean));
        expect(format(BOM + messy, { normalizeUnicode: false })).toBe(BOM + clean);
        // Only the mark at the very start is the file's; one further on is a lookalike in code
        expect(format(BOM + "x" + BOM + " = 1\n")).toBe(BOM + "x = 1\n");
        expect(format(BOM + "\r\n\r\n")).toBe(BOM);
    });

    test("formatted text is stable in either line ending", () => {
        for (const text of [clean, crlf(clean), BOM + crlf(clean)]) expect(format(text)).toBe(text);
    });

    test("generated rules format the same in CRLF as in LF", () => {
        for (let seed = 1; seed <= 300; seed++) {
            const text = generate(seed);
            expect(format(crlf(text))).toBe(crlf(format(text)));
            expect(format(BOM + text)).toBe(BOM + format(text));
        }
    });
});

describe("the other entry points take either line ending", () => {
    test("formatRange answers in the text's line ending", () => {
        expect(formatRange(crlf(messy), 1, 3)).toBe("    If x Then\r\n        y = 1\r\n    End If");
        expect(formatRange(crlf(messy), 0, 5)).toBe(crlf(clean));
        // The byte order mark is outside line 0, so it is not in the replacement for it
        expect(formatRange(BOM + messy, 0, 0)).toBe("Sub main()");
    });

    test("Enter changes the same columns in CRLF as in LF", () => {
        const cases: [string, number][] = [
            ["Sub Main()\nif a then\n", 2],
            ["Sub Main()\n    If a Then\n        x = 1\n        end if\n", 4],
            ["Sub Main()\n    x = 1\n    ", 2],
            ['Sub Main()\nDim s = "abc\n', 2],
        ];
        for (const [text, line] of cases) {
            expect(enterEdits(crlf(text), line)).toEqual(enterEdits(text, line));
            expect(enterEdits(BOM + crlf(text), line)).toEqual(enterEdits(text, line));
        }
        // Already right: no edit, where a line still carrying its "\r" would always differ
        expect(enterEdits(crlf("Sub Main()\n    x = 1\n    "), 2)).toEqual([]);
    });

    test("minimalLineEdit works in the line ending of the texts", () => {
        expect(minimalLineEdit(crlf(clean), crlf(clean))).toBeNull();
        expect(minimalLineEdit(crlf("a\nb\nc\nd\n"), crlf("a\nB\nc\nd\n"))).toEqual(
            { startLine: 1, startCharacter: 0, endLine: 2, endCharacter: 0, text: "B\r\n" });
        const texts = ["", "a", "a\n", "a\nb", "a\nb\n", "b\na\n", "a\n\n\nb\n", "\n\na", "x\na\nb\ny", "a\na\na\n", "a\na\n"].map(crlf);
        for (const before of texts) {
            for (const after of texts) {
                const edit = minimalLineEdit(before, after);
                expect(edit === null ? before : apply(before, edit)).toBe(after);
            }
        }
        expect(apply(crlf(messy), minimalLineEdit(crlf(messy), format(crlf(messy)))!)).toBe(crlf(clean));
    });

    test("minimalLineEdit gives no edit when only the line endings differ", () => {
        expect(minimalLineEdit("a\r\nb\n", "a\nb\n")).toBeNull();
    });

    test("block analysis, hints, folding and the outline read a rule that starts with a byte order mark", () => {
        const rule = "Option Strict On\nSub Main()\nTry\nx()\nCatch\nEnd Try\nEnd Sub\n";
        for (const text of [BOM + rule, BOM + crlf(rule), crlf(rule)]) {
            expect(analyzeBlocks(text)).toEqual(analyzeBlocks(rule));
            expect(lint(text)).toEqual(lint(rule));
            expect(foldingRanges(text)).toEqual(foldingRanges(rule));
            expect(outline(text)).toEqual(outline(rule));
        }
        // Without this the mark would be code in front of Sub, and End Sub would have no opener
        expect(analyzeBlocks(BOM + "Sub Main()\nEnd Sub\n").problems).toEqual([]);
        expect(outline(BOM + "Sub Main()\nEnd Sub\n").map((s) => [s.name, s.nameStart])).toEqual([["Main", 4]]);
    });

    test("the quick fixes write the line ending most lines end in", () => {
        expect(optionStrictEdits("x = 1\r\ny = 2\r\n")[0].text).toBe("Option Strict On\r\nOption Explicit On\r\n");
        expect(optionStrictEdits("x = 1\ny = 2\r\nz = 3\n")[0].text).toBe("Option Strict On\nOption Explicit On\n");
        expect(logExceptionEdits("Try\r\nx()\r\nCatch\r\nEnd Try\r\n", 2, "    ")!.at(-1)!.text).toEndWith("\r\n");
        expect(logExceptionEdits("Try\nx()\nCatch\r\nEnd Try\n", 2, "    ")!.at(-1)!.text).toEndWith(")\n");
    });
});
