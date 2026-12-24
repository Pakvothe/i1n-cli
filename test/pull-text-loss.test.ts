/**
 * Three ways a pull lost or misplaced local texts: the built CLI against a fake
 * server on localhost with invented data. CLI=<path to another cli.js> runs the
 * same cases against another version.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { generateTypeDefinitions } from "../src/shared/codegen.js";

const ROOT = path.resolve(import.meta.dir, "..");
const CLI = process.env.CLI ?? path.join(ROOT, "dist", "cli.js");

type Wording = { namespace: string; key: string; value_json: Record<string, string>; updated_at: string };

let server: ReturnType<typeof Bun.serve>;
const dirs: string[] = [];
let dir = "";
let remote: Wording[] = [];
let clock = 0;

const stamp = () => new Date(Date.UTC(2026, 0, 1, 0, 0, ++clock)).toISOString();
const wording = (namespace: string, key: string, value_json: Record<string, string>): Wording =>
  ({ namespace, key, value_json, updated_at: stamp() });

beforeAll(async () => {
  if (!process.env.CLI) {
    const build = Bun.spawn([process.execPath, "run", "build"], { cwd: ROOT, stdout: "ignore", stderr: "pipe" });
    if ((await build.exited) !== 0) throw new Error(await new Response(build.stderr).text());
  }
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const { action, params } = (await req.json()) as { action: string; params: any };
      const langs = [...new Set(remote.flatMap((w) => Object.keys(w.value_json)))];
      switch (action) {
        case "project-limits":
          return Response.json({
            plan_id: "starter",
            is_locked: false,
            wordings: { used: 0, limit: 100 },
            credits: { used: 0, limit: 100 },
            languages: { active: ["en_us", "es_es"], used: ["en_us", "es_es"], limit: 5, remaining_slots: 3 },
            supported_codes: ["en_us", "en_gb", "es_es", "es_ar", "pt_br"],
            available_languages: [],
          });
        case "pull":
          return Response.json({ wordings: remote, languages: langs, namespaces: [] });
        case "pull-revisions":
          return Response.json({ revisions: remote.map(({ namespace, key, updated_at }) => ({ namespace, key, updated_at })) });
        case "push":
          for (const sent of params.wordings) {
            const found = remote.find((w) => w.namespace === sent.namespace && w.key === sent.key);
            if (found) {
              Object.assign(found.value_json, sent.value_json);
              found.updated_at = stamp();
            } else remote.push(wording(sent.namespace, sent.key, { ...sent.value_json }));
          }
          return Response.json({ created: params.wordings.length, updated: 0 });
        case "estimate-translate":
          return Response.json({ estimated_cost: 0 });
        case "translate":
          return Response.json({ cached: {}, queued: 0, credits_used: 0 });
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
  remote = [];
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "i1n-pull-loss-"));
  dirs.push(dir);
});

function project(files: Record<string, unknown>, format = "nested-json", sourceLocale = "en_us") {
  fs.writeFileSync(
    path.join(dir, "i1n.config.json"),
    JSON.stringify({
      apiKey: "i1n_invented",
      projectId: "30000000-0000-4000-8000-000000000002",
      sourceLocale,
      localesDir: "locales",
      format,
      framework: "generic",
    }),
  );
  for (const [file, content] of Object.entries(files)) write(file, content);
}

function write(file: string, content: unknown) {
  const full = path.join(dir, "locales", file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content, null, 2) + "\n");
}

const read = (file: string) => fs.readFileSync(path.join(dir, "locales", file), "utf-8");
const json = (file: string) => JSON.parse(read(file));
const folders = () =>
  fs.readdirSync(path.join(dir, "locales"), { withFileTypes: true })
    .filter((e) => e.isDirectory()).map((e) => e.name).sort();
const texts = () =>
  Object.fromEntries(remote.map((w) => [`${w.namespace}:${w.key}`, w.value_json]));

// Explicit env: without the URL the CLI would talk to production
const env = () => ({
  PATH: process.env.PATH ?? "",
  HOME: dir,
  I1N_SUPABASE_URL: `http://127.0.0.1:${server.port}`,
  I1N_SUPABASE_ANON_KEY: "invented-anon-key",
});

async function cli(...args: string[]) {
  const proc = Bun.spawn(["node", CLI, ...args], {
    cwd: dir,
    env: env(),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const output = Bun.stripANSI(stdout + stderr).replace(/\s*\n[│ ]*/g, " ");
  if (code !== 0) throw new Error(output);
  return output;
}

