import fs from "node:fs";
import path from "node:path";
import { Command } from "commander";
import * as p from "@clack/prompts";
import { readProjectConfig } from "../../shared/config.js";
import { callCliSync } from "../../shared/supabase.js";
import { getParser } from "../../parsers/index.js";
import { arbNotices } from "../../parsers/arb.js";
import { nativeNotices } from "../../parsers/native-locales.js";
import { readRewritableTexts, withUnsyncedTexts } from "../../shared/local-files.js";
import { generateTypeDefinitions } from "../../shared/codegen.js";
import {
  buildNextState,
  readPushState,
  removedOnServer,
  writePushState,
} from "../../shared/push-state.js";
import { ensureConfigInclude } from "../../shared/tsconfig.js";
import type { I1nProjectConfig } from "../../shared/types.js";

/**
 * Core pull logic: fetch translations, write files, generate types, update push state.
 * Reused by both `i1n pull` command and auto-pull after translation in `i1n push`.
 *
 * `i1n pull` leaves the files as the server has them. Automatic pulls pass
 * `keepUnsynced`, so texts the server never received stay in the files; they
 * throw, leaving files and push state as they are, if a file can't be read.
 */
export async function executePull(
  config: I1nProjectConfig,
  { keepUnsynced = false } = {},
): Promise<{ wordings: number; languages: number; notices: string[] }> {
  const result = await callCliSync(
    "pull",
    { project_id: config.projectId },
    config.apiKey,
  );

  const { wordings, languages } = result;

  if (wordings.length === 0) {
    return { wordings: 0, languages: 0, notices: [] };
  }

  // Write locale files
  const parser = getParser(config.format);
  const langObjects = languages.map((l: any) =>
    typeof l === "string" ? { code: l, name: l } : l,
  );
  // Android and iOS projects don't use the SDK, so they get no type definitions
  const native = config.format === "android-xml" || config.format === "apple-strings";

  // These files are edited, not rewritten: say what was deleted on the server
  const removed =
    native || config.format === "arb"
      ? removedOnServer(readPushState(config.localesDir), wordings)
      : [];
  const written = keepUnsynced
    ? withUnsyncedTexts(
        wordings,
        langObjects.map((l: { code: string }) => l.code),
        readRewritableTexts(config.localesDir, config.format, config.sourceLocale),
        config.format,
        readPushState(config.localesDir),
        config.localesDir,
      )
    : wordings;
  const notices =
    parser.write(config.localesDir, written, langObjects, config.sourceLocale, removed) ?? [];

  if (!native) {
    const typeDefs = generateTypeDefinitions(written, config.sourceLocale);
    const typesPath = path.join(config.localesDir, "i1n.d.ts");
    fs.mkdirSync(path.dirname(typesPath), { recursive: true });
    fs.writeFileSync(typesPath, typeDefs, "utf-8");
  }

  // Update push state so the next `i1n push` sees the freshly-pulled
  // server snapshot as its baseline. State v2 carries per-language
  // values + per-key updated_at, enabling the three-way diff and
  // optimistic-concurrency token forwarding.
  writePushState(buildNextState(wordings, {}), config.localesDir);

  // Ensure IDE finds the types (DX automation)
  if (!native) ensureConfigInclude(config.localesDir);

  return { wordings: wordings.length, languages: languages.length, notices };
}

export const pullCommand = new Command("pull")
  .description("Pull translations from i1n")
  .action(async () => {
    const config = readProjectConfig();
    if (!config) {
      p.log.error("No i1n.config.json found. Run `i1n init` first.");
      process.exit(1);
    }

    p.intro("i1n pull");

    const spinner = p.spinner();
    spinner.start("Fetching translations...");

    let result;
    try {
      result = await executePull(config);
    } catch (err) {
      spinner.stop("Pull failed.");
      p.log.error(err instanceof Error ? err.message : "Unknown error");
      process.exit(1);
    }

    if (result.wordings === 0) {
      spinner.stop("No translations found in this project.");
      p.outro("Add translations in the dashboard first, then pull again.");
      return;
    }

    spinner.stop(
      `${result.wordings} keys across ${result.languages} languages written`,
    );

    const notices =
      config.format === "arb"
        ? arbNotices(config.localesDir, config.sourceLocale)
        : nativeNotices(config.format, config.localesDir);
    for (const notice of [...result.notices, ...notices]) {
      p.log.warn(notice);
    }

    p.outro("Done!");
  });
