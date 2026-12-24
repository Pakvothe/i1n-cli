/**
 * Writes to the local locale files that must not remove the user's texts.
 * Parsers rewrite whole files, so whatever isn't passed to `write` is gone.
 */
import { getParser } from "../parsers/index.js";
import { fullCode, languageOf } from "../parsers/native-locales.js";
import { fileFor, singleFileLocales } from "../parsers/single-file.js";
import { folderFor, localeFolders, prefixedTwins } from "../parsers/utils.js";
import type { PushStateV2, ServerOnlyChange } from "./push-state.js";
import type { Format, ParseWarning, Wording } from "./types.js";

/** yaml and arb keep every namespace of a language in one file. */
const isOneFilePerLanguage = (format: Format): boolean =>
  format === "yaml" || format === "arb";

/**
 * Writes the server's value of each (key, lang) in `serverOnly` to the local
 * files. `localWordings` is what was read from them and gets the values added.
 */
export function writeServerChanges(
  serverOnly: ServerOnlyChange[],
  localWordings: Wording[],
  localesDir: string,
  format: Format,
  sourceLocale: string,
): void {
  if (serverOnly.length === 0) return;

  const localByNsKey = new Map<string, Wording>();
  for (const w of localWordings) {
    localByNsKey.set(`${w.namespace}:${w.key}`, w);
  }

  const affectedNs = new Set<string>();
  const affectedLangs = new Set<string>();

  for (const change of serverOnly) {
    affectedNs.add(change.namespace);
    affectedLangs.add(change.lang);

    const k = `${change.namespace}:${change.key}`;
    let w = localByNsKey.get(k);
    if (!w) {
      w = { namespace: change.namespace, key: change.key, value_json: {} };
      localByNsKey.set(k, w);
      localWordings.push(w);
    }
    w.value_json[change.lang] = change.value;
  }

  getParser(format).write(
    localesDir,
    isOneFilePerLanguage(format)
      ? localWordings
      : localWordings.filter((w) => affectedNs.has(w.namespace)),
    Array.from(affectedLangs).map((code) => ({ code, name: code })),
    sourceLocale,
  );
}

/**
 * How a key ends up in the files: two keys with the same id are one entry.
 * With a file per namespace, "auth.login" in `auth.json` is written as "login"
 * unless it is one of the `twins`; with a file per language
 * (`singleFiles`) both are always kept apart.
 */
function fileKey(
  format: Format,
  namespace: string,
  key: string,
  singleFiles: boolean,
  twins: Set<string>,
): string {
  if (format === "arb") return key;
  if (format === "yaml") return `${namespace}.${key}`;
  if (format === "nested-json" && !singleFiles && key.startsWith(`${namespace}.`) && !twins.has(`${namespace}:${key}`)) {
    key = key.slice(namespace.length + 1);
  }
  return `${namespace}:${key}`;
}

type KeyRef = { namespace: string; key: string };

function splitId(id: string): KeyRef {
  const colon = id.indexOf(":");
  return { namespace: id.slice(0, colon), key: id.slice(colon + 1) };
}

function twinIds(source: KeyRef[]): string[] {
  const byNamespace = new Map<string, string[]>();
  for (const { namespace, key } of source) {
    if (!byNamespace.has(namespace)) byNamespace.set(namespace, []);
    byNamespace.get(namespace)!.push(key);
  }
  return [...byNamespace].flatMap(([ns, keys]) =>
    [...prefixedTwins(ns, keys)].map((key) => `${ns}:${key}`),
  );
}

/** Warnings that only inform (lists) don't stop a write: the lists are kept. */
export const unreadableFiles = (warnings: ParseWarning[]): ParseWarning[] =>
  warnings.filter((w) => w.severity !== "warning");

/** Why a push didn't write the server's changes to the files, and what to do. */
export function skippedWriteMessage(changes: number): string {
  return `Skipped writing ${changes} server-side change(s) to local files because some locale files could not be read (see warnings). Fix them and run \`i1n pull\`.`;
}

/** An automatic pull that left the files alone, so as not to erase texts. */
export class LocalFilesKept extends Error {}

/**
 * Throws when a file that a pull would rewrite can't be fully read: whatever
 * wasn't read would be erased. Android and iOS files are edited in place, so
 * what isn't understood stays in them.
 */
