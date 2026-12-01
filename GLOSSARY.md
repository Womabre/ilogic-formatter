# iLogic Formatter

Formats and checks iLogic rules (Inventor's VB.NET dialect) in VS Code and from the command line.

## Language

**Rule**:
One iLogic rule file: an `.iLogicVb` file, or a `.vb` file taken for one.
_Avoid_: script, document, file (when the iLogic meaning matters)

**Text as written**:
The rule's text exactly as it is on disk or in the editor, before any formatting or lookalike normalization; what the VB compiler sees. It carries its own line ending (the one most of its lines end in) and may start with a byte order mark; formatting answers in both. The mark is not part of line 0, so columns there count from after it.
_Avoid_: raw text, original

**Scanned line**:
One physical line of a rule, seen once with the string state carried from the lines above it: its code, its strings, its comment, and whether it starts inside a multi-line string.
_Avoid_: line info, tokenized line, logical line

**Block**:
A matched opener and closer (`Sub`…`End Sub`, `If`…`End If`, `#If`…`#End If`), with the `Else`/`Case`/`Catch` lines in between.

**Section**:
The part of a block between two of its bounds: the opener, an `Else`/`Case`/`Catch`/`Finally` line, or the closer. An empty section holds no code, only comments or blank lines.
_Avoid_: branch, arm, middle

**Block analysis**:
The blocks of a rule and the problems with them (a closer without an opener, a block never closed), always taken from the text as written. It pairs strictly: a closer closes back to its matching opener and every block it skips is a problem.
_Avoid_: block check

**Statement walk**:
One pass over a rule that reads every statement once: where each line stands (its indent level, or left as written) and what each statement does to the blocks around it. Formatting draws lines from it; block analysis pairs its statements.
_Avoid_: parse, AST, formatter pass

**Settings file**:
The `.ilogicformat.json` nearest at or above a rule's folder, holding the formatting and hint choices for the rules below it.
_Avoid_: config file

**Settings layer**:
The choices one source makes (the editor's settings, the settings file, or command-line flags), checked so it holds only values a setting may hold. A key it leaves unset is decided by a less specific layer.
_Avoid_: partial config, overrides

**Rule settings**:
The formatting and hint choices that apply to one rule, taken from the defaults, the editor's settings, the settings file and command-line flags, the most specific source winning.
_Avoid_: options, config

**Hint**:
A convention check on a rule (no string interpolation, no empty Catch, Option Strict On, ...), shown as a diagnostic with an optional quick fix.
_Avoid_: lint warning, convention diagnostic
