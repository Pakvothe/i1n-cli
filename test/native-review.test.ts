import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { androidXmlParser } from "../src/parsers/android-xml.js";
import { appleStringsParser } from "../src/parsers/apple-strings.js";
import { nativeNotices } from "../src/parsers/native-locales.js";
import {
  buildNextState,
  diffThreeWay,
  markUnconfirmed,
  readPushState,
  removedOnServer,
  writePushState,
} from "../src/shared/push-state.js";
import type { I1nParser, Language, Wording } from "../src/shared/types.js";

let root: string;
let res: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "i1n-review-"));
  res = path.join(root, "res");
  fs.mkdirSync(res);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const XML = "strings.xml";
const STRINGS = "Localizable.strings";
const LANGS: Language[] = [{ code: "en_us", name: "English" }];

function put(folder: string, content: string, name = XML): void {
  fs.mkdirSync(path.join(res, folder), { recursive: true });
  fs.writeFileSync(path.join(res, folder, name), content);
}

function get(folder: string, name = XML): string {
  return fs.readFileSync(path.join(res, folder, name), "utf-8");
}

function resources(...body: string[]): string {
  return ["<resources>", ...body, "</resources>", ""].join("\n");
}

function wording(key: string, value: string, namespace = "strings"): Wording {
  return { key, namespace, value_json: { en_us: value } };
}

function read(parser: I1nParser): Record<string, string> {
  return Object.fromEntries(
    parser.read(res, "en_us").wordings.map((w) => [w.key, w.value_json.en_us]),
  );
}

/** What `pull` does with the parser and the push state. */
function pull(parser: I1nParser, server: Wording[]): void {
  const removed = removedOnServer(readPushState(res), server);
  parser.write(res, server, LANGS, "en_us", removed);
  writePushState(buildNextState(server, {}), res);
}

/** Keys the next `push` would send. */
function toPush(parser: I1nParser, server: Wording[]): string[] {
  return diffThreeWay(parser.read(res, "en_us").wordings, server, readPushState(res)).toPush.map(
    (w) => w.key,
  );
}

describe("folders with Android qualifiers", () => {
  it("are neither read nor reported as old folders", () => {
    put("values", resources('<string name="hi">Hi</string>'));
    for (const folder of [
      "values-es-land",
      "values-es-v21",
      "values-en-ldpi",
      "values-es-port",
      "values-es-car",
    ]) {
      put(folder, resources('<string name="other">x</string>'));
    }

    expect(read(androidXmlParser)).toEqual({ hi: "Hi" });
    expect(androidXmlParser.read(res, "en_us").warnings).toEqual([]);
    expect(nativeNotices("android-xml", res)).toEqual([]);
  });

  it("still reports the ones 1.x wrote", () => {
    put("values", resources('<string name="hi">Hi</string>'));
    put("values-es_ar", resources('<string name="hi">Hola</string>'));

    expect(nativeNotices("android-xml", res)[0]).toContain("values-es_ar");
  });
});

describe("what push reads", () => {
  it("skips commented Android strings and plural items", () => {
    put(
      "values",
      resources(
        '<string name="title">New</string>',
        '<!-- <string name="title">Old</string> -->',
        '<!-- <string name="gone">Gone</string> -->',
        '<plurals name="files">',
        '  <item quantity="other">%d files</item>',
        '  <!-- <item quantity="other">old files</item> -->',
        "</plurals>",
      ),
    );

    expect(read(androidXmlParser)).toEqual({ title: "New", files_other: "%d files" });
  });

  it("skips commented iOS entries and does not add them back", () => {
    const content = '"title" = "New";\n/*\n"gone" = "Gone";\n*/\n// "also" = "x";\n';
    put("en.lproj", content, STRINGS);

    expect(read(appleStringsParser)).toEqual({ title: "New" });

    appleStringsParser.write(res, [wording("title", "New")], LANGS, "en_us");
    expect(get("en.lproj", STRINGS)).toBe(content);
  });

  it("reads Android strings with other attributes, not the untranslatable ones", () => {
    put(
      "values",
      resources(
        '<string name="a" formatted="false">50%</string>',
        '<string tools:ignore="TypographyDashes" name="b">1-2</string>',
        '<string name="c" translatable="false">Brand</string>',
        '<plurals name="files" tools:ignore="x"><item quantity="other" tools:ignore="y">%d</item></plurals>',
      ),
    );
    put("values-es", resources('<string name="c">Marca</string>'));

    expect(read(androidXmlParser)).toEqual({ a: "50%", b: "1-2", files_other: "%d" });
    expect(androidXmlParser.read(res, "en_us").wordings.map((w) => w.key)).not.toContain("c");
  });

  it("reads bare iOS keys", () => {
    put("en.lproj", 'bare_key = "x";\n', STRINGS);
    expect(read(appleStringsParser)).toEqual({ bare_key: "x" });
  });
});

