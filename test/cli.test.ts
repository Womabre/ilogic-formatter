import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

const dir = mkdtempSync(join(tmpdir(), "ilogic-format-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const cli = join(import.meta.dir, "..", "src", "cli.ts");
function run(args: string[], stdin?: string) {
    const p = Bun.spawnSync(["bun", cli, ...args], { stdin: stdin === undefined ? undefined : Buffer.from(stdin) });
    return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}
function file(name: string, content: string) {
    const path = join(dir, name);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content);
    return path;
}

const messy = "sub main()\nif x then\ny = 1\nend if\nend sub\n";
const clean = "Sub main()\n    If x Then\n        y = 1\n    End If\nEnd Sub\n";

describe("ilogic-format", () => {
    test("prints a formatted file", () => {
        expect(run([file("a.iLogicVb", messy)])).toEqual({ code: 0, out: clean, err: "" });
    });

    test("--check lists unformatted files and exits 1; 0 when clean", () => {
        const bad = file("check/bad.iLogicVb", messy);
        file("check/good.iLogicVb", clean);
        const r = run(["--check", join(dir, "check")]);
        expect(r.code).toBe(1);
        expect(r.out).toBe(`not formatted: ${bad}\n`);
        expect(run(["--check", join(dir, "check", "good.iLogicVb")]).code).toBe(0);
    });

    test("--write keeps CRLF line endings and the BOM", () => {
        const path = file("crlf.iLogicVb", "﻿" + messy.replace(/\n/g, "\r\n"));
        expect(run(["--write", path]).code).toBe(0);
        expect(readFileSync(path, "utf8")).toBe("﻿" + clean.replace(/\n/g, "\r\n"));
        expect(run(["--check", path]).code).toBe(0); // and it is now stable
    });

    test("stdin and --lint read a CRLF rule with a BOM as it is written", () => {
        const rule = "\uFEFF" + "Option Strict On\nsub main()\nend sub\n".replace(/\n/g, "\r\n");
        expect(run(["--stdin"], rule)).toEqual({ code: 0, out: "\uFEFF" + "Option Strict On\r\nSub main()\r\nEnd Sub\r\n", err: "" });
        // The mark is not code in front of Option: no "Option Strict On is not set", no unmatched End Sub
        expect(run(["--lint", file("bom-lint.iLogicVb", rule)])).toEqual({ code: 0, out: "", err: "" });
        expect(JSON.parse(run(["--stdin", "--json", "--lint"], rule).out)).toEqual(
            { formatted: "\uFEFF" + "Option Strict On\r\nSub main()\r\nEnd Sub\r\n", findings: [] });
    });

    test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("write errors produce JSON, exit 2 and do not skip later files", () => {
        const bad = file("write-error/a.iLogicVb", messy);
        const good = file("write-error/b.iLogicVb", messy);
        chmodSync(bad, 0o444);
        try {
            const r = run(["--write", "--json", bad, good]);
            expect(r.code).toBe(2);
            expect(r.err).toBe("");
            const output = JSON.parse(r.out);
            expect(output.results[0]).toMatchObject({ path: bad, error: expect.stringContaining("EACCES") });
            expect(output.results[0].written).toBeUndefined();
            expect(output.results[1]).toEqual({ path: good, written: true });
            expect(output.summary).toMatchObject({ files: 2, written: 1, errors: 1 });
            expect(readFileSync(bad, "utf8")).toBe(messy);
            expect(readFileSync(good, "utf8")).toBe(clean);

            writeFileSync(good, messy);
            const plain = run(["--write", bad, good]);
            expect(plain.code).toBe(2);
            expect(plain.err).toContain(`ilogic-format: ${bad}:`);
            expect(plain.out).toBe(`formatted: ${good}\n`);
            expect(readFileSync(good, "utf8")).toBe(clean);
        } finally {
            chmodSync(bad, 0o644);
        }
    });

    test("files that are not UTF-8 are reported and left byte for byte as they were", () => {
        const ansi = join(dir, "enc", "ansi.iLogicVb");
        const utf16 = join(dir, "enc", "utf16.iLogicVb");
        mkdirSync(join(dir, "enc"), { recursive: true });
        // Windows-1252: "Ø 20 mm °" inside a string
        const ansiBytes = Buffer.concat([Buffer.from("sub main()\r\nx = \""), Buffer.from([0xd8, 0x20, 0xb0]), Buffer.from("\"\r\nend sub\r\n")]);
        const utf16Bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("sub main()\r\nend sub\r\n", "utf16le")]);
        writeFileSync(ansi, ansiBytes);
        writeFileSync(utf16, utf16Bytes);
        const good = file("enc/z.iLogicVb", messy);

        const r = run(["--write", "--json", ansi, utf16, good]);
        expect(r.code).toBe(2);
        const output = JSON.parse(r.out);
        expect(output.results[0]).toEqual({ path: ansi, error: expect.stringContaining("not valid UTF-8") });
        expect(output.results[1]).toEqual({ path: utf16, error: expect.stringContaining("UTF-16") });
        expect(output.results[2]).toEqual({ path: good, written: true });
        expect(readFileSync(ansi).equals(ansiBytes)).toBe(true);
        expect(readFileSync(utf16).equals(utf16Bytes)).toBe(true);

        const check = run(["--check", ansi]);
        expect(check.code).toBe(2);
        expect(check.err).toContain("not valid UTF-8");
    });

    test("UTF-8 text beyond ASCII survives --write", () => {
        const path = file("utf8.iLogicVb", 'sub main()\nx = "Ø 20 mm °"\nend sub\n');
        expect(run(["--write", path]).code).toBe(0);
        expect(readFileSync(path, "utf8")).toBe('Sub main()\n    x = "Ø 20 mm °"\nEnd Sub\n');
    });

    test("a .ilogicformat.json applies to the rules under it; the command line wins; --no-config ignores it", () => {
        file("cfg/.ilogicformat.json", JSON.stringify({ indentSize: 2, disabledHints: ["option-strict"] }));
        const rule = file("cfg/deep/rule.iLogicVb", messy);
        const two = clean.replace(/    /g, "  ");
        expect(run([rule]).out).toBe(two);
        expect(run(["--indent-size", "8", rule]).out).toBe(clean.replace(/    /g, "        "));
        expect(run(["--no-config", rule]).out).toBe(clean);
        expect(run(["--lint", rule])).toEqual({ code: 0, out: "", err: "" });
        expect(run(["--lint", "--no-config", rule]).out).toContain("[option-strict]");
        const other = file("other.ilogicformat.json", JSON.stringify({ useTabs: true }));
        expect(run(["--config", other, rule]).out).toBe(clean.replace(/    /g, "\t"));
    });

    test("a settings file that cannot be used stops that rule with exit 2 and says why", () => {
        file("badcfg/.ilogicformat.json", '{"indentSize": "wide"}');
        const rule = file("badcfg/rule.iLogicVb", messy);
        const r = run(["--write", rule]);
        expect(r.code).toBe(2);
        expect(r.err).toContain('"indentSize" must be a whole number from 1 to 16');
        expect(readFileSync(rule, "utf8")).toBe(messy);
    });

    test("--disable-hint and --allow-commented-catch", () => {
        const rule = file("hints.iLogicVb", "Option Strict On\nTry\nx()\nCatch\n' optional\nEnd Try\nMsgBox(1)\n");
        expect(run(["--lint", "--no-config", rule]).out).toContain("[empty-catch]");
        const quiet = run(["--lint", "--no-config", "--allow-commented-catch", "--disable-hint", "msgbox", rule]);
        expect(quiet).toEqual({ code: 0, out: "", err: "" });
        expect(run(["--lint", "--disable-hint", "nope", rule]).code).toBe(2);
    });

    test("--lint reports block problems and hints, exit 1", () => {
        const path = file("lint.iLogicVb", "Sub Main()\nEnd If\nEnd Sub\n");
        const r = run(["--lint", path]);
        expect(r.code).toBe(1);
        expect(r.out).toContain(`${path}:2: warning [blocks] End If has no matching If`);
        expect(r.out).toContain(`${path}:1: information [option-strict]`);
    });

    test("directories pick up .iLogicVb and .vb rules, but no other files; --no-vb leaves .vb out", () => {
        file("tree/sub/one.iLogicVb", clean);
        file("tree/two.vb", messy);
        file("tree/notes.txt", messy);
        file("tree/script.vbs", messy);
        const tree = join(dir, "tree");
        expect(JSON.parse(run(["--check", "--json", tree]).out).summary).toMatchObject({ files: 2, notFormatted: 1 });
        expect(JSON.parse(run(["--check", "--json", "--no-vb", tree]).out).summary).toMatchObject({ files: 1, notFormatted: 0 });
    });

    test(".vb files get the convention hints of a rule, unless --no-vb or the settings file says they are not rules", () => {
        const rule = file("vbrules/rule.vb", "Sub Main()\nMsgBox(1)\nEnd Sub\n");
        expect(run(["--lint", rule]).out).toContain("[msgbox]");
        expect(run(["--lint", "--no-vb", rule])).toEqual({ code: 0, out: "", err: "" }); // still checked for blocks, no hints

        // A folder of regular VB.NET code opts out for the editor and the command line alike
        file("dotnet/.ilogicformat.json", JSON.stringify({ vbFilesAreILogic: false }));
        const code = file("dotnet/Program.vb", "Sub Main()\nMsgBox(1)\nEnd Sub\n");
        file("dotnet/rule.iLogicVb", clean);
        expect(JSON.parse(run(["--check", "--json", join(dir, "dotnet")]).out).results.map((r: { path: string }) => r.path)).toEqual([join(dir, "dotnet", "rule.iLogicVb")]);
        expect(run(["--lint", code])).toEqual({ code: 0, out: "", err: "" });
        expect(run(["--lint", "--include-vb", code]).out).toContain("[msgbox]");
        expect(JSON.parse(run(["--check", "--json", "--include-vb", join(dir, "dotnet")]).out).summary.files).toBe(2);
    });

    test("--stdin and formatting options", () => {
        expect(run(["--stdin", "--indent-size", "2"], messy).out).toBe(clean.replace(/    /g, "  "));
    });

    test("usage errors exit 2", () => {
        expect(run([]).code).toBe(2);
        expect(run(["--bogus", "x"]).code).toBe(2);
        expect(run(["--indent-size", "0", "x"]).code).toBe(2);
        // A flag holds what its setting may hold in a settings file
        const tooWide = run(["--indent-size", "17", "x"]);
        expect([tooWide.code, tooWide.err]).toEqual([2, "ilogic-format: --indent-size must be a whole number from 1 to 16\n"]);
        expect(run(["--max-blank-lines", "101", "x"]).err).toContain("--max-blank-lines must be a whole number from 0 to 100");
        expect(run(["--max-blank-lines", "x"]).err).toContain("--max-blank-lines must be a whole number from 0 to 100");
        expect(run(["--indent-size"]).code).toBe(2);
        expect(run([join(dir, "missing.iLogicVb")]).code).toBe(2);
        expect(run(["--help"]).out).toContain("Exit codes");
    });

    test("--version matches package.json", () => {
        const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8"));
        expect(run(["--version"]).out.trim()).toBe(pkg.version);
    });
});
