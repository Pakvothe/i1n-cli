import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import pkg from "../package.json";

const ROOT = path.resolve(import.meta.dir, "..");
const CALLS: Record<string, Record<string, unknown>> = {
  i1n_status: {},
  i1n_pull: {},
  i1n_push: {},
  i1n_check: {},
  i1n_translate: { languages: "es" },
  i1n_add_language: { languages: "es" },
  i1n_extract_and_translate: { strings: [{ key: "a", value: "Hi" }] },
  i1n_search: { query: "a" },
  i1n_setup_bridge: {},
};
const READ_ONLY = ["i1n_check", "i1n_search", "i1n_status"];

let server: ReturnType<typeof Bun.serve>;
const dirs: string[] = [];
const clients: Client[] = [];

beforeAll(async () => {
  const build = Bun.spawn([process.execPath, "run", "build"], { cwd: ROOT, stdout: "ignore", stderr: "pipe" });
  if ((await build.exited) !== 0) throw new Error(await new Response(build.stderr).text());
  // Simulated cli-sync that rejects every key, as the real function does
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => Response.json({ error: "Invalid API key" }, { status: 401 }),
  });
}, 60_000);

afterAll(async () => {
  for (const client of clients) await client.close();
  server?.stop(true);
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

async function start(files: Record<string, string> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "i1n-mcp-"));
  dirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StdioClientTransport({
      command: "node",
      args: [path.join(ROOT, "dist/cli.js"), "mcp"],
      cwd: dir,
      // Explicit env: without the URL the server would talk to production
      env: {
        PATH: process.env.PATH ?? "",
        HOME: dir,
        I1N_SUPABASE_URL: `http://127.0.0.1:${server.port}`,
        I1N_SUPABASE_ANON_KEY: "invented-anon-key",
      },
    }),
  );
  clients.push(client);
  return client;
}

async function call(client: Client, name: string) {
  const result = await client.callTool({ name, arguments: CALLS[name] });
  return (result.content as Array<{ text: string }>)[0].text;
}

describe("MCP server", () => {
  test("reports the package version", async () => {
    expect((await start()).getServerVersion()?.version).toBe(pkg.version);
  });

  test("annotates the 9 tools", async () => {
    const { tools } = await (await start()).listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(CALLS).sort());
    for (const tool of tools) {
      expect(tool.annotations?.title).toBeTruthy();
      expect(tool.annotations?.readOnlyHint).toBe(READ_ONLY.includes(tool.name));
    }
  });

  test("without a config, every tool says how to go on", async () => {
    const client = await start();
    for (const name of Object.keys(CALLS)) {
      const text = await call(client, name);
      if (name === "i1n_check") expect(text).toContain("npx -y i1n check --locales-dir");
      else if (name === "i1n_setup_bridge") expect(text).toContain("utm_medium=mcp");
      else {
        expect(text).toStartWith("Error: No i1n.config.json found. Run `i1n init` first.");
        expect(text).toContain("utm_source=cli&utm_medium=mcp");
      }
    }
  });

  test("setup_bridge without a config reports the stack's status", async () => {
    const empty = await start();
    const result = await empty.callTool({
      name: "i1n_setup_bridge",
      arguments: { apiKey: "invented", write: true },
    });
    const body = JSON.parse((result.content as Array<{ text: string }>)[0].text);
    expect(body.status).toBe("no_library");
    expect(body.signupUrl).toContain("utm_medium=mcp");
    expect(fs.existsSync(path.join(dirs.at(-1)!, "i1n.config.json"))).toBe(false);

    const js = await start({ "package.json": JSON.stringify({ dependencies: { i18next: "^23" } }) });
    expect(JSON.parse(await call(js, "i1n_setup_bridge")).status).toBe("needs_api_key");
  });

  test("i1n_check works with no account or API key", async () => {
    const client = await start({
      "i1n.config.json": JSON.stringify({ localesDir: "locales", format: "flat-json", sourceLocale: "en" }),
      "locales/en/common.json": JSON.stringify({ hello: "Hi {name}" }),
    });
    expect(JSON.parse(await call(client, "i1n_check")).counts.keys).toBe(1);
  });

  test("an invalid config names the fields and never echoes a value", async () => {
    const bogus = "not-a-real-value";
    const invalid = { ["api" + "Key"]: bogus };
    const client = await start({ "i1n.config.json": JSON.stringify(invalid) });
    const text = await call(client, "i1n_status");
    expect(text).toContain("apiKey");
    expect(text).toContain("projectId");
    expect(text).not.toContain("not-a-real-value");
  });

  test("a rejected key shows the server's reason", async () => {
    const client = await start({
      "i1n.config.json": JSON.stringify({
        apiKey: `i1n_${"0".repeat(32)}`,
        projectId: "11111111-1111-1111-1111-111111111111",
        localesDir: "locales",
        format: "flat-json",
        sourceLocale: "en",
        framework: "generic",
      }),
    });
    expect(await call(client, "i1n_status")).toContain("Invalid API key");
  });
});
