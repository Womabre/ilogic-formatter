import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "fs";
import { join } from "path";
import { analyzeBlocks, format } from "../src/formatter";

const messages = (text: string) => analyzeBlocks(text).problems.map((p) => `${p.line + 1}: ${p.message}`);

describe("analyzeBlocks problems", () => {
    test("balanced code has no problems", () => {
        expect(messages("Sub A()\nIf x Then\ny()\nElse\nz()\nEnd If\nEnd Sub\n")).toEqual([]);
        expect(messages("Select Case x\nCase 1\nIf a Then b()\nCase Else\nc()\nEnd Select\n")).toEqual([]);
        expect(messages("Sub A()\nTry : x() : Catch : End Try\nEnd Sub\n")).toEqual([]);
        expect(messages("Sub A()\nl.ForEach(Sub(x)\ny(x)\nEnd Sub)\nEnd Sub\n")).toEqual([]);
    });

    test("a closer without an opener", () => {
        expect(messages("Sub A()\nx = 1\nEnd If\nEnd Sub\n")).toEqual(["3: End If has no matching If"]);
        expect(messages("Sub A()\nEnd Sub\nEnd Sub\n")).toEqual(["3: End Sub has no matching Sub"]);
    });

    test("one missing End If gives one warning, at the If", () => {
        expect(messages("Sub A()\nIf x Then\ny()\nEnd Sub\nSub B()\nEnd Sub\n"))
            .toEqual(["2: If is not closed before the End Sub on line 4"]);
    });

    test("blocks still open at the end of the file", () => {
        expect(messages("Sub A()\nFor i = 1 To 3\nx()\n")).toEqual(["1: Sub is never closed", "2: For is never closed"]);
    });

    test("Else, Case and Catch outside their block", () => {
        expect(messages("Sub A()\nElse\nEnd Sub\n")).toEqual(["2: Else has no matching If"]);
        expect(messages("Sub A()\nCase 1\nEnd Sub\n")).toEqual(["2: Case has no matching Select Case"]);
        expect(messages("Sub A()\nCatch ex As Exception\nEnd Sub\n")).toEqual(["2: Catch has no matching Try"]);
    });

    test("the wrong closer", () => {
        expect(messages("Sub A()\nFor i = 1 To 3\nx()\nLoop\nEnd Sub\n"))
            .toEqual(["2: For is not closed before the End Sub on line 5", "4: Loop has no matching Do"]);
        expect(messages("Sub A()\nDim f = Function(x)\nReturn x\nEnd Sub\nEnd Sub\n"))
            .toEqual(["2: Function lambda is not closed before the End Sub on line 4", "5: End Sub has no matching Sub"]);
    });

    test("#If branches are alternatives, and directives nest on their own", () => {
        expect(messages("#If DEBUG Then\nSub A()\n#Else\nSub A(x As Integer)\n#End If\ny()\nEnd Sub\n")).toEqual([]);
        expect(messages("Sub A()\n#If X Then\nIf a Then\n#Else\nIf b Then\n#End If\nc()\nEnd If\nEnd Sub\n")).toEqual([]);
        expect(messages("#If X Then\nSub A()\nEnd Sub\n")).toEqual(["1: #If is never closed"]);
        expect(messages("Sub A()\n#End If\nEnd Sub\n")).toEqual(["2: #End If has no matching #If"]);
    });

    test("conditional directives preserve enclosing Select and lambda indentation", () => {
        const expected = [
            "Sub Main()",
            "    Select Case x",
            "        #If A Then",
            "            Case 1",
            "                Dim f = Sub()",
            "                    y()",
            "                End Sub",
            "        #Else",
            "            Case 2",
            "                Dim f = Sub()",
            "                    z()",
            "                End Sub",
            "        #End If",
            "        Case Else",
            "            x()",
            "    End Select",
            "End Sub",
            "",
        ].join("\n");
        expect(format(expected)).toBe(expected);
        expect(messages(expected)).toEqual([]);
    });

    test("Next with multiple counters closes and spans every loop", () => {
        const text = "Sub A()\nFor i = 1 To 3\nFor j = 1 To 3\nx()\nNext j, i\ny()\nEnd Sub\n";
        expect(messages(text)).toEqual([]);
        expect(analyzeBlocks(text).spans.filter((s) => s.keyword === "for")).toEqual([
            { keyword: "for", start: 1, end: 4, middles: [] },
            { keyword: "for", start: 2, end: 4, middles: [] },
        ]);
        expect(messages("For i = 1 To 3\nNext i, j\n")).toEqual(["2: Next has no matching For"]);
    });

    test("code after the end of a multi-line string opens and closes blocks", () => {
        const text = 'Dim s = "abc\ndef" : Sub Foo()\nEnd Sub\n';
        expect(analyzeBlocks(text).problems).toEqual([]);
        expect(analyzeBlocks(text).spans).toEqual([{ keyword: "sub", start: 1, end: 2, middles: [] }]);
        // The line itself is left exactly as written: its start is string content
        expect(format(text).split("\n")[1]).toBe('def" : Sub Foo()');
    });

    test("code after the closing quote continues the string's statement unless a colon ends it", () => {
        // The tail stays inside the LINQ query, so "Select a" is a clause, not a Select Case
        const query = 'Sub A()\nDim q = From a In b\nWhere a.s = "x\ny" And a.t = 1\nSelect a\nEnd Sub\n';
        expect(analyzeBlocks(query).problems).toEqual([]);
        expect(format(query)).toBe('Sub A()\n    Dim q = From a In b\n        Where a.s = "x\ny" And a.t = 1\n        Select a\nEnd Sub\n');
        // A line that closes one string, has code, and opens another still has its code classified
        const reopen = 'Sub A()\nIf a Then\nx = "abc\ndef" : End If : y = "abc\nghi"\nz = 1\nEnd Sub\n';
        expect(analyzeBlocks(reopen).problems).toEqual([]);
        expect(format(reopen).split("\n").slice(-3)).toEqual(["    z = 1", "End Sub", ""]);
    });

    test("block analysis reads the text as written, whatever the formatting options", () => {
        // „ is not a VB string delimiter, so as written there is no string here and the If is open
        expect(messages("If a = „x Then\nEnd If\n")).toEqual([]);
    });

    test("each section line says what it is", () => {
        const kinds = (text: string, keyword: string) =>
            analyzeBlocks(text).spans.filter((s) => s.keyword === keyword).flatMap((s) => s.middles.map((m) => `${m.line + 1} ${m.kind}`));
        expect(kinds("If a Then\nx()\nElseIf b Then\ny()\nElse\nz()\nEnd If\n", "if")).toEqual(["3 else", "5 else"]);
        expect(kinds("Select Case x\nCase 1\na()\nCase Else\nb()\nEnd Select\n", "select")).toEqual(["2 case", "4 case"]);
        expect(kinds("Try\nx()\nCatch ex As Exception\ny()\nFinally\nz()\nEnd Try\n", "try")).toEqual(["3 catch", "5 finally"]);
        expect(kinds("#If DEBUG Then\nx()\n#Else\ny()\n#End If\n", "#if")).toEqual(["3 else"]);
    });

    test("a section is empty when it holds no code, only comments or blank lines", () => {
        const catches = (text: string) => analyzeBlocks(text).spans.filter((s) => s.keyword === "try")
            .flatMap((s) => s.middles.filter((m) => m.kind === "catch").map((m) => m.empty));
        expect(catches("Try\nx()\nCatch\n' nothing to do\n\nEnd Try\n")).toEqual([true]);
        expect(catches("Try\nx()\nCatch\nIf a Then\nEnd If\nEnd Try\n")).toEqual([false]); // a nested block
        expect(catches("Try : x() : Catch : n = 0 : End Try\n")).toEqual([false]); // after the Catch's colon
        expect(catches("Try : x() : Catch : End Try\n")).toEqual([true]);
        expect(catches("Try\nx()\nCatch\nn = 0 : End Try\n")).toEqual([false]); // before the closer on the closing line
        expect(catches("Try\nx()\nCatch\nretry:\nEnd Try\n")).toEqual([false]); // a label is code
        expect(catches("Try\nx()\nCatch\nFinally\ny()\nEnd Try\n")).toEqual([true]); // Finally's code is its own
        expect(catches("Try\nx()\nCatch\n#If DEBUG Then\n#End If\nEnd Try\n")).toEqual([false]); // a directive is code
    });

    test("each #If branch starts from the state at #If: a Catch from an earlier branch is not kept", () => {
        const text = "Try\nx()\n#If A Then\nCatch\ny()\n#Else\nCatch\n#End If\nEnd Try\n";
        const [span] = analyzeBlocks(text).spans.filter((s) => s.keyword === "try");
        expect(span.middles.map((m) => [m.line + 1, m.kind, m.empty])).toEqual([[7, "catch", false]]);
    });

    test("labels do not disturb block pairing", () => {
        expect(analyzeBlocks("Sub Main()\nretry:\nIf a Then GoTo retry\n10:\nEnd Sub\n").problems).toEqual([]);
    });

    test("a multi-line LINQ query is one statement, not a Select Case", () => {
        expect(analyzeBlocks("Dim q = From x In list\nWhere x > 1\nSelect x\ny = 1\n").problems).toEqual([]);
    });

    test("one-word closers pair up whether or not keywords are recased", () => {
        const text = "If a Then\nWhile b\nWend\nEndIf\n";
        expect(analyzeBlocks(text).problems).toEqual([]);
        expect(analyzeBlocks(format(text)).problems).toEqual([]);
    });

    test("Operator and Custom Event blocks", () => {
        expect(analyzeBlocks("Class V\nShared Operator +(a As V, b As V) As V\nReturn a\nEnd Operator\nCustom Event E As EventHandler\nAddHandler(value As EventHandler)\nEnd AddHandler\nRemoveHandler(value As EventHandler)\nEnd RemoveHandler\nRaiseEvent(s As Object, e As EventArgs)\nEnd RaiseEvent\nEnd Event\nEnd Class\n").problems).toEqual([]);
        expect(analyzeBlocks("Class V\nShared Operator +(a As V, b As V) As V\nEnd Class\n").problems.map((p) => p.message)).toEqual(["Operator is not closed before the End Class on line 3"]);
    });

    test("every fixture's formatted output is free of block problems", () => {
        const root = join(import.meta.dir, "fixtures");
        const dirty = readdirSync(root)
            .filter((name) => !existsSync(join(root, name, "todo.md")))
            .filter((name) => analyzeBlocks(readFileSync(join(root, name, "expected.iLogicVb"), "utf8")).problems.length > 0);
        expect(dirty).toEqual([]);
    });
});

