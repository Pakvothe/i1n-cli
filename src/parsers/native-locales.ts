import fs from "node:fs";
import path from "node:path";
import { legacyStatePath, readPushState } from "../shared/push-state.js";
import type { Wording } from "../shared/types.js";

/**
 * Maps i1n language codes (`es_ar`) to the folders Android and iOS expect
 * (`values-es-rAR`, `es-AR.lproj`) and back.
 */

export type NativePlatform = "android" | "ios";

export interface LocaleFolder {
  name: string;
  language: string;
  /** `es_ar`, or just `es` for a folder without a region. */
  code: string;
  /** `values-es_ar` / `es_ar.lproj`: written by i1n 1.x, not a valid name. */
  legacy: boolean;
}

/**
 * First code of each language in the server's list, which is what `push`
 * turns a short code like `es` into.
 */
const DEFAULT_CODES = new Map(
  (
    "en_us es_es fr_fr de_de it_it pt_pt nl_nl sv_se no_no da_dk fi_fi pl_pl cs_cz sk_sk " +
    "hu_hu ro_ro bg_bg hr_hr sr_rs sl_si et_ee lv_lv lt_lt el_gr tr_tr ru_ru uk_ua be_by " +
    "kk_kz uz_uz ky_kg tg_tj tk_tm hy_am az_az ka_ge zh_cn ja_jp ko_kr vi_vn th_th km_kh " +
    "lo_la ms_my id_id tl_ph hi_in ur_pk bn_bd si_lk ne_np dz_bt dv_mv fa_af ar_iq he_il " +
    "am_et ti_er so_so sw_ke rw_rw rn_bi mg_mg af_za"
  )
    .split(" ")
    .map((code) => [code.split("_")[0], code]),
);

/** Folder spellings that differ from the language code i1n uses. */
const LANGUAGE_ALIASES: Record<string, string> = {
  iw: "he",
  in: "id",
  ji: "yi",
  fil: "tl",
  nb: "no",
};
// Android still looks for the old codes; Norwegian is Bokmål on both.
const ANDROID_LANGUAGES: Record<string, string> = { he: "iw", id: "in", yi: "ji", no: "nb" };
const IOS_LANGUAGES: Record<string, string> = { no: "nb" };

function normalize(code: string): string {
  return code.replace(/-/g, "_").toLowerCase();
}

export function languageOf(code: string): string {
  return normalize(code).split("_")[0];
}

/** `es` → `es_es`, `en-US` → `en_us`. */
export function fullCode(code: string): string {
  const normalized = normalize(code);
  return normalized.includes("_") ? normalized : (DEFAULT_CODES.get(normalized) ?? normalized);
}

export function isSourceCode(code: string, sourceLocale: string): boolean {
  return fullCode(code) === fullCode(sourceLocale);
}

function toFolder(
  name: string,
  language: string,
  script: string | undefined,
  region: string | undefined,
  legacy = false,
): LocaleFolder {
  const lower = language.toLowerCase();
  const canonical = LANGUAGE_ALIASES[lower] ?? lower;
  let suffix = region?.toLowerCase();
  if (!suffix && canonical === "zh" && script) {
    suffix = script.toLowerCase() === "hant" ? "tw" : "cn";
  }
  return {
    name,
    language: canonical,
    code: suffix ? `${canonical}_${suffix}` : canonical,
    legacy,
  };
}

/** Null for `values` and for qualifiers that aren't a language (`values-night`). */
export function parseAndroidFolder(name: string): LocaleFolder | null {
  let match = /^values-([a-z]{2,3})(?:-r([a-z]{2}))?$/i.exec(name);
  if (match) {
    // `car` is Android's UI mode qualifier, not the Galibi Carib language
    return match[1] === "car" ? null : toFolder(name, match[1], undefined, match[2]);
  }
  match = /^values-b\+([a-z]{2,3})(?:\+(Hans|Hant))?(?:\+([a-z]{2}|\d{3}))?$/i.exec(name);
  if (match) return toFolder(name, match[1], match[2], match[3]);
  // 1.x always joined with `_`. With `-` these are Android qualifiers
  // (`values-es-land`, `values-es-v21`), which are not ours to touch.
  match = /^values-([a-z]{2,3})_([a-z0-9]{2,4})$/i.exec(name);
  if (match) return toFolder(name, match[1], undefined, match[2], true);
  return null;
}