describe("keys deleted on the server", () => {
  const server = [wording("keep", "Keep"), wording("drop", "Drop")];
  const later = [server[0]!];

  it("leave the Android files and are not pushed again", () => {
    put("values", resources('    <string name="keep">Keep</string>'));
    pull(androidXmlParser, server);
    put(
      "values",
      get("values").replace(
        "</resources>",
        '    <string name="handmade">Mine</string>\n</resources>',
      ),
    );

    pull(androidXmlParser, later);

    expect(get("values")).toBe(
      resources('    <string name="keep">Keep</string>', '    <string name="handmade">Mine</string>'),
    );
    expect(toPush(androidXmlParser, later)).toEqual(["handmade"]);
  });

  it("leave the iOS files and are not pushed again", () => {
    const keep = wording("keep", "Keep", "localizable");
    put("en.lproj", '"keep" = "Keep";\n', STRINGS);
    pull(appleStringsParser, [keep, wording("drop", "Drop", "localizable")]);
    expect(get("en.lproj", STRINGS)).toContain('"drop" = "Drop";');

    pull(appleStringsParser, [keep]);

    expect(read(appleStringsParser)).toEqual({ keep: "Keep" });
    expect(toPush(appleStringsParser, [keep])).toEqual([]);
  });

  it("stay if they were edited since the last sync", () => {
    put("values", resources('<string name="keep">Keep</string>'));
    pull(androidXmlParser, server);
    put("values", get("values").replace(">Drop<", ">Edited<"));

    pull(androidXmlParser, later);

    expect(read(androidXmlParser)).toEqual({ keep: "Keep", drop: "Edited" });
  });

  it("take their plural with them, but never leave one without `other`", () => {
    const plural = [
      wording("keep", "Keep"),
      wording("files_one", "%d file"),
      wording("files_other", "%d files"),
    ];
    put(
      "values",
      resources(
        '<string name="keep">Keep</string>',
        '<plurals name="files">',
        '  <item quantity="one">%d file</item>',
        '  <item quantity="other">%d files</item>',
        "</plurals>",
      ),
    );
    pull(androidXmlParser, plural);

    pull(androidXmlParser, [plural[0]!, plural[1]!]);
    expect(get("values")).toContain('quantity="other"');

    // Once every synced item is gone, the whole block goes
    writePushState(buildNextState(plural, {}), res);
    pull(androidXmlParser, [plural[0]!]);
    expect(get("values")).not.toContain("plurals");
  });

  it("do not come back from a leftover 1.x folder", () => {
    put("values", resources('<string name="keep">Keep</string>'));
    put("values-en_us", resources('<string name="drop">Drop</string>'));
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(path.join(res, "values-en_us", XML), old, old);
    writePushState(buildNextState(server, {}), res);

    pull(androidXmlParser, later);

    expect(toPush(androidXmlParser, later)).toEqual([]);
  });

  it("are not inferred from a push the server only applied in part", () => {
    const pushed = { "strings:drop": { en_us: "Drop" } };
    const state = buildNextState(later, pushed);
    markUnconfirmed(state, pushed, new Set(["strings:drop"]));
    put("values", resources('<string name="keep">Keep</string>', '<string name="drop">Drop</string>'));
    writePushState(state, res);

    pull(androidXmlParser, later);

    expect(read(androidXmlParser)).toEqual({ keep: "Keep", drop: "Drop" });
  });
});

describe("quotes at both ends", () => {
  it.each([
    [`"Tap" to see Bob's "profile"`, `\\"Tap\\" to see Bob\\'s \\"profile\\"`],
    [`"Save" and "Exit"`, `\\"Save\\" and \\"Exit\\"`],
  ])("escapes %s", (value, encoded) => {
    put("values", resources('<string name="hi">Hi</string>'));
    androidXmlParser.write(res, [wording("hi", value)], LANGS, "en_us");

    expect(get("values")).toContain(`>${encoded}<`);
    expect(read(androidXmlParser).hi).toBe(value);
  });

  // Each one is read as `push` does and written again as `pull` does
  it.each([
    [String.raw`\"Hello\"`],
    [String.raw`\"It\'s here\"`],
    [String.raw`<b>\"Hello\"</b>`],
    [String.raw`"He said \"hi\""`],
  ])("keeps the quotes of %s through push and pull", (body: string) => {
    put("values", resources(`<string name="hi">${body}</string>`));
    const pushed = read(androidXmlParser).hi!;

    // The file has another value by the time `pull` writes, so it is replaced
    put("values", resources('<string name="hi"><b>old</b></string>'));
    androidXmlParser.write(res, [wording("hi", pushed)], LANGS, "en_us");

    expect(get("values")).toContain(`>${body}</string>`);
  });

  it("keeps the quotes of a plural item through push and pull", () => {
    const item = String.raw`<item quantity="other">\"%d\"</item>`;
    put("values", resources(`<plurals name="files">${item}</plurals>`));
    const pushed = read(androidXmlParser).files_other!;

    put("values", resources('<plurals name="files"><item quantity="other">old</item></plurals>'));
    androidXmlParser.write(res, [wording("files_other", pushed)], LANGS, "en_us");

    expect(get("values")).toContain(item);
  });

  it("leaves a wrapped value as it is", () => {
    put("values", resources('<string name="hi">Hi</string>'));
    androidXmlParser.write(res, [wording("hi", `"  Bob's  "`)], LANGS, "en_us");

    expect(get("values")).toContain(`>"  Bob's  "<`);
  });
});
