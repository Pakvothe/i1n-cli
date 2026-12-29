/**
 * A plan limit must never remove texts from the local files: the built CLI and
 * the real MCP handlers against a fake server on localhost with invented data.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");
const CLI = path.join(ROOT, "dist", "cli.js");
const PROJECT_ID = "30000000-0000-4000-8000-000000000002";

type Wording = { namespace: string; key: string; value_json: Record<string, string>; updated_at: string };

let server: ReturnType<typeof Bun.serve>;
const dirs: string[] = [];
let dir = "";
let requests: { action: string; params: any }[] = [];
let remote: Wording[] = [];
let wordingLimit = 100;
let wordingUsed = 0;
let remainingSlots = 5;
let pushWarning: string | undefined;
let emptyLangs: string[] = [];

const wording = (namespace: string, key: string, value_json: Record<string, string>): Wording =>
  ({ namespace, key, value_json, updated_at: "2026-01-01T00:00:00Z" });

beforeAll(async () => {
  const build = Bun.spawn([process.execPath, "run", "build"], { cwd: ROOT, stdout: "ignore", stderr: "pipe" });
  if ((await build.exited) !== 0) throw new Error(await new Response(build.stderr).text());

  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const body = (await req.json()) as (typeof requests)[number];
      requests.push(body);
      const langs = [...new Set([...remote.flatMap((w) => Object.keys(w.value_json)), ...emptyLangs])];
      switch (body.action) {
        case "project-limits":
          return Response.json({
            plan_id: "starter",
            is_locked: false,
            wordings: { used: wordingUsed, limit: wordingLimit },
            credits: { used: 0, limit: 100 },
            languages: { active: ["en_us", "es_ar"], used: ["en_us", "es_ar"], limit: 5, remaining_slots: remainingSlots },
            supported_codes: ["en_us", "es_es", "es_ar", "ja_jp"],
            available_languages: [],
          });
        case "pull":
          return Response.json({ wordings: remote, languages: langs, namespaces: [] });
        case "pull-revisions":
          return Response.json({ revisions: remote.map(({ namespace, key, updated_at }) => ({ namespace, key, updated_at })) });
        case "push": {
          // With a warning the server stores nothing of the batch
          if (pushWarning) return Response.json({ created: 0, updated: 0, warning: pushWarning });
          for (const sent of body.params.wordings) {
            const found = remote.find((w) => w.namespace === sent.namespace && w.key === sent.key);
            if (found) Object.assign(found.value_json, sent.value_json);
            else remote.push(wording(sent.namespace, sent.key, { ...sent.value_json }));
          }
          return Response.json({ created: body.params.wordings.length, updated: 0 });
        }
        case "estimate-translate":
          return Response.json({
            available_credits: 100, credits_limit: 100, plan_id: "starter",
            cache_cost_per_item: 1, ai_cost_per_item: 1, cache_count: 1, ai_count: 0, estimated_cost: 1, languages: [],
          });
        case "add-language":
          return Response.json({ added: body.params.languages, active_languages: ["en_us", "es_ar"] });
        case "translate":
          return Response.json({ cached: {}, queued: 0, credits_used: 1 });
        default:
          return Response.json({ error: "unexpected" }, { status: 500 });
      }
    },
  });
}, 60_000);

afterAll(() => {
  server?.stop(true);
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

beforeEach(() => {
  requests = [];
  remote = [];
  wordingLimit = 100;
  wordingUsed = 0;
  remainingSlots = 5;
  pushWarning = undefined;
  emptyLangs = [];
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "i1n-limits-"));
  dirs.push(dir);
});

function write(file: string, content: unknown) {
  const full = path.join(dir, "locales", file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content));
}

const read = (file: string) => fs.readFileSync(path.join(dir, "locales", file), "utf-8");
const json = (file: string) => JSON.parse(read(file));

function config(format = "flat-json") {
  fs.writeFileSync(
    path.join(dir, "i1n.config.json"),
    JSON.stringify({
      apiKey: "i1n_invented",
      projectId: PROJECT_ID,
      sourceLocale: "en_us",
      localesDir: "locales",
      format,
      framework: "generic",
    }),
  );
}

async function run(cmd: string[]) {
  const proc = Bun.spawn(cmd, {
    cwd: dir,
    // Explicit env: without the URL the CLI would talk to production
    env: {
      PATH: process.env.PATH ?? "",
      HOME: dir,
      I1N_SUPABASE_URL: `http://127.0.0.1:${server.port}`,
      I1N_SUPABASE_ANON_KEY: "invented-anon-key",
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  expect(code).toBe(0);
  return Bun.stripANSI(stdout + stderr).replace(/\s*\n[│ ]*/g, " ");
}

