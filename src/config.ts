// .ilogicformat.json: one place for the formatting and hint choices of a folder
// of rules, read by both the extension and ilogic-format, so the editor and a
// CI check cannot disagree. The file is looked up from the rule's folder
// upwards; the nearest one wins. Every key is optional. resolveSettings
// combines it with the editor's settings or command-line flags into the rule
// settings, by one rule for both.

import { readFileSync, statSync } from "fs";
import { dirname, join } from "path";
import { DEFAULT_OPTIONS, FormatOptions } from "./formatter";
import { LINT_RULES, LintRule } from "./lint";

export const CONFIG_FILE = ".ilogicformat.json";

/**
 * One source of rule settings, in the settings file's own flat shape: the
 * settings file itself, the editor's settings, or command-line flags. Every
 * key is optional; an unset key leaves the choice to a less specific layer.
 */
export interface SettingsLayer extends FormatOptions {
    disabledHints?: LintRule[];
    allowCommentedCatch?: boolean;
    /** .vb files are iLogic rules (the default); false leaves them to regular VB.NET tooling */
    vbFilesAreILogic?: boolean;
}

export class ConfigError extends Error {}

/** What a setting may hold: true or false, a whole number in a range, or a list of hint names. */
type Kind = "boolean" | "hints" | { readonly min: number; readonly max: number };

/** Every setting a layer may hold, with what it may hold. schemas/ilogicformat.schema.json lists the same keys. */
export const CONFIG_KEYS: Record<keyof SettingsLayer, Kind> = {
    indentSize: { min: 1, max: 16 },
    useTabs: "boolean",
    maxBlankLines: { min: 0, max: 100 },
    blankLineAfterBlock: "boolean",
    normalizeKeywords: "boolean",
    normalizeComments: "boolean",
    normalizeUnicode: "boolean",
    allowCommentedCatch: "boolean",
    vbFilesAreILogic: "boolean",
    disabledHints: "hints",
};

/** A value a settings layer cannot hold. */
export interface SettingProblem {
    readonly key: string;
    /** What the value must be ("must be a whole number from 1 to 16"), or the known settings for a key that is not one. */
    readonly message: string;
    /** False when `key` is not a setting at all. */
    readonly known: boolean;
}

const isHint = (rule: unknown): rule is LintRule => (LINT_RULES as readonly unknown[]).includes(rule);

/** The value to keep for a setting, or what is wrong with it. */
function checkValue(kind: Kind, value: unknown, repair: boolean): { value: unknown } | { problem: string } {
    if (kind === "boolean") return typeof value === "boolean" ? { value } : { problem: "must be true or false" };
    if (kind === "hints") {
        if (Array.isArray(value) && value.every(isHint)) return { value };
        if (repair && Array.isArray(value)) return { value: value.filter(isHint) };
        return { problem: `must be a list of: ${LINT_RULES.join(", ")}` };
    }
    const { min, max } = kind;
    if (typeof value === "number" && Number.isInteger(value) && value >= min && value <= max) return { value };
    if (repair && typeof value === "number" && Number.isFinite(value)) return { value: Math.min(max, Math.max(min, Math.floor(value))) };
    return { problem: `must be a whole number from ${min} to ${max}` };
}

/**
 * Checks the values one source holds (the settings file, the editor's
 * settings, command-line flags) and returns them as a settings layer, with
 * every value that cannot be used left out of the layer and listed as a
 * problem. What to do about a problem is the caller's choice: refuse the
 * file, name the flag, or go on without that value. An `undefined` value is
 * an unset key.
 *
 * With `invalid` "repair", a value that has a nearest usable one is brought
 * to it instead of being reported: a number is rounded down and moved into
 * its range, and unknown names are dropped from a list of hints.
 */
export function settingsLayer(values: Readonly<Record<string, unknown>>, invalid: "reject" | "repair" = "reject"): { layer: SettingsLayer; problems: SettingProblem[] } {
    const layer: Record<string, unknown> = {};
    const problems: SettingProblem[] = [];
    for (const [key, value] of Object.entries(values)) {
        if (value === undefined) continue;
        if (!Object.prototype.hasOwnProperty.call(CONFIG_KEYS, key)) {
            problems.push({ key, message: `(known: ${Object.keys(CONFIG_KEYS).join(", ")})`, known: false });
            continue;
        }
        const checked = checkValue(CONFIG_KEYS[key as keyof SettingsLayer], value, invalid === "repair");
        if ("problem" in checked) problems.push({ key, message: checked.problem, known: true });
        else layer[key] = checked.value;
    }
    return { layer: layer as SettingsLayer, problems };
}

