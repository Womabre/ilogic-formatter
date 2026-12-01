# Changelog

All notable changes to this extension are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.12.2] - 2026-12-01

### Fixed

- `ilogic-format --indent-size` and `--max-blank-lines` took any whole number above their minimum, so `--indent-size 500` was accepted where a `.ilogicformat.json` refuses it. The flags now hold what the settings hold (1 to 16, and 0 to 100), and the message says so.
- A setting in `settings.json` that cannot be used (text where true or false belongs, a hint name that does not exist) no longer reaches the formatter or the hints. It counts as not set, and a wrong `indentSize` follows the editor's Tab Size instead of becoming 4. Numbers outside their range are still brought into it.

### Changed

- Internal: line endings and the byte order mark are handled in one place (`written.ts`). Formatting, range formatting, Enter and the edit that formatting hands the editor take the text as written and answer in its line ending, where the editor used to turn CRLF into LF before each call and `ilogic-format` put CRLF and the mark back afterwards. Block warnings, hints, folding and the outline skip a leading mark themselves. The quick fixes now pick the line ending the way `ilogic-format` does, the one most lines end in; in a file that mixes both they used to write CRLF as soon as one line had it.
- Internal: a rule's statements are read once, by a statement walk (`walk.ts`) that says where each line stands and what each statement does to the blocks around it. Formatting draws the lines from it and block analysis (`blocks.ts`) pairs the statements, where block analysis used to run the formatter with a side channel and throw the formatted text away. The kinds of block are listed in one table, and formatting with `normalizeUnicode` off now shares its walk with the block warnings. Nothing changes in what is formatted or reported, checked on 20000 generated rules, with one exception in code that does not compile: a `Next j, i` with an attribute in front of it now outdents two levels, as the block warnings already counted it.
- Internal: what each setting may hold is written down once (`settingsLayer` in `config.ts`) and checked there for the settings file, the editor's settings and the command-line flags. Each front end keeps its own answer to a wrong value: the file is refused, the flag is named, the editor goes on without it.
- Repository only (not in the extension): the release workflow refuses a tag whose changelog is not ready, before anything is built: the newest version heading must be `package.json`'s version and dated the day of the release, with nothing left under Unreleased (`bun run check-release`). 1.12.1 was tagged with the date of the day before.
- Repository only (not in the extension): `bun run diff-refs <ref>` compares what two commits do with the same 4000 generated rules and shows the smallest rules where they differ. The property tests now also run on rules with code after the closing quote of a multi-line string, the shape that hid a regression in the 1.12.1 refactor until review.

## [1.12.1] - 2026-11-22

### Fixed

- Code after the closing quote of a multi-line string was invisible to the convention hints, the outline and the block warnings: `"def" : MsgBox("x")` got no hint, and `"def" : Sub Foo()` was missing from the outline and gave a false "End Sub has no matching Sub". That code is now checked like any other; the line itself is still left exactly as written.
- The empty-Catch hint on a one-line `Try : s = "catch" : Catch : End Try` pointed at the word inside the string instead of the real `Catch`.
- The "Log the exception" quick fix now also works for a `Catch ... When` filter (it was silently not offered), on a Catch in the last line of a file without a final line break (the Logger line could land on the Catch line), and adds its line in the file's own line ending.
- Block warnings now always read the rule as written, whatever the formatting options, so they agree with folding, the outline and the hints. Before, they followed `normalizeUnicode` while the others did not, and each edit analysed the document twice.

### Changed

- Internal: every module that reads a rule line by line now shares one scan of it, with the multi-line string state carried from line to line, instead of five separate loops.
- Internal: block analysis records what each section of a block is (Else, Case, Catch, Finally) and whether it holds code; the empty-Catch hint reads that instead of re-parsing the statements.
- Internal: what Enter changes and what "Log the exception" inserts are decided outside the VS Code wiring, so both are tested on their own.
- Internal: the editor and `ilogic-format` hand their settings sources (editor settings, `.ilogicformat.json`, command-line flags) to one resolver that applies the same rule for both: the most specific source wins and disabled hints add up.

## [1.12.0] - 2026-11-17

### Added

