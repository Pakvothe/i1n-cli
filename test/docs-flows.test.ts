/**
 * What someone following the docs runs: next-intl with one file per locale, no
 * terminal, and no server. The built `dist/cli.js` on Node, against a fake
 * `cli-sync` on localhost with invented data; production is never contacted.
 *
 * `I1N_TEST_NODE` runs the same flows on another Node binary.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { singleFileLocales, writeSingleFiles } from "../src/parsers/single-file";
import { jsonNestedParser } from "../src/parsers/json-nested";
import { generateTypeDefinitions } from "../src/shared/codegen";
import { localeForCode } from "../src/shared/languages";
import { withUnsyncedTexts } from "../src/shared/local-files";
import { detect } from "../src/detector";

const ROOT = path.resolve(import.meta.dir, "..");
const CLI = path.join(ROOT, "dist", "cli.js");
const NODE = process.env.I1N_TEST_NODE || "node";
const PROJECT_ID = "30000000-0000-4000-8000-000000000001";

type Row = { namespace: string; key: string; value_json: Record<string, string>; updated_at: string };
let rows: Row[] = [];
let headersSeen: Headers[] = [];
let wordingLimit = 1000;
let translateCost = 0;
let server: ReturnType<typeof Bun.serve>;

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "i1n-docs-"));
const write = (file: string, data: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
};
const read = (file: string) => JSON.parse(fs.readFileSync(file, "utf-8"));
const language = (code: string) => ({ code, name: code });

function respond(action: string, params: any): unknown {
  switch (action) {
    case "pull":
      return {
        wordings: rows,
        languages: [...new Set(rows.flatMap((r) => Object.keys(r.value_json)))].sort(),
        namespaces: [...new Set(rows.map((r) => r.namespace))].sort(),
      };
    case "pull-revisions":
      return { revisions: rows.map(({ namespace, key, updated_at }) => ({ namespace, key, updated_at })) };
    case "push": {
      for (const w of params.wordings) {
        rows.push({ ...w, updated_at: "2026-01-01T00:00:00.000Z" });
      }
      return { created: params.wordings.length, updated: 0, conflicts: [] };
    }
    case "project-limits":
      return {
        plan_id: "pro",
        is_locked: false,
        wordings: { used: rows.length, limit: wordingLimit },
        languages: { active: [], used: [], limit: 10, remaining_slots: 10 },
        credits: { used: 0, limit: 100 },
        supported_codes: ["en_us", "en_gb", "es_es"],
        available_languages: [],
      };
    case "estimate-translate":
      return { estimated_cost: translateCost, cache_count: 0, ai_count: 0, available_credits: 100, credits_limit: 100 };
    case "translate":
      return { cached: {}, queued: 0, credits_used: 0 };
    default:
      return { error: `unknown action ${action}` };
  }
}

async function cli(cwd: string, args: string[], url = `http://127.0.0.1:${server.port}`) {
  const proc = Bun.spawn([NODE, CLI, ...args], {
    cwd,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: cwd,
      I1N_SUPABASE_URL: url,
      I1N_SUPABASE_ANON_KEY: "invented-anon-key",
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code: await proc.exited, output: Bun.stripANSI(out + err) };
}

/** A next-intl project as its quick start leaves it, already linked to i1n. */
function nextIntlProject(): string {
  const dir = tmp();
  write(path.join(dir, "package.json"), { dependencies: { "next-intl": "^4" } });
  write(path.join(dir, "messages/en.json"), {
    title: "Hello {name}",
    HomePage: { greeting: "Welcome", cta: { label: "Start" } },
  });
  write(path.join(dir, "i1n.config.json"), {
    apiKey: "i1n_invented",
    projectId: PROJECT_ID,
    localesDir: "messages",
    sourceLocale: "en",
    format: "nested-json",
    framework: "next-intl",
  });
  return dir;
}

beforeAll(async () => {
  const build = Bun.spawn([process.execPath, "run", "build"], { cwd: ROOT, stdout: "ignore", stderr: "pipe" });
  if ((await build.exited) !== 0) throw new Error(await new Response(build.stderr).text());
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      headersSeen.push(request.headers);
      const { action, params } = (await request.json()) as { action: string; params: unknown };
      return Response.json(respond(action, params));
    },
  });
}, 60_000);

afterAll(() => server.stop(true));
beforeEach(() => {
  rows = [];
  headersSeen = [];
  wordingLimit = 1000;
  translateCost = 0;
});

