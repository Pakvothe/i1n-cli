/**
 * Contract of `pull`, `push` and `check` as customers run them: the built
 * `dist/cli.js` on Node, in a real directory, over HTTP. The server is a fake
 * on localhost with invented data; production is never contacted.
 *
 * A failure here means an existing project or CI pipeline would break.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");
const CLI = path.join(ROOT, "dist", "cli.js");
const API_KEY = "i1n_invented_contract_key";
const PROJECT_ID = "30000000-0000-4000-8000-000000000001";
const LANGS = ["en_us", "es_es"];

type Values = Record<string, string>;
type Row = { namespace: string; key: string; value_json: Values; updated_at: string };
type Call = { action: string; params: any; headers: Headers; path: string };

// ─── Fake cli-sync ───────────────────────────────────────────────────────────

let rows: Row[] = [];
let calls: Call[] = [];
let locked = false;
/** How many strings the estimate reports as still untranslated. */
let untranslated = 0;
/** Actions this server doesn't know, as an older deployment would. */
let unknownActions: string[] = [];
/** Set to have something to translate; see `translation-progress` below. */
let translationFailures: number | null | undefined;
/** Causes of those failures, as a newer server sends them. */
let failureReasons: { reason: string; count: number }[] | undefined;
/** What `pull` reports when asked for terminology flags; `null` is an older server. */
let terminologyFlags: { namespace: string; key: string; lang: string; terms: string[] }[] | null = [];
/** Languages `add-language` can offer. */
let availableLanguages: { code: string; language: string; name: string; flag: string }[] = [];
let clock = 0;

const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, clock++)).toISOString();
const find = (ns: string, key: string) => rows.find((r) => r.namespace === ns && r.key === key);

function serverSet(namespace: string, key: string, values: Values) {
  const row = find(namespace, key);
  if (row) {
    row.value_json = { ...row.value_json, ...values };
    row.updated_at = now();
  } else {
    rows.push({ namespace, key, value_json: values, updated_at: now() });
  }
}

/** Same response shapes as the `cli-sync` edge function. */
function respond(action: string, params: any): unknown {
  switch (action) {
    case "pull":
      return {
        wordings: rows.map((r) => ({ ...r, description: null })),
        languages: [...new Set(rows.flatMap((r) => Object.keys(r.value_json)))].sort(),
        namespaces: [...new Set(rows.map((r) => r.namespace))].sort(),
        ...(params.include_terminology_flags && terminologyFlags && { terminology_flags: terminologyFlags }),
      };
    case "pull-revisions":
      return { revisions: rows.map(({ namespace, key, updated_at }) => ({ namespace, key, updated_at })) };
    case "push": {
      let created = 0;
      let updated = 0;
      for (const w of params.wordings) {
        if (find(w.namespace, w.key)) updated++;
        else created++;
        serverSet(w.namespace, w.key, w.value_json);
      }
      return { created, updated, conflicts: [] };
    }
    case "project-limits":
      return {
        plan_id: "pro",
        is_locked: locked,
        wordings: { used: rows.length, limit: 2000 },
        credits: { used: 0, limit: 10000 },
        languages: { active: LANGS, used: LANGS, limit: 3, remaining_slots: 1 },
        supported_codes: ["en_us", "es_es", "fr_fr"],
        available_languages: availableLanguages,
      };
    case "add-language":
      return { added: params.languages };
    case "estimate-translate":
      return {
        available_credits: 10000,
        credits_limit: 10000,
        plan_id: "pro",
        cache_cost_per_item: 1,
        ai_cost_per_item: 2,
        cache_count: 0,
        ai_count: untranslated,
        estimated_cost: translationFailures === undefined ? untranslated * 2 : 4,
        languages: [],
      };
    case "translate":
      return { cached: {}, queued: 2, credits_used: 0, queued_at: "2026-01-01T00:00:00.000Z" };
    case "translation-progress":
      return {
        total: 0,
        completed: 0,
        remaining: 0,
        status: "done",
        // `null` stands for an older server, which doesn't send the field.
        ...(translationFailures !== null && { failed: translationFailures }),
        ...(failureReasons && { failure_reasons: failureReasons }),
      };
  }
}

let server: ReturnType<typeof Bun.serve>;
const tmpDirs: string[] = [];