export function parseLprojFolder(name: string): LocaleFolder | null {
  if (!name.endsWith(".lproj")) return null;
  const tag = name.slice(0, -".lproj".length);
  let match = /^([a-z]{2,3})_([a-z0-9]{2,4})$/.exec(tag);
  if (match) return toFolder(name, match[1], undefined, match[2], true);
  match = /^([a-z]{2,3})(?:-(Hans|Hant))?(?:[-_]([A-Z]{2}|\d{3}))?$/.exec(tag);
  if (match) return toFolder(name, match[1], match[2], match[3]);
  return null;
}

function defaultFolderName(platform: NativePlatform, code: string): string {
  const [language, region] = normalize(code).split("_");
  if (platform === "android") {
    const lang = ANDROID_LANGUAGES[language] ?? language;
    if (!region) return `values-${lang}`;
    if (/^\d+$/.test(region)) return `values-b+${lang}+${region}`;
    return `values-${lang}-r${region.toUpperCase()}`;
  }
  const lang = IOS_LANGUAGES[language] ?? language;
  if (language === "zh" && region === "cn") return "zh-Hans.lproj";
  if (language === "zh" && region === "tw") return "zh-Hant.lproj";
  return region ? `${lang}-${region.toUpperCase()}.lproj` : `${lang}.lproj`;
}

/**
 * Which code a folder without a region (`values-es`, `fr.lproj`) holds: the
 * source language, the project's only variant of that language, or the one
 * `push` would pick.
 */
function bareOwner(language: string, codes: Iterable<string>, sourceLocale: string): string {
  if (languageOf(sourceLocale) === language) return fullCode(sourceLocale);
  const variants = new Set<string>();
  for (const code of codes) {
    if (languageOf(code) === language) variants.add(fullCode(code));
  }
  if (variants.size === 1) return [...variants][0];
  return DEFAULT_CODES.get(language) ?? language;
}