describe("next-intl with messages/en.json", () => {
  test("push finds every key, with namespaces from the top level", async () => {
    const dir = nextIntlProject();
    const { code, output } = await cli(dir, ["push"]);

    expect(output).not.toContain("No translation keys found");
    expect(code).toBe(0);
    expect(rows.map((r) => `${r.namespace}/${r.key}=${r.value_json.en_us}`).sort()).toEqual([
      "HomePage/cta.label=Start",
      "HomePage/greeting=Welcome",
      "common/title=Hello {name}",
    ]);
    const [headers] = headersSeen;
    expect(headers.get("x-i1n-key")).toBe("i1n_invented");
    expect(headers.get("apikey")).toBe("invented-anon-key");
    expect(headers.get("authorization")).toBe("Bearer invented-anon-key");
    expect(headers.get("content-type")).toBe("application/json");
  });

  test("pull keeps en.json as it was, adds es.json and types {name}", async () => {
    const dir = nextIntlProject();
    const before = fs.readFileSync(path.join(dir, "messages/en.json"), "utf-8");
    await cli(dir, ["push"]);
    for (const row of rows) row.value_json.es_es = `es ${row.value_json.en_us}`;

    const { code } = await cli(dir, ["pull"]);

    expect(code).toBe(0);
    expect(fs.readFileSync(path.join(dir, "messages/en.json"), "utf-8")).toBe(before);
    expect(read(path.join(dir, "messages/es.json"))).toEqual({
      title: "es Hello {name}",
      HomePage: { greeting: "es Welcome", cta: { label: "es Start" } },
    });
    expect(fs.readdirSync(path.join(dir, "messages")).sort()).toEqual([".i1n-push-state.json", "en.json", "es.json", "i1n.d.ts"]);
    expect(fs.readFileSync(path.join(dir, "messages/i1n.d.ts"), "utf-8")).toContain(
      '"common.title": { name: string };',
    );

    // Nothing left to send: what was written reads back as what the server has
    const again = await cli(dir, ["push"]);
    expect(again.code).toBe(0);
    expect(rows.length).toBe(3);
  });
});

describe("no terminal, no server", () => {
  test("init </dev/null says it needs a terminal, without a stack trace", async () => {
    const { code, output } = await cli(tmp(), ["init"]);

    expect(code).toBe(1);
    expect(output).toContain("needs a terminal");
    expect(output).not.toContain("ERR_TTY_INIT_FAILED");
  });

  test("an unreachable server is reported as such", async () => {
    const { code, output } = await cli(nextIntlProject(), ["pull"], "http://127.0.0.1:9");

    expect(code).toBe(1);
    expect(output).toContain("Failed to send a request to the Edge Function");
  });
});

describe("one file per locale", () => {
  test("round trip keeps dotted keys, a common object and lists", () => {
    const dir = tmp();
    const file = path.join(dir, "en.json");
    const content = {
      "a.b": "literal",
      common: { ok: "OK" },
      Nav: { items: ["x", "y"], home: "Home" },
      count: 3,
    };
    write(file, content);

    const { wordings } = jsonNestedParser.read(dir, "en");
    writeSingleFiles(dir, wordings.map((w) => ({ ...w, value_json: { en_us: w.value_json.en } })), [language("en_us")]);

    expect(read(file)).toEqual({ ...content, count: "3" });
    expect(jsonNestedParser.read(dir, "en").wordings).toEqual(wordings);
  });

  test("a common object with no text left keeps its lists and nulls", () => {
    const dir = tmp();
    const file = path.join(dir, "en.json");
    const write_en = [{ namespace: "common", key: "title", value_json: { en_us: "x" } }];
    for (const common of [{ items: ["a"], deep: { list: ["b"], none: null } }, ["a"], null]) {
      write(file, { title: "x", common });
      writeSingleFiles(dir, write_en, [language("en_us")]);
      expect(read(file)).toEqual({ title: "x", common });
    }

    // Text the server no longer has goes; the list beside it stays
    write(file, { title: "x", common: { gone: "bye", items: ["a"] } });
    writeSingleFiles(dir, write_en, [language("en_us")]);
    expect(read(file)).toEqual({ title: "x", common: { items: ["a"] } });
  });

  test("new files follow the naming of the existing ones", () => {
    const dir = tmp();
    write(path.join(dir, "en-US.json"), { a: "A" });
    writeSingleFiles(dir, [{ namespace: "common", key: "a", value_json: { pt_br: "A" } }], [language("pt_br")]);

    expect(singleFileLocales(dir)).toEqual(["en-US", "pt-BR"]);
  });

  test("a second variant doesn't overwrite the first", () => {
    const dir = tmp();
    write(path.join(dir, "es.json"), { a: "España" });
    writeSingleFiles(dir, [{ namespace: "common", key: "a", value_json: { es_ar: "Argentina" } }], [language("es_ar")]);

    expect(read(path.join(dir, "es.json"))).toEqual({ a: "España" });
    expect(read(path.join(dir, "es-AR.json"))).toEqual({ a: "Argentina" });
  });

  test("a broken file is not overwritten", () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, "en.json"), "{ nope");

    expect(() =>
      writeSingleFiles(dir, [{ namespace: "common", key: "a", value_json: { en_us: "A" } }], [language("en_us")]),
    ).toThrow("not a valid JSON object");
    expect(fs.readFileSync(path.join(dir, "en.json"), "utf-8")).toBe("{ nope");
  });

  test("locale folders still win over files beside them", () => {
    const dir = tmp();
    write(path.join(dir, "en/common.json"), { a: "A" });
    write(path.join(dir, "de.json"), { b: "B" });

    expect(singleFileLocales(dir)).toEqual([]);
    expect(jsonNestedParser.read(dir, "en").wordings.map((w) => w.key)).toEqual(["a"]);
  });
});