beforeAll(async () => {
  // Always test the current source, never a stale dist
  const build = Bun.spawn([process.execPath, "run", "build"], { cwd: ROOT, stdout: "ignore", stderr: "pipe" });
  if ((await build.exited) !== 0) throw new Error(await new Response(build.stderr).text());

  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const { action, params } = (await req.json()) as { action: string; params: any };
      calls.push({ action, params, headers: req.headers, path: new URL(req.url).pathname });
      if (req.headers.get("x-i1n-key") !== API_KEY) {
        return Response.json({ error: "Invalid API key" }, { status: 401 });
      }
      const body = unknownActions.includes(action) ? undefined : respond(action, params);
      return body ? Response.json(body) : Response.json({ error: `Unknown action: ${action}` }, { status: 400 });
    },
  });
}, 60_000);

afterAll(() => {
  server?.stop(true);
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  rows = [];
  calls = [];
  locked = false;
  untranslated = 0;
  unknownActions = [];
  translationFailures = undefined;
  failureReasons = undefined;
  availableLanguages = [];
  terminologyFlags = [];
});

// ─── Helpers ─────────────────────────────────────────────────────────────────

function newWorkdir(apiKey = API_KEY): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "i1n-contract-"));
  tmpDirs.push(dir);
  fs.writeFileSync(
    path.join(dir, "i1n.config.json"),
    JSON.stringify({
      apiKey,
      projectId: PROJECT_ID,
      localesDir: "locales",
      sourceLocale: "en_us",
      format: "nested-json",
      framework: "generic",
    }),
  );
  return dir;
}

const localeFile = (dir: string, lang: string) => path.join(dir, "locales", lang, "shop.json");
const readLocale = (dir: string, lang: string) => JSON.parse(fs.readFileSync(localeFile(dir, lang), "utf-8"));
function writeLocale(dir: string, lang: string, content: unknown) {
  fs.mkdirSync(path.dirname(localeFile(dir, lang)), { recursive: true });
  fs.writeFileSync(localeFile(dir, lang), JSON.stringify(content, null, 2));
}

