/**
 * One JSON file per locale (`messages/en.json`), the layout next-intl and
 * vue-i18n start with. The nested JSON parser falls back to it when the
 * directory has no locale subdirectories.
 *
 * Each top-level object is a namespace. Everything else at the root goes under
 * ROOT_NAMESPACE, and so does an object with that same name, keeping it in its
 * keys ("common.ok"), so both can be told apart when writing back.
 */
import fs from "node:fs";
import path from "node:path";
import { localeForCode } from "../shared/languages.js";
import type { Language, ParseResult, ParseWarning, Wording } from "../shared/types.js";
import { flattenObject, unflattenObject, safePathSegment, UNSAFE_KEYS } from "./utils.js";

export const ROOT_NAMESPACE = "common";

const LOCALE_FILE = /^([a-z]{2}([_-][a-zA-Z]{2,4})?)\.json$/;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  !!value && typeof value === "object" && !Array.isArray(value);

const isText = (value: unknown): boolean =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean";

/** Locale codes of the `<locale>.json` files, or none if there are locale folders. */
export function singleFileLocales(localesDir: string): string[] {
  if (!fs.existsSync(localesDir)) return [];
  const entries = fs.readdirSync(localesDir, { withFileTypes: true });
  if (entries.some((e) => e.isDirectory() && LOCALE_FILE.test(`${e.name}.json`))) return [];
  return entries
    .filter((e) => e.isFile())
    .flatMap((e) => LOCALE_FILE.exec(e.name)?.[1] ?? [])
    .sort();
}

function readFile(filePath: string): Json {
  const content: unknown = JSON.parse(fs.readFileSync(filePath, "utf-8"));
  if (!isObject(content)) throw new Error("Expected a JSON object but found a different type");
  return content;
}

export function readSingleFiles(localesDir: string, locales: string[]): ParseResult {
  const warnings: ParseWarning[] = [];
  const wordings = new Map<string, Wording>();

  for (const lang of locales) {
    const filePath = path.join(path.resolve(localesDir), `${lang}.json`);
    let content: Json;
    try {
      content = readFile(filePath);
    } catch (err) {
      warnings.push({
        file: filePath,
        message: `Failed to parse JSON: ${err instanceof Error ? err.message : "unknown error"}`,
      });
      continue;
    }

    for (const [top, value] of Object.entries(content)) {
      if (!top || UNSAFE_KEYS.has(top)) continue;
      const own = isObject(value) && top !== ROOT_NAMESPACE;
      const namespace = own ? top : ROOT_NAMESPACE;
      const flat = own ? flattenObject(value as Json) : flattenObject({ [top]: value });

      for (const [key, text] of Object.entries(flat)) {
        const id = `${namespace}::${key}`;
        const wording = wordings.get(id) ?? { namespace, key, value_json: {} };
        wording.value_json[lang] = text;
        wordings.set(id, wording);
      }
    }
  }

  return { wordings: [...wordings.values()], warnings };
}

/** Lists, nulls and the like aren't translated: keep them where they were. */
function keepUntranslated(previous: unknown, next: Json): Json {
  if (!isObject(previous)) return next;
  for (const [key, value] of Object.entries(previous)) {
    if (UNSAFE_KEYS.has(key) || isText(value)) continue;
    if (isObject(value)) {
      const sub = keepUntranslated(value, isObject(next[key]) ? (next[key] as Json) : {});
      if (Object.keys(sub).length > 0 && next[key] === undefined) next[key] = sub;
    } else if (next[key] === undefined) {
      next[key] = value;
    }
  }
  return next;
}

/**
 * Root keys go back as they were read: "a.b" stays one key, and only the ones
 * under "common." are nested. Splitting "a.b" would turn it into namespace "a".
 */
function rootObject(flat: Record<string, string>): Json {
  const prefix = `${ROOT_NAMESPACE}.`;
  const out: Json = {};
  const own: Record<string, string> = {};
  for (const [key, value] of Object.entries(flat)) {
    if (key.startsWith(prefix)) own[key] = value;
    else if (!UNSAFE_KEYS.has(key)) out[key] = value;
  }
  return Object.assign(out, unflattenObject(own));
}

/** The existing file for a server language, or a name in the style of the others. */
export function fileFor(lang: string, locales: string[]): string {
  const same = locales.find((l) => l.replace(/-/g, "_").toLowerCase() === lang);
  const existing = same ?? locales.find((l) => localeForCode(l, [lang]) === lang);
  if (existing) return existing;

  const [language, region] = lang.split("_");
  const styled = locales.find((l) => /[_-]/.test(l));
  // Short names ("es.json") unless that would mean another variant
  if (!styled && localeForCode(language, [lang]) === lang) return language;
  if (!region) return language;
  const separator = styled?.includes("_") ? "_" : "-";
  const upper = !styled || /[_-][A-Z]/.test(styled);
  return `${language}${separator}${upper ? region.toUpperCase() : region}`;
}

/**
 * Writes the namespaces present in `wordings` and leaves the rest of each file
 * as it was, like the one-file-per-namespace layout does.
 */
export function writeSingleFiles(
  localesDir: string,
  wordings: Wording[],
  languages: Language[],
): void {
  const dir = path.resolve(localesDir);
  const locales = singleFileLocales(dir);

  for (const { code } of languages) {
    const namespaces = new Map<string, Record<string, string>>();
    for (const wording of wordings) {
      const value = wording.value_json[code];
      if (value === undefined || UNSAFE_KEYS.has(wording.namespace)) continue;
      const flat = namespaces.get(wording.namespace) ?? {};
      flat[wording.key] = value;
      namespaces.set(wording.namespace, flat);
    }
    if (namespaces.size === 0) continue;

    const filePath = path.join(dir, `${safePathSegment(fileFor(code, locales))}.json`);
    let content: Json = {};
    if (fs.existsSync(filePath)) {
      try {
        content = readFile(filePath);
      } catch {
        // Overwriting it would lose every namespace not being written
        throw new Error(`Cannot update ${filePath}: it is not a valid JSON object`);
      }
    }

    for (const [namespace, flat] of namespaces) {
      const next = namespace === ROOT_NAMESPACE ? rootObject(flat) : unflattenObject(flat);
      if (namespace !== ROOT_NAMESPACE) {
        content[namespace] = keepUntranslated(content[namespace], next);
        continue;
      }
      for (const [key, value] of Object.entries(content)) {
        if (next[key] !== undefined) continue;
        if (isText(value)) delete content[key];
        else if (key === ROOT_NAMESPACE && isObject(value)) {
          // Its text is ours to remove; the lists beside it aren't
          const rest = keepUntranslated(value, {});
          if (Object.keys(rest).length > 0) content[key] = rest;
          else delete content[key];
        }
      }
      for (const [key, value] of Object.entries(next)) {
        content[key] = isObject(value) ? keepUntranslated(content[key], value) : value;
      }
    }

    fs.writeFileSync(filePath, JSON.stringify(content, null, 2) + "\n", "utf-8");
  }
}