describe("`ok` and `<file>.ok` in the same file", () => {
  const BOTH = { ok: "Fine", common: { ok: "Okay" } };

  test("push sends both", async () => {
    project({ "en_us/common.json": BOTH });
    await cli("push");
    expect(texts()).toEqual({ "common:ok": { en_us: "Fine" }, "common:common.ok": { en_us: "Okay" } });
  });

  test("pull writes both back", async () => {
    project({ "en_us/common.json": {} });
    remote = [wording("common", "ok", { en_us: "Fine" }), wording("common", "common.ok", { en_us: "Okay" })];
    await cli("pull");
    expect(json("en_us/common.json")).toEqual(BOTH);
  });

  test("another language with only `<file>.ok` keeps it apart", async () => {
    project({ "en_us/common.json": BOTH, "es_es/common.json": { common: { ok: "Vale" } } });
    await cli("push");
    expect(texts()["common:common.ok"]).toEqual({ en_us: "Okay", es_es: "Vale" });
    expect(texts()["common:ok"]).toEqual({ en_us: "Fine" });
  });

  test("the pull after a push keeps an unsent edit of one of them", async () => {
    project({ "en_us/common.json": BOTH });
    await cli("push");
    write("es_es/common.json", { ok: "Bien" });
    await cli("push", "--translate", "es_es");
    expect(json("en_us/common.json")).toEqual(BOTH);
    expect(json("es_es/common.json")).toEqual({ ok: "Bien" });
  });

  test("a file that only nests its texts under its own name still syncs them by the short key", async () => {
    project({ "en_us/auth.json": { auth: { login: "Log in" } } });
    await cli("push");
    expect(Object.keys(texts())).toEqual(["auth:login"]);
    await cli("pull");
    expect(json("en_us/auth.json")).toEqual({ login: "Log in" });
  });
});

for (const format of ["nested-json", "typescript"]) {
  describe(`lists in ${format} files`, () => {
    const ext = format === "typescript" ? "ts" : "json";
    const FILE = { title: "Home", steps: ["a", "b"], deep: { items: [{ label: "x" }], text: "T", gone: null } };
    const source = (value: unknown) =>
      format === "typescript" ? `export default ${JSON.stringify(value, null, 2)} as const;\n` : value;
    const written = () =>
      format === "typescript"
        ? JSON.parse(read(`en_us/home.${ext}`).replace(/^export default /, "").replace(/ as const;\s*$/, ""))
        : json(`en_us/home.${ext}`);

    test("`pull` keeps them and still takes the server's texts", async () => {
      project({ [`en_us/home.${ext}`]: source(FILE) }, format);
      remote = [wording("home", "title", { en_us: "Start" }), wording("home", "deep.text", { en_us: "T2" })];
      await cli("pull");
      expect(written()).toEqual({ ...FILE, title: "Start", deep: { ...FILE.deep, text: "T2" } });
    });

    test("a list stays when every text beside it was deleted on the server", async () => {
      project({ [`en_us/home.${ext}`]: source(FILE) }, format);
      remote = [wording("home", "title", { en_us: "Home" })];
      await cli("pull");
      expect(written()).toEqual({ title: "Home", steps: ["a", "b"], deep: { items: [{ label: "x" }], gone: null } });
    });

    test("push writes the server's changes without touching them", async () => {
      project({ [`en_us/home.${ext}`]: source(FILE) }, format);
      await cli("push");
      remote.push(wording("home", "added", { en_us: "New" }));
      await cli("push");
      expect(written()).toEqual({ ...FILE, added: "New" });
    });
  });
}

for (const format of ["nested-json", "flat-json", "typescript"]) {
  describe(`short locale folders, ${format}`, () => {
    const ext = format === "typescript" ? "ts" : "json";
    const source = (value: unknown) =>
      format === "typescript" ? `export default ${JSON.stringify(value)} as const;\n` : value;
    const files = (en: object, es: object) => ({ [`en/home.${ext}`]: source(en), [`es/home.${ext}`]: source(es) });

    test("pull writes into them", async () => {
      project(files({ title: "Home" }, { title: "Inicio" }), format, "en");
      await cli("push");
      remote[0].value_json.en_us = "Start";
      await cli("pull");
      expect(folders()).toEqual(["en", "es"]);
      expect(read(`en/home.${ext}`)).toContain("Start");
      expect(read(`es/home.${ext}`)).toContain("Inicio");
    });

    test("the pull after `push --translate` keeps a text the server refused", async () => {
      project(files({ title: "Home" }, { title: "Inicio" }), format, "en");
      await cli("push");
      write(`en/home.${ext}`, source({ title: "Home", empty: "" }));
      await cli("push", "--translate", "es_es");
      expect(folders()).toEqual(["en", "es"]);
      expect(read(`en/home.${ext}`)).toContain("empty");
    });
  });
}