/** Parses and checks the text of a config file. `path` is only used in messages. */
export function parseConfig(text: string, path: string): SettingsLayer {
    let data: unknown;
    try {
        data = JSON.parse(text.replace(/^\uFEFF/, ""));
    } catch (e) {
        throw new ConfigError(`${path}: not valid JSON (${(e as Error).message})`);
    }
    if (typeof data !== "object" || data === null || Array.isArray(data)) throw new ConfigError(`${path}: must be a JSON object`);
    const { $schema: _schema, ...values } = data as Record<string, unknown>;
    const { layer, problems } = settingsLayer(values);
    const [problem] = problems;
    if (problem) throw new ConfigError(`${path}: ${problem.known ? "" : "unknown setting "}"${problem.key}" ${problem.message}`);
    return layer;
}

/** The nearest config file at or above `dir`, or null. */
export function findConfigFile(dir: string): string | null {
    for (let current = dir; ; current = dirname(current)) {
        const candidate = join(current, CONFIG_FILE);
        try {
            if (statSync(candidate).isFile()) return candidate;
        } catch {
            // not here: look one folder up
        }
        if (dirname(current) === current) return null;
    }
}

// Parsed files by path, reused until the file changes on disk
const cache = new Map<string, { mtimeMs: number; size: number; config: SettingsLayer }>();

/** Reads a config file. Throws ConfigError when it cannot be read or is not valid. */
export function readConfigFile(path: string): SettingsLayer {
    let stat: { mtimeMs: number; size: number };
    try {
        stat = statSync(path);
    } catch (e) {
        throw new ConfigError(`${path}: ${(e as Error).message}`);
    }
    const cached = cache.get(path);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.config;
    const config = parseConfig(readFileSync(path, "utf8"), path);
    cache.set(path, { mtimeMs: stat.mtimeMs, size: stat.size, config });
    return config;
}

/**
 * The config that applies to a rule in `dir`: the nearest .ilogicformat.json at
 * or above it, or an empty config when there is none.
 */
export function configFor(dir: string): { path: string | null; config: SettingsLayer } {
    const path = findConfigFile(dir);
    return path ? { path, config: readConfigFile(path) } : { path: null, config: {} };
}

/** The formatting and hint choices that apply to one rule. */
export interface RuleSettings {
    readonly format: Required<FormatOptions>;
    readonly hints: {
        readonly disabled: readonly LintRule[];
        /** A Catch that holds only a comment (saying why nothing is done) is not reported as empty. */
        readonly allowCommentedCatch: boolean;
    };
    /** .vb files are iLogic rules */
    readonly vbFilesAreILogic: boolean;
}

/**
 * The rule settings from `layers`, least specific first (editor settings, then
 * the settings file; or the settings file, then command-line flags). For each
 * choice the most specific layer that sets it wins; disabled hints from every
 * layer add up. A layer that leaves a key unset (undefined or null) never
 * overrides one that sets it. Each source checks its values with settingsLayer first.
 */
export function resolveSettings(...layers: readonly (SettingsLayer | undefined)[]): RuleSettings {
    const pick = <K extends keyof SettingsLayer>(key: K, fallback: NonNullable<SettingsLayer[K]>): NonNullable<SettingsLayer[K]> => {
        let value = fallback;
        for (const layer of layers) {
            const v = layer?.[key];
            if (v !== undefined && v !== null) value = v as NonNullable<SettingsLayer[K]>;
        }
        return value;
    };
    const format = Object.fromEntries(
        (Object.keys(DEFAULT_OPTIONS) as (keyof FormatOptions)[]).map((key) => [key, pick(key, DEFAULT_OPTIONS[key])])
    ) as Required<FormatOptions>;
    return {
        format,
        hints: {
            disabled: [...new Set(layers.flatMap((layer) => layer?.disabledHints ?? []))],
            allowCommentedCatch: pick("allowCommentedCatch", false),
        },
        vbFilesAreILogic: pick("vbFilesAreILogic", true),
    };
}

/**
 * Whether a file is an iLogic rule: every .iLogicVb file, and a .vb file
 * unless its settings say .vb files are regular VB.NET. `null` is text from
 * standard input, which is always taken for a rule.
 */
export function isRuleFile(path: string | null, settings: RuleSettings): boolean {
    if (path === null) return true;
    return /\.ilogicvb$/i.test(path) || (/\.vb$/i.test(path) && settings.vbFilesAreILogic);
}
