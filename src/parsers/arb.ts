import fs from "node:fs";
import path from "node:path";
import type { I1nParser, Language, ParseResult, ParseWarning, Wording } from "../shared/types.js";
import { readPushState } from "../shared/push-state.js";
import { fullCode, isSourceCode, languageOf } from "./native-locales.js";
import { safePathSegment } from "./utils.js";

/**
 * Flutter's gen-l10n wants `app_es.arb` or `app_es_AR.arb` with a matching
 * `@@locale`, and an `app_es.arb` for every language that has a regional file.
 * i1n up to 1.7.1 wrote `app_es_ar.arb`, which it rejects. Projects that already
 * have files keep their names: existing files are updated in place.
 */

/** Says which i1n code a file without a region holds. gen-l10n ignores `@@x-` keys. */
const CODE_KEY = "@@x-i1n-locale";

interface ArbFile {
  name: string;
  content: Record<string, unknown>;
  /** Code its values are read and written as. */
  code: string;
}

export const arbParser: I1nParser = {
  extensions: [".arb"],

  read(localesDir: string, sourceLocale: string): ParseResult {
    const { files, warnings } = loadFiles(path.resolve(localesDir), sourceLocale);
    if (files.length === 0) return { wordings: [], warnings };

    const synced = readPushState(localesDir).wordings;
    const wordingMap = new Map<string, Wording>();
    const descriptions = new Map<string, string>();

    for (const group of groupByLanguage(files)) {
      // Two files can hold one language (`app_en.arb` and the `app_en_us.arb`
      // that 1.x added). The first one wins, unless only another one was edited
      // since the last sync.
      const primary = group[0];
      const locale =
        group.length > 1 && isSourceCode(primary.code, sourceLocale) ? sourceLocale : primary.code;
      const keys = new Set(group.flatMap((f) => Object.keys(f.content)));

      for (const key of keys) {
        if (key.startsWith("@")) continue;
        const values = group
          .map((f) => f.content[key])
          .filter((v): v is string => typeof v === "string");
        if (values.length === 0) continue;

        const baseline = synced[`l10n:${key}`]?.values[fullCode(primary.code)];
        const value =
          (baseline === undefined ? undefined : values.find((v) => v !== baseline)) ?? values[0];

        const mapKey = `l10n::${key}`;
        const existing = wordingMap.get(mapKey);
        if (existing) {
          existing.value_json[locale] = value;
        } else {
          wordingMap.set(mapKey, { key, namespace: "l10n", value_json: { [locale]: value } });
        }
      }

      for (const file of group) {
        for (const [key, value] of Object.entries(file.content)) {
          if (!key.startsWith("@") || key.startsWith("@@")) continue;
          const description = (value as { description?: unknown } | null)?.description;
          if (description && !descriptions.has(key.slice(1))) {
            descriptions.set(key.slice(1), String(description));
          }
        }
      }
    }

    const wordings = Array.from(wordingMap.values());
    for (const w of wordings) {
      const desc = descriptions.get(w.key);
      if (desc) w.description = desc;
    }

    return { wordings, warnings };
  },

  write(
    localesDir: string,
    wordings: Wording[],
    languages: Language[],
    sourceLocale = "en",
    removed: Wording[] = [],
  ): void {
    const fullDir = path.resolve(localesDir);
    fs.mkdirSync(fullDir, { recursive: true });

    const { files, warnings } = loadFiles(fullDir, sourceLocale);
    // A caller may write only some languages: the others still decide the names
    const allCodes = new Set(
      [...languages.map((l) => l.code), ...wordings.flatMap((w) => Object.keys(w.value_json))]
        .map(fullCode),
    );
    const named = files.filter((f) => tagOf(f.name) !== null);
    // Only 1.x names: something other than gen-l10n reads them, keep the convention
    const oldNames = named.length > 0 && named.every((f) => isOldName(f.name));
    const sorted = [...wordings].sort((a, b) => a.key.localeCompare(b.key));

    for (const lang of languages) {
      const wanted = fullCode(lang.code);
      const language = languageOf(lang.code);
      const owner = bareOwner(language, allCodes, sourceLocale);

      // `app_es.arb` of a project that only has `es_ar` is that language's file
      const matching = named.filter((f) => {
        const code = fullCode(f.code);
        if (code === wanted) return true;
        return wanted === owner && isBare(f) && languageOf(code) === language && !allCodes.has(code);
      });
      let targets = groupByLanguage(matching.map((f) => ({ ...f, code: lang.code })))[0] ?? [];

      if (targets.length === 0) {
        let tag = oldNames ? lang.code : wanted === owner ? language : flutterTag(wanted);
        // `app_es.arb` already holds `es_ar`: a later `es_es` gets its own file
        if (files.some((f) => sameName(f.name, `app_${tag}.arb`))) tag = flutterTag(wanted);
        const name = `app_${safePathSegment(tag)}.arb`;
        const broken = warnings.find((w) => path.basename(w.file) === name);
        if (broken) throw new Error(`${name}: ${broken.message}. Fix it and run again.`);
        const taken = files.find((f) => sameName(f.name, name));
        if (taken) {
          throw new Error(
            `${taken.name} holds ${taken.code}, so ${wanted} can't be written to it. ` +
              "Fix its @@locale or rename it, then run again.",
          );
        }
        targets = [{ name, content: { "@@locale": tag }, code: lang.code }];
      }

      targets.forEach((file, index) => {
        const arb = { ...file.content };
        // A second file with a region is an override: only its own keys change
        const updateOnly = index > 0 && !isOldName(file.name);

        if (isBare(file) && !oldNames) {
          if (wanted !== fullCode(language)) arb[CODE_KEY] = wanted;
          else delete arb[CODE_KEY];
        }

        for (const wording of sorted) {
          const value = wording.value_json[lang.code];
          if (value === undefined || (updateOnly && !(wording.key in arb))) continue;
          arb[wording.key] = value;
          if (wording.description && !(`@${wording.key}` in arb)) {
            arb[`@${wording.key}`] = { description: wording.description };
          }
        }

        for (const wording of removed) {
          const value = wording.value_json[wanted];
          if (value !== undefined && arb[wording.key] === value) {
            delete arb[wording.key];
            delete arb[`@${wording.key}`];
          }
        }

        const filePath = path.join(fullDir, file.name);
        const unchanged =
          fs.existsSync(filePath) && JSON.stringify(arb) === JSON.stringify(file.content);
        if (!unchanged) {
          fs.writeFileSync(filePath, JSON.stringify(arb, null, 2) + "\n", "utf-8");
        }
      });
    }
  },
};

