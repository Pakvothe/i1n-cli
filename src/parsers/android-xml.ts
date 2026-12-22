import fs from "node:fs";
import path from "node:path";
import type { I1nParser, Language, ParseResult, ParseWarning, Wording } from "../shared/types.js";
import { safePathSegment } from "./utils.js";
import {
  applyEdits,
  collect,
  isSourceCode,
  listFolders,
  readPlan,
  removalEdit,
  removalsByFile,
  writeTargets,
} from "./native-locales.js";

// Every named resource `write` has to know about, plus comments and CDATA so
// that markup inside them is skipped instead of being taken for a resource.
const RESOURCE_REGEX =
  /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<(string-array|integer-array|array|plurals|string)(?=[\s/>])([^>]*?)(?:\/>|>([\s\S]*?)<\/\1\s*>)/g;
// Comments match first, so a commented-out item is never taken for a real one
const ITEM_REGEX = /<!--[\s\S]*?-->|<item(?=[\s/>])([^>]*?)(?:\/>|>([\s\S]*?)<\/item\s*>)/g;
const PLURAL_KEY_REGEX = /^(.+)_(zero|one|two|few|many|other)$/;
const QUANTITIES = ["zero", "one", "two", "few", "many", "other"];

/** Inline tags Android understands, kept as markup when the source uses them. */
const MARKUP_REGEX =
  /(<\/?(?:b|i|u|em|strong|a|font|big|small|sup|sub|tt|strike|xliff:g)(?:\s[^<>]*)?\/?>)/;

interface LocalPlural {
  /** The element exactly as it is in the file. */
  raw: string;
  /** Attributes of the opening tag, with their leading whitespace. */
  attrs: string;
  start: number;
  end: number;
}

interface LocalString {
  start: number;
  end: number;
  /** Opening tag as written, attributes included. */
  open: string;
  body: string;
  selfClosing: boolean;
  untranslatable: boolean;
}

/** What a local strings.xml has, with the position of each element. */
interface LocalResources {
  content: string;
  strings: Set<string>;
  elements: Map<string, LocalString>;
  untranslatable: Set<string>;
  /** Strings that are commented out: they are not added again. */
  commented: Set<string>;
  plurals: Map<string, LocalPlural>;
  /** `xmlns:*` declarations of the <resources> tag, by prefix. */
  namespaces: Map<string, string>;
}

