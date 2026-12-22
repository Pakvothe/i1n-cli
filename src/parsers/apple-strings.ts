import fs from "node:fs";
import path from "node:path";
import type { I1nParser, Language, ParseResult, ParseWarning, Wording } from "../shared/types.js";
import { safePathSegment } from "./utils.js";
import {
  applyEdits,
  collect,
  listFolders,
  readPlan,
  removalEdit,
  removalsByFile,
  writeTargets,
} from "./native-locales.js";

const COMMENT_REGEX = /\/\*\s*(.*?)\s*\*\/\s*\n\s*"([^"]+)"/g;
// A comment, or `key = "value";` with a quoted or bare key
const TOKEN_REGEX =
  /\/\*[\s\S]*?\*\/|\/\/[^\n]*|(?:"((?:[^"\\]|\\[\s\S])*)"|([\w.$:\/-]+))\s*=\s*"((?:[^"\\]|\\[\s\S])*)"\s*;/g;

type Encoding = "utf-8" | "utf-8-bom" | "utf-16le" | "utf-16be";

export const appleStringsParser: I1nParser = {
  extensions: [".strings"],

  read(localesDir: string, sourceLocale: string): ParseResult {
    const fullDir = path.resolve(localesDir);
    const warnings: ParseWarning[] = [];

    if (!fs.existsSync(fullDir)) return { wordings: [], warnings };

    const wordingMap = new Map<string, Wording>();
    const descriptions = new Map<string, string>();
    const { files } = readPlan("ios", fullDir, "Localizable.strings", sourceLocale);

    for (const { locale, path: stringsPath } of files) {
      let raw: Buffer;
      try {
        raw = fs.readFileSync(stringsPath);
      } catch (err) {
        warnings.push({
          file: stringsPath,
          message: `Failed to read file: ${err instanceof Error ? err.message : "unknown error"}`,
        });
        continue;
      }

      const { content } = decode(raw);

      for (const [, comment, key] of content.matchAll(COMMENT_REGEX)) {
        descriptions.set(key, comment);
      }

      let foundEntries = false;
      for (const { key, value } of entries(content)) {
        foundEntries = true;
        collect(wordingMap, "localizable", locale, key, unescapeStrings(value));
      }

      if (!foundEntries && content.trim().length > 0) {
        warnings.push({ file: stringsPath, message: "File is not empty but no valid entries were found" });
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
    if (removed.length > 0) {
      removeDeleted(
        removalsByFile(
          readPlan("ios", fullDir, "Localizable.strings", sourceLocale),
          removed,
          languages.map((l) => l.code),
        ),
      );
    }
    const sorted = [...wordings].sort((a, b) => a.key.localeCompare(b.key));
    const allCodes = new Set(languages.map((l) => l.code));
    for (const w of wordings) {
      for (const code of Object.keys(w.value_json)) allCodes.add(code);
    }
    const folders = listFolders("ios", fullDir);

    for (const lang of languages) {
      safePathSegment(lang.code);
      const targets = writeTargets("ios", folders, lang.code, allCodes, sourceLocale);

      const values = new Map<string, Wording>();
      for (const wording of sorted) {
        if (wording.value_json[lang.code] !== undefined) values.set(wording.key, wording);
      }

      for (const dirName of [...targets.full, ...targets.updateOnly]) {
        const append = targets.full.includes(dirName);
        const stringsPath = path.join(fullDir, safePathSegment(dirName), "Localizable.strings");
        const exists = fs.existsSync(stringsPath);
        if (!exists && !append) continue;

        const file = exists ? decode(fs.readFileSync(stringsPath)) : null;
        const next = updateStrings(file?.content ?? "", values, lang.code, append);

        fs.mkdirSync(path.dirname(stringsPath), { recursive: true });
        fs.writeFileSync(stringsPath, encode(next, file?.encoding ?? "utf-8"));
      }
    }
  },
};

/** The entries that are not inside a comment, with their position. */
function entries(content: string): { key: string; value: string; start: number; end: number }[] {
  const result = [];
  for (const match of content.matchAll(TOKEN_REGEX)) {
    const [raw, quoted, bare, value] = match;
    if (value === undefined) continue; // comment
    const start = match.index ?? 0;
    const key = quoted === undefined ? bare : unescapeStrings(quoted);
    result.push({ key, value, start, end: start + raw.length });
  }
  return result;
}

/** Keys that are only commented out: they are not added again. */
function commentedKeys(content: string): Set<string> {
  const keys = new Set<string>();
  for (const [comment] of content.matchAll(TOKEN_REGEX)) {
    if (!comment.startsWith("/*") && !comment.startsWith("//")) continue;
    for (const { key } of entries(comment.slice(2).replace(/\*\/$/, ""))) keys.add(key);
  }
  return keys;
}

/**
 * Takes out what was deleted on the server. An entry edited since the last
 * sync stays, and so does everything that was never synced.
 */
function removeDeleted(files: Map<string, Map<string, string>>): void {
  for (const [filePath, removed] of files) {
    const { content, encoding } = decode(fs.readFileSync(filePath));
    const edits = entries(content)
      .filter(({ key, value }) => removed.get(key) === unescapeStrings(value))
      .map(({ start, end }) => removalEdit(content, start, end));
    if (edits.length > 0) {
      fs.writeFileSync(filePath, encode(applyEdits(content, edits), encoding));
    }
  }
}

/**
 * Changes only the values that differ and appends the keys that are missing.
 * Comments and entries the server doesn't have stay as they are.
 */
function updateStrings(
  content: string,
  values: Map<string, Wording>,
  lang: string,
  append: boolean,
): string {
  const found = commentedKeys(content);

  let next = content.replace(
    TOKEN_REGEX,
    (raw: string, quoted?: string, bare?: string, current?: string) => {
      if (typeof current !== "string") return raw; // comment
      const key = typeof quoted === "string" ? unescapeStrings(quoted) : bare!;
      found.add(key);
      const value = values.get(key)?.value_json[lang];
      if (value === undefined || unescapeStrings(current) === value) return raw;
      const start = raw.lastIndexOf(`"${current}"`);
      return `${raw.slice(0, start)}"${escapeStrings(value)}"${raw.slice(start + current.length + 2)}`;
    },
  );

  if (!append) return next;

  const lines: string[] = [];
  for (const [key, wording] of values) {
    if (found.has(key)) continue;
    if (wording.description) {
      lines.push(`/* ${wording.description.replace(/\*\//g, "* /")} */`);
    }
    lines.push(`"${escapeStrings(key)}" = "${escapeStrings(wording.value_json[lang])}";`);
    lines.push("");
  }
  if (lines.length === 0) return next;

  if (next && !next.endsWith("\n")) next += "\n";
  return next + lines.join("\n");
}

function decode(raw: Buffer): { content: string; encoding: Encoding } {
  let encoding: Encoding = "utf-8";
  if (raw[0] === 0xff && raw[1] === 0xfe) encoding = "utf-16le";
  else if (raw[0] === 0xfe && raw[1] === 0xff) encoding = "utf-16be";
  else if (raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) encoding = "utf-8-bom";

  const label = encoding === "utf-8-bom" ? "utf-8" : encoding;
  // TextDecoder drops the byte order mark
  return { content: new TextDecoder(label).decode(raw), encoding };
}

/** Writes the file back in the encoding it had. */
function encode(content: string, encoding: Encoding): Buffer {
  if (encoding === "utf-8") return Buffer.from(content, "utf-8");
  if (encoding === "utf-8-bom") return Buffer.from(`\uFEFF${content}`, "utf-8");
  const buffer = Buffer.from(`\uFEFF${content}`, "utf16le");
  return encoding === "utf-16be" ? buffer.swap16() : buffer;
}

function escapeStrings(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

function unescapeStrings(text: string): string {
  return text.replace(/\\(.)/g, (_, c) => {
    if (c === "n") return "\n";
    if (c === "\\") return "\\";
    if (c === '"') return '"';
    return c;
  });
}
