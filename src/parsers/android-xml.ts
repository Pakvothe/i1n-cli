import fs from "node:fs";
import path from "node:path";
import type { I1nParser, Language, ParseResult, ParseWarning, Wording } from "../shared/types.js";
import { safePathSegment } from "./utils.js";

const STRING_REGEX = /<string\s+name="([^"]+)">([\s\S]*?)<\/string>/g;
const PLURAL_REGEX = /<plurals\s+name="([^"]+)">([\s\S]*?)<\/plurals>/g;
const PLURAL_ITEM_REGEX = /<item\s+quantity="([^"]+)">([\s\S]*?)<\/item>/g;

// Every named resource `write` has to know about, plus comments and CDATA so
// that markup inside them is skipped instead of being taken for a resource.
const RESOURCE_REGEX =
  /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<(string-array|integer-array|array|plurals|string)(?=[\s/>])([^>]*?)(?:\/>|>([\s\S]*?)<\/\1\s*>)/g;
const ITEM_REGEX = /<item(?=[\s/>])([^>]*?)(?:\/>|>([\s\S]*?)<\/item\s*>)/g;
const PLURAL_KEY_REGEX = /^(.+)_(zero|one|two|few|many|other)$/;
const QUANTITIES = ["zero", "one", "two", "few", "many", "other"];

interface LocalPlural {
  /** The element exactly as it is in the file. */
  raw: string;
  /** Attributes of the opening tag, with their leading whitespace. */
  attrs: string;
  items: Map<string, string>;
}

/** What a local strings.xml has that the server's flat keys can't represent. */
interface LocalResources {
  strings: Set<string>;
  plurals: Map<string, LocalPlural>;
  /** Arrays are never sent to the server, so they are kept verbatim. */
  arrays: string[];
  /** `xmlns:*` declarations of the <resources> tag, by prefix. */
  namespaces: Map<string, string>;
}

export const androidXmlParser: I1nParser = {
  extensions: [".xml"],

  read(localesDir: string, _sourceLocale: string): ParseResult {
    const fullDir = path.resolve(localesDir);
    const warnings: ParseWarning[] = [];

    if (!fs.existsSync(fullDir)) return { wordings: [], warnings };

    const entries = fs.readdirSync(fullDir, { withFileTypes: true });
    const valueDirs = entries.filter(
      (e) => e.isDirectory() && e.name.startsWith("values"),
    );

    const wordingMap = new Map<string, Wording>();

    for (const dir of valueDirs) {
      const locale = dir.name === "values" ? "en" : dir.name.replace("values-", "");
      const stringsPath = path.join(fullDir, dir.name, "strings.xml");
      if (!fs.existsSync(stringsPath)) continue;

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

      const stringRegex = new RegExp(STRING_REGEX.source, "g");
      let match: RegExpExecArray | null;

      while ((match = stringRegex.exec(content)) !== null) {
        const key = match[1];
        if (!key) continue;
        const value = unescapeXml(match[2]);
        const mapKey = `strings::${key}`;

        const existing = wordingMap.get(mapKey);
        if (existing) {
          existing.value_json[locale] = value;
        } else {
          wordingMap.set(mapKey, {
            key,
            namespace: "strings",
            value_json: { [locale]: value },
          });
        }
      }

      const pluralRegex = new RegExp(PLURAL_REGEX.source, "g");
      let pluralMatch: RegExpExecArray | null;

      while ((pluralMatch = pluralRegex.exec(content)) !== null) {
        const baseName = pluralMatch[1];
        const body = pluralMatch[2];

        const itemRegex = new RegExp(PLURAL_ITEM_REGEX.source, "g");
        let itemMatch: RegExpExecArray | null;

        while ((itemMatch = itemRegex.exec(body)) !== null) {
          const quantity = itemMatch[1];
          const value = unescapeXml(itemMatch[2]);
          const key = `${baseName}_${quantity}`;
          const mapKey = `strings::${key}`;

          const existing = wordingMap.get(mapKey);
          if (existing) {
            existing.value_json[locale] = value;
          } else {
            wordingMap.set(mapKey, {
              key,
              namespace: "strings",
              value_json: { [locale]: value },
            });
          }
        }
      }
    }

    return { wordings: Array.from(wordingMap.values()), warnings };
  },

  write(localesDir: string, wordings: Wording[], languages: Language[]): void {
    const fullDir = path.resolve(localesDir);

    // The server stores plurals as flat keys (`msgs_one`). The local files say
    // which of those are plurals. All languages count, so a language that has
    // no file yet still gets <plurals>.
    const localByDir = readLocalResources(fullDir);
    const pluralNames = new Set<string>();
    for (const local of localByDir.values()) {
      for (const name of local.plurals.keys()) pluralNames.add(name);
    }

    const sorted = [...wordings].sort((a, b) => a.key.localeCompare(b.key));

    for (const lang of languages) {
      const safeLang = safePathSegment(lang.code);
      const dirName = safeLang === "en" ? "values" : `values-${safeLang}`;
      const langDir = path.join(fullDir, dirName);
      fs.mkdirSync(langDir, { recursive: true });

      const local = localByDir.get(dirName);
      const strings: string[] = [];
      const serverPlurals = new Map<string, Map<string, string>>();

      for (const wording of sorted) {
        const value = wording.value_json[lang.code];
        if (value === undefined) continue;

        const [, name, quantity] = PLURAL_KEY_REGEX.exec(wording.key) ?? [];
        if (name && pluralNames.has(name)) {
          const items = serverPlurals.get(name) ?? new Map<string, string>();
          items.set(quantity, value);
          serverPlurals.set(name, items);
          // Unless this file declares a <string> with that name next to the
          // <plurals>, the key is only a plural item.
          const isAlsoString =
            local?.plurals.has(name) && local.strings.has(wording.key);
          if (!isAlsoString) continue;
        }

        strings.push(`    <string name="${escapeXml(wording.key)}">${escapeXml(value)}</string>`);
      }

      const structured = [
        ...renderPlurals(serverPlurals, local),
        ...(local?.arrays ?? []),
      ];

      const lines = [
        '<?xml version="1.0" encoding="utf-8"?>',
        `<resources${usedNamespaces(structured, local)}>`,
        ...strings,
        ...structured.map((element) => `    ${element}`),
        "</resources>",
        "",
      ];

      fs.writeFileSync(
        path.join(langDir, "strings.xml"),
        lines.join("\n"),
        "utf-8",
      );
    }
  },
};