const cli = (...args: string[]) => run(["node", CLI, ...args]);

/** Calls an MCP handler from source in its own process, so it reads this env. */
function mcp(tool: string, handler: string, args: object = {}) {
  const file = path.join(ROOT, "src", "mcp", "tools", `${tool}.ts`);
  return run([
    process.execPath,
    "-e",
    `const m = await import(${JSON.stringify(file)});
     const r = await m.${handler}(${JSON.stringify(args)});
     console.log(r.content[0].text);`,
  ]);
}

const mcpPush = () => mcp("push", "handlePush");
const mcpTranslate = () => mcp("translate", "handleTranslate", { languages: "es_ar" });
const pushedKeys = () =>
  requests.filter((r) => r.action === "push").flatMap((r) => r.params.wordings.map((w: Wording) => w.key));

const LOCAL = { one: "One", two: "Two", three: "Three" };

/** Three local keys, room for one more, and a key that only the server has. */
function overWordingLimit() {
  config();
  write("en_us/default.json", LOCAL);
  remote = [wording("default", "remote", { en_us: "Remote" })];
  wordingLimit = 2;
  wordingUsed = 1;
}

describe("wording limit", () => {
  test("MCP push keeps the keys it doesn't push", async () => {
    overWordingLimit();
    const output = await mcpPush();
    expect(output).toContain("Wording limit reached");
    expect(pushedKeys()).toEqual(["one"]);
    expect(json("en_us/default.json")).toEqual({ ...LOCAL, remote: "Remote" });
  });

  test("CLI push keeps the keys it doesn't push", async () => {
    overWordingLimit();
    await cli("push");
    expect(pushedKeys()).toEqual(["one"]);
    expect(json("en_us/default.json")).toEqual({ ...LOCAL, remote: "Remote" });
  });

  test("the pull after `push --translate` keeps them", async () => {
    overWordingLimit();
    await cli("push", "--translate", "es_ar");
    expect(json("en_us/default.json")).toEqual({ ...LOCAL, remote: "Remote" });
  });

  test("the pull after i1n_translate keeps them", async () => {
    overWordingLimit();
    await mcpPush();
    await mcpTranslate();
    expect(json("en_us/default.json")).toEqual({ ...LOCAL, remote: "Remote" });
  });

  test("the pull keeps what the server refused with a warning", async () => {
    config();
    write("en_us/default.json", LOCAL);
    remote = [wording("default", "one", { en_us: "One" })];
    pushWarning = "Wording limit reached";
    await cli("push", "--translate", "es_ar");
    expect(json("en_us/default.json")).toEqual(LOCAL);
  });

  for (const format of ["flat-json", "android-xml"]) {
    test(`an edit held back by the limit survives the automatic pull (${format})`, async () => {
      config(format);
      const native = format === "android-xml";
      const file = native ? "values/strings.xml" : "en_us/default.json";
      const namespace = native ? "strings" : "default";
      write(file, native ? '<resources>\n    <string name="one">Edited</string>\n</resources>\n' : { one: "One" });
      remote = [wording(namespace, "one", { en_us: "One" })];
      // The first push records what is on the server, then the user edits
      if (!native) {
        await mcpPush();
        write(file, { one: "Edited" });
      } else {
        write(".i1n-push-state.json", {
          version: 2,
          wordings: { "strings:one": { values: { en_us: "One" }, updated_at: remote[0].updated_at } },
        });
      }
      wordingLimit = 1;
      wordingUsed = 1;
      expect(await mcpPush()).toContain("Wording limit reached");
      await mcpTranslate();
      expect(read(file)).toContain("Edited");
    });
  }

  // Flutter's `app_es.arb` reads as `es`, the server calls it `es_es`
  for (const [refusal, file] of [["refused", "app_es.arb"], ["refused", "app_en.arb"]]) {
    test(`an edit ${refusal} by the server survives the automatic pull (arb, ${file})`, async () => {
      config("arb");
      write("app_en.arb", { "@@locale": "en", one: "One" });
      write("app_es.arb", { "@@locale": "es", one: "Uno" });
      remote = [wording("l10n", "one", { en_us: "One", es_es: "Uno" })];
      await mcpPush();
      write(file, { "@@locale": file === "app_es.arb" ? "es" : "en", one: "Edited" });
      pushWarning = "Wording limit reached";
      expect(await mcpPush()).toContain("Wording limit reached");
      await mcpTranslate();
      expect(json(file).one).toBe("Edited");
    });
  }

  test("a change made on the server still arrives with the automatic pull", async () => {
    config();
    write("en_us/default.json", { one: "One" });
    await mcpPush();
    remote[0].value_json.en_us = "Changed online";
    await mcpTranslate();
    expect(json("en_us/default.json")).toEqual({ one: "Changed online" });
  });

  test("a key deleted on the server still leaves on the automatic pull", async () => {
    config();
    write("en_us/default.json", { one: "One", two: "Two" });
    await mcpPush();
    remote = remote.filter((w) => w.key !== "two");
    await mcpTranslate();
    expect(json("en_us/default.json")).toEqual({ one: "One" });
  });

  test("`i1n pull` still mirrors the server", async () => {
    overWordingLimit();
    await cli("pull");
    expect(json("en_us/default.json")).toEqual({ remote: "Remote" });
  });
});