- Convention hint `thisserver-fallback`: an `If(...)` that combines `ThisApplication` and `ThisServer`. `ThisServer` is not an `Inventor.Application`, so iLogic reports "Cannot infer a common type" and the rule does not compile. Check both for `Nothing` instead.
- Convention hint `ambiguous-name`: `File.` or `Environment.` without `System.IO.` / `System.` in front. Inventor has types with these names, so iLogic reports `File` as ambiguous and resolves `Environment` to `Inventor.Environment`.
- Both come from rules that passed every hint and still failed to compile in Inventor; both can be turned off like the other hints.

## [1.11.0] - 2026-11-10

### Added

- `.vb` files are treated as iLogic rules: they open as **iLogic VB**, with its highlighting, snippets, indentation, convention hints and quick fixes. The new setting `ilogicFormatter.vbFilesAreILogic` (default on) turns this off for people who work on regular VB.NET projects; a single file can be switched back with the language picker, and that choice is respected until the file is opened again. `.vbs`, `.bas` and `.vba` files are never switched.
- `.ilogicformat.json`: a settings file for a folder of rules, read by the extension and by `ilogic-format`, so the editor and a CI check format the same way. It sets the formatting options, `disabledHints` and `allowCommentedCatch`, and wins over the VS Code settings. VS Code completes and validates the file. A file with a mistake in it is reported (once in the editor, with exit code 2 on the command line) and not used.
- `allowCommentedCatch` (setting, settings file and `--allow-commented-catch`): an empty `Catch` that holds a comment, for example one that says why the exception is ignored, is not reported.
- `ilogic-format`: `--disable-hint RULE` turns a convention hint off, `--config FILE` uses one settings file for every rule, and `--no-config` ignores settings files.
- Parameter hints: inside a call on a predefined iLogic object (`iProperties.Value(`, `iLogicVb.RunRule(`) the overloads are shown with the argument being typed.
- Completing a method of a predefined iLogic object adds its parentheses, puts the cursor between them and opens the parameter hints. Properties, and a name typed in front of parentheses that are already there, are inserted as before.
- The extension declares that it works in untrusted workspaces (it only reads and formats text) and, without the settings file, in virtual workspaces.
- `.vb` files are rules on the command line and in the settings file too: `ilogic-format` picks up `.vb` files in directories and gives them the convention hints of a rule, `--no-vb` turns that off, and `"vbFilesAreILogic": false` in a `.ilogicformat.json` opts a folder of regular VB.NET code out for the editor and the command line alike.

### Changed

- `ilogic-format` searches directories for `*.vb` files as well as `*.iLogicVb`, and `--lint` reports convention hints for them. A CI run over a folder that also holds regular VB.NET code will now see those files: add `--no-vb`, or a `.ilogicformat.json` with `"vbFilesAreILogic": false`. `--include-vb` is still accepted and now overrides such a settings file.
- `ilogicFormatter.formatVbFiles` now only concerns `.vb` files that are not treated as iLogic rules: with `vbFilesAreILogic` on, `.vb` files are always formatted.
- Repository only (not in the extension): seeded property tests format 400 generated rules and check what must hold for any input (formatting twice changes nothing, only whitespace changes with the normalizations off, no line is added or lost, nothing throws). The npm package for the command line tool is prepared but not published; see RELEASING.md.

## [1.10.2] - 2026-11-10

### Fixed

