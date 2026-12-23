import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { parse } from "yaml";

// Runs the action's script against this source tree: a stand-in `npx` drops
// the package spec and runs the local CLI.
const root = path.resolve(import.meta.dir, "..");
let bin: string;

beforeAll(() => {
  bin = fs.mkdtempSync(path.join(os.tmpdir(), "i1n-action-bin-"));
  fs.writeFileSync(
    path.join(bin, "npx"),
    `#!/bin/sh\nshift 2\nexec "${process.execPath}" "${root}/src/cli/index.ts" "$@"\n`,
    { mode: 0o755 },
  );
});
afterAll(() => fs.rmSync(bin, { recursive: true, force: true }));

function run(files: Record<string, unknown>, inputs: Record<string, string> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "i1n-action-"));
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  }
  const summaryPath = path.join(dir, "summary.md");
  const result = spawnSync("node", [path.join(root, "action/check.mjs")], {
    cwd: dir,
    encoding: "utf-8",
    env: {
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      GITHUB_STEP_SUMMARY: summaryPath,
      I1N_ACTION_LOCALES_DIR: "locales",
      I1N_ACTION_FORMAT: "nested-json",
      I1N_ACTION_SOURCE: "en",
      ...inputs,
    },
  });
  const summary = fs.existsSync(summaryPath) ? fs.readFileSync(summaryPath, "utf-8") : "";
  fs.rmSync(dir, { recursive: true, force: true });
  return { status: result.status, log: result.stdout, summary };
}

const clean = {
  "locales/en/common.json": { hello: "Hello {{name}}" },
  "locales/es/common.json": { hello: "Hola {{name}}" },
};
const broken = {
  "locales/en/common.json": { hello: "Hello {{name}}" },
  "locales/es/common.json": { hello: "Hola {{nombre}}" },
};

describe.skipIf(process.platform === "win32")("GitHub Action", () => {
  test("passes clean files without annotations", () => {
    const { status, log, summary } = run(clean);
    expect(status).toBe(0);
    expect(log).not.toContain("::");
    expect(summary).toContain("0 error(s), 0 warning(s)");
  });

  test("warns about a missing key without failing", () => {
    const { status, log } = run({
      "locales/en/common.json": { hello: "Hello", bye: "Bye" },
      "locales/es/common.json": { bye: "Chau" },
    });
    expect(status).toBe(0);
    expect(log).toContain("::warning title=i1n check::common.hello [es]: Missing in es");
  });

  test("fails on a broken placeholder, or only reports it", () => {
    const failing = run(broken);
    expect(failing.status).toBe(1);
    expect(failing.log).toContain("::error title=i1n check::common.hello [es]:");

    const reporting = run(broken, { I1N_ACTION_FAIL_ON_ERROR: "false" });
    expect(reporting.status).toBe(0);
    expect(reporting.log).toContain("::warning title=i1n check::common.hello [es]:");
    expect(reporting.log).not.toContain("::error");
  });

  test("escapes a file name with spaces, quotes and separators", () => {
    const { status, log, summary } = run({
      "locales/en/common.json": { hello: "Hello" },
      [`locales/es/my "home", it's 100%.json`]: "{ not json",
    });
    expect(status).toBe(1);
    expect(log).toContain(`file=locales/es/my "home"%2C it's 100%25.json::`);
    expect(summary).toContain("| locales&#47;es&#47;my &#34;home&#34;");
    expect(summary).not.toContain(`"home"`);
  });

  test("a key cannot add a workflow command or markdown", () => {
    const { log, summary } = run({
      "locales/en/common.json": { "a\n::error::x | ![i](http://e)": "Hi" },
      "locales/es/common.json": { other: "Otro" },
    });
    expect(log.split("\n").filter(line => line.startsWith("::error"))).toEqual([]);
    expect(summary).not.toContain("![i]");
  });

  test("a check that cannot run fails even when only reporting", () => {
    const { status, log } = run({}, { I1N_ACTION_FAIL_ON_ERROR: "false" });
    expect(status).toBe(2);
    expect(log).toContain("::error title=i1n check::Directory not found: locales");
  });

  test("rejects a version that is not a version or tag", () => {
    const { status, log } = run(clean, { I1N_ACTION_VERSION: "file:../evil" });
    expect(status).toBe(2);
    expect(log).toContain('The "version" input');
  });

  test("action.yml passes inputs only through the environment", () => {
    const action = parse(fs.readFileSync(path.join(root, "action.yml"), "utf-8"));
    for (const step of action.runs.steps) expect(step.run).not.toContain("${{");
  });
});
