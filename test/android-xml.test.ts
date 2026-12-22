import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { androidXmlParser } from "../src/parsers/android-xml.js";
import type { Language, Wording } from "../src/shared/types.js";

const HEADER = '<?xml version="1.0" encoding="utf-8"?>';
const EN: Language = { code: "en", name: "English" };
const ES: Language = { code: "es", name: "Spanish" };
const RU: Language = { code: "ru_ru", name: "Russian" };

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "i1n-android-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function put(folder: string, ...body: string[]): void {
  fs.mkdirSync(path.join(dir, folder), { recursive: true });
  fs.writeFileSync(path.join(dir, folder, "strings.xml"), resources(...body), "utf-8");
}

function get(folder: string): string {
  return fs.readFileSync(path.join(dir, folder, "strings.xml"), "utf-8");
}

function resources(...body: string[]): string {
  return [HEADER, "<resources>", ...body, "</resources>", ""].join("\n");
}

function wording(key: string, value_json: Record<string, string>): Wording {
  return { key, namespace: "strings", value_json };
}

const MSGS = [
  '    <plurals name="msgs">',
  '        <item quantity="one">%d message</item>',
  '        <item quantity="other">%d messages</item>',
  "    </plurals>",
];
const DAYS = [
  '    <string-array name="days">',
  "        <item>Monday</item>",
  "        <item>Tuesday</item>",
  "    </string-array>",
];

describe("android-xml write: files without plurals or arrays", () => {
  it("appends new keys, keeps the rest and escapes quotes for Android", () => {
    put("values", '    <string name="old">Old</string>', "    <!-- note -->");
    androidXmlParser.write(
      dir,
      [
        wording("msgs_other", { en: "%d messages" }),
        wording("msgs_one", { en: "%d message", es: "%d mensaje" }),
        wording("b", { en: `"A" & <b>it's</b>` }),
        wording("a", { en: "" }),
      ],
      [EN, ES],
    );

    expect(get("values")).toBe(
      resources(
        '    <string name="old">Old</string>',
        "    <!-- note -->",
        '    <string name="a"></string>',
        `    <string name="b">\\"A\\" &amp; &lt;b&gt;it\\'s&lt;/b&gt;</string>`,
        '    <string name="msgs_one">%d message</string>',
        '    <string name="msgs_other">%d messages</string>',
      ),
    );
    expect(get("values-es")).toBe(
      resources('    <string name="msgs_one">%d mensaje</string>'),
    );
  });
});