- `ilogic-format`: a file that is not UTF-8 (ANSI / Windows-1252, UTF-16) is reported as an error and left untouched, exit code 2. Previously it was decoded loosely, and `--write` saved every non-ASCII character (`Ø`, `°`, `±`, ...) as the replacement character, with exit code 0. `--stdin` refuses such input the same way.
- A LINQ query written over several lines (`From x In list` / `Where ...` / `Select x`) is one statement: its clauses are indented as continuation lines. Previously the `Select` line was taken for `Select Case`, which indented the rest of the file one level too deep and gave a false "Select Case is never closed" warning.
- `EndIf`, `EndWhile` and the other one-word closers end their block when `normalizeKeywords` is off too. Previously they only worked because keyword casing rewrote them first; with casing off the rest of the file was indented and "If is never closed" was reported.
- `While ... Wend` is a block: `Wend` closes the `While`.
- `Operator ... End Operator` and `Custom Event ... End Event` with its `AddHandler` / `RemoveHandler` / `RaiseEvent` accessors are indented, folded, checked for balance and given their full range in the outline. Ordinary `Event` declarations and `AddHandler` statements are unchanged.
- A line that ends in a member-access dot (`doc.`) or in `<` continues on the next line, which is now indented as a continuation.
- The "MsgBox" hint also finds a message box after `Then`, `Else` or a `:` (`If done Then MsgBox("Ready")`), not only at the start of a line.
- "Don't show this hint" works for a rule opened as a single file without a folder: it then saves to the user settings. Previously it tried to write workspace settings that do not exist and failed.
- **Format iLogic Rule** and Format Document replace only the lines that change, so the cursor and folded regions outside them stay where they are. Previously the whole document was replaced.
- The "Log the exception" quick fix indents the inserted line with the file's indentation settings instead of always four spaces.
- Formatting a file with a very long run of comment lines no longer slows down with the square of its length (20,000 comment lines: 620 ms before, 14 ms now).
- The "Option Strict" quick fix puts the missing options below a header comment and next to an Option statement that is already there, instead of always on the first line of the file. A doc comment (`'''`) stays attached to the code under it.
- Highlighting: a doubled quote inside a string (`"say ""hi"""`) is shown as one escape. It used to end the string and start a new one.
- Folding, the outline, block warnings and convention hints share one analysis of the document after each edit instead of each running their own.

### Added

- Highlighting for `REM` comments, the `#If` / `#Region` / `#Const` directives, hexadecimal, octal and binary numbers (`&HFF`, `&O17`, `&B1010`) and number type suffixes (`10L`, `2.5F`), and the expressions inside `$"...{...}"` strings. Curly quotes and apostrophes, which VB reads as string and comment marks, are highlighted as such.
- `{ }` and `[ ]` are bracket pairs in iLogic files: they are matched, auto-closed and can surround a selection, like `( )`.

### Changed

- A label on its own line (`retry:`) is placed one level to the left of the code it marks, as Visual Studio does, instead of at the level of that code.
- `.vb`, `.vbs`, `.bas` and `.vba` files use VS Code's own Visual Basic brackets, indentation and on-Enter rules again. The extension used to replace them with its iLogic rules for every Visual Basic file, also with `formatVbFiles` off. Formatting, folding, the outline and block warnings for `.vb` files are unchanged; `.iLogicVb` files keep the iLogic rules.
- Repository only (not in the extension): dependencies are locked in `bun.lock` (replacing `package-lock.json`) and installed with `--frozen-lockfile`; `@types/vscode` is pinned to the oldest supported VS Code (1.85) so a newer API cannot slip in; tests and scripts are type-checked (`bun run typecheck`); `extension.ts` has tests of its own.
- Repository only: the release workflow is split into a read-only build job and a publish job that alone holds the publishing rights and runs no repository code. Actions are pinned to a commit, and `ovsx` and `vsce` come from the lockfile.
- Repository only (not in the extension): the release workflow also publishes to the VS Code Marketplace by trusted publishing, so a version tag now updates all three places. RELEASING.md describes the setup.

## [1.10.1] - 2026-10-06

### Fixed

- The "Option Strict" quick fix no longer adds duplicate Option statements, which VB rejects. It now turns an existing `Option Strict Off` or `Option Explicit Off` into `On` where it stands, makes a bare `Option Strict` explicit, and inserts only the options that are missing. Comments, CRLF line endings, and look-alike text in comments or multiline strings are left alone.
- A property whose first accessor has a modifier (`Private Set`, `Friend Get`, ...) is recognised as a block property again. Previously it was taken for an auto-property, giving a false "End Property has no matching Property" warning and wrong indentation inside the property.
- Alternative `#If` / `#Else` branches each start from the same indentation. When every branch opened a block (for example two `Sub` signatures), the second branch and everything after it were indented one level too deep.
- `Next j, i` closes every listed loop. Previously it closed only the inner `For`, giving a false "For is not closed" warning and over-indenting the rest of the block.
- `ilogic-format --write`: a file that cannot be written (read-only, no permission) is reported per file, in the `--json` output too, and the run continues with the remaining files and exits with 2. Previously the CLI crashed with exit code 1, no JSON, and the remaining files unprocessed.
- Lockfiles are no longer packaged. The 1.10.0 GitHub release asset contained a `bun.lock` created by `bun install` on the CI runner (the Open VSX copy did not).

### Changed

- Marketplace listing: description, license, issue and homepage links, and the Linters and Snippets categories.

### Added