export const androidXmlParser: I1nParser = {
  extensions: [".xml"],

  read(localesDir: string, sourceLocale: string): ParseResult {
    const fullDir = path.resolve(localesDir);
    const warnings: ParseWarning[] = [];

    if (!fs.existsSync(fullDir)) return { wordings: [], warnings };

    const wordingMap = new Map<string, Wording>();
    const { files } = readPlan("android", fullDir, "strings.xml", sourceLocale);

    // `translatable="false"` in the default language applies to every locale
    const sourcePath = path.join(fullDir, "values", "strings.xml");
    let untranslatable = new Set<string>();
    try {
      untranslatable = parseResources(fs.readFileSync(sourcePath, "utf-8")).untranslatable;
    } catch {
      // Missing or unreadable: the loop below reports it
    }

    for (const { locale, path: stringsPath } of files) {
      let content: string;
      try {
        content = fs.readFileSync(stringsPath, "utf-8");
      } catch (err) {
        warnings.push({
          file: stringsPath,
          message: `Failed to read file: ${err instanceof Error ? err.message : "unknown error"}`,
        });
        continue;
      }

      if (!content.includes("<resources")) {
        warnings.push({ file: stringsPath, message: "Not a valid Android resources XML file" });
        continue;
      }

      const local = parseResources(content);

      for (const [key, element] of local.elements) {
        if (element.selfClosing || element.untranslatable || untranslatable.has(key)) continue;
        collect(wordingMap, "strings", locale, key, decodeValue(element.body));
      }

      for (const [name, plural] of local.plurals) {
        if (attribute(plural.attrs, "translatable") === "false") continue;
        for (const [, attrs, body] of plural.raw.matchAll(ITEM_REGEX)) {
          const quantity = attrs === undefined ? undefined : attribute(attrs, "quantity");
          if (!quantity || body === undefined) continue;
          collect(wordingMap, "strings", locale, `${name}_${quantity}`, decodeValue(body));
        }
      }
    }

    return { wordings: Array.from(wordingMap.values()), warnings };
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
          readPlan("android", fullDir, "strings.xml", sourceLocale),
          removed,
          languages.map((l) => l.code),
        ),
        path.join(fullDir, "values", "strings.xml"),
      );
    }

    // The server stores plurals as flat keys (`msgs_one`). The local files say
    // which of those are plurals. All folders count, so a language that has
    // no file yet still gets <plurals>.
    const localByDir = readLocalResources(fullDir);
    const pluralNames = new Set<string>();
    for (const local of localByDir.values()) {
      for (const name of local.plurals.keys()) pluralNames.add(name);
    }
    const source = localByDir.get("values");
    const elsewhere = namesInOtherFiles(path.join(fullDir, "values"));

    const sorted = [...wordings].sort((a, b) => a.key.localeCompare(b.key));
    const allCodes = new Set(languages.map((l) => l.code));
    for (const w of wordings) {
      for (const code of Object.keys(w.value_json)) allCodes.add(code);
    }
    const folders = listFolders("android", fullDir);

    for (const lang of languages) {
      safePathSegment(lang.code);
      const targets = writeTargets("android", folders, lang.code, allCodes, sourceLocale);
      const isSource = isSourceCode(lang.code, sourceLocale);

      const values = new Map<string, string>();
      for (const wording of sorted) {
        const value = wording.value_json[lang.code];
        if (value === undefined) continue;
        if (!isSource && source?.untranslatable.has(wording.key)) continue;
        // Commented out in the default language: don't bring it back
        if (source?.commented.has(wording.key) && !source.elements.has(wording.key)) continue;
        values.set(wording.key, value);
      }

      for (const dirName of [...targets.full, ...targets.updateOnly]) {
        const append = targets.full.includes(dirName);
        const stringsPath = path.join(fullDir, safePathSegment(dirName), "strings.xml");
        const local = localByDir.get(dirName);

        let next: string;
        if (local && /<\/resources\s*>/.test(local.content)) {
          next = updateResources(local, values, pluralNames, source, elsewhere, append, isSource);
        } else if (local?.content.trim() && !/<resources(?=[\s/>])/.test(local.content)) {
          throw new Error(`Not a valid Android resources XML file: ${stringsPath}`);
        } else if (append) {
          next = newResources(values, pluralNames, source);
        } else {
          continue;
        }

        fs.mkdirSync(path.dirname(stringsPath), { recursive: true });
        // Written even when unchanged: the modification time is what tells a
        // synced file apart from a leftover folder of an older version.
        fs.writeFileSync(stringsPath, next, "utf-8");
      }
    }
  },
};

/** A translation file that didn't exist yet. */
function newResources(
  values: Map<string, string>,
  pluralNames: Set<string>,
  source: LocalResources | undefined,
): string {
  const strings: string[] = [];
  const serverPlurals = new Map<string, Map<string, string>>();

  for (const [key, value] of values) {
    const [, name, quantity] = PLURAL_KEY_REGEX.exec(key) ?? [];
    if (name && pluralNames.has(name)) {
      const items = serverPlurals.get(name) ?? new Map<string, string>();
      items.set(quantity, value);
      serverPlurals.set(name, items);
      // Unless the source declares a <string> with that name next to the
      // <plurals>, the key is only a plural item.
      if (!(source?.plurals.has(name) && source.strings.has(key))) continue;
    }
    strings.push(renderString(key, value, source));
  }

  const elements = [...strings];
  for (const [name, items] of serverPlurals) {
    const plural = renderPlural(name, items, source);
    if (plural) elements.push(plural);
  }

  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    `<resources${usedNamespaces(elements, source)}>`,
    ...elements.map((element) => `    ${element}`),
    "</resources>",
    "",
  ].join("\n");
}

/**
 * Changes only the values that differ. Comments, attributes, arrays, colors
 * and strings the server doesn't have stay as they are.
 */