/** `push --translate` ends in an automatic pull, which keeps what the server never got. */
describe("a text the plan limit held back survives the automatic pull", () => {
  async function pushOverLimit(messages: unknown, locale: string) {
    const dir = nextIntlProject();
    const file = path.join(dir, `messages/${locale}.json`);
    fs.rmSync(path.join(dir, "messages/en.json"));
    write(file, messages);
    wordingLimit = 1;
    translateCost = 1;
    const { code, output } = await cli(dir, ["push", "--translate"]);
    expect(output).toContain("Wording limit reached");
    expect(code).toBe(0);
    expect(rows.length).toBe(1);
    return read(file);
  }

  for (const locale of ["en", "en_us"]) {
    test(`${locale}.json: "common.ok" was pushed, the root "ok" was not`, async () => {
      const messages = { common: { ok: "Nested" }, ok: "Root" };
      expect(await pushOverLimit(messages, locale)).toEqual(messages);
    });

    test(`${locale}.json: the root "ok" was pushed, "common.ok" was not`, async () => {
      const messages = { ok: "Root", common: { ok: "Nested" } };
      expect(await pushOverLimit(messages, locale)).toEqual(messages);
    });

    test(`${locale}.json: two keys that never collide`, async () => {
      const messages = { first: "One", second: "Two" };
      expect(await pushOverLimit(messages, locale)).toEqual(messages);
    });

    test(`${locale}.json: a key inside a namespace and the one that repeats it`, async () => {
      const messages = { Nav: { Nav: { home: "Twice" }, home: "Once" } };
      expect(await pushOverLimit(messages, locale)).toEqual(messages);
    });
  }
});

describe("with a folder per language, the automatic pull", () => {
  test("keeps the same key of two namespace files", async () => {
    const dir = nextIntlProject();
    fs.rmSync(path.join(dir, "messages/en.json"));
    write(path.join(dir, "messages/en_us/common.json"), { ok: "Common" });
    write(path.join(dir, "messages/en_us/auth.json"), { ok: "Auth" });
    wordingLimit = 1;
    translateCost = 1;

    expect((await cli(dir, ["push", "--translate"])).code).toBe(0);

    expect(rows.length).toBe(1);
    expect(read(path.join(dir, "messages/en_us/common.json"))).toEqual({ ok: "Common" });
    expect(read(path.join(dir, "messages/en_us/auth.json"))).toEqual({ ok: "Auth" });
  });

  test('takes "auth.login" on the server and "login" in auth.json as one entry', () => {
    const dir = tmp();
    write(path.join(dir, "en/auth.json"), { login: "Mine" });
    const pulled = [{ namespace: "auth", key: "auth.login", value_json: { en: "Old" } }];
    const state = {
      version: 2 as const,
      wordings: { "auth:auth.login": { values: { en: "Mine" }, unconfirmed: ["en"] } },
    };

    const { wordings } = jsonNestedParser.read(dir, "en");

    expect(withUnsyncedTexts(pulled, ["en"], wordings, "nested-json", state, dir)).toEqual([
      { namespace: "auth", key: "auth.login", value_json: { en: "Mine" } },
    ]);
  });
});

describe("source locale written short", () => {
  test("picks the variant the server would", () => {
    expect(localeForCode("en", ["en_gb", "en_us"])).toBe("en_us");
    expect(localeForCode("en-US", ["en_us"])).toBe("en_us");
    expect(localeForCode("es", ["es_ar", "es_es"])).toBe("es_es");
    expect(localeForCode("es", ["es_ar"])).toBeNull();
    expect(localeForCode("ja", ["ja_jp"])).toBe("ja_jp");
  });

  test("types get the variables with 'en' as with 'en_us'", () => {
    const wordings = [{ namespace: "common", key: "hi", value_json: { en_us: "Hi {name}" } }];

    expect(generateTypeDefinitions(wordings, "en")).toBe(generateTypeDefinitions(wordings, "en_us"));
    expect(generateTypeDefinitions(wordings, "en")).toContain('"common.hi": { name: string };');
  });
});

test("init's detection reads the source locale from the only file there is", () => {
  const dir = tmp();
  write(path.join(dir, "package.json"), { dependencies: { "next-intl": "^4" } });
  write(path.join(dir, "messages/de.json"), { a: "A" });

  expect(detect(dir)?.sourceLocale).toBe("de");
});
