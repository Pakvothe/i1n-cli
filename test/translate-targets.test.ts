/**
 * `push --translate` and the MCP translation tools naming languages the project
 * doesn't have: the built CLI and the real handlers against a fake server on
 * localhost with invented data.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");
const CLI = path.join(ROOT, "dist", "cli.js");
const PROJECT_ID = "30000000-0000-4000-8000-000000000001";

let server: ReturnType<typeof Bun.serve>;
const dirs: string[] = [];
let dir = "";
let requests: { action: string; params: Record<string, unknown> }[] = [];
let limitsFail = false;
let planLimit = 5;

beforeAll(async () => {
  const build = Bun.spawn([process.execPath, "run", "build"], { cwd: ROOT, stdout: "ignore", stderr: "pipe" });
  if ((await build.exited) !== 0) throw new Error(await new Response(build.stderr).text());

  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const body = (await req.json()) as (typeof requests)[number];
      requests.push(body);
      if (body.action === "project-limits") {
        if (limitsFail) return Response.json({ error: "boom" }, { status: 500 });
        return Response.json({
          plan_id: "starter",
          is_locked: false,
          wordings: { used: 1, limit: 100 },
          credits: { used: 0, limit: 100 },
          languages: {
            active: ["en_us", "es_ar"],
            // fr_fr was removed from the project: still "used", no longer translated
            used: ["en_us", "es_ar", "fr_fr"],
            limit: planLimit,
            remaining_slots: 2,
          },
          supported_codes: ["en_us", "es_ar", "es_es", "fr_fr", "ja_jp"],
          available_languages: [],
        });
      }
      if (body.action === "estimate-translate") {
        const targets = (body.params.target_languages ?? ["es_ar"]) as string[];
        const cost = targets.includes("es_ar") ? 1 : 0;
        return Response.json({
          available_credits: 100, credits_limit: 100, plan_id: "starter",
          cache_cost_per_item: 1, ai_cost_per_item: 1,
          cache_count: cost, ai_count: 0, estimated_cost: cost, languages: [],
        });
      }
      if (body.action === "translate") {
        return Response.json({ cached: { "default.hello:es_ar": "Hola" }, queued: 0, credits_used: 1 });
      }
      if (body.action === "push") return Response.json({ created: 1, updated: 0 });
      return Response.json({ wordings: [], languages: [], namespaces: [], revisions: [] });
    },
  });
}, 60_000);

afterAll(() => {
  server?.stop(true);
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

beforeEach(() => {
  requests = [];
  limitsFail = false;
  planLimit = 5;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "i1n-targets-"));
  dirs.push(dir);
  fs.mkdirSync(path.join(dir, "locales", "en_us"), { recursive: true });
  fs.writeFileSync(path.join(dir, "locales", "en_us", "default.json"), JSON.stringify({ hello: "Hello" }));
  fs.writeFileSync(
    path.join(dir, "i1n.config.json"),
    JSON.stringify({
      apiKey: `i1n_${"a".repeat(32)}`,
      projectId: PROJECT_ID,
      sourceLocale: "en_us",
      localesDir: "locales",
      format: "flat-json",
      framework: "generic",
    }),
  );
});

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
  // The prompt library wraps long lines behind a gutter
  const output = Bun.stripANSI(stdout + stderr).replace(/\s*\n[│ ]*/g, " ");
  return { output, code };
}

const push = (langs: string) => run(["node", CLI, "push", "--translate", langs]);

/** Calls an MCP handler from source in its own process, so it reads this env. */
async function mcp(tool: string, handler: string, args: object) {
  const file = path.join(ROOT, "src", "mcp", "tools", `${tool}.ts`);
  const { output, code } = await run([
    process.execPath,
    "-e",
    `const m = await import(${JSON.stringify(file)});
     const r = await m.${handler}(${JSON.stringify(args)});
     console.log(r.content[0].text);`,
  ]);
  expect(code).toBe(0);
  return output;
}

const sentTargets = () =>
  requests.find((r) => r.action === "translate")?.params.target_languages;

describe("push --translate", () => {
  test("valid codes: no warning, same request as before", async () => {
    const { output, code } = await push("es_ar");
    expect(output).not.toContain("won't be translated");
    expect(sentTargets()).toEqual(["es_ar"]);
    expect(code).toBe(0);
  });

  test("mix: warns about the missing one, translates the rest, exits 0", async () => {
    const { output, code } = await push("es_ar,ja");
    expect(output).toContain('"ja" won\'t be translated');
    expect(output).toContain('Did you mean "ja_jp"? Add it with `i1n add-language`.');
    expect(output).not.toContain('"es_ar" won\'t');
    expect(sentTargets()).toEqual(["es_ar", "ja"]);
    expect(code).toBe(0);
  });

  test("only unknown codes: warns before saying everything is up to date", async () => {
    const { output, code } = await push("xx_yy");
    expect(output).toContain('"xx_yy" won\'t be translated');
    expect(output).toContain("Its languages: en_us, es_ar.");
    expect(output.indexOf("xx_yy")).toBeLessThan(output.indexOf("All translations up to date"));
    expect(code).toBe(0);
  });

  test("close codes point at the project's own language", async () => {
    const { output } = await push("es-AR,es");
    expect(output).toContain('"es-AR" won\'t be translated');
    expect(output).toContain('"es" won\'t be translated');
    expect(output.match(/Did you mean "es_ar"\?/g)).toHaveLength(2);
  });

  test("a removed language and one over the plan's limit are reported", async () => {
    planLimit = 1;
    const { output } = await push("es_ar,fr_fr");
    expect(output).toContain("\"es_ar\" won't be translated: it's over your plan's limit of 1 languages.");
    expect(output).toContain('"fr_fr" won\'t be translated');
  });

  test("without limits nothing changes: push stops where it did", async () => {
    limitsFail = true;
    const { output, code } = await push("ja");
    expect(output).not.toContain("won't be translated");
    expect(output).toContain("Push aborted.");
    expect(code).toBe(0);
  });
});

describe("MCP tools", () => {
  const extract = (languages?: string) =>
    mcp("extract-and-translate", "handleExtractAndTranslate", {
      strings: [{ key: "hello", value: "Hello" }],
      ...(languages && { languages }),
    });
  const translate = (languages: string) => mcp("translate", "handleTranslate", { languages });

  test("i1n_translate warns on a mix and on only unknown codes", async () => {
    expect(await translate("es_ar,ja")).toContain('Did you mean "ja_jp"? Add it with the i1n_add_language tool.');
    expect(sentTargets()).toEqual(["es_ar", "ja"]);
    const none = await translate("ja_jp");
    expect(none).toContain('"ja_jp" won\'t be translated');
    expect(none).toContain("already up to date");
  });

  test("i1n_translate says nothing for valid codes or unreadable limits", async () => {
    expect(await translate("es_ar")).not.toContain("won't be translated");
    limitsFail = true;
    requests = [];
    const output = await translate("es_ar,ja");
    expect(output).not.toContain("won't be translated");
    expect(sentTargets()).toEqual(["es_ar", "ja"]);
  });

  test("i1n_extract_and_translate warns, and skips the check without languages", async () => {
    expect(await extract("es_ar,ja")).toContain('"ja" won\'t be translated');
    requests = [];
    expect(await extract()).not.toContain("won't be translated");
    expect(requests.map((r) => r.action)).not.toContain("project-limits");
  });
});