function updateResources(
  local: LocalResources,
  values: Map<string, string>,
  pluralNames: Set<string>,
  source: LocalResources | undefined,
  elsewhere: Set<string>,
  append: boolean,
  isSource: boolean,
): string {
  const { content } = local;
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const edits: { start: number; end: number; text: string }[] = [];
  const serverPlurals = new Map<string, Map<string, string>>();
  const additions: string[] = [];
  // Plural items that an older i1n wrote as <string> in a translation file
  const flattened = new Map<string, LocalString[]>();

  for (const [key, value] of values) {
    const [, name, quantity] = PLURAL_KEY_REGEX.exec(key) ?? [];
    if (name && pluralNames.has(name)) {
      const items = serverPlurals.get(name) ?? new Map<string, string>();
      items.set(quantity, value);
      serverPlurals.set(name, items);
      if (!(source?.plurals.has(name) && source.strings.has(key))) {
        const leftover = local.elements.get(key);
        if (leftover && !isSource && source?.plurals.has(name)) {
          flattened.set(name, [...(flattened.get(name) ?? []), leftover]);
        }
        continue;
      }
    }

    const element = local.elements.get(key);
    if (element) {
      if (element.untranslatable && !isSource) continue;
      if (decodeValue(element.body) === decodeValue(value)) continue;
      edits.push({
        start: element.start,
        end: element.end,
        text: `${element.open}${encodeValue(value, hasMarkup(element.body))}</string>`,
      });
    } else if (append && !local.commented.has(key) && !(isSource && elsewhere.has(key))) {
      additions.push(renderString(key, value, source));
    }
  }

  for (const [name, items] of serverPlurals) {
    const existing = local.plurals.get(name);
    if (existing) {
      const text = updatePlural(existing, items, eol);
      if (text !== existing.raw) edits.push({ start: existing.start, end: existing.end, text });
    } else if (append) {
      const plural = renderPlural(name, items, source);
      if (plural) additions.push(plural);
      else continue;
    } else {
      continue;
    }

    // The <plurals> replaces them; lint fails a release build if they stay
    for (const { start, end } of flattened.get(name) ?? []) {
      edits.push(removalEdit(content, start, end));
    }
  }

  let next = applyEdits(content, edits);

  if (additions.length > 0) {
    const close = next.lastIndexOf("</resources");
    const block = additions.map((a) => `    ${a.split("\n").join(eol)}${eol}`).join("");
    const head = next.slice(0, close);
    next = head + (head.endsWith("\n") ? "" : eol) + block + next.slice(close);

    const missing = [...(source?.namespaces ?? [])]
      .filter(([prefix]) => !local.namespaces.has(prefix))
      .filter(([prefix]) => additions.some((a) => a.includes(`${prefix}:`)))
      .map(([, declaration]) => ` ${declaration}`)
      .join("");
    if (missing) next = next.replace(/<resources(?=[\s>])/, `<resources${missing}`);
  }

  return next;
}

/**
 * Takes out what was deleted on the server. An entry edited since the last
 * sync stays, and so does everything that was never synced.
 */
function removeDeleted(files: Map<string, Map<string, string>>, sourcePath: string): void {
  const untranslatable = fs.existsSync(sourcePath)
    ? parseResources(fs.readFileSync(sourcePath, "utf-8")).untranslatable
    : new Set<string>();

  for (const [filePath, removed] of files) {
    const local = parseResources(fs.readFileSync(filePath, "utf-8"));
    const synced = (key: string, body: string) => {
      const value = removed.get(key);
      return value !== undefined && decodeValue(body) === decodeValue(value);
    };
    const edits: { start: number; end: number; text: string }[] = [];

    for (const [key, element] of local.elements) {
      if (element.untranslatable || untranslatable.has(key)) continue;
      if (synced(key, element.body)) {
        edits.push(removalEdit(local.content, element.start, element.end));
      }
    }

    for (const [name, plural] of local.plurals) {
      const gone = new Map<string, { start: number; end: number }>();
      let total = 0;
      for (const match of plural.raw.matchAll(ITEM_REGEX)) {
        const [raw, attrs, body = ""] = match;
        const quantity = attrs === undefined ? undefined : attribute(attrs, "quantity");
        if (!quantity) continue;
        total++;
        if (synced(`${name}_${quantity}`, body)) {
          const start = match.index ?? 0;
          gone.set(quantity, { start, end: start + raw.length });
        }
      }
      if (gone.size === 0) continue;
      if (gone.size === total) {
        edits.push(removalEdit(local.content, plural.start, plural.end));
        continue;
      }
      // A plural without `other` crashes the app
      gone.delete("other");
      for (const { start, end } of gone.values()) {
        edits.push(removalEdit(local.content, plural.start + start, plural.start + end));
      }
    }

    if (edits.length > 0) {
      fs.writeFileSync(filePath, applyEdits(local.content, edits), "utf-8");
    }
  }
}

