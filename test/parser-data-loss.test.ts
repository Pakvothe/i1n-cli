import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { jsonNestedParser } from "../src/parsers/json-nested.js";
import { typescriptParser } from "../src/parsers/typescript.js";
import { runCheck } from "../src/shared/check.js";
import { readRewritableTexts } from "../src/shared/local-files.js";

let dir = "";
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "i1n-loss-"));
  fs.mkdirSync(path.join(dir, "en"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const file = (name: string, content: string) => fs.writeFileSync(path.join(dir, "en", name), content);
const values = (parser = typescriptParser) => {
  const { wordings, warnings } = parser.read(dir, "en");
  return { values: Object.fromEntries(wordings.map((w) => [w.key, w.value_json.en])), warnings };
};

describe("typescript parser: what it writes it reads back", () => {
  for (const [name, value] of [
    ["an apostrophe", "Don't stop"],
    ["a word followed by a colon", "Note: at 10:30, ratio a:b"],
    ["quotes next to a colon", 'Say "time: now"'],
    ["a comma before a closing bracket", "a, ] and b, }"],
    ["escapes", "line\nbreak \\ back\ttab \u0001 é 😀"],
  ]) {
    it(`keeps a value with ${name}`, () => {
      typescriptParser.write(dir, [{ key: "k", namespace: "n", value_json: { en: value } }], [
        { code: "en", name: "en" },
      ]);
      expect(values()).toEqual({ values: { k: value }, warnings: [] });
    });
  }

  it("reads hand-written single quotes, bare keys and trailing commas", () => {
    file("n.ts", `export default {\n  a: 'Don\\'t say "no": ever',\n  'b': "it's",\n  c: { d: 'x\\u00e9\\x41', },\n} as const;\n`);
    expect(values()).toEqual({ values: { a: `Don't say "no": ever`, b: "it's", "c.d": "xéA" }, warnings: [] });
  });

  it("never runs the file", () => {
    for (const body of [
      `{ a: greeting }`,
      `{ a: (globalThis.__ran = "x") }`,
      `{ a: "x" + "y" }`,
      "{ a: `x` }",
      `{ ...other }`,
      `{ a: 'x }`,
    ]) {
      file("n.ts", `export default ${body} as const;\n`);
      const result = values();
      expect(result.values).toEqual({});
      expect(result.warnings).toHaveLength(1);
    }
    expect((globalThis as Record<string, unknown>).__ran).toBeUndefined();
  });
});

describe("lists, which i1n doesn't sync", () => {
  for (const [format, parser, name, content] of [
    ["nested-json", jsonNestedParser, "n.json", '{ "a": "A", "m": { "days": ["Mon"] } }'],
    ["typescript", typescriptParser, "n.ts", 'export default { a: "A", m: { days: ["Mon"] } } as const;'],
  ] as const) {
    it(`${format} warns and a rewrite keeps the list`, () => {
      file(name, content);
      const { values: read, warnings } = values(parser);
      expect(read).toEqual({ a: "A" });
      expect(warnings.map((w) => w.message).join()).toContain('"m.days" is a list');
      parser.write(dir, readRewritableTexts(dir, format, "en"), [{ code: "en", name: "en" }], "en");
      expect(fs.readFileSync(path.join(dir, "en", name), "utf-8")).toContain("Mon");
    });

    it(`${format} doesn't fail \`check\` because of a list`, () => {
      file(name, content);
      const { wordings, warnings } = parser.read(dir, "en");
      const report = runCheck({ sourceLocale: "en" }, wordings, warnings);
      expect(report.counts).toMatchObject({ errors: 0, warnings: 1 });
    });
  }

  it("null and empty lists hold no text and don't warn", () => {
    file("n.json", '{ "a": "A", "b": null, "c": [] }');
    expect(values(jsonNestedParser).warnings).toEqual([]);
  });
});
