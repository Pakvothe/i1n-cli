import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { androidXmlParser } from "../src/parsers/android-xml.js";
import { appleStringsParser } from "../src/parsers/apple-strings.js";
import { nativeNotices } from "../src/parsers/native-locales.js";
import { buildNextState, readPushState, writePushState } from "../src/shared/push-state.js";
import type { Language, Wording } from "../src/shared/types.js";

let root: string;
let res: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "i1n-native-"));
  res = path.join(root, "res");
  fs.mkdirSync(res);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function file(folder: string, name = "strings.xml"): string {
  return path.join(res, folder, name);
}

function put(folder: string, content: string, name = "strings.xml"): void {
  fs.mkdirSync(path.join(res, folder), { recursive: true });
  fs.writeFileSync(file(folder, name), content);
}

function get(folder: string, name = "strings.xml"): string {
  return fs.readFileSync(file(folder, name), "utf-8");
}

function xml(...strings: [string, string][]): string {
  return [
    "<resources>",
    ...strings.map(([k, v]) => `    <string name="${k}">${v}</string>`),
    "</resources>",
    "",
  ].join("\n");
}

function folders(): string[] {
  return fs
    .readdirSync(res, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

function wording(key: string, value_json: Record<string, string>): Wording {
  return { key, namespace: "strings", value_json };
}

function languages(...codes: string[]): Language[] {
  return codes.map((code) => ({ code, name: code }));
}

/** What the server receives: language → key → value. */
function pushed(wordings: Wording[]): Record<string, Record<string, string>> {
  const result: Record<string, Record<string, string>> = {};
  for (const w of wordings) {
    for (const [lang, value] of Object.entries(w.value_json)) {
      (result[lang] ??= {})[w.key] = value;
    }
  }
  return result;
}

describe("Android folder names", () => {
  it("writes the names Android accepts and the source language to values/", () => {
    put("values", xml(["hi", "Hi"]));
    const codes = ["en_us", "es_es", "es_ar", "pt_br", "he_il", "id_id", "no_no", "zh_tw"];
    const values = Object.fromEntries(codes.map((c) => [c, c === "en_us" ? "Hi" : c]));

    androidXmlParser.write(res, [wording("hi", values)], languages(...codes), "en_us");

    expect(folders()).toEqual([
      "values",
      "values-es-rAR",
      "values-es-rES",
      "values-iw-rIL",
      "values-in-rID",
      "values-nb-rNO",
      "values-pt-rBR",
      "values-zh-rTW",
    ].sort());
    expect(get("values")).toBe(xml(["hi", "Hi"]));
  });

  it("treats the source language as values/ whatever it is", () => {
    put("values", xml(["hi", "Hola"]));
    const { wordings } = androidXmlParser.read(res, "es_ar");
    expect(pushed(wordings)).toEqual({ es_ar: { hi: "Hola" } });

    androidXmlParser.write(
      res,
      [wording("hi", { es_ar: "Hola", en_us: "Hi" })],
      languages("es_ar", "en_us"),
      "es_ar",
    );
    expect(folders()).toEqual(["values", "values-en-rUS"]);
  });

  it("reuses existing folders, with or without a region", () => {
    put("values", xml(["hi", "Hi"]));
    put("values-es", xml(["hi", "a"]));
    put("values-b+pt+BR", xml(["hi", "b"]));

    androidXmlParser.write(
      res,
      [wording("hi", { es_es: "Buenas", pt_br: "Oi" })],
      languages("es_es", "pt_br"),
      "en_us",
    );

    expect(folders()).toEqual(["values", "values-b+pt+BR", "values-es"]);
    expect(get("values-es")).toBe(xml(["hi", "Buenas"]));
    expect(get("values-b+pt+BR")).toBe(xml(["hi", "Oi"]));
  });

  it("reads folders as i1n codes and ignores the ones that aren't languages", () => {
    put("values", xml(["hi", "Hi"]));
    put("values-es-rAR", xml(["hi", "Hola"]));
    put("values-iw", xml(["hi", "Shalom"]));
    put("values-night", xml(["hi", "Night"]));
    put("values-v21", xml(["hi", "v21"]));
    put("values-car", xml(["hi", "Car"]));

    const { wordings } = androidXmlParser.read(res, "en_us");

    expect(pushed(wordings)).toEqual({
      en_us: { hi: "Hi" },
      es_ar: { hi: "Hola" },
      he: { hi: "Shalom" },
    });
  });

  it("gives a folder without a region to the only variant that was synced", () => {
    put("values", xml(["hi", "Hi"]));
    put("values-es", xml(["hi", "Hola"]));
    writePushState(buildNextState([wording("hi", { es_ar: "Hola" })], {}), res);

    expect(pushed(androidXmlParser.read(res, "en_us").wordings).es_ar).toEqual({ hi: "Hola" });
  });
});

describe("folders written by i1n 1.x", () => {
  function age(folder: string, seconds: number): void {
    const time = new Date(Date.now() - seconds * 1000);
    fs.utimesSync(file(folder), time, time);
  }

  it("are read while there is no correct folder, and never deleted", () => {
    put("values", xml(["hi", "Hi"]));
    put("values-es_es", xml(["hi", "Hola"]));

    expect(pushed(androidXmlParser.read(res, "en_us").wordings).es_es).toEqual({ hi: "Hola" });

    androidXmlParser.write(res, [wording("hi", { es_es: "Buenas" })], languages("es_es"), "en_us");
    expect(get("values-es_es")).toBe(xml(["hi", "Hola"]));
    expect(get("values-es-rES")).toContain('<string name="hi">Buenas</string>');
    expect(nativeNotices("android-xml", res)[0]).toContain("values-es_es");
  });

  it("do not let a stale values/ overwrite what the old pull left in values-en_us", () => {
    put("values", xml(["hi", "Stale"]));
    put("values-en_us", xml(["hi", "Fresh"]));
    age("values", 100);
    writePushState(buildNextState([wording("hi", { en_us: "Fresh" })], {}), res);

    expect(pushed(androidXmlParser.read(res, "en_us").wordings)).toEqual({
      en_us: { hi: "Fresh" },
    });

    // After a new pull, values/ is the file that counts
    androidXmlParser.write(res, [wording("hi", { en_us: "Fresh" })], languages("en_us"), "en_us");
    put("values", xml(["hi", "Edited"]));
    age("values-en_us", 100);
    expect(pushed(androidXmlParser.read(res, "en_us").wordings).en_us).toEqual({ hi: "Edited" });
  });
});

describe("Android content that pull must keep", () => {
  const SOURCE = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<resources xmlns:tools="http://schemas.android.com/tools">',
    "    <!-- Greeting -->",
    '    <string name="hi" tools:ignore="TypographyDashes">Hi</string>',
    '    <string name="brand" translatable="false">Acme</string>',
    '    <color name="accent">#ff0000</color>',
    "</resources>",
    "",
  ].join("\r\n");

  it("changes only the values that differ", () => {
    put("values", SOURCE);
    androidXmlParser.write(
      res,
      [wording("hi", { en_us: "Hello", es_es: "Hola" }), wording("brand", { es_es: "Acmé" })],
      languages("en_us", "es_es"),
      "en_us",
    );

    expect(get("values")).toBe(SOURCE.replace(">Hi<", ">Hello<"));
    expect(get("values-es-rES")).not.toContain("brand");
  });

  it("round-trips quotes without changing the file or the server value", () => {
    const content = xml(["a", "it\\'s \\\"here\\\""], ["b", '"it\'s"'], ["c", "?attr/x"]);
    put("values", content);

    const { wordings } = androidXmlParser.read(res, "en_us");
    expect(pushed(wordings).en_us).toEqual({ a: 'it\'s "here"', b: '"it\'s"', c: "?attr/x" });

    androidXmlParser.write(res, wordings, languages("en_us"), "en_us");
    expect(get("values")).toBe(content);
  });

  it("keeps inline markup that the source uses", () => {
    put("values", xml(["a", "<b>Bold</b> move"]));
    androidXmlParser.write(
      res,
      [wording("a", { es_es: "<b>Jugada</b> <audaz>" })],
      languages("es_es"),
      "en_us",
    );
    expect(get("values-es-rES")).toContain("<b>Jugada</b> &lt;audaz&gt;");
  });

  it("keeps the push state out of res/ and still reads the old one", () => {
    put("values", xml(["hi", "Hi"]));
    const state = buildNextState([wording("hi", { en_us: "Hi" })], {});
    fs.writeFileSync(path.join(res, ".i1n-push-state.json"), JSON.stringify(state));

    expect(readPushState(res)).toEqual(state);
    writePushState(state, res);
    expect(fs.existsSync(path.join(root, ".i1n-push-state.json"))).toBe(true);
    expect(nativeNotices("android-xml", res)[0]).toContain(".i1n-push-state.json");
  });
});

describe("iOS", () => {
  const NAME = "Localizable.strings";
  const SOURCE = '/* Greeting */\n"hi" = "Hi";\n\n// keep me\nbare_key = "x";\n';

  it("writes the .lproj names Xcode uses and reuses existing ones", () => {
    put("en.lproj", SOURCE, NAME);
    put("es-AR.lproj", '"hi" = "Hola";\n', NAME);

    appleStringsParser.write(
      res,
      [wording("hi", { en_us: "Hello", es_ar: "Buenas", pt_br: "Oi", zh_cn: "嗨" })],
      languages("en_us", "es_ar", "pt_br", "zh_cn"),
      "en_us",
    );

    expect(folders()).toEqual(["en.lproj", "es-AR.lproj", "pt-BR.lproj", "zh-Hans.lproj"]);
    expect(get("en.lproj", NAME)).toBe(SOURCE.replace('"Hi"', '"Hello"'));
    expect(get("es-AR.lproj", NAME)).toBe('"hi" = "Buenas";\n');
  });

  it("reads folders as i1n codes and ignores Base.lproj", () => {
    put("en.lproj", SOURCE, NAME);
    put("es-AR.lproj", '"hi" = "Hola";\n', NAME);
    put("zh-Hans.lproj", '"hi" = "嗨";\n', NAME);
    put("Base.lproj", '"hi" = "Base";\n', NAME);

    expect(pushed(appleStringsParser.read(res, "en_us").wordings)).toEqual({
      en_us: { hi: "Hi", bare_key: "x" },
      es_ar: { hi: "Hola" },
      zh_cn: { hi: "嗨" },
    });
  });

  it("keeps the encoding of a UTF-16 file", () => {
    fs.mkdirSync(path.join(res, "en.lproj"));
    fs.writeFileSync(file("en.lproj", NAME), Buffer.from('\uFEFF"hi" = "Hi";\n', "utf16le"));

    appleStringsParser.write(res, [wording("hi", { en_us: "Hello" })], languages("en_us"), "en_us");

    expect(fs.readFileSync(file("en.lproj", NAME)).toString("utf16le")).toBe(
      '\uFEFF"hi" = "Hello";\n',
    );
  });
});