describe("android-xml write: plurals", () => {
  it("leaves an unchanged file with plurals and arrays byte for byte", () => {
    put("values", '    <string name="app">App</string>', ...MSGS, ...DAYS);
    const before = get("values");

    const { wordings } = androidXmlParser.read(dir, "en");
    androidXmlParser.write(dir, wordings, [EN]);

    expect(get("values")).toBe(before);
  });

  it("does not change the keys sent to the server", () => {
    put("values", ...MSGS, ...DAYS);
    const { wordings } = androidXmlParser.read(dir, "en");
    expect(wordings.map((w) => w.key)).toEqual(["msgs_one", "msgs_other"]);
  });

  it("updates plural items with the server values", () => {
    put("values", ...MSGS);
    androidXmlParser.write(
      dir,
      [
        wording("msgs_one", { en: "%d new message" }),
        wording("msgs_other", { en: "%d <new> messages" }),
      ],
      [EN],
    );
    expect(get("values")).toBe(
      resources(
        '    <plurals name="msgs">',
        '        <item quantity="one">%d new message</item>',
        '        <item quantity="other">%d &lt;new&gt; messages</item>',
        "    </plurals>",
      ),
    );
  });

  it("writes plurals for a language with no local file, in CLDR order", () => {
    put("values", ...MSGS);
    androidXmlParser.write(
      dir,
      [
        wording("msgs_other", { en: "%d messages", ru_ru: "D" }),
        wording("msgs_many", { ru_ru: "C" }),
        wording("msgs_few", { ru_ru: "B" }),
        wording("msgs_one", { en: "%d message", ru_ru: "A" }),
      ],
      [EN, RU],
    );
    expect(get("values-ru-rRU")).toBe(
      resources(
        '    <plurals name="msgs">',
        '        <item quantity="one">A</item>',
        '        <item quantity="few">B</item>',
        '        <item quantity="many">C</item>',
        '        <item quantity="other">D</item>',
        "    </plurals>",
      ),
    );
  });

  it("repairs a language file that an older version flattened", () => {
    put("values", ...MSGS);
    put(
      "values-es",
      '    <string name="msgs_one">uno</string>',
      '    <string name="msgs_other">muchos</string>',
    );
    const { wordings } = androidXmlParser.read(dir, "en");
    androidXmlParser.write(dir, wordings, [EN, ES]);

    expect(get("values-es")).toBe(
      resources(
        '    <plurals name="msgs">',
        '        <item quantity="one">uno</item>',
        '        <item quantity="other">muchos</item>',
        "    </plurals>",
      ),
    );
  });

  it("omits a plural without `other` so Android falls back to the default language", () => {
    put("values", ...MSGS);
    androidXmlParser.write(
      dir,
      [
        wording("msgs_one", { en: "%d message", es: "uno" }),
        wording("msgs_other", { en: "%d messages" }),
      ],
      [ES],
    );
    expect(get("values-es")).toBe(resources());
  });

  it("keeps local quantities the server does not have", () => {
    put("values", ...MSGS);
    androidXmlParser.write(dir, [wording("msgs_one", { en: "1 message" })], [EN]);
    expect(get("values")).toBe(
      resources(
        '    <plurals name="msgs">',
        '        <item quantity="one">1 message</item>',
        '        <item quantity="other">%d messages</item>',
        "    </plurals>",
      ),
    );
  });

  it("keeps a plural the server does not know", () => {
    put("values", ...MSGS);
    androidXmlParser.write(dir, [wording("app", { en: "App" })], [EN]);
    expect(get("values")).toBe(
      resources(...MSGS, '    <string name="app">App</string>'),
    );
  });

  it("only groups the keys of declared plurals", () => {
    put("values", ...MSGS);
    androidXmlParser.write(
      dir,
      [
        wording("msgs_one", { en: "%d message" }),
        wording("msgs_other", { en: "%d messages" }),
        wording("step_one", { en: "First" }),
      ],
      [EN],
    );
    expect(get("values")).toBe(
      resources(...MSGS, '    <string name="step_one">First</string>'),
    );
  });

  it("keeps a string whose name matches a plural item when the file declares both", () => {
    put("values", '    <string name="msgs_one">%d message</string>', ...MSGS);
    const before = get("values");
    const { wordings } = androidXmlParser.read(dir, "en");
    androidXmlParser.write(dir, wordings, [EN]);
    expect(get("values")).toBe(before);
  });

  it("keeps the attributes of the plurals tag and the namespace they need", () => {
    fs.mkdirSync(path.join(dir, "values"));
    fs.writeFileSync(
      path.join(dir, "values/strings.xml"),
      `${HEADER}
<resources xmlns:tools="http://schemas.android.com/tools" xmlns:unused="urn:x">
    <plurals name="msgs" tools:ignore="UnusedQuantity">
        <item quantity="other">old</item>
    </plurals>
</resources>
`,
    );
    androidXmlParser.write(dir, [wording("msgs_other", { en: "new" })], [EN]);
    expect(get("values")).toBe(`${HEADER}
<resources xmlns:tools="http://schemas.android.com/tools" xmlns:unused="urn:x">
    <plurals name="msgs" tools:ignore="UnusedQuantity">
        <item quantity="other">new</item>
    </plurals>
</resources>
`);
  });
});

describe("android-xml write: arrays", () => {
  it("keeps each language's arrays and does not copy them to new languages", () => {
    const dias = DAYS.map((l) => l.replace("Monday", "Lunes").replace("Tuesday", "Martes"));
    put("values", ...DAYS);
    put("values-es", ...dias);
    androidXmlParser.write(
      dir,
      [wording("app", { en: "App", es: "App", ru_ru: "App" })],
      [EN, ES, RU],
    );
    const app = '    <string name="app">App</string>';
    expect(get("values")).toBe(resources(...DAYS, app));
    expect(get("values-es")).toBe(resources(...dias, app));
    expect(get("values-ru-rRU")).toBe(resources(app));
  });

  it("keeps <array>, <integer-array> and self-closing arrays", () => {
    const body = [
      '    <string-array name="empty"/>',
      '    <integer-array name="n"><item>1</item></integer-array>',
      '    <array name="mixed"><item>@string/a</item></array>',
    ];
    put("values", ...body);
    androidXmlParser.write(dir, [], [EN]);
    expect(get("values")).toBe(resources(...body));
  });

  it("does not resurrect commented-out plurals and arrays", () => {
    put("values", "    <!--", ...MSGS, ...DAYS, "    -->");
    androidXmlParser.write(dir, [wording("app", { en: "App" })], [EN]);
    expect(get("values")).toBe(
      resources("    <!--", ...MSGS, ...DAYS, "    -->", '    <string name="app">App</string>'),
    );
  });
});
