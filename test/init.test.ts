/**
 * `i1n init` as someone types it: the built `dist/cli.js` on Node, keystrokes on
 * stdin, a fake server on localhost with invented data.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");
const CLI = path.join(ROOT, "dist", "cli.js");
const API_KEY = `i1n_${"a".repeat(32)}`;
const PROJECT_ID = "30000000-0000-4000-8000-000000000001";
// Keys the fake server rejects with something other than "Invalid API key"
const LIMIT_KEY = `i1n_${"b".repeat(32)}`;
const NO_REASON_KEY = `i1n_${"c".repeat(32)}`;
const SIGNUP_URL = "https://dashboard.i1n.ai/login?utm_source=cli&utm_medium=init";
const ENTER = "\r";
const DOWN = "\x1b[B";
const CTRL_C = "\x03";

let server: ReturnType<typeof Bun.serve>;
let actions: string[] = [];
const tmpDirs: string[] = [];

beforeAll(async () => {
  const build = Bun.spawn([process.execPath, "run", "build"], { cwd: ROOT, stdout: "ignore", stderr: "pipe" });
  if ((await build.exited) !== 0) throw new Error(await new Response(build.stderr).text());

  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const { action } = (await req.json()) as { action: string };
      actions.push(action);
      if (req.headers.get("x-i1n-key") === LIMIT_KEY) {
        return Response.json({ error: "Language limit reached (invented)" }, { status: 400 });
      }
      if (req.headers.get("x-i1n-key") === NO_REASON_KEY) {
        return new Response("<html>bad gateway</html>", { status: 502 });
      }
      if (req.headers.get("x-i1n-key") !== API_KEY) {
        return Response.json({ error: "Invalid API key" }, { status: 401 });
      }
      if (action === "validate") {
        return Response.json({
          org_name: "Invented Org",
          projects: [{ id: PROJECT_ID, name: "Invented App", is_locked: false, used_languages: ["en_us"] }],
        });
      }
      return Response.json({ wordings: [], languages: [], namespaces: [] });
    },
  });
}, 60_000);

afterAll(() => {
  server?.stop(true);
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  actions = [];
});

function newDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "i1n-init-"));
  tmpDirs.push(dir);
  return dir;
}

/** Runs `init`, typing each answer once its prompt shows up. */
async function init(cwd: string, steps: [prompt: string, keys: string][]) {
  const proc = Bun.spawn(["node", CLI, "init"], {
    cwd,
    // Explicit env: without the URL the CLI would talk to production
    env: {
      PATH: process.env.PATH ?? "",
      HOME: cwd,
      I1N_SUPABASE_URL: `http://127.0.0.1:${server.port}`,
      I1N_SUPABASE_ANON_KEY: "invented-anon-key",
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });

  let output = "";
  let seen = 0;
  let step = 0;
  const decoder = new TextDecoder();
  for await (const chunk of proc.stdout) {
    output += Bun.stripANSI(decoder.decode(chunk));
    const next = steps[step];
    const at = next ? output.indexOf(next[0], seen) : -1;
    if (next && at !== -1) {
      seen = at + next[0].length;
      step++;
      await Bun.sleep(30);
      proc.stdin.write(next[1]);
      proc.stdin.flush();
      // A pipe left open keeps Node alive; a terminal doesn't behave like that
      if (step === steps.length) proc.stdin.end();
    }
  }
  return { code: await proc.exited, output, answered: step };
}

const config = (dir: string) => path.join(dir, "i1n.config.json");

describe("init without an API key", () => {
  const noKey: [string, string][] = [["Connect to i1n", DOWN + ENTER]];

  test("shows the sign-up link and the steps, and Enter finishes", async () => {
    const dir = newDir();
    const { code, output, answered } = await init(dir, [...noKey, ["press Enter to finish", ENTER]]);

    expect(answered).toBe(2);
    expect(output).toContain(SIGNUP_URL);
    expect(output).toContain("free, no credit card");
    expect(output).toContain("Developer tab");
    expect(output).toContain("Run `i1n init` again");
    expect(code).toBe(0);
    expect(fs.existsSync(config(dir))).toBe(false);
    expect(actions).toEqual([]);
  });

  test("Ctrl+C at the paste prompt cancels", async () => {
    const dir = newDir();
    const { output } = await init(dir, [...noKey, ["press Enter to finish", CTRL_C]]);

    expect(output).toContain("Cancelled.");
    expect(actions).toEqual([]);
  });

  test("a key pasted there finishes the setup in the same run", async () => {
    const dir = newDir();
    const { code } = await init(dir, [
      ...noKey,
      ["press Enter to finish", API_KEY + ENTER],
      ["Locales directory", ENTER],
      ["Source locale", ENTER],
      ["File format", ENTER],
      ["Create it?", ENTER],
      ["AI assistant rules", "n"],
    ]);

    expect(code).toBe(0);
    expect(JSON.parse(fs.readFileSync(config(dir), "utf-8"))).toMatchObject({
      apiKey: API_KEY,
      projectId: PROJECT_ID,
    });
  });
});

describe("init when the server rejects the key", () => {
  test.each([
    ["a 401", `i1n_${"d".repeat(32)}`, "Invalid API key. Please check your key"],
    ["another reason", LIMIT_KEY, "Could not validate the key: Language limit reached (invented)"],
    ["no readable reason", NO_REASON_KEY, "Invalid API key. Please check your key"],
  ])("answers %s", async (_name, key, expected) => {
    const { output } = await init(newDir(), [
      ["Connect to i1n", ENTER],
      ["Paste your API key", key + ENTER],
      ["Connect to i1n", CTRL_C],
    ]);
    expect(output).toContain(expected);
  });
});

describe("init with an API key or a config (unchanged)", () => {
  test("pasting a key connects and writes the config, without the sign-up note", async () => {
    const dir = newDir();
    const { code, output } = await init(dir, [
      ["Connect to i1n", ENTER],
      ["Paste your API key (from your i1n dashboard)", API_KEY + ENTER],
      ["Locales directory", ENTER],
      ["Source locale", ENTER],
      ["File format", ENTER],
      ["Create it?", ENTER],
      ["AI assistant rules", "n"],
    ]);

    expect(code).toBe(0);
    expect(output).toContain('Connected to "Invented Org"');
    expect(output).not.toContain(SIGNUP_URL);
    expect(actions).toEqual(["validate", "pull"]);
    expect(fs.existsSync(config(dir))).toBe(true);
  });

  test("an empty answer to that prompt asks again instead of exiting", async () => {
    const { output } = await init(newDir(), [
      ["Connect to i1n", ENTER],
      ["Paste your API key", ENTER],
      ["Connect to i1n", CTRL_C],
    ]);

    expect(output).toContain("Invalid API key format");
    expect(output).toContain("Cancelled.");
  });

  test("an existing config is kept when you don't overwrite it", async () => {
    const dir = newDir();
    fs.writeFileSync(config(dir), "{}");
    const { code, output } = await init(dir, [["Overwrite?", "n"]]);

    expect(code).toBe(0);
    expect(output).toContain("Cancelled.");
    expect(fs.readFileSync(config(dir), "utf-8")).toBe("{}");
    expect(actions).toEqual([]);
  });
});