function renderString(key: string, value: string, source: LocalResources | undefined): string {
  const markup = hasMarkup(source?.elements.get(key)?.body ?? "");
  return `<string name="${escapeXml(key)}">${encodeValue(value, markup)}</string>`;
}

function renderPlural(
  name: string,
  items: Map<string, string>,
  source: LocalResources | undefined,
): string | null {
  // Android throws at runtime when a plural has no `other`. Without the
  // element it falls back to the default language.
  if (!items.has("other")) return null;
  return [
    `<plurals${source?.plurals.get(name)?.attrs ?? ` name="${escapeXml(name)}"`}>`,
    ...QUANTITIES.filter((q) => items.has(q)).map(
      (q) => `        <item quantity="${q}">${encodeValue(items.get(q)!, false)}</item>`,
    ),
    "    </plurals>",
  ].join("\n");
}

/** Updates the items that changed and adds the quantities that are missing. */
function updatePlural(plural: LocalPlural, items: Map<string, string>, eol: string): string {
  const seen = new Set<string>();
  let next = plural.raw.replace(ITEM_REGEX, (raw: string, attrs?: string, body?: unknown) => {
    if (typeof attrs !== "string") return raw; // comment
    if (typeof body !== "string") body = ""; // self-closing
    const quantity = attribute(attrs, "quantity");
    if (!quantity) return raw;
    seen.add(quantity);
    const value = items.get(quantity);
    if (value === undefined || decodeValue(body as string) === decodeValue(value)) return raw;
    return `<item${attrs.trimEnd()}>${encodeValue(value, hasMarkup(body as string))}</item>`;
  });

  const missing = QUANTITIES.filter((q) => items.has(q) && !seen.has(q))
    .map((q) => `    <item quantity="${q}">${encodeValue(items.get(q)!, false)}</item>${eol}    `)
    .join("");
  if (missing) {
    next = next.replace(/<\/plurals\s*>$/, (close) => `${missing}${close}`);
  }
  return next;
}

/** Names declared in other files of `values/`, which must not be duplicated. */
function namesInOtherFiles(valuesDir: string): Set<string> {
  const names = new Set<string>();
  if (!fs.existsSync(valuesDir)) return names;
  for (const file of fs.readdirSync(valuesDir)) {
    if (file === "strings.xml" || !file.endsWith(".xml")) continue;
    const content = fs.readFileSync(path.join(valuesDir, file), "utf-8");
    for (const name of parseResources(content).strings) names.add(name);
  }
  return names;
}

/** Reads the resources of every `values*` directory, by directory name. */
function readLocalResources(fullDir: string): Map<string, LocalResources> {
  const byDir = new Map<string, LocalResources>();
  if (!fs.existsSync(fullDir)) return byDir;

  for (const entry of fs.readdirSync(fullDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith("values")) continue;
    const stringsPath = path.join(fullDir, entry.name, "strings.xml");
    if (!fs.existsSync(stringsPath)) continue;
    // A read error is thrown on purpose: overwriting a file we couldn't read
    // could delete its contents.
    byDir.set(entry.name, parseResources(fs.readFileSync(stringsPath, "utf-8")));
  }

  return byDir;
}

