import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Command } from "commander";
import { z } from "zod";

import { markAsMCPRuntime } from "../shared/supabase.js";
import { handleStatus } from "./tools/status.js";
import { handlePull } from "./tools/pull.js";
import { handlePush } from "./tools/push.js";
import { handleCheck } from "./tools/check.js";
import { handleTranslate } from "./tools/translate.js";
import { handleAddLanguage } from "./tools/add-language.js";
import { handleExtractAndTranslate } from "./tools/extract-and-translate.js";
import { handleSearch } from "./tools/search.js";
import { handleSetupBridge } from "./tools/setup-bridge.js";
import { getProjectResource } from "./resources/project.js";

function createServer(version: string): McpServer {
  const server = new McpServer({
    name: "i1n",
    version,
  });

  // --- Tools ---

  server.tool(
    "i1n_status",
    "Show the i1n project's plan, limits, remaining translation credits, languages and local settings. Use before adding languages or translating. Read-only: writes no files, spends no credits. Needs an i1n project (i1n.config.json).",
    {},
    { title: "Project status", readOnlyHint: true, openWorldHint: true },
    async () => handleStatus(),
  );

  server.tool(
    "i1n_pull",
    "Download translations from i1n into the local locale files. Use to bring in edits made in the dashboard or by teammates. Writes files: overwrites locale files with the server's texts, updates type definitions (not for Android/iOS formats), sync state and tsconfig/jsconfig include. Push local edits first or they can be lost. Spends no credits. Needs an i1n project (i1n.config.json).",
    {},
    { title: "Pull translations", readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    async () => handlePull(),
  );

  server.tool(
    "i1n_push",
    "Upload local translation changes to i1n (only changed keys). Updates texts shared with the team, and may write local files with server-side changes and sync state. Stops without overwriting when both sides changed the same text. Does not translate and spends no credits. Needs an i1n project (i1n.config.json).",
    {},
    { title: "Push translations", readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    async () => handlePush(),
  );

  server.tool(
    "i1n_check",
    "Check local translation files offline: missing keys per language, broken placeholders, empty values and coverage. Returns a JSON report. Read-only: writes no files, makes no API calls, spends no credits. Needs no account or API key: it only reads localesDir, format and sourceLocale from i1n.config.json. Without that file, use the CLI: `npx -y i1n check --locales-dir <dir> --format <format> --source <lang>`.",
    {
      minCoverage: z.number().min(0).max(100).optional().describe("Fail (error-level issue) when overall translation coverage % is below this value"),
    },
    { title: "Check translation files", readOnlyHint: true, openWorldHint: false },
    async (params) => handleCheck(params),
  );

  server.tool(
    "i1n_translate",
    "Translate the project's keys into the given languages with AI, then pull the results. Spends the plan's translation credits right away, without asking for confirmation (nothing is spent if the estimate is higher than what's available): tell the user before calling. Writes locale files and type definitions. Needs an i1n project (i1n.config.json).",
    {
      languages: z.string().min(1).max(500).describe("Comma-separated target language codes (e.g. 'es,fr,de')"),
    },
    { title: "Translate with AI", readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    async (params) => handleTranslate(params),
  );

  server.tool(
    "i1n_add_language",
    "Add languages to the i1n project. Changes the shared project and uses the plan's language slots. By default it also translates every existing key into them, which spends translation credits without asking for confirmation and writes local files; pass translate=false to only add the languages. Needs an i1n project (i1n.config.json).",
    {
      languages: z.string().min(1).max(500).describe("Comma-separated language codes to add (e.g. 'es,fr,de')"),
      translate: z.boolean().optional().default(true).describe("Whether to auto-translate existing keys to the new languages (default: true)"),
    },
    { title: "Add languages", readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    async (params) => handleAddLanguage(params),
  );

  server.tool(
    "i1n_extract_and_translate",
    "Save strings you extracted from code as keys in i1n, translate the project's pending keys and pull the results. Use when the user wants these strings managed in their i1n project, not for a one-off translation. Uploads to the shared project (an existing key's source text is replaced) and writes locale files and type definitions. Translates every key in the project still pending translation (new or outdated) in the target languages (all active ones if omitted), not only the strings you pass, and spends translation credits for all of them without asking for confirmation: tell the user before calling. Run i1n_search first to avoid duplicate keys. Pass an array of {key, value, namespace?}. Needs an i1n project (i1n.config.json).",
    {
      strings: z.array(z.object({
        key: z.string().min(1).max(1000).describe("Translation key (e.g. 'common.greeting')"),
        value: z.string().min(1).max(50000).describe("Source language value (e.g. 'Hello, world!')"),
        namespace: z.string().max(200).optional().describe("Optional namespace (defaults to 'default')"),
      })).min(1).max(5000).describe("Array of strings to extract and translate"),
      languages: z.string().max(500).optional().describe("Optional comma-separated target language codes. If omitted, translates to all active languages."),
    },
    { title: "Extract and translate", readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    async (params) => handleExtractAndTranslate(params),
  );

  server.tool(
    "i1n_search",
    "Search the project's existing translations by key, namespace or source text (up to 20 matches). Use before creating keys, to avoid duplicates. Read-only: writes no files, spends no credits. Needs an i1n project (i1n.config.json).",
    {
      query: z.string().min(1).max(500).describe("Search query — matches against key, namespace, and source locale value"),
    },
    { title: "Search translations", readOnlyHint: true, openWorldHint: true },
    async (params) => handleSearch(params),
  );

  server.tool(
    "i1n_setup_bridge",
    "Detect the project's i18n library (i18next, vue-i18n, next-intl, react-intl, etc.) and prepare i1n bridge mode. Use when the user asks to set up or connect i1n on top of their library; not needed just to check or translate files. Spends no credits. With write=true it writes a bridge helper file (use it when asked to configure or install; leave it false to analyze or preview). Libraries outside the known list get a best-effort snippet to verify.\n\nWithout i1n.config.json (and no `apiKey`) it returns `signupUrl` and `nextSteps`; the status is `needs_api_key` when a JS/TS library is detected, otherwise `no_library` or `library_not_js_ts`. Preferred: the person runs `npx -y i1n init` in a terminal, which keeps the key out of the chat. In the `needs_api_key` case it also accepts `apiKey` (and `projectId`), which runs init and writes i1n.config.json and .gitignore even with write=false; in the other two cases `apiKey` is ignored and nothing is written. Status `multiple_projects` lists the projects: call again with `projectId`.",
    {
      write: z.boolean().optional().describe("If true, writes the bridge helper file to disk (use this when the user asks to *configure*/install). Default: false."),
      bridgePath: z.string().min(1).max(500).optional().describe("Path for the bridge helper file. Default: 'src/i18n/i1n-bridge.ts' (or '.js' if no TypeScript detected)."),
      apiKey: z.string().min(1).max(200).optional().describe("i1n API key (format: i1n_<32 hex>). Only used when i1n.config.json doesn't exist yet: the tool runs init non-interactively. Never invent one. A key typed in chat stays in the conversation; `npx -y i1n init` in a terminal avoids that."),
      projectId: z.string().min(1).max(64).optional().describe("UUID of the i1n project to use during init. Only needed when the API key's organization has more than one project."),
      overwrite: z.boolean().optional().describe("If true, allow overwriting an existing file at bridgePath. Default: false (refuses to overwrite to avoid clobbering source files)."),
    },
    { title: "Set up i18n bridge", readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    async (params) => handleSetupBridge(params),
  );

  // --- Resources ---

  server.resource(
    "project",
    "i1n://project",
    {
      description: "Ambient project configuration and status: config, plan, limits, active languages",
      mimeType: "application/json",
    },
    async (uri) => {
      const content = await getProjectResource();
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: content,
          },
        ],
      };
    },
  );

  return server;
}

async function startMcpServer(version: string): Promise<void> {
  // Tag every cli-sync request from this process as MCP-originated so
  // the dashboard's audit_logs differentiates MCP vs direct CLI usage.
  // MUST stay inside this action — registering at module load would
  // misattribute every plain `i1n` CLI invocation as MCP, because
  // `cli/index.ts` statically imports `mcpCommand` to register the
  // subcommand even when the user runs a non-MCP command.
  markAsMCPRuntime();
  const server = createServer(version);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

export const mcpCommand = new Command("mcp")
  .description("Start the i1n MCP server (Model Context Protocol)")
  .action(async () => {
    // The CLI reads it from package.json
    await startMcpServer(mcpCommand.parent?.version() ?? "0.0.0");
  });