export function readRewritableTexts(
  localesDir: string,
  format: Format,
  sourceLocale: string,
): Wording[] {
  const { wordings, warnings } = getParser(format).read(localesDir, sourceLocale);
  const inPlace = format === "android-xml" || format === "apple-strings";
  const unreadable = unreadableFiles(warnings);
  if (!inPlace && unreadable.length > 0) {
    const files = unreadable.map((w) => `${w.file} (${w.message})`).join("; ");
    throw new LocalFilesKept(
      `Local files were not updated, because some couldn't be fully read and rewriting them would erase texts: ${files}. ` +
        "`i1n pull` replaces them with the server's copy, so save what you haven't pushed first.",
    );
  }
  return wordings;
}

/**
 * The pulled wordings plus the local texts that a pull would erase although the
 * server never got them: a plan limit held them back, or they haven't been
 * pushed yet. That is a value that was never synced, or a local edit over a
 * value nobody changed on the server since. A synced value that is gone from
 * the server was deleted there, and one that differs was changed there: both
 * follow the server. `pulled` is not modified.
 */
export function withUnsyncedTexts(
  pulled: Wording[],
  languages: string[],
  localWordings: Wording[],
  format: Format,
  state: PushStateV2,
  localesDir: string,
): Wording[] {
  const locales = format === "nested-json" ? singleFileLocales(localesDir) : [];
  const singleFiles = locales.length > 0;
  const folderPerLanguage =
    !singleFiles && (format === "nested-json" || format === "flat-json" || format === "typescript");
  const folders = folderPerLanguage ? localeFolders(localesDir) : [];
  // `en.json` and `en/` read as `en`: these are the server languages written to each
  const langOfLocal = new Map(
    singleFiles
      ? languages.map((code) => [fileFor(code, locales), code])
      : folderPerLanguage
        ? languages.map((code) => [folderFor(code, folders), code])
        : [],
  );
  // Android and iOS files are edited in place: only edits can be overwritten
  const inPlace = format === "android-xml" || format === "apple-strings";
  const fileOf = (namespace: string, lang: string) =>
    isOneFilePerLanguage(format) ? lang : `${lang}/${namespace}`;

  const result = pulled.map((w) => ({ ...w, value_json: { ...w.value_json } }));
  // "ok" and "<file>.ok" are two texts only if one same source has both: the
  // server, the files or the last sync. Across sources they are the same one.
  const twins = new Set(
    [pulled, localWordings, Object.keys(state.wordings).map(splitId)].flatMap((source) =>
      twinIds(source),
    ),
  );
  const server = new Map<string, Wording>();
  // yaml and arb write every language, even one without a single text
  const rewritten = new Set<string>(isOneFilePerLanguage(format) ? languages : []);
  for (const w of result) {
    server.set(fileKey(format, w.namespace, w.key, singleFiles, twins), w);
    for (const lang of Object.keys(w.value_json)) rewritten.add(fileOf(w.namespace, lang));
  }

  const synced = new Map<string, { value: string; refused: boolean }>();
  for (const [nsKey, entry] of Object.entries(state.wordings)) {
    const colon = nsKey.indexOf(":");
    const id = fileKey(format, nsKey.slice(0, colon), nsKey.slice(colon + 1), singleFiles, twins);
    for (const [lang, value] of Object.entries(entry.values)) {
      synced.set(`${lang} ${id}`, { value, refused: entry.unconfirmed?.includes(lang) ?? false });
    }
  }

  // `app_es.arb` reads as `es`: compare it as the variant that is written to it
  const serverCode = (code: string) => {
    // A file or folder no language is written to keeps its code, and is left alone below
    if (singleFiles || folderPerLanguage) return langOfLocal.get(code) ?? code;
    if (format !== "arb" || code.includes("_")) return code;
    if (languages.includes(fullCode(code))) return fullCode(code);
    return languages.filter((c) => languageOf(c) === code).sort()[0] ?? code;
  };

  for (const local of localWordings) {
    const id = fileKey(format, local.namespace, local.key, singleFiles, twins);
    for (const [code, value] of Object.entries(local.value_json)) {
      const lang = serverCode(code);
      const remote = server.get(id);
      const current = remote?.value_json[lang];
      const base = synced.get(`${lang} ${id}`);
      if (current === undefined) {
        if (inPlace || !rewritten.has(fileOf(local.namespace, lang))) continue;
        if (base && !base.refused) continue;
      } else {
        if (current === value || !base) continue;
        // A refused push left our own value in the state, not the server's
        if (base.refused ? value !== base.value : current !== base.value) continue;
      }

      if (remote) {
        remote.value_json[lang] = value;
      } else {
        const added = { ...local, value_json: { [lang]: value } };
        server.set(id, added);
        result.push(added);
      }
    }
  }

  return result;
}