describe("language limit", () => {
  function overLanguageLimit() {
    config();
    write("en_us/default.json", { one: "One" });
    write("ja_jp/default.json", { one: "いち" });
    remote = [wording("default", "remote", { en_us: "Remote" })];
    remainingSlots = 0;
  }

  for (const [name, push] of [["MCP", mcpPush], ["CLI", () => cli("push")]] as const) {
    test(`${name} push leaves the extra language on disk and doesn't send it`, async () => {
      overLanguageLimit();
      await push();
      expect(json("ja_jp/default.json")).toEqual({ one: "いち" });
      expect(requests.find((r) => r.action === "push")?.params.wordings[0].value_json).toEqual({ en_us: "One" });
    });
  }
});

/** yaml and arb hold every namespace of a language in one file. */
describe("one file per language", () => {
  for (const [name, push] of [["MCP", mcpPush], ["CLI", () => cli("push")]] as const) {
    test(`${name} push writes a server change to yaml without losing other namespaces`, async () => {
      config("yaml");
      write("en_us.yml", "en_us:\n  home:\n    title: Title\n  cart:\n    pay: Pay\n");
      remote = [wording("cart", "empty", { en_us: "Empty" })];
      await push();
      for (const text of ["Title", "Pay", "Empty"]) expect(read("en_us.yml")).toContain(text);
    });

    test(`${name} push writes a server change to arb without losing other keys`, async () => {
      config("arb");
      write("app_en_us.arb", { "@@locale": "en_us", one: "One" });
      remote = [wording("default", "remote", { en_us: "Remote" })];
      await push();
      expect(json("app_en_us.arb")).toMatchObject({ one: "One", remote: "Remote" });
    });
  }
});

for (const [format, file, content] of [
  ["yaml", "ja_jp.yml", "ja_jp:\n  default:\n    one: Mine\n"],
  ["arb", "app_ja_jp.arb", '{ "one": "Mine" }'],
]) {
  test(`a language with no texts on the server keeps its ${format} file on the automatic pull`, async () => {
    config(format);
    write(format === "yaml" ? "en_us.yml" : "app_en_us.arb", format === "yaml" ? "en_us:\n  default:\n    one: One\n" : { one: "One" });
    write(file, content);
    remote = [wording("default", "one", { en_us: "One" })];
    emptyLangs = ["ja_jp"];
    await mcpTranslate();
    expect(read(file)).toContain("Mine");
  });
}

