import { describe, expect, test } from "bun:test";

import { runCheck } from "../src/shared/check";
import { generateTypeDefinitions } from "../src/shared/codegen";

/** Placeholder errors `i1n check` reports for one translation. */
function problems(source: string, translated: string, lang = "es_ar"): string[] {
  const report = runCheck({ sourceLocale: "en_us" }, [
    { key: "k", namespace: "common", value_json: { en_us: source, [lang]: translated } },
  ]);
  return report.issues.filter(i => i.type === "placeholder_mismatch").map(i => i.detail);
}

const ACCOUNTS = "You have {n, plural, one {# account} other {# accounts}}";

describe("runCheck accepts correct ICU translations", () => {
  const cases: [name: string, source: string, translated: string, lang?: string][] = [
    ["translated plural", ACCOUNTS, "Tenés {n, plural, one {# cuenta} other {# cuentas}}"],
    [
      "more categories than the source",
      ACCOUNTS,
      "У вас {n, plural, one {# счёт} few {# счёта} many {# счетов} other {# счёта}}",
      "ru_ru",
    ],
    ["fewer categories than the source", ACCOUNTS, "{n, plural, other {#件のアカウント}}", "ja_jp"],
    [
      "number spelled out where the category is a single number",
      ACCOUNTS,
      "Tenés {n, plural, one {una cuenta} other {# cuentas}}",
    ],
    ["{n} instead of #", ACCOUNTS, "Tenés {n, plural, one {{n} cuenta} other {{n} cuentas}}"],
    [
      "number moved inside the branches",
      "{n} {n, plural, one {account} other {accounts}}",
      "{n, plural, one {# cuenta} other {# cuentas}}",
    ],
    [
      "variable moved inside every branch",
      "{name} has {n, plural, one {# file} other {# files}}",
      "{n, plural, one {{name} tiene # archivo} other {{name} tiene # archivos}}",
    ],
    [
      "same plural used twice for agreement",
      "{n, plural, one {# new file} other {# new files}}",
      "{n, plural, one {# archivo} other {# archivos}} {n, plural, one {nuevo} other {nuevos}}",
    ],
    [
      "select",
      "{g, select, male {He left} female {She left} other {They left}}",
      "{g, select, male {Él se fue} female {Ella se fue} other {Se fueron}}",
    ],
    [
      "ordinal categories",
      "{n, selectordinal, one {#st} two {#nd} few {#rd} other {#th}} place",
      "{n, selectordinal, other {#.º}} puesto",
    ],
    [
      "plural nested in select, with offset and =N",
      "{g, select, a {{n, plural, offset:1 =0 {nobody} one {{who} and # other} other {{who} and # others}}} other {none}}",
      "{g, select, a {{n, plural, offset:1 =0 {nadie} one {{who} y # más} other {{who} y # más}}} other {ninguno}}",
    ],
    [
      "different spacing (ARB style)",
      "{n,plural, =0{No files} other{{n} files}}",
      "{ n, plural, =0 {Sin archivos} other {{n} archivos} }",
    ],
  ];
  for (const [name, source, translated, lang] of cases) {
    test(name, () => expect(problems(source, translated, lang)).toEqual([]));
  }
});

