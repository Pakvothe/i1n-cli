import fs from "node:fs";
import path from "node:path";
import type { I1nParser, Language, ParseResult, ParseWarning, Wording } from "../shared/types.js";
import {
  flattenObject,
  unflattenObject,
  safePathSegment,
  listWarnings,
  keepUntranslated,
  localeFolders,
  rewritableFolder,
} from "./utils.js";

const LOCALE_PATTERN = /^[a-z]{2}([_-][a-zA-Z]{2,4})?$/;

/** A string in either quotes, a bare key, or a trailing comma. */
const TOKEN =
  /("[^"\\\r\n]*(?:\\[\s\S][^"\\\r\n]*)*"|'[^'\\\r\n]*(?:\\[\s\S][^'\\\r\n]*)*')|(\w+)(?=\s*:)|,(?=\s*[\]}])/g;

const ESCAPE = /\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|(\r\n|[\s\S]))/g;
const CONTROL: Record<string, string> = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "0": "\0" };

/** The text of a JS string literal, rewritten as a JSON string. */
function toJsonString(literal: string): string {
  const text = literal.slice(1, -1).replace(ESCAPE, (match, brace, u, x, char: string) => {
    const hex = brace ?? u ?? x;
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    // A malformed \u or \x, or an octal escape: not valid in a module
    if (/^[ux1-9]$/.test(char)) throw new SyntaxError(`Invalid escape ${match}`);
    // A backslash at the end of a line continues the string
    if (/^(\r\n|[\n\r\u2028\u2029])$/.test(char)) return "";
    return CONTROL[char] ?? char;
  });
  return JSON.stringify(text);
}

/**
 * Reads an object literal of plain data as JSON, without running the file.
 * Strings are taken whole, so nothing inside them is mistaken for syntax.
 */
function parseObjectLiteral(source: string): Record<string, unknown> | null {
  const cleaned = source
    .replace(/as\s+const\s*;?\s*$/, "")
    .trim();

  if (!cleaned.startsWith("{") || !cleaned.endsWith("}")) return null;

  try {
    const jsonCompatible = cleaned.replace(TOKEN, (_token, literal?: string, key?: string) => {
      if (literal) return toJsonString(literal);
      return key ? `"${key}"` : "";
    });

    return JSON.parse(jsonCompatible);
  } catch {
    return null;
  }
}

const EXPORT = /export\s+default\s+(\{[\s\S]*\})\s*(?:as\s+const)?\s*;?\s*$/;

/** What the file has now, to keep what isn't translated. Nothing if it can't be read. */
function readExport(filePath: string): unknown {
  if (!fs.existsSync(filePath)) return undefined;
  const match = fs.readFileSync(filePath, "utf-8").match(EXPORT);
  return match ? parseObjectLiteral(match[1]) : undefined;
}

const LEADING_COMMENTS = /^(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/;

/**
 * A rewrite keeps the exported data and nothing else, so: no code around the
 * export, data that can be read, and no `.js` file that already holds the texts.
 */
function canRewrite(filePath: string): boolean {
  if (fs.existsSync(filePath.replace(/\.ts$/, ".js"))) return false;
  if (!fs.existsSync(filePath)) return true;
  const code = fs.readFileSync(filePath, "utf-8").replace(LEADING_COMMENTS, "");
  return /^export\s+default\s*\{/.test(code) && !!readExport(filePath);
}

export const typescriptParser: I1nParser = {
  extensions: [".ts", ".js"],

  read(localesDir: string, _sourceLocale: string): ParseResult {
    const fullDir = path.resolve(localesDir);
    const warnings: ParseWarning[] = [];

    if (!fs.existsSync(fullDir)) return { wordings: [], warnings };

    const entries = fs.readdirSync(fullDir, { withFileTypes: true });
    const localeDirs = entries.filter(
      (e) => e.isDirectory() && LOCALE_PATTERN.test(e.name),
    );

    if (localeDirs.length === 0) return { wordings: [], warnings };

    const wordingMap = new Map<string, Wording>();

    for (const localeDir of localeDirs) {
      const lang = localeDir.name;
      const langPath = path.join(fullDir, lang);
      const files = fs
        .readdirSync(langPath)
        .filter((f) => f.endsWith(".ts") || f.endsWith(".js"));

      for (const file of files) {
        const namespace = file.replace(/\.(ts|js)$/, "");
        if (!namespace) continue;

        const filePath = path.join(langPath, file);

        let content: string;
        try {
          content = fs.readFileSync(filePath, "utf-8");
        } catch (err) {
          warnings.push({
            file: filePath,
            message: `Failed to read file: ${err instanceof Error ? err.message : "unknown error"}`,
          });
          continue;
        }

        const exportMatch = content.match(EXPORT);
        if (!exportMatch) {
          warnings.push({ file: filePath, message: "No default export object found" });
          continue;
        }

        const parsed = parseObjectLiteral(exportMatch[1]);
        if (!parsed) {
          warnings.push({ file: filePath, message: "Could not parse the exported object literal" });
          continue;
        }

        warnings.push(...listWarnings(filePath, parsed));
        const flat = flattenObject(parsed);

        for (const [key, value] of Object.entries(flat)) {
          if (!key) continue;
          const mapKey = `${namespace}::${key}`;
          const existing = wordingMap.get(mapKey);

          if (existing) {
            existing.value_json[lang] = value;
          } else {
            wordingMap.set(mapKey, {
              key,
              namespace,
              value_json: { [lang]: value },
            });
          }
        }
      }
    }

    return { wordings: Array.from(wordingMap.values()), warnings };
  },

  write(localesDir: string, wordings: Wording[], languages: Language[]): string[] {
    const fullDir = path.resolve(localesDir);

    const grouped = new Map<string, Map<string, Record<string, string>>>();

    for (const wording of wordings) {
      for (const lang of languages) {
        const value = wording.value_json[lang.code];
        if (value === undefined) continue;

        if (!grouped.has(lang.code)) {
          grouped.set(lang.code, new Map());
        }
        const langMap = grouped.get(lang.code)!;

        if (!langMap.has(wording.namespace)) {
          langMap.set(wording.namespace, {});
        }
        langMap.get(wording.namespace)![wording.key] = value;
      }
    }

    const folders = localeFolders(fullDir);
    const notices: string[] = [];
    for (const [lang, namespaces] of grouped) {
      const files = [...namespaces.keys()].map((ns) => `${safePathSegment(ns)}.ts`);
      const folder = rewritableFolder(fullDir, lang, folders, files, canRewrite, notices);
      const langDir = path.join(fullDir, safePathSegment(folder));
      fs.mkdirSync(langDir, { recursive: true });

      for (const [namespace, flat] of namespaces) {
        const filePath = path.join(langDir, `${safePathSegment(namespace)}.ts`);
        const json = JSON.stringify(keepUntranslated(readExport(filePath), unflattenObject(flat)), null, 2);
        fs.writeFileSync(filePath, `export default ${json} as const;\n`, "utf-8");
      }
    }
    return notices;
  },
};