/** An automatic pull would rewrite a file it couldn't read, erasing what was never pushed. */
describe("an unreadable file and the automatic pull", () => {
  const UNPARSEABLE = `export default { "one": greeting, "new": "New" } as const;\n`;
  const state = () =>
    fs.existsSync(path.join(dir, "locales", ".i1n-push-state.json")) ? read(".i1n-push-state.json") : "";

  for (const [name, translate] of [
    ["i1n_translate", mcpTranslate],
    ["push --translate", () => cli("push", "--translate", "es_ar")],
  ] as const) {
    test(`${name} leaves a typescript file it can't parse, and says so`, async () => {
      config("typescript");
      write("en_us/default.ts", UNPARSEABLE);
      write("en_us/other.ts", 'export default { "a": "A" } as const;\n');
      remote = [wording("default", "one", { en_us: "Don't" })];
      const output = await translate();
      expect(read("en_us/default.ts")).toBe(UNPARSEABLE);
      expect(output).toContain("Local files were not updated");
      expect(output).toContain("default.ts");
      expect(output).not.toContain("Pulled");
    });
  }

  test("an apostrophe in a typescript file doesn't stop the automatic pull", async () => {
    config("typescript");
    write("en_us/default.ts", `export default { "one": "Don't" } as const;\n`);
    remote = [wording("default", "one", { en_us: "Don't" }), wording("default", "two", { en_us: "Two" })];
    const output = await mcpTranslate();
    expect(output).not.toContain("Local files were not updated");
    expect(read("en_us/default.ts")).toContain(`"two": "Two"`);
    expect(read("en_us/default.ts")).toContain(`"one": "Don't"`);
  });

  test("broken JSON stays as it is and the push state doesn't move", async () => {
    config();
    write("en_us/default.json", { one: "One" });
    await mcpPush();
    write("en_us/broken.json", '{ "kept": "Kept", ');
    remote[0].value_json.en_us = "Changed online";
    remote.push(wording("broken", "remote", { en_us: "Remote" }));
    const before = state();
    const output = await mcpTranslate();
    expect(read("en_us/broken.json")).toBe('{ "kept": "Kept", ');
    expect(json("en_us/default.json")).toEqual({ one: "One" });
    expect(state()).toBe(before);
    expect(output).toContain("broken.json");
  });

  test("a value that isn't a string survives in flat-json", async () => {
    config();
    write("en_us/default.json", { one: "One", list: ["a"] });
    remote = [wording("default", "one", { en_us: "One" })];
    await mcpTranslate();
    expect(json("en_us/default.json")).toEqual({ one: "One", list: ["a"] });
  });
});

/** A list is read fine, but i1n doesn't sync it: the advice must not lead to losing it. */
describe("a list in a local file", () => {
  const LIST = { one: "One", days: ["Mon", "Tue"] };

  function withList() {
    config("nested-json");
    write("en_us/default.json", LIST);
    remote = [wording("default", "remote", { en_us: "Remote" })];
  }

  for (const [name, push] of [["MCP", mcpPush], ["CLI", () => cli("push")]] as const) {
    test(`${name} push keeps the file and names the list as the cause`, async () => {
      withList();
      const output = await push();
      expect(json("en_us/default.json")).toEqual(LIST);
      expect(output).toContain("Skipped writing 1 server-side change(s)");
      expect(output).toContain("some files have lists");
      expect(output).toContain("copy them first");
      expect(output).not.toContain("could not be read");
    });

    test(`${name} push names both causes when a file can't be read either`, async () => {
      withList();
      write("en_us/broken.json", "{ ");
      const output = await push();
      expect(json("en_us/default.json")).toEqual(LIST);
      expect(output).toContain("could not be read");
      expect(output).toContain("others have lists");
      expect(output).toContain("copy the lists");
    });
  }

  for (const [name, translate] of [
    ["i1n_translate", mcpTranslate],
    ["push --translate", () => cli("push", "--translate", "es_ar")],
    ["i1n_add_language", () => mcp("add-language", "handleAddLanguage", { languages: "es_ar" })],
  ] as const) {
    test(`the automatic pull of ${name} says to copy the lists, not that it couldn't read`, async () => {
      withList();
      const output = await translate();
      expect(json("en_us/default.json")).toEqual(LIST);
      expect(output).toContain("Local files were not updated");
      expect(output).toContain("copy the lists");
      expect(output).not.toContain("couldn't be fully read");
      expect(output).not.toContain("manually");
    });
  }

  test("MCP push with conflicts warns that `i1n pull` removes the lists", async () => {
    config("nested-json");
    write("en_us/default.json", LIST);
    remote = [wording("default", "one", { en_us: "Theirs" })];
    const output = await mcpPush();
    expect(output).toContain("conflict(s)");
    expect(output).toContain("copy them first");
  });
});

test("MCP push doesn't rewrite files when one of them can't be read", async () => {
  config();
  write("en_us/default.json", { one: "One" });
  write("en_us/broken.json", '{ "kept": "Kept", ');
  remote = [wording("broken", "remote", { en_us: "Remote" })];
  await mcpPush();
  expect(read("en_us/broken.json")).toContain("Kept");
});
