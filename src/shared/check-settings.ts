import fs from "node:fs";
import path from "node:path";

import { PROJECT_CONFIG, ProjectConfigSchema } from "./config.js";
import type { Format } from "./types.js";

export interface CheckSettings {
  localesDir: string;
  format: Format;
  sourceLocale: string;
}

/** `check` options that stand in for i1n.config.json. */
export interface CheckFlags {
  localesDir?: string;
  format?: string;
  source?: string;
}

export type CheckSettingsResult =
  | { settings: CheckSettings }
  /** There is no i1n.config.json and these flags weren't passed. */
  | { missingFlags: string[] }
  | { error: string };

const FORMATS = ProjectConfigSchema.shape.format.options;

/** What `check` needs: no apiKey or projectId, it never calls the server. */
const FIELDS = [
  { field: "localesDir", flag: "--locales-dir", option: "localesDir", expected: "a relative path without '..'" },
  { field: "format", flag: "--format", option: "format", expected: `one of ${FORMATS.join(", ")}` },
  { field: "sourceLocale", flag: "--source", option: "source", expected: "a language code such as en or es_ar" },
] as const;

/**
 * Flags win over i1n.config.json, field by field. With all three flags the
 * file isn't read at all, so CI behaves the same with or without it.
 *
 * Errors name the field and never quote what the file or a flag contains: the
 * file holds the API key, and JSON and zod messages echo their input.
 */
export function resolveCheckSettings(
  flags: CheckFlags = {},
  cwd = process.cwd(),
): CheckSettingsResult {
  if (flags.format !== undefined && !ProjectConfigSchema.shape.format.safeParse(flags.format).success) {
    return { error: `--format must be one of ${FORMATS.join(", ")}.` };
  }
  if (flags.source !== undefined && !ProjectConfigSchema.shape.sourceLocale.safeParse(flags.source).success) {
    return { error: "--source must be a language code such as en or es_ar." };
  }

  const pending = FIELDS.filter(({ option }) => flags[option] === undefined);
  let config: Record<string, unknown> = {};

  if (pending.length > 0) {
    const configPath = path.join(cwd, PROJECT_CONFIG);
    if (!fs.existsSync(configPath)) {
      return { missingFlags: pending.map(({ flag }) => flag) };
    }
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(configPath, "utf-8"));
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error();
      config = raw as Record<string, unknown>;
    } catch {
      return { error: `${PROJECT_CONFIG} is not a readable JSON object.` };
    }
  }

  const problems = pending
    .filter(({ field }) => !ProjectConfigSchema.shape[field].safeParse(config[field]).success)
    .map(
      ({ field, expected }) =>
        `"${field}" ${config[field] === undefined ? "is missing" : "is invalid"} (expected ${expected})`,
    );
  if (problems.length > 0) {
    return { error: `${PROJECT_CONFIG}: ${problems.join("; ")}.` };
  }

  return {
    settings: {
      localesDir: flags.localesDir ?? (config.localesDir as string),
      format: (flags.format ?? config.format) as Format,
      sourceLocale: flags.source ?? (config.sourceLocale as string),
    },
  };
}