- Repository only (not in the extension): CI workflow (tests and packaging on every push), release workflow (on a version tag: GitHub release with the `.vsix`, Open VSX publishing by trusted publishing; the Marketplace is updated by uploading that `.vsix`), and RELEASING.md.

## [1.10.0] - 2026-10-03

### Added

- `ilogic-format` command-line tool, using the same formatter, block checks and convention hints as the extension: print a formatted rule, `--check` (list unformatted files, exit 1), `--write` (format in place, keeping CRLF line endings and the BOM), `--lint` (report problems, exit 1), `--stdin`, `--json`, and the formatting options as flags. Directories are searched for `*.iLogicVb` files (`--include-vb` adds `*.vb`). Exit code 2 for usage and file errors. Run with `bun src/cli.ts` or `node out/cli.js`; not included in the VS Code package.

## [1.9.0] - 2026-10-03

### Added

- iLogic convention hints for `.iLogicVb` files (source "iLogic conventions"):
  - **interpolation** (warning): `$"..."` strings, which iLogic does not support.
  - **empty-catch** (warning): a `Catch` with nothing in it, including the one-line `Try : ... : Catch : End Try` form. A comment does not count as handling.
  - **msgbox** (information): `MsgBox(...)` or `MessageBox.Show(...)` used as a statement, i.e. as a notification. Message boxes whose result is used (`If MessageBox.Show(...) = ...`) are decisions and are not flagged.
  - **option-strict** (information): no `Option Strict On` in the rule.
- Quick fixes: *Add Option Strict On and Option Explicit On*; *Log the exception* (turns an empty `Catch` on its own line into `Catch ex As Exception` with a `Logger.Error` line); and *Don't show "<rule>" hints in this workspace*.
- `ilogicFormatter.disabledHints` setting to turn individual hints off.

## [1.8.0] - 2026-10-03

### Added

- Completion for the predefined iLogic objects: their names while typing, and their members after a dot (`ThisDoc.`, `Logger.`, `iProperties.`, `Parameter.`, `SharedVariable.`, `GoExcel.`, ... 29 objects in all). Nothing is suggested inside strings or comments, or after a dot on other objects.
- Hover for those objects and members: a short description, the parameter types of each overload, and a link to the object's page in the Autodesk iLogic API reference.
- Highlighting for the predefined objects as written (`support.class`), but not after a dot (`oDoc.Component` stays plain).
- The object and member data comes from the Autodesk iLogic API reference (namespace `Autodesk.iLogic.Interfaces`); parameter names are shown only where the reference names them. `ThisApplication` and `ThisServer` (the Inventor Application) get hover and highlighting but no member list.

## [1.7.0] - 2026-10-03

### Added

- Snippets for `.iLogicVb` files that follow the iLogic coding conventions: `rule` (Option Strict/Explicit, `#Region "Main"`, the ThisApplication -> ThisServer fallback, a start log line), `app`, `sub` and `func` (with XML doc comments), `try` (Catch always logs), `log` (timestamp and document path), `guard` (null check), `region`, `iprop`, and `facearea` (surface area through face evaluators, since `SurfaceBody.Evaluator` fails under Option Strict On). Every snippet is already formatted, so formatting right after inserting one changes nothing.

## [1.6.0] - 2026-10-03

### Added

- Outline, breadcrumbs and Go to Symbol (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>O</kbd>): namespaces, classes, modules, structures, interfaces, enums, Subs, Functions, Properties, Events, Operators, Delegates and Declares, nested by containment. `Sub New` shows as a constructor, members of a type as methods.
- Folding built on the same block pairing as formatting: every block folds up to its closing line, `If`/`Else` and `Case` sections fold separately, a whole `Select Case` folds, and `#Region`, comment runs and `Imports` runs fold with their own kinds (so *Fold All Regions* / *Fold All Block Comments* work).

## [1.5.0] - 2026-10-03

### Added

- Indent as you type. Pressing Enter formats the line you just finished (indent and keyword casing, e.g. `end if` becomes `End If` at the right level) and starts the new line where the formatter would put the next statement, including inside `Select Case`. On by default for `.iLogicVb` files (`editor.formatOnType`); lines inside multi-line strings are left alone.
- Indentation rules for VS Code's own auto-indent, used where format on type is off (e.g. `.vb` files): block openers indent the next line, closers dedent as you type them. `Case` lines sit at the `Select` level until the file is formatted.
- Enter on a `'''` doc comment line continues the doc comment.

