import fs from "node:fs";
import path from "node:path";

import { resolveCheckSettings } from "../../shared/check-settings.js";
import { getParser } from "../../parsers/index.js";
import { runCheck } from "../../shared/check.js";
import { text, error } from "./helpers.js";
import { OFFLINE_CHECK } from "./no-config.js";

export async function handleCheck(args: { minCoverage?: number }) {
  const resolved = resolveCheckSettings();
  if ("error" in resolved) {
    return error(resolved.error);
  }
  if ("missingFlags" in resolved) {
    return error(
      [
        "No i1n.config.json found. Run `i1n init` first.",
        `Checking needs no account: from the project folder, ${OFFLINE_CHECK}`,
      ].join("\n"),
    );
  }
  const { settings } = resolved;

  const localesPath = path.resolve(process.cwd(), settings.localesDir);
  if (!fs.existsSync(localesPath)) {
    return error(`Directory not found: ${settings.localesDir}`);
  }

  try {
    const parser = getParser(settings.format);
    const { wordings, warnings } = parser.read(settings.localesDir, settings.sourceLocale);
    if (wordings.length === 0) {
      return error(
        `No translation keys found in ${settings.localesDir} with format "${settings.format}". Check the format and localesDir settings in i1n.config.json.`,
      );
    }
    const report = runCheck(settings, wordings, warnings, {
      minCoverage: args.minCoverage,
    });
    return text(JSON.stringify(report, null, 2));
  } catch (err) {
    return error(err instanceof Error ? err.message : "Check failed");
  }
}
