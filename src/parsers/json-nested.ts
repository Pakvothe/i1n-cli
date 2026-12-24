import fs from "node:fs";
import path from "node:path";
import type {
  I1nParser,
  Language,
  ParseResult,
  ParseWarning,
  Wording,
} from "../shared/types.js";
import {
  flattenObject,
  unflattenObject,
  safePathSegment,
  listWarnings,
  keepUntranslated,
  prefixedTwins,
  localeFolders,
  rewritableFolder,
  isObject,
} from "./utils.js";
import { readSingleFiles, singleFileLocales, writeSingleFiles } from "./single-file.js";

const LOCALE_PATTERN = /^[a-z]{2}([_-][a-zA-Z]{2,4})?$/;

/** What the file has now, to keep what isn't translated. Nothing if it can't be read. */
function readJson(filePath: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf-8"));
  } catch {
    return undefined;
  }
}

/** Lists and nulls are kept by a rewrite; a file that isn't an object isn't. */
const canRewrite = (filePath: string): boolean => !fs.existsSync(filePath) || isObject(readJson(filePath));

export const jsonNestedParser: I1nParser = {
  extensions: [".json"],

  read(localesDir: string, sourceLocale: string): ParseResult {
    const fullDir = path.resolve(localesDir);
    const warnings: ParseWarning[] = [];

    if (!fs.existsSync(fullDir)) return { wordings: [], warnings };

    const entries = fs.readdirSync(fullDir, { withFileTypes: true });
    const localeDirs = entries.filter(
      (e) => e.isDirectory() && LOCALE_PATTERN.test(e.name),
    );

    if (localeDirs.length === 0) return readSingleFiles(fullDir, singleFileLocales(fullDir));

    const parsed: { lang: string; namespace: string; flat: Record<string, string> }[] = [];
    // Across languages: one with both "ok" and "<file>.ok" makes them two keys
    const twins = new Map<string, Set<string>>();

    for (const localeDir of localeDirs) {
      const lang = localeDir.name;
      const langPath = path.join(fullDir, lang);
      const files = fs.readdirSync(langPath).filter((f) => f.endsWith(".json"));

      for (const file of files) {
        const namespace = file.replace(".json", "");
        if (!namespace) continue;

        const filePath = path.join(langPath, file);

        let content: Record<string, unknown>;
        try {
          content = JSON.parse(fs.readFileSync(filePath, "utf-8"));
        } catch (err) {
          warnings.push({
            file: filePath,
            message: `Failed to parse JSON: ${err instanceof Error ? err.message : "unknown error"}`,
          });
          continue;
        }

        if (!content || typeof content !== "object" || Array.isArray(content)) {
          warnings.push({
            file: filePath,
            message: "Expected a JSON object but found a different type",
          });
          continue;
        }

        warnings.push(...listWarnings(filePath, content));
        const flat = flattenObject(content);
        parsed.push({ lang, namespace, flat });
        const found = prefixedTwins(namespace, Object.keys(flat));
        if (found.size > 0) twins.set(namespace, new Set([...(twins.get(namespace) ?? []), ...found]));
      }
    }

    const wordingMap = new Map<string, Wording>();

    for (const { lang, namespace, flat } of parsed) {
      for (let [key, value] of Object.entries(flat)) {
        if (!key) continue;

        // Strip redundant root namespace if it matches the filename
        if (key.startsWith(`${namespace}.`) && !twins.get(namespace)?.has(key)) {
          key = key.slice(namespace.length + 1);
        }

        const mapKey = `${namespace}::${key}`;
        const existing = wordingMap.get(mapKey);

        if (existing) {
          existing.value_json[lang] = value;
        } else {
          wordingMap.set(mapKey, { key, namespace, value_json: { [lang]: value } });
        }
      }
    }

    return { wordings: Array.from(wordingMap.values()), warnings };
  },

  write(localesDir: string, wordings: Wording[], languages: Language[]): string[] {
    const fullDir = path.resolve(localesDir);

    if (singleFileLocales(fullDir).length > 0) {
      writeSingleFiles(fullDir, wordings, languages);
      return [];
    }

    const grouped = new Map<string, Map<string, Record<string, string>>>();

    const keys = new Map<string, string[]>();
    for (const { namespace, key } of wordings) {
      if (!keys.has(namespace)) keys.set(namespace, []);
      keys.get(namespace)!.push(key);
    }
    const twins = new Map([...keys].map(([ns, list]) => [ns, prefixedTwins(ns, list)]));

    for (const wording of wordings) {
      for (const lang of languages) {
        const value = wording.value_json[lang.code];
        if (value === undefined) continue;

        if (!grouped.has(lang.code)) {
          grouped.set(lang.code, new Map());
        }
        const langMap = grouped.get(lang.code)!;

        // Strip redundant namespace: if key is "auth.login" and namespace is "auth", use "login"
        const cleanKey =
          wording.key.startsWith(`${wording.namespace}.`) && !twins.get(wording.namespace)!.has(wording.key)
            ? wording.key.slice(wording.namespace.length + 1)
            : wording.key;

        if (!langMap.has(wording.namespace)) {
          langMap.set(wording.namespace, {});
        }
        langMap.get(wording.namespace)![cleanKey] = value;
      }
    }

    const folders = localeFolders(fullDir);
    const notices: string[] = [];
    for (const [lang, namespaces] of grouped) {
      const files = [...namespaces.keys()].map((ns) => `${safePathSegment(ns)}.json`);
      const folder = rewritableFolder(fullDir, lang, folders, files, canRewrite, notices);
      const langDir = path.join(fullDir, safePathSegment(folder));
      fs.mkdirSync(langDir, { recursive: true });

      for (const [namespace, flat] of namespaces) {
        const filePath = path.join(
          langDir,
          `${safePathSegment(namespace)}.json`,
        );
        const nested = keepUntranslated(readJson(filePath), unflattenObject(flat));
        fs.writeFileSync(
          filePath,
          JSON.stringify(nested, null, 2) + "\n",
          "utf-8",
        );
      }
    }
    return notices;
  },
};