## [1.4.0] - 2026-10-03

### Added

- Warnings for unbalanced blocks, updated as you type: a closer without an opener (`End If` with no `If`), a closer that skips an open block (`End Sub` while an `If` is still open, reported at the `If`), `Else`/`ElseIf`/`Case`/`Catch`/`Finally` outside their block, and blocks never closed. `#If` directives are checked separately, and each `#If`/`#Else` branch is checked from the same starting state. Shown for the same files the formatter handles; turn off with `ilogicFormatter.warnUnbalancedBlocks`.
- `checkBlocks(text)` in the formatter module returns these problems with line numbers.

### Fixed

- Formatting settings are declared as language-overridable, so `"[ilogicvb]": { "ilogicFormatter.indentSize": 2 }` works and VS Code no longer logs a warning for every settings read.

## [1.3.1] - 2026-10-03

### Fixed

- Syntax highlighting covers every keyword the formatter cases. 67 were missing, including `MustInherit`, `Declare`, `Delegate`, `Event`, `ReDim`, `AddressOf`, `NameOf` and the `CShort`-family conversions. `Me`, `MyBase`, `MyClass` and `Global` are highlighted as language variables.

### Changed

- The grammar's keyword lists are generated from `src/keywords.ts` by `bun run grammar`, and a test fails when the committed grammar is out of date. `End If`-style pairs are highlighted word by word.

## [1.3.0] - 2026-10-03

### Changed

- `indentSize` and `useTabs` default to `null`, which follows the editor's Tab Size and Insert Spaces for the file (including per-language settings and indentation detection). Set them to a number or boolean to override. With VS Code's defaults this still gives 4 spaces.
- The extension activates when an iLogic or VB file is opened, instead of scanning the whole workspace for `*.iLogicVb` and `*.vb` files at startup.

### Fixed

- **iLogic: Format iLogic Rule** formats with this formatter. Before, it ran Format Document, which uses whichever formatter is the default for the file.
- `indentSize` and `maxBlankLines` have a minimum and maximum, and out-of-range values in settings.json are clamped (indent 1-16, blank lines 0-100).
- Formatting an unchanged CRLF file returns no edits.

## [1.2.3] - 2026-10-03

### Added

- Development setup: <kbd>F5</kbd> compiles and opens an Extension Development Host on `sample/` with other extensions disabled, and README has a checklist for the manual check. `.vscode/` and `sample/` are not packaged.

### Fixed

- Prime marks in code (`′` `″`) are no longer turned into `'` and `"`. A stray `5″` became `5"`, which opened a string that swallowed the rest of the file, so nothing after it was formatted. They are now left as written for the compiler to flag. Primes in strings and comments were already left alone.

## [1.2.2] - 2026-10-03

### Fixed

- A declaration with attributes on the same line (`<DebuggerStepThrough()> Public Sub X()`, `<A> <B> Public Property P`, `<Serializable> Public Class C`) opens its block. Before, the attributes hid the keyword, so the body was not indented and its `End Sub` closed the enclosing block. The colon in `<Assembly: ...>` is not read as a statement separator.

## [1.2.1] - 2026-10-03

### Fixed

- Lines with several `:`-separated statements are split, so `Try : x = 1 : Catch : End Try` and `Catch : End Try` no longer leave a `Try` block open, and `For ... : Next` and `Dim x = 1 : If y Then` are handled. Colons in named arguments (`a:=1`), date literals (`#12:00#`) and directives are not separators.
- An `If` whose `Then` is on a continuation line (`If a OrElse _` / `b Then Return x`) is classified on the whole statement, so a single-line `If` no longer opens a block.
- VBA-style `Set x = ...` no longer opens a property `Set` block. `Get` and `Set` open a block only as property accessors.
- Escaped identifiers (`[Property]`, `[Date]`) are no longer read as keywords, and their casing is left as written.
- The lookahead that decides whether a `Property` has a body now skips comment lines. Before, a comment starting with "get" made a property look like a block, and a comment block above `Get` made a block property look like an auto-property.
- Formatting an empty or all-blank document leaves it empty instead of adding a newline, matching Format Selection.

## [1.2.0] - 2026-10-03

### Added

