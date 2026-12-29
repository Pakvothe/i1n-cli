import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");
const CLI = path.join(ROOT, "dist", "cli.js");
const KEY = "i1n_00000000000000000000000000000000";
const VALID = {
  apiKey: KEY,
  projectId: "30000000-0000-4000-8000-000000000001",
  localesDir: "locales",
  sourceLocale: "en",
  format: "nested-json",
  framework: "generic",
};
const FLAGS = ["--locales-dir", "locales", "--format", "nested-json", "--source", "en"];
const tmpDirs: string[] = [];

beforeAll(async () => {
  const build = Bun.spawn([process.execPath, "run", "build"], { cwd: ROOT, stdout: "ignore", stderr: "pipe" });
  if ((await build.exited) !== 0) throw new Error(await new Response(build.stderr).text());
}, 60_000);

afterAll(() => {
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
});

/** A checkout with locales, plus i1n.config.json when `config` is given. */
function project(config?: object | string, es: object = { hello: "Hola {name}" }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "i1n-check-"));
  tmpDirs.push(dir);
  for (const [lang, values] of Object.entries({ en: { hello: "Hello {name}" }, es })) {
    fs.mkdirSync(path.join(dir, "locales", lang), { recursive: true });
    fs.writeFileSync(path.join(dir, "locales", lang, "common.json"), JSON.stringify(values));
  }
  if (config !== undefined) {
    fs.writeFileSync(
      path.join(dir, "i1n.config.json"),
      typeof config === "string" ? config : JSON.stringify(config),
    );
  }
  return dir;
}

async function check(cwd: string, ...args: string[]) {
  const proc = Bun.spawn(["node", CLI, "check", ...args], {
    cwd,
    // No server to reach: check must not need one
    env: { PATH: process.env.PATH ?? "", HOME: cwd, I1N_SUPABASE_URL: "http://127.0.0.1:1" },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr, output: stdout + stderr };
}

describe("check without i1n.config.json", () => {
  test("says which options to pass", async () => {
    const all = await check(project());
    expect(all.code).toBe(2);
    expect(all.stderr).toContain("Pass --locales-dir, --format, --source");

    const one = await check(project(), "--locales-dir", "locales", "--format", "nested-json");
    expect(one.code).toBe(2);
    expect(one.stderr).toContain("Pass --source,");
  });

  test("runs with the three options, and fails on a broken placeholder", async () => {
    const ok = await check(project(), ...FLAGS, "--json");
    expect(ok.code).toBe(0);
    expect(JSON.parse(ok.stdout).coverage.overall).toBe(100);

    expect((await check(project(undefined, { hello: "Hola" }), ...FLAGS)).code).toBe(1);
  });

  test("rejects bad option values instead of passing", async () => {
    const format = await check(project(), ...FLAGS.slice(0, 2), "--format", "nope", "--source", "en");
    expect(format.code).toBe(2);
    expect(format.stderr).toContain("--format must be one of");

    const source = await check(project(), ...FLAGS.slice(0, 4), "--source", "fr");
    expect(source.code).toBe(2);
    expect(source.stderr).toContain('No "fr" (--source) translations found. Languages found: en, es.');
  });
});

describe("check with a config", () => {
  test("a valid one behaves as before", async () => {
    const { code, stdout } = await check(project(VALID), "--json");
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toEqual({
      issues: [],
      coverage: { overall: 100, byLanguage: { es: 100 } },
      counts: { keys: 1, languages: 2, errors: 0, warnings: 0 },
      languages: ["en", "es"],
    });
  });

  test("works without apiKey and projectId", async () => {
    const { apiKey: _key, projectId: _id, ...config } = VALID;
    expect((await check(project(config))).code).toBe(0);
  });

  test("names the invalid field and never prints the key", async () => {
    const missing = await check(project({ ...VALID, sourceLocale: undefined }));
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain('"sourceLocale" is missing');

    // The key pasted in the wrong field, and a file broken right next to it
    for (const config of [{ ...VALID, format: KEY }, `{"apiKey": "${KEY}" "format": }`, `"${KEY}"`]) {
      const { code, output } = await check(project(config));
      expect(code).toBe(2);
      expect(output).toContain("i1n.config.json");
      expect(output).not.toContain("i1n_0000");
    }
  });

  test("an option wins over the field it replaces", async () => {
    expect((await check(project({ ...VALID, format: "nope" }), "--format", "nested-json")).code).toBe(0);
  });

  test("with the three options the file isn't read", async () => {
    expect((await check(project("not json"), ...FLAGS)).code).toBe(0);
  });
});

describe("check --terminology", () => {
  const NEEDS_KEY = "--terminology needs a complete i1n.config.json with your API key";

  test("without a config says it needs one, not the three options", async () => {
    const { code, stderr } = await check(project(), "--terminology");
    expect(code).toBe(2);
    expect(stderr).toContain(NEEDS_KEY);
    expect(stderr).not.toContain("Pass --locales-dir");
  });

  test("the three options don't stand in for the key", async () => {
    const { apiKey: _key, ...noKey } = VALID;
    for (const config of [undefined, noKey]) {
      for (const json of [[], ["--json"]]) {
        const { code, stdout, stderr } = await check(project(config), ...FLAGS, "--terminology", ...json);
        expect(code).toBe(2);
        expect(stderr).toContain(NEEDS_KEY);
        expect(stdout).toBe("");
      }
    }
  });

  test("with a valid config asks the server, and doesn't pass when it can't", async () => {
    for (const args of [[], FLAGS]) {
      const { code, output } = await check(project(VALID), ...args, "--terminology");
      expect(code).toBe(2);
      expect(output).toContain("Terminology was NOT checked");
      expect(output).not.toContain(KEY);
    }
    // The same project passes offline
    expect((await check(project(VALID))).code).toBe(0);
  });
});
