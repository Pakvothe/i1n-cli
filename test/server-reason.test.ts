/**
 * What someone reads when the server rejects a request: the built `dist/cli.js`
 * on Node against a fake server on localhost with invented data.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");
const CLI = path.join(ROOT, "dist", "cli.js");
const GENERIC = "Edge Function returned a non-2xx status code";

let server: ReturnType<typeof Bun.serve>;
let reply: () => Response;
const tmpDirs: string[] = [];

beforeAll(async () => {
  const build = Bun.spawn([process.execPath, "run", "build"], { cwd: ROOT, stdout: "ignore", stderr: "pipe" });
  if ((await build.exited) !== 0) throw new Error(await new Response(build.stderr).text());
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => reply() });
}, 60_000);

afterAll(() => {
  server?.stop(true);
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
});

async function cli(args: string[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "i1n-reason-"));
  tmpDirs.push(dir);
  fs.writeFileSync(
    path.join(dir, "i1n.config.json"),
    JSON.stringify({
      apiKey: `i1n_${"a".repeat(32)}`,
      projectId: "30000000-0000-4000-8000-000000000001",
      localesDir: "locales",
      format: "flat-json",
      sourceLocale: "en",
      framework: "generic",
    }),
  );
  const proc = Bun.spawn(["node", CLI, ...args], {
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
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code: await proc.exited, output: Bun.stripANSI(out + err) };
}

describe("a rejected request", () => {
  test("shows the server's reason instead of the generic message", async () => {
    reply = () => Response.json({ error: "Project locked (invented)" }, { status: 400 });
    const { code, output } = await cli(["pull"]);
    expect(output).toContain("Project locked (invented)");
    expect(output).not.toContain("non-2xx");
    expect(code).toBe(1);
  });

  test.each([
    ["a body that isn't JSON", () => new Response("<html>bad gateway</html>", { status: 502 })],
    ["JSON without `error`", () => Response.json({ msg: "nope" }, { status: 500 })],
  ])("keeps the generic message with %s", async (_name, response) => {
    reply = response;
    const { code, output } = await cli(["pull"]);
    expect(output).toContain(GENERIC);
    expect(code).toBe(1);
  });
});