- Continuation lines get one extra indent level: lines after an explicit ` _`, and implicit continuations after a comma, an open bracket, an operator (`&`, `+`, `=`, ...) or a logical keyword (`AndAlso`, `OrElse`, ...). A continued block header (e.g. `If a AndAlso` / `b Then`) indents its continuation one level past the body, as wrapped parameter lists already did.
- Multi-line lambdas (`Function(x)` / `Sub(s, e)` with the body on the next lines) indent their body, including lambdas passed as arguments (`list.ForEach(Sub(x)` ... `End Sub)`), lambdas after `AddHandler x,` and nested lambdas. No blank line is added after a lambda's `End Function` / `End Sub`.
- Keyword casing covers every reserved VB keyword (`Public`, `Private`, `Of`, `ReDim`, `Call`, `AddressOf`, `NameOf`, `CShort`, ...) plus the unreserved `Preserve`, `Async`, `Await`, `Iterator`, `Yield`, `Off`, `Ansi`, `Unicode`. Unreserved words that are often variable names (`Key`, `Text`, `From`, `Where`, ...) are left alone.

### Fixed

- A continuation line is never read as the start of a statement. `If(a, b, c)` on a continuation line no longer opens an `If` block, a LINQ `Select` no longer opens a `Select Case`, and a single-line `Sub(x) ...` lambda no longer opens a `Sub`. Each of these used to shift the rest of the file one level right.
- An attribute line ending in `_` (`<Serializable> _`) is followed by the real statement, which is classified and indented normally.
- Lines that can only start a statement (`End If`, `Next`, `Else`, `Dim`, `If ... Then`, `Return`, ...) reset a paren count left open by unbalanced code, so one bad line cannot shift the rest of the file.
- A comment-only line ends a pending `_` continuation, like a blank line does.

## [1.1.2] - 2026-10-03

### Fixed

- Member signatures inside an `Interface` (`Sub`, `Function`, `Property`) no longer open a block. Before, every member indented the next line further, and everything after the interface drifted right. Nested types inside an interface are still indented.
- `MustOverride` members no longer open a block that never closes.
- `MustInherit`, `NotInheritable`, `Overloads`, `WriteOnly`, `Default`, `Widening` and `Narrowing` are recognised as modifiers, so `MustInherit Class`, `Friend NotInheritable Class`, `WriteOnly Property` and the like indent their body.

## [1.1.1] - 2026-10-03

### Fixed

- Format Selection and format on paste keep the surrounding indentation. Before, the selection was formatted as if it were a whole file, so lines inside a `Sub` went back to column 0, and a stray newline was added when the selection ended mid-line. The selected lines are now formatted with the block and blank-line state of the whole document, and lines outside the selection never change.

## [1.1.0] - 2026-10-03

### Added

- Line tokenizer (`src/tokenizer.ts`) that splits each line into code, string and comment tokens. Every formatter rule now reads these tokens instead of running its own quote scanner.
- Support for interpolated strings (`$"..."`, including holes with nested strings), VB 14 multi-line strings, and `REM` comments.
- Curly and fullwidth quotes (`“ ” ＂`, `‘ ’ ＇`) are recognised as string delimiters and comment markers, matching the VB compiler.
- `ilogicFormatter.formatVbFiles` setting (default `true`) to stop formatting `.vb` files.
- Golden-file test suite under `test/fixtures` (run with `bun test`), including todo fixtures for known indentation bugs.

### Fixed

- Unicode normalization no longer changes string literals. `"Pipe 1/2″"` used to become `"Pipe 1/2""`, a compile error, and `m²` became `m^2`.
- An `If` whose condition contains a string with the word "then" (e.g. `If s = "then what" Then`) is no longer read as a single-line `If`.
- Keyword casing no longer changes strings inside interpolated-string holes. `$"{d("date")}"` used to become `$"{d("Date")}"`, which changed the dictionary key.
- Lines inside a multi-line string are no longer trimmed, re-indented or collapsed as blank lines.
- `REM` comment text is no longer keyword-cased.

### Changed

- Unicode normalization no longer changes comment text, because comments cannot cause compile errors. Comment markers (`‘`) are still converted to `'`.

## [1.0.0] - 2026-05-15

### Added

- Initial release: indentation, keyword casing, blank-line normalization, comment spacing, Unicode lookalike replacement, and a TextMate grammar for `.iLogicVb` files.