export function listFolders(
  platform: NativePlatform,
  localesDir: string,
): LocaleFolder[] {
  if (!fs.existsSync(localesDir)) return [];
  const parse = platform === "android" ? parseAndroidFolder : parseLprojFolder;
  return fs
    .readdirSync(localesDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => parse(e.name))
    .filter((f): f is LocaleFolder => f !== null)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export interface WriteTargets {
  /** Folders that get every translation of the language. */
  full: string[];
  /** Regional overrides of the source language: only their keys are updated. */
  updateOnly: string[];
}

export function writeTargets(
  platform: NativePlatform,
  folders: LocaleFolder[],
  code: string,
  allCodes: Iterable<string>,
  sourceLocale: string,
): WriteTargets {
  const wanted = fullCode(code);
  const language = languageOf(code);
  const usable = folders.filter((f) => !f.legacy && f.language === language);
  const exact = usable.filter((f) => f.code !== f.language && f.code === wanted);
  const bare = usable.filter(
    (f) => f.code === f.language && bareOwner(language, allCodes, sourceLocale) === wanted,
  );

  if (isSourceCode(code, sourceLocale)) {
    const existing = [...bare, ...exact].map((f) => f.name);
    let primary = "values";
    if (platform === "ios") {
      // `en.lproj` for en_us, but `pt-BR.lproj` for pt_br and `zh-Hans.lproj`
      const unregioned = DEFAULT_CODES.get(language) === wanted && language !== "zh";
      primary = existing[0] ?? defaultFolderName(platform, unregioned ? language : wanted);
    }
    return { full: [primary], updateOnly: existing.filter((name) => name !== primary) };
  }

  const matches = exact.length > 0 ? exact : bare;
  return {
    full: matches.length > 0 ? matches.map((f) => f.name) : [defaultFolderName(platform, code)],
    updateOnly: [],
  };
}

export interface LocaleFile {
  /** Language code the file's values belong to. */
  locale: string;
  path: string;
}

export interface ReadPlan {
  /** In increasing priority: a later file wins over an earlier one. */
  files: LocaleFile[];
}

/**
 * Which files hold which language. A folder written by i1n 1.x only counts
 * while there is no correct folder for its language, or while it is newer than
 * that folder: a stale `values/` must not be pushed over the translations that
 * an old pull left in `values-en_us/`.
 */
export function readPlan(
  platform: NativePlatform,
  localesDir: string,
  fileName: string,
  sourceLocale: string,
): ReadPlan {
  const folders = listFolders(platform, localesDir);
  const synced = Object.values(readPushState(localesDir).wordings);
  const syncedCodes = new Set(synced.flatMap((entry) => Object.keys(entry.values)));
  const filePath = (name: string) => path.join(localesDir, name, fileName);

  interface Candidate extends LocaleFile {
    rank: number;
  }
  const candidates: Candidate[] = [];

  if (platform === "android") {
    candidates.push({ locale: sourceLocale, path: filePath("values"), rank: 3 });
  }

  for (const folder of folders) {
    const bare = folder.code === folder.language;
    let code = folder.code;
    if (bare) {
      const known = [...syncedCodes].some((c) => languageOf(c) === folder.language);
      if (known || languageOf(sourceLocale) === folder.language) {
        code = bareOwner(folder.language, syncedCodes, sourceLocale);
      }
    }
    const source = isSourceCode(code, sourceLocale);
    let rank = bare ? 1 : 2;
    if (folder.legacy) rank = 0;
    // For the source language the unregioned folder is the one people edit
    else if (source && platform === "ios" && bare) rank = 3;
    candidates.push({
      locale: source ? sourceLocale : code,
      path: filePath(folder.name),
      rank,
    });
  }

  const present = candidates.filter((c) => fs.existsSync(c.path));
  const modified = (c: Candidate) => fs.statSync(c.path).mtimeMs;

  // Once synced, a leftover folder older than the correct one is ignored:
  // pushing what only it has would bring back keys deleted on the server.
  const ignored = new Set<Candidate>();
  for (const legacy of present.filter((c) => c.rank === 0)) {
    const current = present.filter((c) => c.rank > 0 && c.locale === legacy.locale);
    if (current.length === 0 || synced.length === 0) continue;
    if (modified(legacy) > Math.max(...current.map(modified))) legacy.rank = 4;
    else ignored.add(legacy);
  }

  return { files: present.filter((c) => !ignored.has(c)).sort((a, b) => a.rank - b.rank) };
}

/**
 * For each file `push` reads, the values it may lose: key → the value that was
 * synced, for keys the server no longer has in that file's language.
 * Has to run before the files or the push state change.
 */
export function removalsByFile(
  plan: ReadPlan,
  removed: Wording[],
  languages: string[],
): Map<string, Map<string, string>> {
  const result = new Map<string, Map<string, string>>();
  for (const { locale, path: filePath } of plan.files) {
    const values = new Map<string, string>();
    for (const lang of languages) {
      if (!isSourceCode(lang, locale)) continue;
      for (const wording of removed) {
        const value = wording.value_json[lang];
        if (value !== undefined) values.set(wording.key, value);
      }
    }
    if (values.size > 0) result.set(filePath, values);
  }
  return result;
}

/** Cuts `start..end` out, with its whole line when nothing else is on it. */
export function removalEdit(
  content: string,
  start: number,
  end: number,
): { start: number; end: number; text: string } {
  const lineStart = content.lastIndexOf("\n", start) + 1;
  const newline = /^[ \t]*\r?\n/.exec(content.slice(end));
  const alone = content.slice(lineStart, start).trim() === "" && newline !== null;
  return alone
    ? { start: lineStart, end: end + newline[0].length, text: "" }
    : { start, end, text: "" };
}

export function applyEdits(
  content: string,
  edits: { start: number; end: number; text: string }[],
): string {
  let next = content;
  for (const { start, end, text } of [...edits].sort((a, b) => b.start - a.start)) {
    next = next.slice(0, start) + text + next.slice(end);
  }
  return next;
}

/** Merges the entries of one file into the wordings read so far. */
export function collect(
  map: Map<string, Wording>,
  namespace: string,
  locale: string,
  key: string,
  value: string,
): void {
  const mapKey = `${namespace}::${key}`;
  const existing = map.get(mapKey);
  if (existing) {
    existing.value_json[locale] = value;
  } else {
    map.set(mapKey, { key, namespace, value_json: { [locale]: value } });
  }
}

/** Things the user should clean up by hand. i1n never deletes their files. */
export function nativeNotices(format: string, localesDir: string): string[] {
  const platform: NativePlatform | null =
    format === "android-xml" ? "android" : format === "apple-strings" ? "ios" : null;
  if (!platform) return [];

  const notices: string[] = [];
  const dir = path.resolve(localesDir);
  const legacy = listFolders(platform, dir).filter((f) => f.legacy);
  if (legacy.length > 0) {
    const names = legacy.map((f) => f.name).join(", ");
    const reason = platform === "android" ? "the Android build rejects these names" : "your app does not use these names";
    notices.push(
      `Old folders in ${localesDir}: ${names}. i1n now writes to the correct ones and ${reason}. Check them and delete them.`,
    );
  }

  const leftovers = ["i1n.d.ts"];
  const oldState = legacyStatePath(dir);
  if (oldState) leftovers.push(path.basename(oldState));
  const found = leftovers.filter((name) => fs.existsSync(path.join(dir, name)));
  if (platform === "android" && found.length > 0) {
    notices.push(
      `${found.join(" and ")} in ${localesDir} can be deleted: files don't belong directly inside res/.`,
    );
  }

  return notices;
}