async function run(cwd: string, ...args: string[]) {
  const proc = Bun.spawn(["node", CLI, ...args], {
    cwd,
    // Explicit env: without the URL the CLI would talk to production
    env: {
      PATH: process.env.PATH ?? "",
      HOME: cwd,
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
  return { code, stdout, output: stdout + stderr };
}

const pushes = () => calls.filter((c) => c.action === "push");

function seedServer() {
  serverSet("shop", "greeting", { en_us: "Hello {name}", es_es: "Hola {name}" });
  serverSet("shop", "cart.empty", { en_us: "Your cart is empty", es_es: "Tu carrito está vacío" });
}

async function pulledWorkdir() {
  seedServer();
  const dir = newWorkdir();
  expect((await run(dir, "pull")).code).toBe(0);
  calls = [];
  return dir;
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("contract: pull", () => {
  test("writes locale files, types and push state", async () => {
    seedServer();
    const dir = newWorkdir();
    const { code, output } = await run(dir, "pull");

    expect(output).toContain("2 keys across 2 languages written");
    expect(code).toBe(0);
    expect(readLocale(dir, "es_es")).toEqual({
      greeting: "Hola {name}",
      cart: { empty: "Tu carrito está vacío" },
    });
    expect(fs.readFileSync(path.join(dir, "locales", "i1n.d.ts"), "utf-8")).toContain("cart.empty");
    const state = JSON.parse(fs.readFileSync(path.join(dir, "locales", ".i1n-push-state.json"), "utf-8"));
    expect(state.version).toBe(2);
    expect(Object.keys(state.wordings).sort()).toEqual(["shop:cart.empty", "shop:greeting"]);
  });

  test("sends the request the server expects", async () => {
    seedServer();
    await run(newWorkdir(), "pull");
    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe("/functions/v1/cli-sync");
    expect(calls[0].params).toEqual({ project_id: PROJECT_ID });
    expect(calls[0].headers.get("x-i1n-key")).toBe(API_KEY);
    expect(calls[0].headers.get("apikey")).toBe("invented-anon-key");
  });

  test("a rejected key exits 1 and leaves local files alone", async () => {
    seedServer();
    const dir = newWorkdir("i1n_invented_wrong_key");
    writeLocale(dir, "en_us", { mine: "Untouched" });
    expect((await run(dir, "pull")).code).toBe(1);
    expect(readLocale(dir, "en_us")).toEqual({ mine: "Untouched" });
  });

  test("an empty project exits 0 and leaves local files alone", async () => {
    const dir = newWorkdir();
    writeLocale(dir, "en_us", { mine: "Untouched" });
    const { code, output } = await run(dir, "pull");
    expect(code).toBe(0);
    expect(output).toContain("No translations found in this project");
    expect(readLocale(dir, "en_us")).toEqual({ mine: "Untouched" });
  });
});

describe("contract: push", () => {
  test("first push uploads every key", async () => {
    const dir = newWorkdir();
    writeLocale(dir, "en_us", { cart: { empty: "Your cart is empty" } });
    writeLocale(dir, "es_es", { cart: { empty: "Tu carrito está vacío" } });
    const { code, output } = await run(dir, "push");

    expect(output).toContain("1 created, 0 updated");
    expect(code).toBe(0);
    expect(pushes()[0].params).toEqual({
      project_id: PROJECT_ID,
      wordings: [
        {
          namespace: "shop",
          key: "cart.empty",
          value_json: { en_us: "Your cart is empty", es_es: "Tu carrito está vacío" },
        },
      ],
    });
  });

  test("sends only the edited language, with the concurrency token", async () => {
    const dir = await pulledWorkdir();
    const token = find("shop", "cart.empty")!.updated_at;
    writeLocale(dir, "es_es", { greeting: "Hola {name}", cart: { empty: "El carrito está vacío" } });

    expect((await run(dir, "push")).code).toBe(0);
    expect(pushes()).toHaveLength(1);
    expect(pushes()[0].params.wordings).toEqual([
      {
        namespace: "shop",
        key: "cart.empty",
        value_json: { es_es: "El carrito está vacío" },
        expected_updated_at: token,
      },
    ]);
  });

  test("no changes means no push request", async () => {
    const dir = await pulledWorkdir();
    const { code, output } = await run(dir, "push");
    expect(code).toBe(0);
    expect(output).toContain("No changes to push.");
    expect(pushes()).toHaveLength(0);
  });

  test("brings a teammate's edit down instead of overwriting it", async () => {
    const dir = await pulledWorkdir();
    serverSet("shop", "greeting", { es_es: "Buenas {name}" });
    expect((await run(dir, "push")).code).toBe(0);
    expect(readLocale(dir, "es_es").greeting).toBe("Buenas {name}");
    expect(pushes()).toHaveLength(0);
  });

  test("without a terminal, missing translations are reported, not asked about", async () => {
    const dir = newWorkdir();
    writeLocale(dir, "en_us", { cart: { empty: "Your cart is empty" } });
    untranslated = 1;
    const { code, output } = await run(dir, "push");

    expect(output).toContain("Estimated cost: 2 WU");
    expect(output).toContain("i1n push --translate");
    expect(output).not.toContain("Translate now?");
    expect(code).toBe(0);
    expect(pushes()).toHaveLength(1);
    expect(calls.filter((c) => c.action === "translate")).toHaveLength(0);
  });

  // `script` gives the CLI a real terminal; its flags differ outside Linux
  test.skipIf(process.platform !== "linux")("in a terminal, push still asks before translating", async () => {
    const dir = newWorkdir();
    writeLocale(dir, "en_us", { cart: { empty: "Your cart is empty" } });
    untranslated = 1;
    const proc = Bun.spawn(["script", "-qec", `stty cols 120; node '${CLI}' push`, "/dev/null"], {
      cwd: dir,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: dir,
        SHELL: "/bin/sh",
        I1N_SUPABASE_URL: `http://127.0.0.1:${server.port}`,
        I1N_SUPABASE_ANON_KEY: "invented-anon-key",
      },
      stdin: "pipe",
      stdout: "pipe",
    });

    let output = "";
    let answered = false;
    for await (const chunk of proc.stdout) {
      output += new TextDecoder().decode(chunk);
      if (!answered && output.includes("Translate now?")) {
        answered = true;
        proc.stdin.write("\x03"); // Ctrl+C: decline
        proc.stdin.flush();
      }
    }

    expect(answered).toBe(true);
    expect(await proc.exited).toBe(0);
    expect(output).toContain("Done! (push completed)");
    expect(calls.filter((c) => c.action === "translate")).toHaveLength(0);
  });

  test("an unattended conflict pushes nothing until a strategy is given", async () => {
    const dir = await pulledWorkdir();
    serverSet("shop", "greeting", { es_es: "Buenas {name}" });
    writeLocale(dir, "es_es", { greeting: "Qué tal {name}", cart: { empty: "Tu carrito está vacío" } });

    for (const args of [[], ["--strategy", "abort"]]) {
      const { code, output } = await run(dir, "push", ...args);
      expect(output).toContain("Push aborted.");
      expect(code).toBe(0); // see the note on aborted pushes below
      expect(pushes()).toHaveLength(0);
      expect(readLocale(dir, "es_es").greeting).toBe("Qué tal {name}");
    }

    const failed = await run(dir, "push", "--strategy", "fail");
    expect(failed.code).toBe(1);
    expect(pushes()).toHaveLength(0);

    expect((await run(dir, "push", "--strategy", "ours")).code).toBe(0);
    expect(find("shop", "greeting")!.value_json.es_es).toBe("Qué tal {name}");
  });

  test("--strategy theirs takes the server value", async () => {
    const dir = await pulledWorkdir();
    serverSet("shop", "greeting", { es_es: "Buenas {name}" });
    writeLocale(dir, "es_es", { greeting: "Qué tal {name}", cart: { empty: "Tu carrito está vacío" } });
    expect((await run(dir, "push", "--strategy", "theirs")).code).toBe(0);
    expect(readLocale(dir, "es_es").greeting).toBe("Buenas {name}");
    expect(pushes()).toHaveLength(0);
  });

  test("never sends empty values or deletions", async () => {
    const dir = await pulledWorkdir();
    writeLocale(dir, "es_es", { greeting: "" });
    expect((await run(dir, "push")).code).toBe(0);
    expect(find("shop", "greeting")!.value_json.es_es).toBe("Hola {name}");
    expect(find("shop", "cart.empty")!.value_json.es_es).toBe("Tu carrito está vacío");
  });

  test("a locked project pushes nothing", async () => {
    const dir = await pulledWorkdir();
    locked = true;
    writeLocale(dir, "en_us", { greeting: "Hi {name}" });
    const { code, output } = await run(dir, "push");
    expect(output).toContain("Project is locked (Read-Only)");
    expect(code).toBe(0);
    expect(pushes()).toHaveLength(0);
  });

  // Aborted pushes exit 0 today, so a pipeline stays green without uploading.
  // Pinned as is: changing it would turn customers' pipelines red, so it has
  // to be a deliberate, announced change.
  test("a failed limits check aborts with exit 0", async () => {
    const dir = await pulledWorkdir();
    writeLocale(dir, "en_us", { greeting: "Hi {name}" });
    unknownActions = ["project-limits"];
    const { code, output } = await run(dir, "push");
    expect(output).toContain("Could not check limits");
    expect(output).toContain("Push aborted.");
    expect(code).toBe(0);
    expect(pushes()).toHaveLength(0);
  });

  test("a rejected key aborts with exit 0", async () => {
    const dir = newWorkdir("i1n_invented_wrong_key");
    writeLocale(dir, "en_us", { greeting: "Hi {name}" });
    const { code, output } = await run(dir, "push");
    expect(output).toContain("Push aborted.");
    expect(code).toBe(0);
    expect(pushes()).toHaveLength(0);
  });

  test("a failed server read aborts with exit 0", async () => {
    const dir = newWorkdir();
    writeLocale(dir, "en_us", { greeting: "Hi {name}" });
    unknownActions = ["pull"];
    const { code, output } = await run(dir, "push");
    expect(output).toContain("Could not fetch server state");
    expect(code).toBe(0);
    expect(pushes()).toHaveLength(0);
  });

  test("still works against a server without pull-revisions", async () => {
    const dir = await pulledWorkdir();
    unknownActions = ["pull-revisions"];
    writeLocale(dir, "es_es", { greeting: "Hola, {name}", cart: { empty: "Tu carrito está vacío" } });
    const { code, output } = await run(dir, "push");
    expect(code).toBe(0);
    expect(output).toContain("0 created, 1 updated");
  });
});

/** Runs the CLI with stdout on a real terminal and stdin redirected from /dev/null. */
async function runWithoutStdin(cwd: string, command: string) {
  const proc = Bun.spawn(["script", "-qec", `stty cols 120; node '${CLI}' ${command} </dev/null`, "/dev/null"], {
    cwd,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: cwd,
      SHELL: "/bin/sh",
      I1N_SUPABASE_URL: `http://127.0.0.1:${server.port}`,
      I1N_SUPABASE_ANON_KEY: "invented-anon-key",
    },
    stdin: "pipe",
    stdout: "pipe",
  });
  const output = await new Response(proc.stdout).text();
  return { code: await proc.exited, output };
}

describe("contract: without a terminal", () => {
  const french = { code: "fr_fr", language: "French", name: "French", flag: "FR" };

  test.skipIf(process.platform !== "linux")("a conflict is not asked about when stdin is redirected", async () => {
    const dir = await pulledWorkdir();
    serverSet("shop", "greeting", { es_es: "Buenas {name}" });
    writeLocale(dir, "es_es", { greeting: "Qué tal {name}", cart: { empty: "Tu carrito está vacío" } });
    const { code, output } = await runWithoutStdin(dir, "push");

    expect(output).toContain("--strategy ours|theirs|abort");
    expect(code).toBe(0);
    expect(pushes()).toHaveLength(0);
    expect(readLocale(dir, "es_es").greeting).toBe("Qué tal {name}");
  });

  test.skipIf(process.platform !== "linux")("add-language says it needs a terminal and exits 1", async () => {
    availableLanguages = [french];
    const { code, output } = await runWithoutStdin(newWorkdir(), "add-language");

    expect(output).toContain("needs a terminal");
    expect(output).not.toContain("ERR_TTY_INIT_FAILED");
    expect(code).toBe(1);
    expect(calls.map((c) => c.action)).toEqual(["project-limits"]);
  });

  test("add-language with piped answers adds the language but spends no credits", async () => {
    availableLanguages = [french];
    untranslated = 1;
    const proc = Bun.spawn(["node", CLI, "add-language"], {
      cwd: newWorkdir(),
      env: {
        PATH: process.env.PATH ?? "",
        I1N_SUPABASE_URL: `http://127.0.0.1:${server.port}`,
        I1N_SUPABASE_ANON_KEY: "invented-anon-key",
      },
      stdin: "pipe",
      stdout: "pipe",
    });

    let output = "";
    let selected = false;
    for await (const chunk of proc.stdout) {
      output += new TextDecoder().decode(chunk);
      if (!selected && output.includes("Select language")) {
        selected = true;
        proc.stdin.write(" \r");
        proc.stdin.flush();
      }
    }

    expect(await proc.exited).toBe(0);
    expect(output).toContain("Added: fr_fr");
    expect(output).toContain("i1n push --translate");
    expect(calls.map((c) => c.action)).toEqual(["project-limits", "add-language"]);
  });
});

describe("contract: failed translations", () => {
  async function pushAndTranslate(failed: number | null) {
    translationFailures = failed;
    const dir = newWorkdir();
    writeLocale(dir, "en_us", { cart: { empty: "Your cart is empty" } });
    return run(dir, "push", "--translate");
  }

  test("warns how many failed and how to retry, with the same exit code", async () => {
    const { code, output } = await pushAndTranslate(1);

    expect(output).toContain("1 of 2 AI translations failed");
    expect(output).toContain("i1n push --translate");
    expect(output).not.toContain("Translation complete (2 items)");
    expect(code).toBe(0);
    expect(calls.find((c) => c.action === "translation-progress")!.params.since).toBe("2026-01-01T00:00:00.000Z");
  });

  test("says why they failed when the server tells", async () => {
    failureReasons = [{ reason: "provider_rate_limit", count: 1 }];
    const { code, output } = await pushAndTranslate(1);

    expect(output).toContain("1 of 2 AI translations failed");
    expect(output).toContain("over its rate limit");
    expect(output).not.toContain("own Gemini key");
    expect(code).toBe(0);
  });

  test("says complete when the server reports none, or is too old to report", async () => {
    for (const failed of [0, null]) {
      const { code, output } = await pushAndTranslate(failed);
      expect(output).toContain("Translation complete (2 items)");
      expect(output).not.toContain("translations failed");
      expect(code).toBe(0);
    }
  });
});

describe("contract: check", () => {
  test("exits 0 on consistent files, without any network call", async () => {
    const dir = await pulledWorkdir();
    const { code, stdout } = await run(dir, "check", "--json");
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toEqual({
      issues: [],
      coverage: { overall: 100, byLanguage: { es_es: 100 } },
      counts: { keys: 2, languages: 2, errors: 0, warnings: 0 },
      languages: ["en_us", "es_es"],
    });
    expect(calls).toHaveLength(0);
  });

  test("missing translations warn; --min-coverage turns them into a failure", async () => {
    const dir = await pulledWorkdir();
    writeLocale(dir, "es_es", { greeting: "Hola {name}" });
    expect((await run(dir, "check")).code).toBe(0);
    expect((await run(dir, "check", "--min-coverage", "50")).code).toBe(0);
    expect((await run(dir, "check", "--min-coverage", "90")).code).toBe(1);
  });

  test("a broken placeholder exits 1", async () => {
    const dir = await pulledWorkdir();
    writeLocale(dir, "es_es", { greeting: "Hola", cart: { empty: "Tu carrito está vacío" } });
    const { code, stdout } = await run(dir, "check", "--json");
    expect(code).toBe(1);
    expect(JSON.parse(stdout).issues[0]).toMatchObject({
      type: "placeholder_mismatch",
      severity: "error",
      namespace: "shop",
      key: "greeting",
      lang: "es_es",
    });
  });

  test("--terminology fails on flagged texts and names key, language and term", async () => {
    const dir = await pulledWorkdir();
    terminologyFlags = [{ namespace: "shop", key: "cart.empty", lang: "es_es", terms: ["carrito"] }];

    // Without the flag the same project still passes, offline
    expect((await run(dir, "check")).code).toBe(0);
    expect(calls).toHaveLength(0);

    const { code, output } = await run(dir, "check", "--terminology");
    expect(code).toBe(1);
    expect(output).toContain("shop.cart.empty [es_es] — flagged term(s): carrito");
    expect(calls.map((c) => c.params)).toEqual([
      { project_id: PROJECT_ID, include_terminology_flags: true },
    ]);

    const json = await run(dir, "check", "--terminology", "--json");
    expect(json.code).toBe(1);
    expect(JSON.parse(json.stdout)).toMatchObject({
      counts: { errors: 1 },
      terminology: { checked: true },
      issues: [{ type: "terminology", namespace: "shop", key: "cart.empty", lang: "es_es" }],
    });
  });

  test("--terminology passes when nothing is flagged, and writes no files", async () => {
    const dir = await pulledWorkdir();
    writeLocale(dir, "es_es", { greeting: "Hola {name}", cart: { empty: "Sin publicar" } });
    const { code, output } = await run(dir, "check", "--terminology");
    expect(code).toBe(0);
    expect(output).toContain("All translations are consistent.");
    expect(readLocale(dir, "es_es").cart.empty).toBe("Sin publicar");
  });

  test("--terminology never passes when the server can't be asked", async () => {
    const dir = await pulledWorkdir();
    terminologyFlags = null; // older server: same response, no new field
    const old = await run(dir, "check", "--terminology");
    expect(old.code).toBe(2);
    expect(old.output).toContain("Terminology was NOT checked");
    expect(old.output).not.toContain("All translations are consistent.");

    const json = await run(dir, "check", "--terminology", "--json");
    expect(json.code).toBe(2);
    expect(JSON.parse(json.stdout).terminology.checked).toBe(false);

    unknownActions = ["pull"];
    expect((await run(dir, "check", "--terminology")).code).toBe(2);
  });

  test("a setup problem exits 2", async () => {
    const dir = newWorkdir();
    expect((await run(dir, "check")).code).toBe(2); // no locales directory
    fs.rmSync(path.join(dir, "i1n.config.json"));
    expect((await run(dir, "check")).code).toBe(2); // no config
  });
});