/** Files `flutter gen-l10n` rejects, to tell the user about after a pull. */
export function arbNotices(localesDir: string): string[] {
  const fullDir = path.resolve(localesDir);
  if (!fs.existsSync(fullDir)) return [];
  const old = fs.readdirSync(fullDir).filter((f) => f.endsWith(".arb") && isOldName(f)).sort();
  if (old.length === 0) return [];
  return [
    `flutter gen-l10n can't build ${old.join(", ")} (it expects app_es.arb or app_es_AR.arb). ` +
      "If nothing else reads them: run `i1n push`, delete them, then run `i1n pull`.",
  ];
}

function loadFiles(
  fullDir: string,
  sourceLocale: string,
): { files: ArbFile[]; warnings: ParseWarning[] } {
  const files: ArbFile[] = [];
  const warnings: ParseWarning[] = [];
  if (!fs.existsSync(fullDir)) return { files, warnings };

  for (const name of fs.readdirSync(fullDir).filter((f) => f.endsWith(".arb")).sort()) {
    const filePath = path.join(fullDir, name);

    let content: Record<string, unknown>;
    try {
      content = JSON.parse(fs.readFileSync(filePath, "utf-8"));
    } catch (err) {
      warnings.push({
        file: filePath,
        message: `Failed to parse ARB: ${err instanceof Error ? err.message : "unknown error"}`,
      });
      continue;
    }

    if (!content || typeof content !== "object") {
      warnings.push({ file: filePath, message: "Expected a JSON object" });
      continue;
    }

    const locale = (content["@@locale"] as string) ?? tagOf(name);
    if (!locale) {
      warnings.push({ file: filePath, message: "Could not determine locale (missing @@locale and filename pattern)" });
      continue;
    }

    // Flutter spells it `es_AR`, i1n `es_ar`
    let code = locale.replace(/-/g, "_").toLowerCase();
    if (typeof content[CODE_KEY] === "string") code = content[CODE_KEY];
    // `app_en.arb` in a project whose source is `en_us` or `en_gb`
    else if (!/[_-]/.test(locale) && languageOf(sourceLocale) === languageOf(locale)) {
      code = sourceLocale;
    }

    files.push({ name, content, code });
  }

  return { files, warnings };
}

/** Files of each language, the one to trust first. */
function groupByLanguage(files: ArbFile[]): ArbFile[][] {
  const rank = (f: ArbFile) => {
    if (isOldName(f.name)) return 3;
    if (tagOf(f.name) === null) return 2;
    return isBare(f) ? 0 : 1;
  };
  const groups = new Map<string, ArbFile[]>();
  for (const file of [...files].sort((a, b) => rank(a) - rank(b))) {
    const code = fullCode(file.code);
    groups.set(code, [...(groups.get(code) ?? []), file]);
  }
  return [...groups.values()];
}

/** The variant that goes in `app_<language>.arb`. */
function bareOwner(language: string, codes: Set<string>, sourceLocale: string): string {
  if (languageOf(sourceLocale) === language) return fullCode(sourceLocale);
  const variants = [...codes].filter((c) => languageOf(c) === language).sort();
  const usual = fullCode(language);
  return variants.includes(usual) ? usual : (variants[0] ?? usual);
}

/** `es_ar` → `es_AR`. */
function flutterTag(code: string): string {
  const [language, region] = code.split("_");
  return region ? `${language}_${region.toUpperCase()}` : language;
}

/** macOS and Windows see `app_es_es.arb` and `app_es_ES.arb` as one file. */
function sameName(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function tagOf(filename: string): string | null {
  return /^app_(.+)\.arb$/.exec(filename)?.[1] ?? null;
}

function isOldName(filename: string): boolean {
  return /^[a-z]{2,3}_[a-z]{2}$/.test(tagOf(filename) ?? "");
}

function isBare(file: ArbFile): boolean {
  return /^[a-z]{2,3}$/.test(tagOf(file.name) ?? "");
}