function parseResources(content: string): LocalResources {
  const result: LocalResources = {
    content,
    strings: new Set(),
    elements: new Map(),
    untranslatable: new Set(),
    commented: new Set(),
    plurals: new Map(),
    namespaces: new Map(),
  };

  for (const match of content.matchAll(RESOURCE_REGEX)) {
    const [raw, tag, attrs = "", body = ""] = match;
    if (!tag) {
      if (raw.startsWith("<!--")) {
        for (const [, commented] of raw.matchAll(/<string(?=\s)([^>]*)>/g)) {
          const name = attribute(commented, "name");
          if (name) result.commented.add(name);
        }
      }
      continue;
    }

    if (tag !== "string" && tag !== "plurals") continue;

    const name = attribute(attrs, "name");
    if (!name) continue;
    const start = match.index ?? 0;
    const end = start + raw.length;

    if (tag === "plurals") {
      result.plurals.set(name, { raw, attrs: attrs.trimEnd(), start, end });
      continue;
    }

    // Variants for `product="tablet"` share the name: only the default counts
    const product = attribute(attrs, "product");
    if (product !== undefined && product !== "default") continue;

    const untranslatable = attribute(attrs, "translatable") === "false";
    const selfClosing = match[3] === undefined;
    result.strings.add(name);
    if (untranslatable) result.untranslatable.add(name);
    result.elements.set(name, {
      start,
      end,
      body,
      selfClosing,
      open: selfClosing
        ? `<string${attrs.trimEnd()}>`
        : raw.slice(0, raw.indexOf(">", "<string".length + attrs.length) + 1),
      untranslatable,
    });
  }

  const rootAttrs = /<resources(?=[\s/>])([^>]*)>/.exec(content)?.[1] ?? "";
  for (const [declaration, prefix] of rootAttrs.matchAll(
    /xmlns:([\w.-]+)\s*=\s*(?:"[^"]*"|'[^']*')/g,
  )) {
    result.namespaces.set(prefix, declaration);
  }

  return result;
}

function attribute(attrs: string, name: string): string | undefined {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attrs);
  return match?.[1] ?? match?.[2];
}

/** The `xmlns:*` declarations that the new elements need. */
function usedNamespaces(elements: string[], source: LocalResources | undefined): string {
  return [...(source?.namespaces ?? [])]
    .filter(([prefix]) => elements.some((element) => element.includes(`${prefix}:`)))
    .map(([, declaration]) => ` ${declaration}`)
    .join("");
}

function hasMarkup(body: string): boolean {
  return !body.startsWith("<![CDATA[") && MARKUP_REGEX.test(body);
}

/**
 * Whether the text outside of tags is wrapped in quotes that Android reads as
 * syntax. `"Save" and "Exit"` starts and ends with a quote but is not wrapped.
 */
function isWrapped(value: string, markup: boolean): boolean {
  const parts = markup ? value.split(new RegExp(MARKUP_REGEX.source, "g")) : [value];
  return /^"(?:[^"\\]|\\[\s\S])*"$/.test(parts.filter((_, i) => i % 2 === 0).join(""));
}

/**
 * Android reads an unescaped apostrophe or quote as syntax: aapt2 fails on the
 * first and drops the second. A value wrapped in quotes, with no other quote
 * inside, is already literal; CDATA blocks are left as they come.
 */
function encodeValue(value: string, markup: boolean): string {
  if (value.startsWith("<![CDATA[")) return value;
  const parts = markup ? value.split(new RegExp(MARKUP_REGEX.source, "g")) : [value];
  const literal = isWrapped(value, markup);

  const encoded = parts
    .map((part, i) => {
      if (i % 2 === 1) return part;
      const xml = part.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      return literal ? xml : xml.replace(/(?<!\\)(['"])/g, "\\$1");
    })
    .join("");

  // A leading @ or ? is a resource reference unless it is escaped
  const reference = /^(@null$|@[\w.]*:?\w+\/|\?(attr\/|android:))/.test(value);
  return !reference && /^[@?]/.test(encoded) ? `\\${encoded}` : encoded;
}

/**
 * XML entities and the Android escapes for quotes, `@` and `?`. The escapes
 * stay when removing them would change whether the value is wrapped in quotes:
 * `write` couldn't tell visible quotes from syntax anymore.
 */
function decodeValue(body: string): string {
  if (body.startsWith("<![CDATA[")) return unescapeXml(body);
  const text = unescapeXml(body.replace(/<!--[\s\S]*?-->/g, ""));
  const decoded = text.replace(/(?<!\\)\\(['"@?])/g, "$1");
  const markup = hasMarkup(body);
  return isWrapped(decoded, markup) === isWrapped(text, markup) ? decoded : text;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function unescapeXml(text: string): string {
  return text
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&");
}