// Rules with unbalanced or oddly placed blocks, where indentation (which closes
// the innermost block on any closer) and pairing (which closes back to the
// matching opener) go separate ways. The values are what 1.12.1 does: they pin
// that behaviour for refactoring, they do not say it is what one would design.
describe("indentation and pairing on unbalanced rules", () => {
    const pinned: [name: string, text: string, formatted: string, problems: string[], spans: string[]][] = [
        ["a closer of another block: indentation closes the innermost block, pairing the matching one",
            "If a Then\nFor i = 1 To 2\nEnd If\nx = 1\nNext\n",
            "If a Then\n    For i = 1 To 2\n    End If\n    x = 1\nNext\n",
            ["2: For is not closed before the End If on line 3","5: Next has no matching For"],
            ["if 1-3"]],
        ["End Sub with an If open, then a For closed by End If",
            "Sub A()\nIf a Then\nEnd Sub\nFor i = 1 To 2\nEnd If\n",
            "Sub A()\n    If a Then\n    End Sub\n\n    For i = 1 To 2\n    End If\n",
            ["2: If is not closed before the End Sub on line 3","4: For is never closed","5: End If has no matching If"],
            ["sub 1-3"]],
        ["End If with a Sub lambda on top",
            "If a Then\nl.ForEach(Sub(x)\ny(x)\nEnd If\nz()\nEnd Sub)\n",
            "If a Then\n    l.ForEach(Sub(x)\n        y(x)\n    End If\n        z()\nEnd Sub)\n",
            ["2: Sub lambda is not closed before the End If on line 4","6: End Sub has no matching Sub"],
            ["if 1-4"]],
        ["End Select with an If open inside the Select Case",
            "Select Case x\nCase 1\nIf a Then\nb()\nEnd Select\nEnd If\n",
            "Select Case x\n    Case 1\n        If a Then\n            b()\nEnd Select\nEnd If\n",
            ["3: If is not closed before the End Select on line 5","6: End If has no matching If"],
            ["select 1-5"]],
        ["#If after a statement on the same line is a code block for indentation",
            "Sub Main()\nx = 1 : #If DEBUG Then\ny = 2\n#Else\ny = 3\n#End If\nEnd Sub\n",
            "Sub Main()\n    x = 1 : #If DEBUG Then\n        y = 2\n        #Else\n        y = 3\n        #End If\n    End Sub\n",
            [],
            ["sub 1-7","#if 2-6"]],
        ["# If with a space",
            "# If DEBUG Then\nIf a Then\n#Else\nx()\nEnd If\n",
            "# If DEBUG Then\n    If a Then\n        #Else\n        x()\n    End If\n",
            ["1: #If is never closed","5: End If has no matching If"],
            []],
        ["each #If branch starts from the blocks open at #If; the last branch's blocks close after #End If",
            "#If A Then\nIf x Then\n#Else\nIf y Then\n#End If\nz()\nEnd If\n",
            "#If A Then\n    If x Then\n#Else\n    If y Then\n#End If\n    z()\nEnd If\n",
            [],
            ["#if 1-5","if 4-7"]],
        ["#If after the closing quote of a multi-line string",
            "Sub Main()\ns = \"abc\ndef\" : #If DEBUG Then\ny = 2\n#End If\nEnd Sub\n",
            "Sub Main()\n    s = \"abc\ndef\" : #If DEBUG Then\n        y = 2\n        #End If\n    End Sub\n",
            [],
            ["sub 1-6","#if 3-5"]],
        ["Next closing two loops, and one too many",
            "For i = 1 To 2\nFor j = 1 To 2\nx()\nNext j, i\nFor k = 1 To 2\nNext k, i\n",
            "For i = 1 To 2\n    For j = 1 To 2\n        x()\nNext j, i\nFor k = 1 To 2\nNext k, i\n",
            ["6: Next has no matching For"],
            ["for 1-4","for 2-4","for 5-6"]],
        ["End  Sub with two spaces still closes, but gets no blank line after it",
            "Sub A()\nEnd  Sub\nSub B()\nEnd Sub\nx = 1\n",
            "Sub A()\nEnd  Sub\nSub B()\nEnd Sub\n\nx = 1\n",
            [],
            ["sub 1-2","sub 3-4"]],
        ["Else and Catch that skip an open block",
            "If a Then\nFor i = 1 To 2\nElse\nTry\nWhile b\nCatch\nEnd Try\nEnd If\n",
            "If a Then\n    For i = 1 To 2\n    Else\n        Try\n            While b\n            Catch\n            End Try\n        End If\n",
            ["2: For is not closed before the Else on line 3","5: While is not closed before the Catch on line 6"],
            ["if 1-8","try 4-7"]],
        ["an attribute and a no-break space in front of #If: a code block that End If closes",
            "<A>\u00A0#If X\nEnd If\n",
            "<A> #If X\nEnd If\n",
            [],
            ["if 1-2"]],
        ["an If whose header continues onto a line that reads as a declaration is still an If",
            "If a OrElse\npublic custom event Moved as EventHandler\n",
            "If a OrElse\n        Public custom Event Moved As EventHandler\n",
            ["1: If is never closed"],
            []],
    ];
    for (const [name, text, formatted, problems, spans] of pinned) {
        test(name, () => {
            expect(format(text)).toBe(formatted);
            expect(messages(text)).toEqual(problems);
            expect(analyzeBlocks(text).spans.map((s) => `${s.keyword} ${s.start + 1}-${s.end + 1}`)).toEqual(spans);
        });
    }
});