describe("folders that don't match a server code exactly", () => {
  test("`en-US` receives `en_us`", async () => {
    project({ "en-US/home.json": { title: "Home" } }, "nested-json", "en-US");
    remote = [wording("home", "title", { en_us: "Start" })];
    await cli("pull");
    expect(folders()).toEqual(["en-US"]);
    expect(json("en-US/home.json")).toEqual({ title: "Start" });
  });

  test("another variant gets its own folder", async () => {
    project({ "en/home.json": { title: "Home" } }, "nested-json", "en");
    remote = [wording("home", "title", { en_us: "Home", en_gb: "House" })];
    await cli("pull");
    expect(folders()).toEqual(["en", "en_gb"]);
  });

  test("a project that already has `en` and `en_us` keeps writing `en_us`", async () => {
    project({ "en/home.json": { title: "Old" }, "en_us/home.json": { title: "Home" } }, "nested-json", "en");
    remote = [wording("home", "title", { en_us: "Start" })];
    await cli("pull");
    expect(json("en_us/home.json")).toEqual({ title: "Start" });
    expect(json("en/home.json")).toEqual({ title: "Old" });
  });
});

// A short folder that a pull can't rewrite without losing something is left as
// it was, and `en_us/` is written beside it, as 1.7.1 did
const CANT_REWRITE: [string, string, string, string][] = [
  ["flat-json", "a list and a nested object", "common.json", '{"title":"Home","steps":["a","b"],"n":{"x":"y"}}'],
  ["flat-json", "a syntax error", "common.json", '{"title":"Home",'],
  ["nested-json", "a syntax error", "common.json", '{"title":"Home",'],
  ["nested-json", "a list at the top", "common.json", '["a"]'],
  ["typescript", "an import", "common.ts", 'import { x } from "./x";\nexport default { title: x };\n'],
  ["typescript", "a spread", "common.ts", 'export default { ...base, title: "Home" };\n'],
  ["typescript", "a template literal", "common.ts", "export default { title: `Home` };\n"],
  ["typescript", "a function", "common.ts", 'export default { title: () => "Home" };\n'],
  ["typescript", "code before the export", "common.ts", 'export const KEEP = 1;\nexport default { title: "Home" };\n'],
  ["typescript", "a .js file of the same name", "common.js", 'export default { title: "Home" };\n'],
];

describe("a short folder with something a pull would lose", () => {
  for (const [format, what, file, content] of CANT_REWRITE) {
    test(`${format}: ${what} is left alone`, async () => {
      project({ [`en/${file}`]: content }, format, "en");
      remote = [wording("common", "title", { en_us: "Start" })];

      const output = await cli("pull");

      expect(read(`en/${file}`)).toBe(content);
      expect(fs.readdirSync(path.join(dir, "locales/en"))).toEqual([file]);
      expect(folders()).toEqual(["en", "en_us"]);
      expect(read(`en_us/common.${format === "typescript" ? "ts" : "json"}`)).toContain("Start");
      expect(output).toContain("Left en/ as it was");
    });
  }

  test("`en-US` is left alone too", async () => {
    project({ "en-US/common.json": '{"title":"Home","steps":["a"]}' }, "flat-json", "en-US");
    remote = [wording("common", "title", { en_us: "Start" })];
    await cli("pull");
    expect(read("en-US/common.json")).toBe('{"title":"Home","steps":["a"]}');
    expect(json("en_us/common.json")).toEqual({ title: "Start" });
  });

  test("a file the pull doesn't write doesn't matter", async () => {
    project({ "en/common.json": { title: "Home" }, "en/other.json": "{" }, "flat-json", "en");
    remote = [wording("common", "title", { en_us: "Start" })];
    await cli("pull");
    expect(folders()).toEqual(["en"]);
    expect(json("en/common.json")).toEqual({ title: "Start" });
  });

  test("comments before the export don't move the pull elsewhere", async () => {
    project({ "en/common.ts": '// Texts\n/* of the app */\nexport default { title: "Home" };\n' }, "typescript", "en");
    remote = [wording("common", "title", { en_us: "Start" })];
    await cli("pull");
    expect(folders()).toEqual(["en"]);
    expect(read("en/common.ts")).toContain("Start");
  });

  test("the MCP pull leaves it alone and says so", async () => {
    project({ "en/common.json": '{"title":"Home","steps":["a"]}' }, "flat-json", "en");
    remote = [wording("common", "title", { en_us: "Start" })];

    const client = new Client({ name: "test", version: "1" });
    await client.connect(new StdioClientTransport({ command: "node", args: [CLI, "mcp"], cwd: dir, env: env() }));
    const result = (await client.callTool({ name: "i1n_pull", arguments: {} })) as { content: { text: string }[] };
    await client.close();

    expect(read("en/common.json")).toBe('{"title":"Home","steps":["a"]}');
    expect(result.content.map((c) => c.text).join("\n")).toContain("Left en/ as it was");
  });
});

test("the types give the `<file>.ok` twin a name of its own", () => {
  const wordings = [wording("common", "ok", { en_us: "Fine" }), wording("common", "common.ok", { en_us: "Okay" })];

  const types = generateTypeDefinitions(wordings, "en_us");

  expect(types).toContain(`"common.ok": Record<string, never>;`);
  expect(types).toContain(`"common.common.ok": Record<string, never>;`);
});