/** Reads the resources of every `values*` directory, by directory name. */
function readLocalResources(fullDir: string): Map<string, LocalResources> {
  const byDir = new Map<string, LocalResources>();
  if (!fs.existsSync(fullDir)) return byDir;

  for (const entry of fs.readdirSync(fullDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith("values")) continue;
    const stringsPath = path.join(fullDir, entry.name, "strings.xml");
    if (!fs.existsSync(stringsPath)) continue;
    // A read error is thrown on purpose: overwriting a file we couldn't read
    // could delete its plurals and arrays.
    byDir.set(entry.name, parseResources(fs.readFileSync(stringsPath, "utf-8")));
  }

  return byDir;
}

function parseResources(content: string): LocalResources {
  const result: LocalResources = {
    strings: new Set(),
    plurals: new Map(),
    arrays: [],
    namespaces: new Map(),
  };

  for (const match of content.matchAll(RESOURCE_REGEX)) {
    const [raw, tag, attrs = "", body = ""] = match;
    if (!tag) continue; // comment or CDATA

    if (tag !== "string" && tag !== "plurals") {
      result.arrays.push(raw);
      continue;
    }

    const name = attribute(attrs, "name");
    if (!name) continue;

    if (tag === "string") {
      result.strings.add(name);
      continue;
    }

    const items = new Map<string, string>();
    for (const [, itemAttrs, itemBody = ""] of body.matchAll(ITEM_REGEX)) {
      const quantity = attribute(itemAttrs, "quantity");
      if (quantity) items.set(quantity, unescapeXml(itemBody));
    }
    result.plurals.set(name, { raw, attrs: attrs.trimEnd(), items });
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

/**
 * Server values win. Quantities or whole plurals that exist only locally are
 * kept, and an element with nothing to update keeps its original text.
 */
function renderPlurals(
  server: Map<string, Map<string, string>>,
  local: LocalResources | undefined,
): string[] {
  const names = new Set([...server.keys(), ...(local?.plurals.keys() ?? [])]);
  const rendered: string[] = [];

  for (const name of [...names].sort((a, b) => a.localeCompare(b))) {
    const existing = local?.plurals.get(name);
    const updates = server.get(name) ?? new Map<string, string>();

    const changed = [...updates].some(([q, value]) => existing?.items.get(q) !== value);
    if (existing && !changed) {
      rendered.push(existing.raw);
      continue;
    }

    const items = new Map([...(existing?.items ?? []), ...updates]);

    // Android throws at runtime when a plural has no `other`. Without the
    // element it falls back to the default language.
    if (!existing && !items.has("other")) continue;

    rendered.push(
      [
        `<plurals${existing?.attrs ?? ` name="${escapeXml(name)}"`}>`,
        ...QUANTITIES.filter((q) => items.has(q)).map(
          (q) => `        <item quantity="${q}">${escapeXml(items.get(q)!)}</item>`,
        ),
        "    </plurals>",
      ].join("\n"),
    );
  }

  return rendered;
}

/** The `xmlns:*` declarations that the kept elements still need. */
function usedNamespaces(elements: string[], local: LocalResources | undefined): string {
  return [...(local?.namespaces ?? [])]
    .filter(([prefix]) => elements.some((element) => element.includes(`${prefix}:`)))
    .map(([, declaration]) => ` ${declaration}`)
    .join("");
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
