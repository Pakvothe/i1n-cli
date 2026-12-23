import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { arbNotices, arbParser } from "../src/parsers/arb.js";
import { buildNextState, writePushState } from "../src/shared/push-state.js";
import type { Wording } from "../src/shared/types.js";

let dir: string;
beforeEach(() => (dir = fs.mkdtempSync(path.join(os.tmpdir(), "i1n-arb-"))));
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const put = (name: string, content: object) =>
  fs.writeFileSync(path.join(dir, name), JSON.stringify(content, null, 2) + "\n");
const get = (name: string) => JSON.parse(fs.readFileSync(path.join(dir, name), "utf-8"));
const files = () => fs.readdirSync(dir).filter((f) => f.endsWith(".arb")).sort();
const word = (key: string, value_json: Record<string, string>): Wording => ({
  key,
  namespace: "l10n",
  value_json,
});
const write = (wordings: Wording[], codes: string[], source = "en", removed: Wording[] = []) =>
  arbParser.write(dir, wordings, codes.map((code) => ({ code, name: code })), source, removed);

describe("ARB names for flutter gen-l10n", () => {
  test("updates the template in place and names new files as Flutter expects", () => {
    const template = {
      "@@locale": "en",
      hello: "Hello {name}",
      "@hello": { placeholders: { name: { type: "String" } } },
    };
    put("app_en.arb", template);

    write(
      [word("hello", { en_us: "Hello {name}", es_es: "Hola {name}" })],
      ["en_us", "es_es"],
    );

    expect(files()).toEqual(["app_en.arb", "app_es.arb"]);
    expect(get("app_en.arb")).toEqual(template);
    expect(get("app_es.arb")).toEqual({ "@@locale": "es", hello: "Hola {name}" });
  });

  test("adds a regional file only for the second variant of a language", () => {
    put("app_en.arb", { "@@locale": "en", a: "A" });

    write(
      [word("a", { en_us: "A", en_gb: "A gb", es_es: "A es", es_ar: "A ar" })],
      ["en_us", "en_gb", "es_es", "es_ar"],
    );

    expect(files()).toEqual(["app_en.arb", "app_en_GB.arb", "app_es.arb", "app_es_AR.arb"]);
    expect(get("app_es_AR.arb")["@@locale"]).toBe("es_AR");
    expect(get("app_es.arb").a).toBe("A es");
  });

  test("a single regional language goes in the base file and reads back as itself", () => {
    put("app_en.arb", { "@@locale": "en", a: "A" });

    write([word("a", { en_us: "A", es_ar: "Che" })], ["en_us", "es_ar"]);

    expect(files()).toEqual(["app_en.arb", "app_es.arb"]);
    expect(get("app_es.arb")["@@locale"]).toBe("es");
    const [read] = arbParser.read(dir, "en").wordings;
    expect(read.value_json).toEqual({ en: "A", es_ar: "Che" });
  });

  test.each([
    ["es_ar", "es_es", "app_es.arb", "app_es_ES.arb"],
    ["pt_br", "pt_pt", "app_pt.arb", "app_pt_PT.arb"],
  ])("adding a variant after %s keeps it and its unpushed keys (%s)", (first, second, base, regional) => {
    for (const order of [[first, second], [second, first]]) {
      for (const name of files()) fs.rmSync(path.join(dir, name));
      put("app_en.arb", { "@@locale": "en", a: "A" });
      write([word("a", { en_us: "A", [first]: "first" })], ["en_us", first]);
      put(base, { ...get(base), unpushed: "New" });

      const both = [word("a", { en_us: "A", [first]: "first", [second]: "second" })];
      write(both, ["en_us", ...order]);
      write(both, ["en_us", ...order]);

      expect(files()).toEqual(["app_en.arb", base, regional].sort());
      expect(get(base)).toMatchObject({ "@@x-i1n-locale": first, a: "first", unpushed: "New" });
      expect(get(regional).a).toBe("second");
      const read = arbParser.read(dir, "en").wordings.find((w) => w.key === "a");
      expect(read?.value_json).toEqual({ en: "A", [first]: "first", [second]: "second" });
    }
  });

  test("does not overwrite a file whose @@locale contradicts its name", () => {
    put("app_en_us.arb", { "@@locale": "en_us", a: "A" });
    put("app_es_ar.arb", { "@@locale": "es", a: "keep" });

    expect(() => write([word("a", { es_ar: "Che" })], ["es_ar"], "en_us")).toThrow("app_es_ar.arb");
    expect(get("app_es_ar.arb").a).toBe("keep");
  });

  test("a project with only 1.x names keeps them, also for new languages", () => {
    put("app_en_us.arb", { "@@locale": "en_us", a: "A" });
    put("app_es_es.arb", { "@@locale": "es_es", a: "viejo" });

    write(
      [word("a", { en_us: "A", es_es: "Hola", fr_fr: "Salut" })],
      ["en_us", "es_es", "fr_fr"],
      "en_us",
    );

    expect(files()).toEqual(["app_en_us.arb", "app_es_es.arb", "app_fr_fr.arb"]);
    expect(get("app_es_es.arb")).toEqual({ "@@locale": "es_es", a: "Hola" });
  });

  test("next to a 1.x copy the template is not rewritten, only loses deleted keys", () => {
    const template = { "@@locale": "en", a: "unpushed edit", gone: "Bye" };
    put("app_en.arb", template);
    put("app_en_us.arb", { "@@locale": "en_us", a: "old", gone: "Bye" });

    write([word("a", { en_us: "new" }), word("b", { en_us: "B" })], ["en_us"], "en_us");

    expect(get("app_en.arb")).toEqual(template);
    expect(get("app_en_us.arb")).toMatchObject({ a: "new", b: "B" });

    write([word("a", { en_us: "new" })], ["en_us"], "en_us", [word("gone", { en_us: "Bye" })]);

    expect(get("app_en.arb")).toEqual({ "@@locale": "en", a: "unpushed edit" });
  });

  // A dashboard fix pulled by 1.x only reaches its copy: the template is stale
  test.each([
    ["app_en_us.arb", true],
    ["app_en_us.arb", false],
    ["app_en_US.arb", true],
    ["app_en_US.arb", false],
  ])("following the notice never sends a stale template over %s (push state: %p)", (copy, withState) => {
    const server = [word("hello", { en_us: "Hi" })];
    put("app_en.arb", { "@@locale": "en", hello: "Hello", added: "New" });
    put(copy, { "@@locale": "en_us", hello: "Hi" });
    if (withState) writePushState(buildNextState(server, {}), dir);
    expect(arbNotices(dir, "en_us")[0]).toContain(`delete ${copy}, then run \`i1n pull\``);

    // 1. `i1n push` sends what it reads
    const read = arbParser.read(dir, "en_us").wordings;
    expect(Object.fromEntries(read.map((w) => [w.key, w.value_json]))).toEqual({
      hello: { en_us: "Hi" },
      added: { en_us: "New" },
    });
    // 2. delete the copy
    fs.rmSync(path.join(dir, copy));
    // 3. `i1n pull`
    write([...server, word("added", { en_us: "New" })], ["en_us"], "en_us");

    expect(files()).toEqual(["app_en.arb"]);
    expect(get("app_en.arb")).toMatchObject({ hello: "Hi", added: "New" });
    expect(arbNotices(dir, "en_us")).toEqual([]);
  });

  test("a template that says en_us still loses to the 1.x copy", () => {
    put("app_en.arb", { "@@locale": "en_us", hello: "Hello" });
    put("app_en_us.arb", { "@@locale": "en_us", hello: "Hi" });

    const [read] = arbParser.read(dir, "en_us").wordings;

    expect(read.value_json).toEqual({ en_us: "Hi" });
  });

  test.each([
    ["app_en.arb", "app_en_US.arb"],
    ["app_en_US.arb", "app_en.arb"],
  ])("without a 1.x copy, reads the edit made in %s, not the value in %s", (edited, stale) => {
    put(edited, { a: "edited" });
    put(stale, { a: "synced" });
    writePushState(buildNextState([word("a", { en_us: "synced" })], {}), dir);

    const [read] = arbParser.read(dir, "en").wordings;

    expect(read.value_json).toEqual({ en: "edited" });
  });

  test("removes only what was deleted on the server, not unpushed keys", () => {
    put("app_en.arb", { "@@locale": "en", gone: "Bye", "@gone": {}, unpushed: "New" });

    write([word("a", { en_us: "A" })], ["en_us"], "en", [word("gone", { en_us: "Bye" })]);

    expect(get("app_en.arb")).toEqual({ "@@locale": "en", unpushed: "New", a: "A" });
  });

  test("does not overwrite a file it could not parse", () => {
    fs.writeFileSync(path.join(dir, "app_es.arb"), "{ broken");

    expect(() => write([word("a", { es_es: "A" })], ["es_es"])).toThrow("app_es.arb");
    expect(fs.readFileSync(path.join(dir, "app_es.arb"), "utf-8")).toBe("{ broken");
  });

  test("tells which files gen-l10n rejects", () => {
    put("app_en.arb", {});
    put("app_es_AR.arb", {});
    expect(arbNotices(dir)).toEqual([]);

    put("app_en_us.arb", {});
    expect(arbNotices(dir)[0]).toContain("app_en_us.arb");
  });
});