describe("runCheck still reports broken ICU translations", () => {
  const cases: [name: string, source: string, translated: string, detail: string, lang?: string][] = [
    [
      "renamed argument",
      ACCOUNTS,
      "Tenés {cant, plural, one {# cuenta} other {# cuentas}}",
      "missing: {n, plural}, n; unexpected: {cant, plural}",
    ],
    [
      "changed type",
      ACCOUNTS,
      "Tenés {n, selectordinal, one {# cuenta} other {# cuentas}}",
      "missing: {n, plural}; unexpected: {n, selectordinal}",
    ],
    ["plural replaced by plain text", ACCOUNTS, "Tenés {n} cuentas", "missing: {n, plural}"],
    [
      "translated select key",
      "{g, select, male {He} other {They}}",
      "{g, select, hombre {Él} other {Elles}}",
      "missing: {g, select} male; unexpected: {g, select} hombre",
    ],
    [
      "dropped =0",
      "{n, plural, =0 {No files} other {# files}}",
      "{n, plural, other {# archivos}}",
      "missing: {n, plural} =0",
    ],
    [
      "changed offset",
      "{n, plural, offset:1 other {# more}}",
      "{n, plural, other {# más}}",
      "missing: {n, plural, offset:1}; unexpected: {n, plural}",
    ],
    [
      "dropped # in other",
      ACCOUNTS,
      "Tenés {n, plural, one {# cuenta} other {cuentas}}",
      "missing: n (n: other)",
    ],
    [
      "dropped # in a category that covers 1, 21, 31…",
      ACCOUNTS,
      "У вас {n, plural, one {один счёт} few {# счёта} many {# счетов} other {# счёта}}",
      "missing: n (n: one)",
      "ru_ru",
    ],
    [
      "variable lost in a single branch",
      "{n, plural, one {{who} sent # file} other {{who} sent # files}}",
      "{n, plural, one {{who} mandó # archivo} other {Mandaron # archivos}}",
      "missing: who (n: other)",
    ],
    [
      "translated variable inside the branches",
      "{n, plural, one {{who} sent # file} other {{who} sent # files}}",
      "{n, plural, one {{quien} mandó # archivo} other {{quien} mandó # archivos}}",
      "missing: who; unexpected: quien",
    ],
  ];
  for (const [name, source, translated, detail, lang] of cases) {
    test(name, () =>
      expect(problems(source, translated, lang)).toEqual([
        `Placeholders differ from en_us (${detail})`,
      ]),
    );
  }

  test("unbalanced braces or a missing other branch", () => {
    const detail =
      "Invalid ICU message: check its braces and that every plural/select has an other branch";
    expect(problems(ACCOUNTS, "Tenés {n, plural, one {# cuenta} other {# cuentas}")).toEqual([detail]);
    expect(problems(ACCOUNTS, "Tenés {n, plural, one {# cuenta}}")).toEqual([detail]);
  });
});

describe("runCheck never fails where it used to pass", () => {
  test("untranslated copy of an ICU message", () => {
    // Wrong in Russian (21 also takes `one`), but it passed before ICU support.
    const source = "{n, plural, one {1 item} other {# items}}";
    expect(problems(source, source, "ru_ru")).toEqual([]);
  });

  test("text that only looks like ICU keeps the plain comparison", () => {
    expect(problems("{n, plural, one {a}", "{n, plural, one {b}")).toEqual([
      "Placeholders differ from en_us (missing: n, plural, one {a; unexpected: n, plural, one {b)",
    ]);
  });
});

describe("generateTypeDefinitions with ICU messages", () => {
  const typeOf = (text: string, key = "k") =>
    generateTypeDefinitions([{ key, namespace: "common", value_json: { en_us: text } }], "en_us")
      .split("\n")
      .find(line => line.includes('"common.'))
      ?.trim();

  test("plural argument is a number", () => {
    expect(typeOf(ACCOUNTS)).toBe('"common.k": { n: number };');
  });

  test("variables inside branches, select and formatted arguments", () => {
    expect(
      typeOf(
        "{g, select, a {{who} paid {total, number}} other {{n, plural, one {{n} item} other {# items}} on {day, date, short}}}",
      ),
    ).toBe(
      '"common.k": { g: string; who: string; total: number; day: Date | number; n: number };',
    );
  });

  test("ICU message inside a _one/_other group", () => {
    expect(typeOf("{g, select, a {{count} x} other {y}}", "k_one")).toBe(
      '"common.k": { count: number; g: string };',
    );
  });

  test("texts without ICU keep their types", () => {
    expect(typeOf("Hi {{name}}, {total, number}")).toBe(
      '"common.k": { name: string; "total, number": string };',
    );
  });
});
